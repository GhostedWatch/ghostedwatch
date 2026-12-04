// Runs in the PAGE context (not the content-script sandbox) so it can observe the
// site's own fetch/XHR traffic. It watches for create_comment / create_post
// responses — the only reliable way to learn the ids of things the user posts —
// then forwards what it finds to the content script via window.postMessage. It
// performs no writes and reads no credentials.
//
// The manifest runs it in the page's world at document_start, before the site's own
// scripts, so the thread tap below sees a page that asks for its comments while it's
// still loading: a reload, a new tab, a link from elsewhere (12-04: the site asked 15
// to 30 ms before a copy content.ts puts in the page had run). content.ts still puts
// one in the page, for a browser that runs content scripts only in their own world
// and for tabs open through an update; the guards below keep that second copy idle.

import { MSG_SOURCE } from './constants'

export {} // mark as a module so top-level names don't leak to global scope

interface Captured {
    type: 'created-comment' | 'created-post' | 'logged-in-user'
    [key: string]: unknown
}

function send(msg: Captured) {
    window.postMessage({ source: MSG_SOURCE, ...msg }, window.location.origin)
}

// Find the first id+uuid object in a response (optionally requiring/forbidding the
// comment marker), scanning rather than assuming a fixed path.
function findItem(responseJson: any, wantComment: boolean): any {
    const candidates: any[] = []
    const visit = (o: any, depth: number) => {
        if (!o || typeof o !== 'object' || depth > 4) return
        const isComment = 'comment_parent_id' in o || 'post_title' in o
        if (typeof o.id === 'number' && typeof o.uuid === 'string' && isComment === wantComment) candidates.push(o)
        for (const v of Object.values(o)) visit(v, depth + 1)
    }
    visit(responseJson, 0)
    return candidates[0]
}

function extractCreatedComment(requestBody: any, responseJson: any): void {
    const comment = findItem(responseJson, true)
    if (!comment) return
    // `parent_id`/`parent_uuid` refer to the POST; the captured text is the source
    // of truth for the comment's content if it later gets removed.
    const postId = Number(comment.parent_id ?? requestBody?.parentId ?? comment.post_id)
    send({
        type: 'created-comment',
        id: comment.id,
        uuid: comment.uuid,
        post_id: Number.isFinite(postId) ? postId : comment.parent_id,
        post_uuid: comment.parent_uuid || comment.post_uuid || '',
        community: comment.community || requestBody?.community || '',
        created: comment.created || Date.now(),
        title: '',
        text: comment.raw_content || comment.content || requestBody?.content || '',
    })
    if (comment.author) send({ type: 'logged-in-user', user: comment.author })
}

function extractCreatedPost(requestBody: any, responseJson: any): void {
    const post = findItem(responseJson, false)
    if (!post) return
    // A post is its own top-level item: its id/uuid serve as the post reference.
    send({
        type: 'created-post',
        id: post.id,
        uuid: post.uuid,
        post_id: post.id,
        post_uuid: post.uuid,
        community: post.community || requestBody?.community || '',
        created: post.created || Date.now(),
        title: post.title || requestBody?.title || '',
        text: post.raw_content || post.content || requestBody?.content || '',
    })
    if (post.author) send({ type: 'logged-in-user', user: post.author })
}

// Which create endpoint (if any) a URL hits.
function createKind(url: string): 'comment' | 'post' | null {
    if (/\/api\/v2\/action\/create_comment/.test(url)) return 'comment'
    if (/\/api\/v2\/action\/create_post/.test(url)) return 'post'
    return null
}

function handle(kind: 'comment' | 'post', requestBody: any, responseJson: any) {
    if (kind === 'comment') extractCreatedComment(requestBody, responseJson)
    else extractCreatedPost(requestBody, responseJson)
}

const parseBody = (body: any): any => {
    try {
        return body ? JSON.parse(String(body)) : {}
    } catch {
        return {}
    }
}

// Guard: only wrap fetch/XHR once per page, even if injected again (e.g. after an
// extension reload while a tab is open). The existing wrappers keep working — they
// only window.postMessage — and the freshly-run content script picks the messages up.
declare global {
    interface Window {
        __ghostedwatch_inject?: boolean
        __ghostedwatch_thread_tap?: boolean
    }
}
// A browser that doesn't know the manifest's "world" key runs this copy with the
// content scripts, where the extension's own APIs show (a page's world has none, not
// even with a runtime some other extension exposes to the site). There it would wrap
// the content scripts' fetch and XHR, not the page's, so it does nothing, and the
// copy content.ts puts in the page installs instead.
export function inContentScriptWorld(): boolean {
    try {
        const g = globalThis as any
        return !!(g.chrome?.runtime?.id || g.browser?.runtime?.id)
    } catch {
        return false
    }
}
if (!inContentScriptWorld()) {
    if (!window.__ghostedwatch_inject) {
        window.__ghostedwatch_inject = true
        installHooks()
    }
    // The thread tap has a guard of its own, so a tab open through an update that
    // brought it starts passing threads on without a reload, and the create capture
    // above isn't installed twice
    if (!window.__ghostedwatch_thread_tap) {
        window.__ghostedwatch_thread_tap = true
        installThreadTap()
    }
}

