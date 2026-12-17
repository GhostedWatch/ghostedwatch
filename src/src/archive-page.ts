// The personal archive on .win thread pages. The page script (inject.ts) passes on
// the thread data the page itself loads. While the archive is on, each page view's
// comments are read from it in idle time and kept through the background
// (archive-background.ts), and a kept copy shows in place of the site's removal
// notice (archive-copy.ts), and stays when its author deletes the comment afterwards.
// Nothing is asked of the site. While it's off, the data
// is dropped unread. The background tells this script when the archive is turned on
// or off or cleared, and when copies are dropped.
import api, { extensionAlive } from './api'
import { MSG_SOURCE } from './constants'
import { siteRemovalText } from './removal-sources'
import { childContaining, ownPermalink, onPagePass, restoresComment } from './highlight'
import { postOfPath } from './thread-address'
import { idToUuid } from './win-api'
import { COPY_ATTR, COPY_BY_ATTR, COPY_CLASS, copyHost } from './archive-copy'
import { followTheme } from './page-theme'
import {
    ARCHIVE_STATE,
    ARCHIVE_SAVE,
    ARCHIVE_SHOW,
    ARCHIVE_DROP,
    ARCHIVE_CHANGED,
    ARCHIVE_DROPPED,
    DELETED_SOURCE,
    MAX_SAVE_BATCH,
    MAX_ASKED,
    MAX_PER_PAGE,
    MAX_THREAD_BYTES,
    MAX_KEPT_TEXT,
    SHOWN_SOURCES,
    verdictOf,
    type PageComment,
    type ShownCopy,
    type ThreadComment,
} from './archive-messages'

export const SEND_EVERY_MS = 2000
// Copies are asked for as soon as a read finds removed comments, apart from the save
// batch: what this browser kept shows at once. Removed comments found within this long
// of an ask wait out the rest of it, so a long thread's slices make a few asks.
export const ASK_PAUSE_MS = 500
const ASK_AGAIN_MS = 60 * 1000
// Comments read in one idle slice
export const SLICE = 200
// Thread data that came before the background said whether the archive is on,
// held until it does
const MAX_PENDING = 4

// What's asked of a comment: the removal's source, or DELETED_SOURCE
type Ask = { edited: boolean; source: string }
// A copy to show: the removal it's for, and whether its author deleted the comment since
type Shown = { copy: ShownCopy; source: string; deleted?: boolean }
export type ThreadData = { kind: 'post' | 'comment'; body: unknown; at: number }
type Send = (msg: Record<string, unknown>) => Promise<any>

const isId = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0

type Deadline = { timeRemaining: () => number }
const whenIdle = (task: (deadline: Deadline) => void) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(task, { timeout: 2000 })
    else setTimeout(() => task({ timeRemaining: () => 10 }), 0)
}

// The comments in a thread read's answer: its text, at most MAX_THREAD_BYTES of it,
// or the object a page asked for as JSON. Null for anything else.
export function threadComments(body: unknown): ThreadComment[] | null {
    let data = body
    if (typeof body === 'string') {
        if (body.length > MAX_THREAD_BYTES) return null
        try {
            data = JSON.parse(body)
        } catch {
            return null
        }
    }
    const comments = (data as { comments?: unknown } | null)?.comments
    return Array.isArray(comments) ? (comments.filter(c => !!c && typeof c === 'object') as ThreadComment[]) : null
}

// A live comment of this thread as the background keeps it, or null when its data
// lacks what a copy needs. The background checks every field again.
export function pageComment(c: ThreadComment, post: number, seen: number): PageComment | null {
    const text = typeof c.raw_content === 'string' ? c.raw_content : ''
    if (!isId(c.id) || !text.trim() || text.length > MAX_KEPT_TEXT || typeof c.author !== 'string' || !c.author) {
        return null
    }
    return {
        id: c.id,
        uuid: typeof c.uuid === 'string' ? c.uuid : '',
        post,
        postUuid: idToUuid(post),
        parent: isId(c.comment_parent_id) ? c.comment_parent_id : 0,
        community: typeof c.community === 'string' ? c.community : '',
        author: c.author,
        created: Number(c.created),
        score: c.score as number,
        edited: c.is_edited === true,
        text,
        seen,
    }
}

