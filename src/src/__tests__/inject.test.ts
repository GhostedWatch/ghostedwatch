// The page-world script that reads the site's create_comment / create_post traffic.
// It runs against stub window/fetch/XHR objects here, through its real wrappers.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MSG_SOURCE } from '../constants'

let posted: any[]
let fetchResponse: () => Response

class FakeXHR {
    responseText = ''
    listeners: Record<string, (() => void)[]> = {}
    static nextResponse = ''
    open(_method: string, _url: string) {}
    addEventListener(type: string, fn: () => void) {
        ;(this.listeners[type] ||= []).push(fn)
    }
    send(_body?: unknown) {
        this.responseText = FakeXHR.nextResponse
        for (const fn of this.listeners.load || []) fn()
    }
}

beforeEach(async () => {
    posted = []
    fetchResponse = () => new Response('{}')
    ;(globalThis as any).window = {
        location: { origin: 'https://patriots.win' },
        postMessage: (msg: unknown) => posted.push(msg),
        fetch: async () => fetchResponse(),
    }
    ;(globalThis as any).XMLHttpRequest = class extends FakeXHR {} // fresh prototype for each copy of the script
    vi.resetModules()
    await import('../inject')
})

const CREATE_COMMENT = 'https://patriots.win/api/v2/action/create_comment'
const CREATE_POST = 'https://patriots.win/api/v2/action/create_post'

const comment = (over: Record<string, unknown> = {}) => ({
    id: 501, uuid: 'c501', comment_parent_id: 0, parent_id: 1000, parent_uuid: 'p1000',
    community: 'TheDonald', created: 1700000000000, raw_content: 'what I typed', author: 'me', ...over,
})

describe('create_comment through fetch', () => {
    it('forwards the new comment and the logged-in user', async () => {
        fetchResponse = () => new Response(JSON.stringify({ comments: [comment()] }))
        const res = await window.fetch(CREATE_COMMENT, { method: 'POST', body: JSON.stringify({ content: 'what I typed', parentId: 1000 }) })
        expect(await res.json()).toEqual({ comments: [comment()] }) // the page still gets its response
        expect(posted).toEqual([
            {
                source: MSG_SOURCE, type: 'created-comment', id: 501, uuid: 'c501', post_id: 1000, post_uuid: 'p1000',
                community: 'TheDonald', created: 1700000000000, title: '', text: 'what I typed',
            },
            { source: MSG_SOURCE, type: 'logged-in-user', user: 'me' },
        ])
    })

    it('falls back to the typed text when the response blanks it', async () => {
        fetchResponse = () => new Response(JSON.stringify({ comments: [comment({ raw_content: '', content: '' })] }))
        await window.fetch(CREATE_COMMENT, { method: 'POST', body: JSON.stringify({ content: 'typed body' }) })
        expect(posted[0].text).toBe('typed body')
    })

    it('ignores other endpoints and survives a response that is not JSON', async () => {
        fetchResponse = () => new Response(JSON.stringify({ comments: [comment()] }))
        await window.fetch('https://patriots.win/api/v2/post/post.json?id=1')
        fetchResponse = () => new Response('<html>busy</html>')
        const res = await window.fetch(CREATE_COMMENT, { method: 'POST', body: '{}' })
        expect(await res.text()).toBe('<html>busy</html>')
        expect(posted).toEqual([])
    })

    it('does not wrap fetch twice when injected again', async () => {
        vi.resetModules()
        await import('../inject')
        fetchResponse = () => new Response(JSON.stringify({ comments: [comment()] }))
        await window.fetch(CREATE_COMMENT, { method: 'POST', body: '{}' })
        expect(posted.filter(m => m.type === 'created-comment')).toHaveLength(1)
    })
})

describe('create_post through XHR', () => {
    it('forwards the new post with its title and text', () => {
        FakeXHR.nextResponse = JSON.stringify({
            posts: [{ id: 77, uuid: 'p77', title: 'A title', community: 'TheDonald', created: 5, raw_content: 'post body', author: 'me' }],
        })
        const xhr = new (globalThis as any).XMLHttpRequest()
        xhr.open('POST', CREATE_POST)
        xhr.send(JSON.stringify({ title: 'A title', content: 'post body' }))
        expect(posted[0]).toEqual({
            source: MSG_SOURCE, type: 'created-post', id: 77, uuid: 'p77', post_id: 77, post_uuid: 'p77',
            community: 'TheDonald', created: 5, title: 'A title', text: 'post body',
        })
        expect(posted[1]).toEqual({ source: MSG_SOURCE, type: 'logged-in-user', user: 'me' })
    })

    it('does not mistake a comment in the response for the post', () => {
        FakeXHR.nextResponse = JSON.stringify({ comment: comment(), post: { id: 78, uuid: 'p78', title: 'T' } })
        const xhr = new (globalThis as any).XMLHttpRequest()
        xhr.open('POST', CREATE_POST)
        xhr.send('{}')
        expect(posted[0]).toMatchObject({ type: 'created-post', id: 78 })
    })
})