// The page's own reads that carry a thread's comments, for the personal archive
// (archive-page.ts): a thread (post.json with comments=true) and a comment's own
// page or "view more" (comment/thread). The text goes to the content script as it
// is, unparsed and always: this script doesn't know whether the archive is on, so
// the page's scripts can't tell from what it does. It never holds up the page, and
// it's a message type of its own, never taken for a comment the reader made.
type ThreadKind = 'post' | 'comment'
export function threadKind(url: string): ThreadKind | null {
    if (/\/api\/v2\/post\/post\.json\?(?:[^#]*&)?comments=true(?:[&#]|$)/.test(url)) return 'post'
    if (/\/api\/v2\/comment\/thread\?/.test(url)) return 'comment'
    return null
}

function sendThread(kind: ThreadKind, body: unknown) {
    if (typeof body !== 'string' && (!body || typeof body !== 'object')) return
    window.postMessage({ source: MSG_SOURCE, type: 'thread-data', kind, body }, window.location.origin)
}

function installThreadTap() {
    const tappedFetch = window.fetch
    window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
        const result = tappedFetch.apply(this, args as any)
        try {
            const input = args[0] as unknown
            const url = typeof input === 'string' ? input : String((input as Request)?.url ?? input)
            const kind = threadKind(url)
            // Its own copy, read once the page has its answer; the page's promise is
            // the one it would have had
            if (kind) {
                result.then(
                    res => {
                        if (res.ok) res.clone().text().then(text => sendThread(kind, text), () => {})
                    },
                    () => {},
                )
            }
        } catch {
            /* never disturb the page */
        }
        return result
    }

    const tappedOpen = XMLHttpRequest.prototype.open
    const tappedSend = XMLHttpRequest.prototype.send
    XMLHttpRequest.prototype.open = function (this: any, ...args: any[]) {
        this.__ghostedwatch_thread_url = String(args[1] ?? '')
        return (tappedOpen as any).apply(this, args)
    }
    XMLHttpRequest.prototype.send = function (this: any, body?: any) {
        try {
            const kind = this.__ghostedwatch_thread_url ? threadKind(this.__ghostedwatch_thread_url) : null
            if (kind) {
                this.addEventListener('load', () => {
                    try {
                        if (this.status && (this.status < 200 || this.status >= 300)) return
                        const type = this.responseType
                        if (!type || type === 'text') sendThread(kind, this.responseText)
                        else if (type === 'json') sendThread(kind, this.response)
                    } catch {
                        /* ignore */
                    }
                })
            }
        } catch {
            /* never disturb the page */
        }
        return tappedSend.call(this, body)
    }
}

function installHooks() {
// --- wrap fetch ---
const origFetch = window.fetch
window.fetch = async function (this: unknown, ...args: Parameters<typeof fetch>) {
    const [input, init] = args
    const url = typeof input === 'string' ? input : (input as Request).url
    const res = await origFetch.apply(this, args as any)
    const kind = url ? createKind(url) : null
    if (kind) {
        try {
            handle(kind, parseBody(init?.body), await res.clone().json())
        } catch {
            /* never disturb the page on failure */
        }
    }
    return res
}

// --- wrap XHR (the site uses axios, which may use either transport) ---
const origOpen = XMLHttpRequest.prototype.open
const origSend = XMLHttpRequest.prototype.send
XMLHttpRequest.prototype.open = function (this: any, ...args: any[]) {
    this.__ghostedwatch_url = args[1]
    return (origOpen as any).apply(this, args)
}
XMLHttpRequest.prototype.send = function (this: any, body?: any) {
    const kind = this.__ghostedwatch_url ? createKind(this.__ghostedwatch_url) : null
    if (kind) {
        this.addEventListener('load', () => {
            try {
                handle(kind, parseBody(body), JSON.parse(this.responseText))
            } catch {
                /* ignore */
            }
        })
    }
    return origSend.call(this, body)
}
} // end installHooks()