const isShownCopy = (c: any): c is ShownCopy =>
    !!c &&
    isId(c.id) &&
    typeof c.author === 'string' &&
    typeof c.text === 'string' &&
    typeof c.readAt === 'number' &&
    typeof c.created === 'number' &&
    typeof c.score === 'number' &&
    typeof c.edited === 'boolean'

// One page view of one thread: the thread data it loaded, read in idle slices, and
// what that says to keep, to ask copies of, and to drop. Copies are asked for at once.
// What to keep and drop goes to the background every few seconds, and at once when
// the tab is hidden or moves on.
export class PageView {
    stopped = false
    // Comments sent from this page view, and how many: at most MAX_PER_PAGE
    private sent = new Set<number>()
    private kept = 0
    private raw: ThreadData[] = []
    private queue: Array<{ c: ThreadComment; seen: number }> = []
    private toSave: PageComment[] = []
    // Removed comments, and ones their authors deleted, by id: to ask about, and asked about
    private toAsk = new Map<number, Ask>()
    private asking = new Map<number, Ask>()
    private askAfter = 0
    private askedAt = 0
    private askTimer?: ReturnType<typeof setTimeout>
    // A removal by a source not on the list was seen, and whether that's been said
    private held = false
    private heldSaid = false
    private toDrop = new Set<number>()
    // The copies to show on this page, by comment
    readonly copies = new Map<number, Shown>()
    private reading = false
    private sendTimer?: ReturnType<typeof setTimeout>

    constructor(
        readonly post: number,
        private send: Send,
        private onCopies: () => void,
    ) {}

    receive(data: ThreadData) {
        if (this.stopped) return
        this.raw.push(data)
        this.readSoon()
    }

    // Still to read: for tests
    get unread() {
        return this.raw.length + this.queue.length
    }

    private readSoon() {
        if (this.reading || this.stopped || !this.unread) return
        this.reading = true
        whenIdle(() => {
            this.reading = false
            if (this.stopped) return
            if (this.queue.length) {
                for (const { c, seen } of this.queue.splice(0, SLICE)) this.look(c, seen)
            } else {
                const data = this.raw.shift()!
                for (const c of threadComments(data.body) || []) this.queue.push({ c, seen: data.at })
            }
            this.askSoon()
            this.sendSoon()
            this.readSoon()
        })
    }

    private look(c: ThreadComment, seen: number) {
        const id = c.id
        // Only this thread's comments: a comment's parent_id is its post
        if (!isId(id) || c.parent_id !== this.post) return
        switch (verdictOf(c)) {
            case 'keep': {
                // Live again, as a re-approval leaves it: its copy goes from the page
                if (this.copies.delete(id)) this.onCopies()
                if (this.kept >= MAX_PER_PAGE || this.sent.has(id)) return
                const comment = pageComment(c, this.post, seen)
                if (!comment) return
                this.sent.add(id)
                this.kept++
                this.toSave.push(comment)
                return
            }
            case 'show':
                // Asked even when Watch's "Restored text" shows it (watchShows), so its copy
                // notes the removal it showed for and shows once its author deletes it
                if (this.copies.has(id) || this.asking.has(id)) return
                this.toAsk.set(id, { edited: c.is_edited === true, source: String(c.removal_source) })
                return
            case 'held':
                this.held = true
                return
            case 'deleted': {
                // Its author deleted it. A copy that showed as removed is still that
                // removal's: one shown here stays, in the deleted comment's place.
                // Otherwise the background shows a copy only if one showed so before,
                // and drops any other.
                const shown = this.copies.get(id)
                if (shown) {
                    if (!shown.deleted) {
                        this.copies.set(id, { ...shown, deleted: true })
                        this.onCopies()
                    }
                    return
                }
                if (this.asking.get(id)?.source === DELETED_SOURCE) return
                this.toAsk.set(id, { edited: c.is_edited === true, source: DELETED_SOURCE })
                return
            }
            case 'drop':
                // An edit emptied it: its copy goes
                this.toAsk.delete(id)
                this.toDrop.add(id)
                if (this.copies.delete(id)) this.onCopies()
                return
        }
    }