// The thread tap, for the personal archive (archive-page.ts)
describe('a thread the page reads', () => {
    const THREAD = 'https://patriots.win/api/v2/post/post.json?id=8963645&comments=true'
    const SORTED = '/api/v2/post/post.json?id=8963645&commentSort=top&comments=true'
    const MORE = '/api/v2/comment/thread?id=71261934&sort=top'
    const body = JSON.stringify({ posts: [{ id: 8963645 }], comments: [comment({ parent_id: 8963645 })] })

    it('is passed on as it is, and never as a comment the reader made', async () => {
        fetchResponse = () => new Response(body)
        const res = await window.fetch(THREAD)
        expect(await res.text()).toBe(body) // the page still gets its answer
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(posted).toEqual([{ source: MSG_SOURCE, type: 'thread-data', kind: 'post', body }])
        posted = []
        await window.fetch(new URL(`https://patriots.win${SORTED}`) as unknown as string)
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(posted.map(m => [m.type, m.kind])).toEqual([['thread-data', 'post']])
    })

    it('comes through XHR too, for a thread and a comment’s own page', () => {
        for (const [url, kind] of [
            [SORTED, 'post'],
            [MORE, 'comment'],
        ]) {
            posted = []
            FakeXHR.nextResponse = body
            const xhr = new (globalThis as any).XMLHttpRequest()
            xhr.open('GET', url)
            xhr.send()
            expect(posted).toEqual([{ source: MSG_SOURCE, type: 'thread-data', kind, body }])
        }
    })

    it('leaves out other reads, a post without its comments among them, and failed answers', async () => {
        fetchResponse = () => new Response(body)
        await window.fetch('https://patriots.win/api/v2/post/post.json?id=8963645')
        await window.fetch('https://patriots.win/api/v2/post/post.json?id=8963645&comments=truey')
        await window.fetch('https://patriots.win/api/v2/community/community.json?communities=TheDonald')
        fetchResponse = () => new Response(body, { status: 500 })
        await window.fetch(THREAD)
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(posted).toEqual([])
    })

    it('never holds up the page', async () => {
        const answer = new Response(body)
        // a copy whose text never comes
        answer.clone = () => ({ text: () => new Promise<string>(() => {}) }) as unknown as Response
        fetchResponse = () => answer
        expect(await window.fetch(THREAD)).toBe(answer)
    })

    it('is tapped once however often the script runs, apart from the create capture', async () => {
        vi.resetModules()
        await import('../inject')
        fetchResponse = () => new Response(body)
        await window.fetch(THREAD)
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(posted.filter(m => m.type === 'thread-data')).toHaveLength(1)
    })

    it('starts in a tab whose create capture came from an earlier version', async () => {
        posted = []
        ;(globalThis as any).window = {
            location: { origin: 'https://patriots.win' },
            postMessage: (msg: unknown) => posted.push(msg),
            fetch: async () => new Response(body),
            __ghostedwatch_inject: true,
        }
        vi.resetModules()
        await import('../inject')
        await window.fetch(THREAD)
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(posted.map(m => m.type)).toEqual(['thread-data'])
    })
})

// The manifest runs the script in the page's world. A browser that doesn't know that
// runs it with the content scripts, where the extension's APIs show: there it leaves
// fetch and XHR alone, and the copy content.ts puts in the page installs instead.
describe('where it runs', () => {
    const THREAD = 'https://patriots.win/api/v2/post/post.json?id=8963645&comments=true'
    const freshPage = () => {
        posted = []
        const fetch = async () => new Response('{}')
        ;(globalThis as any).window = { location: { origin: 'https://patriots.win' }, postMessage: (msg: unknown) => posted.push(msg), fetch }
        ;(globalThis as any).XMLHttpRequest = class extends FakeXHR {}
        return fetch
    }
    const runIn = async (apis: Record<string, unknown>) => {
        const fetch = freshPage()
        Object.assign(globalThis, apis)
        try {
            vi.resetModules()
            await import('../inject')
        } finally {
            for (const name of Object.keys(apis)) delete (globalThis as any)[name]
        }
        return fetch
    }
    const wrapped = (fetch: unknown) => ({
        fetch: window.fetch !== fetch,
        xhr: Object.prototype.hasOwnProperty.call((globalThis as any).XMLHttpRequest.prototype, 'open'),
        guards: [window.__ghostedwatch_inject, window.__ghostedwatch_thread_tap],
    })

    it('does nothing where the extension’s runtime shows, in either browser', async () => {
        for (const apis of [{ chrome: { runtime: { id: 'hleanmpamephknfghnahmglphepkhmkp' } } }, { browser: { runtime: { id: 'ghostedwatch@reveddit.com' } } }]) {
            const fetch = await runIn(apis)
            expect(wrapped(fetch)).toEqual({ fetch: false, xhr: false, guards: [undefined, undefined] })
            await window.fetch(THREAD)
            expect(posted).toEqual([])
        }
    })

    it('installs in the page, also where another extension exposes a runtime to the site', async () => {
        for (const apis of [{}, { chrome: { runtime: { sendMessage() {}, connect() {} } } }]) {
            const fetch = await runIn(apis)
            expect(wrapped(fetch)).toEqual({ fetch: true, xhr: true, guards: [true, true] })
        }
    })
})