    private sendSoon() {
        if (this.sendTimer || this.stopped) return
        if (!this.toSave.length && !this.toDrop.size) return
        this.sendTimer = setTimeout(() => {
            this.sendTimer = undefined
            this.flush()
        }, SEND_EVERY_MS)
    }

    // Sends what's read: the comments to keep, and the copies to drop
    flush() {
        if (this.stopped) return
        clearTimeout(this.sendTimer)
        this.sendTimer = undefined
        while (this.toSave.length) this.send({ action: ARCHIVE_SAVE, comments: this.toSave.splice(0, MAX_SAVE_BATCH) })
        while (this.toDrop.size) {
            const ids = [...this.toDrop].slice(0, MAX_ASKED)
            ids.forEach(id => this.toDrop.delete(id))
            this.send({ action: ARCHIVE_DROP, post: this.post, ids })
        }
    }

    private get sayHeld() {
        return this.held && !this.heldSaid
    }

    // Asks for the copies of the removed comments read: at once, unless an ask went
    // within ASK_PAUSE_MS, or the background said to ask again later
    private askSoon(): void {
        if (this.askTimer || this.stopped || !(this.toAsk.size || this.sayHeld)) return
        // a clock gone back makes no wait longer than ASK_AGAIN_MS
        const now = Date.now()
        this.askedAt = Math.min(this.askedAt, now)
        this.askAfter = Math.min(this.askAfter, now + ASK_AGAIN_MS)
        const wait = Math.max(this.askedAt + ASK_PAUSE_MS, this.askAfter) - now
        if (wait <= 0) return this.ask()
        this.askTimer = setTimeout(() => {
            this.askTimer = undefined
            this.ask()
        }, wait)
    }

    private ask(): void {
        if (this.stopped || !(this.toAsk.size || this.sayHeld)) return
        if (Date.now() < this.askAfter) return this.askSoon()
        const sayHeld = this.sayHeld
        // Removals first: the minute's asks go to them before deleted comments
        const deleted = (id: number) => Number(this.toAsk.get(id)!.source === DELETED_SOURCE)
        const ids = [...this.toAsk.keys()].sort((a, b) => deleted(a) - deleted(b)).slice(0, MAX_ASKED)
        const asks = ids.map(id => {
            const asked = this.toAsk.get(id)!
            this.asking.set(id, asked)
            this.toAsk.delete(id)
            return { id, edited: asked.edited, source: asked.source }
        })
        this.heldSaid ||= sayHeld
        this.askedAt = Date.now()
        this.send({ action: ARCHIVE_SHOW, post: this.post, asks, ...(sayHeld && { held: true }) }).then(answer =>
            this.answered(ids, answer),
        )
        // More than one ask holds: the rest after the pause
        this.askSoon()
    }

    private answered(ids: number[], answer: any) {
        if (this.stopped) return
        let shown = false
        for (const copy of Array.isArray(answer?.copies) ? answer.copies : []) {
            const asked = isShownCopy(copy) && ids.includes(copy.id) ? this.asking.get(copy.id) : undefined
            if (!asked) continue
            if (asked.source !== DELETED_SOURCE) this.copies.set(copy.id, { copy, source: asked.source })
            // It showed as removed before its author deleted it: it shows on, for that removal
            else if (SHOWN_SOURCES.includes(copy.removedBy as string)) {
                this.copies.set(copy.id, { copy, source: copy.removedBy!, deleted: true })
            } else continue
            shown = true
        }
        const later: number[] = Array.isArray(answer?.later) ? answer.later.map((a: { id?: unknown }) => a?.id) : []
        for (const id of ids) {
            const asked = this.asking.get(id)
            this.asking.delete(id)
            // Asked again in a minute, unless a later read of the thread has it waiting already
            if (asked && later.includes(id) && !this.toAsk.has(id)) this.toAsk.set(id, asked)
        }
        if (later.length) {
            this.askAfter = Date.now() + ASK_AGAIN_MS
            this.askSoon()
        }
        if (shown) this.onCopies()
    }

    // Copies dropped, in this tab or another
    dropped(ids: number[]) {
        let any = false
        for (const id of ids) any = this.copies.delete(id) || any
        if (any) this.onCopies()
    }

    // Moving to another thread sends what was read to keep and drop, but asks for no
    // copy it won't show; turning the archive off or clearing it drops that too
    stop(sendFirst = true) {
        if (this.stopped) return
        if (sendFirst) this.flush()
        this.stopped = true
        clearTimeout(this.sendTimer)
        clearTimeout(this.askTimer)
        this.askTimer = undefined
        this.raw = []
        this.queue = []
        this.toSave = []
        this.toAsk.clear()
        this.asking.clear()
        this.toDrop.clear()
        this.copies.clear()
    }
}

// --- This page ---

const message: Send = msg => (extensionAlive() ? api.runtime.sendMessage(msg).catch(() => undefined) : Promise.resolve())

// Whether the archive is on, as the background last said: asked at the first thread
// data, then kept up by its messages
let state: 'unknown' | 'asking' | 'on' | 'off' = 'unknown'
let pending: ThreadData[] = []
let view: PageView | undefined

const prerendering = () => (document as Document & { prerendering?: boolean }).prerendering === true

function stopView(sendFirst = true) {
    view?.stop(sendFirst)
    view = undefined
}

function askState() {
    // A page Chrome prerenders may never be shown: nothing on it is sent until it is
    if (prerendering()) {
        document.addEventListener('prerenderingchange', askState, { once: true })
        return
    }
    message({ action: ARCHIVE_STATE }).then(answer => {
        if (state !== 'asking') return
        setState(answer?.ok === true && answer.on === true ? 'on' : 'off')
    })
}

function setState(next: 'on' | 'off') {
    state = next
    const held = pending
    pending = []
    if (next === 'on') held.forEach(take)
}

export function receiveThreadData(data: ThreadData) {
    // Off: dropped at once, unread
    if (state === 'off') return
    if (state !== 'on' || prerendering()) {
        pending.push(data)
        pending.splice(0, Math.max(0, pending.length - MAX_PENDING))
        if (state === 'unknown') {
            state = 'asking'
            askState()
        }
        return
    }
    take(data)
}

// Only for the thread in the page's address
function take(data: ThreadData) {
    const post = postOfPath(window.location.pathname)
    if (!post) return
    if (!view || view.stopped || view.post !== post) {
        stopView()
        view = new PageView(post, message, copiesChanged)
    }
    view.receive(data)
}

// What else follows this page's copies: the note at the top of the thread
// (thread-note.ts), which lists them, those whose comments aren't on the page too
const copyListeners: Array<() => void> = []
export function onCopiesChange(listener: () => void): void {
    copyListeners.push(listener)
}
function copiesChanged() {
    placeCopies()
    for (const listener of copyListeners) {
        try {
            listener()
        } catch {
            /* one listener failing leaves the page's copies */
        }
    }
}

// A copy this page shows, or would where its comment isn't on the page
export interface CopyShown {
    id: number
    author: string
    text: string
    source: string
    deleted: boolean
}
// This page's copies: none for a view of another thread, or one stopped
export function shownCopies(): CopyShown[] {
    if (!view || view.stopped || postOfPath(window.location.pathname) !== view.post) return []
    return [...view.copies].map(([id, entry]) => ({
        id,
        author: entry.copy.author,
        text: entry.copy.text,
        source: entry.source,
        deleted: entry.deleted === true,
    }))
}

// A comment's own body column: the child of its block holding its own permalink
// (highlight.ts), not the whole block, which holds its replies too. A block without
// one, as a deleted comment's, falls back to its child marked "body".
function bodyOf(id: number): Element | null {
    const block = document.getElementById(`comment-${id}`)
    if (!block || !/(^|\s)comment(\s|$)/.test(block.className)) return null
    const permalink = ownPermalink(block)
    return (permalink && childContaining(block, permalink)) || block.querySelector<HTMLElement>(':scope > .body')
}
const withText = (body: Element, text: string) =>
    Array.from(body.querySelectorAll('*')).find(el => (el.textContent || '').trim() === text) || null

// The site's mark on a comment its author deleted: the site draws one only when it
// has replies, with this in its author line in place of the name, and no words, notice
// or links (the site's main bundle, read 12-03)
const DELETED_MARK = 'deleted'

// Where a copy goes in its comment's own body column: right after the site's notice,
// exactly its text for the copy's source. A comment its author deleted since has no
// notice: its copy goes right after its author line, the one with the site's mark.
function anchorOf(id: number, entry: Shown): Element | null {
    const body = bodyOf(id)
    if (!body) return null
    if (!entry.deleted) return withText(body, siteRemovalText(entry.source, 'comment'))
    const mark = withText(body, DELETED_MARK)
    return mark && childContaining(body, mark)
}

// Each copy right after its anchor (its comment's notice, or a deleted comment's
// author line), and no copy anywhere else: run after
// each pass of the page observer (highlight.ts), and when copies change. A pass with
// nothing to do changes nothing on the page.
// The hosts this script made. One the site drew again from the page's markup has the
// class, the id and this build's mark but none of the copy, so it's taken down and
// the copy put back. Another build's hosts (a store install beside a dev build) are
// that build's to place: left alone, and looked past.
const madeHosts = new WeakSet<Element>()
const isOtherBuilds = (el: Element | null, build: string) =>
    !!el && el.classList.contains(COPY_CLASS) && el.getAttribute(COPY_BY_ATTR) !== build
const afterAnchor = (anchor: Element, build: string) => {
    let next = anchor.nextElementSibling
    while (isOtherBuilds(next, build)) next = next!.nextElementSibling
    return next
}
// Watch's "Restored text" shows a comment with a removal record that has words, so no
// copy shows beside it, but not one its author deleted since: the site draws that one
// with no link for Watch to find (highlight.ts), so its copy shows instead
const watchShows = (id: number, entry: Shown) => !entry.deleted && restoresComment(id)
export function placeCopies() {
    if (view && postOfPath(window.location.pathname) !== view.post) stopView()
    const build = api.runtime.id
    const copies = view?.copies
    document.querySelectorAll<HTMLElement>(`.${COPY_CLASS}`).forEach(host => {
        if (host.getAttribute(COPY_BY_ATTR) !== build) return
        const id = Number(host.getAttribute(COPY_ATTR))
        const entry = copies?.get(id)
        const anchor = entry && !watchShows(id, entry) ? anchorOf(id, entry) : null
        if (!madeHosts.has(host) || !anchor || afterAnchor(anchor, build) !== host) host.remove()
        else followTheme(host)
    })
    for (const [id, entry] of copies || []) {
        if (watchShows(id, entry)) continue
        const anchor = anchorOf(id, entry)
        const next = anchor && afterAnchor(anchor, build)
        if (!anchor || (next && madeHosts.has(next) && next.getAttribute(COPY_ATTR) === String(id))) continue
        const host = copyHost(entry.copy, entry.source, entry.deleted)
        madeHosts.add(host)
        anchor.after(host)
        followTheme(host)
    }
}

let started = false
export function startArchivePage() {
    if (started) return
    started = true
    window.addEventListener('message', event => {
        if (event.source !== window || !extensionAlive()) return
        const data = event.data
        if (!data || data.source !== MSG_SOURCE || data.type !== 'thread-data') return
        if (data.kind !== 'post' && data.kind !== 'comment') return
        receiveThreadData({ kind: data.kind, body: data.body, at: Date.now() })
    })
    // No storage listener here: the background tells .win tabs
    api.runtime.onMessage.addListener((request: any) => {
        if (request?.action === ARCHIVE_DROPPED) {
            if (!Array.isArray(request.ids)) return
            view?.dropped(request.ids.filter(isId))
            copiesChanged()
            return
        }
        if (request?.action !== ARCHIVE_CHANGED) return
        if (!request.on || request.reset) {
            // Off, or cleared: what this page read goes unsaved, and its copies come
            // off the page. Cleared while on, saving starts again with the next data.
            stopView(false)
            copiesChanged()
        }
        pending = []
        state = request.on ? 'on' : 'off'
    })
    onPagePass(placeCopies)
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') view?.flush()
    })
    window.addEventListener('pagehide', () => view?.flush())
}

export const _resetArchivePage = () => {
    stopView(false)
    state = 'unknown'
    pending = []
    started = false
    copyListeners.length = 0
}
