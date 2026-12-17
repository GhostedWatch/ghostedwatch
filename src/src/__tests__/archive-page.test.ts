// The personal archive's page side (archive-page.ts), without a page: what one page
// view's thread data says to keep, to ask copies of and to drop, in idle slices and
// within its caps, and the switch that drops the data unread while it's off.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// The little of a page this needs: an address, and no prerendering
const page = { pathname: '/p/x/' }
const sentByPage: any[] = []
let stateAnswer: unknown = { ok: true, on: true }
let pageAnswer: (msg: any) => unknown = () => ({ ok: true })
;(globalThis as any).window = { location: page }
;(globalThis as any).document = { prerendering: false, addEventListener() {}, querySelectorAll: () => [], getElementById: () => null }
;(globalThis as any).chrome = {
    runtime: {
        id: 'ghost',
        sendMessage: async (msg: any) => {
            sentByPage.push(msg)
            return msg.action === 'archive-state' ? stateAnswer : pageAnswer(msg)
        },
    },
}

import {
    PageView,
    SEND_EVERY_MS,
    ASK_PAUSE_MS,
    SLICE,
    threadComments,
    pageComment,
    receiveThreadData,
    shownCopies,
    onCopiesChange,
    _resetArchivePage,
} from '../archive-page'
import { setRemovedSet } from '../highlight'
import { idToUuid } from '../win-api'
import { ARCHIVE_SAVE, ARCHIVE_SHOW, ARCHIVE_DROP, MAX_THREAD_BYTES } from '../archive-messages'

const POST = 8963645
const OTHER = 8963646
const NOW = Date.UTC(2026, 11, 2, 20)

// A comment as the site's thread data gives it (measured 2026-12-02, logged out)
const live = (id: number, over: Record<string, unknown> = {}) => ({
    id,
    uuid: idToUuid(id),
    parent_id: POST,
    parent_uuid: idToUuid(POST),
    comment_parent_id: 0,
    in_reply_to_id: 0,
    community: 'TheDonald',
    author: 'someone',
    created: NOW - 3600_000,
    score: 4,
    is_edited: false,
    is_removed: false,
    is_deleted: false,
    removal_source: '',
    raw_content: 'Words',
    content: '<p>Words</p>',
    ...over,
})
const removed = (id: number, source = 'nuke', over: Record<string, unknown> = {}) =>
    live(id, { is_removed: true, removal_source: source, raw_content: '', content: '', score: 1, ...over })
const thread = (comments: unknown[]) => JSON.stringify({ posts: [{ id: POST }], comments, status: true })

let sent: any[]
let answer: (msg: any) => any
let copiesChanged: number
const newView = () =>
    new PageView(
        POST,
        async msg => {
            sent.push(msg)
            return answer(msg)
        },
        () => copiesChanged++,
    )
const of = (action: string) => sent.filter(m => m.action === action)

beforeEach(() => {
    vi.useFakeTimers()
    sent = []
    sentByPage.length = 0
    answer = () => ({ ok: true })
    copiesChanged = 0
    stateAnswer = { ok: true, on: true }
    pageAnswer = () => ({ ok: true })
    page.pathname = `/p/${idToUuid(POST)}/a-title/`
    setRemovedSet([])
    _resetArchivePage()
})
afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

describe('a page view’s thread data', () => {
    it('says what to keep, what to ask copies of, and what to drop', async () => {
        const view = newView()
        view.receive({
            kind: 'post',
            at: NOW,
            body: thread([
                live(1, { comment_parent_id: 7, in_reply_to_id: 7, score: -3, is_edited: true, raw_content: 'Line one\nLine two' }),
                removed(2, 'nuke'),
                removed(3, 'moderatorPending', { is_edited: true }),
                // its author deleted it, in both shapes the site gives
                live(4, { is_deleted: true, removal_source: 'deleted', author: '', raw_content: '' }),
                removed(5, 'deleted', { is_deleted: true, author: '' }),
                // an edit emptied it
                live(6, { raw_content: '' }),
                // a source not on the list
                removed(7, 'somethingNew'),
                // removed, yet its words are still in the data
                removed(8, 'moderator', { raw_content: 'still here' }),
                // another thread's
                live(9, { parent_id: OTHER }),
                removed(10, 'nuke', { parent_id: OTHER }),
            ]),
        })
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 100)
        expect(of(ARCHIVE_SAVE)).toEqual([
            {
                action: ARCHIVE_SAVE,
                comments: [
                    {
                        id: 1,
                        uuid: idToUuid(1),
                        post: POST,
                        postUuid: idToUuid(POST),
                        parent: 7,
                        community: 'TheDonald',
                        author: 'someone',
                        created: NOW - 3600_000,
                        score: -3,
                        edited: true,
                        text: 'Line one\nLine two',
                        seen: NOW,
                    },
                ],
            },
        ])
        expect(of(ARCHIVE_DROP)).toEqual([{ action: ARCHIVE_DROP, post: POST, ids: [6] }])
        // the deletions are asked about too: a copy that showed as removed shows on
        expect(of(ARCHIVE_SHOW)).toEqual([
            {
                action: ARCHIVE_SHOW,
                post: POST,
                asks: [
                    { id: 2, edited: false, source: 'nuke' },
                    { id: 3, edited: true, source: 'moderatorPending' },
                    { id: 4, edited: false, source: 'deleted' },
                    { id: 5, edited: false, source: 'deleted' },
                ],
                held: true,
            },
        ])
        expect(sent).toHaveLength(3)
    })

    it('asks for copies at once, not with the save batch, and more found right after once the pause is out', async () => {
        const view = newView()
        view.receive({ kind: 'post', at: NOW, body: thread([live(1), removed(2), removed(3)]) })
        await vi.advanceTimersByTimeAsync(10)
        // copies kept in this browser show as the page loads: no wait for the save batch
        expect(sent.map(m => m.action)).toEqual([ARCHIVE_SHOW])
        view.receive({ kind: 'comment', at: NOW, body: JSON.stringify({ comments: [removed(4)] }) })
        await vi.advanceTimersByTimeAsync(10)
        expect(of(ARCHIVE_SHOW)).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(ASK_PAUSE_MS)
        expect(of(ARCHIVE_SHOW).map(m => m.asks.map((a: { id: number }) => a.id))).toEqual([[2, 3], [4]])
        expect(of(ARCHIVE_SAVE)).toEqual([])
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS)
        expect(of(ARCHIVE_SAVE).flatMap(m => m.comments.map((c: { id: number }) => c.id))).toEqual([1])
    })

    it('asks after the pause when the clock goes back, not when it catches up', async () => {
        const view = newView()
        view.receive({ kind: 'post', at: NOW, body: thread([removed(2)]) })
        await vi.advanceTimersByTimeAsync(10)
        vi.setSystemTime(Date.now() - 3 * 3600_000)
        view.receive({ kind: 'comment', at: NOW, body: JSON.stringify({ comments: [removed(3)] }) })
        await vi.advanceTimersByTimeAsync(10 + ASK_PAUSE_MS)
        expect(of(ARCHIVE_SHOW).map(m => m.asks.map((a: { id: number }) => a.id))).toEqual([[2], [3]])
    })

    it('keeps the copies the background answers with, and asks again in a minute about the rest', async () => {
        const copy = (id: number) => ({ id, author: 'someone', text: 'Kept', readAt: NOW - 1000, created: NOW - 5000, score: 3, edited: false })
        answer = msg =>
            msg.action === ARCHIVE_SHOW && msg.asks.length === 2
                ? { ok: true, copies: [copy(2), copy(99), { id: 3 }], later: [{ id: 3, edited: false }] }
                : { ok: true, copies: [copy(3)], later: [] }
        const view = newView()
        view.receive({ kind: 'post', at: NOW, body: thread([removed(2), removed(3, 'moderator')]) })
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 100)
        expect([...view.copies.keys()]).toEqual([2])
        expect(view.copies.get(2)).toEqual({ copy: copy(2), source: 'nuke' })
        expect(copiesChanged).toBe(1)
        await vi.advanceTimersByTimeAsync(30_000)
        expect(of(ARCHIVE_SHOW)).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(32_000)
        expect(of(ARCHIVE_SHOW).map(m => m.asks)).toEqual([
            [
                { id: 2, edited: false, source: 'nuke' },
                { id: 3, edited: false, source: 'moderator' },
            ],
            [{ id: 3, edited: false, source: 'moderator' }],
        ])
        expect(view.copies.get(3)?.source).toBe('moderator')
    })

    it('keeps a copy shown here when its author deletes the comment, and takes one down when it’s live again', async () => {
        answer = msg =>
            msg.action === ARCHIVE_SHOW
                ? {
                      ok: true,
                      copies: msg.asks.map((a: { id: number }) => ({ id: a.id, author: 'a', text: 't', readAt: 1, created: 1, score: 1, edited: false })),
                      later: [],
                  }
                : { ok: true }
        const view = newView()
        view.receive({ kind: 'post', at: NOW, body: thread([removed(2), removed(3), live(4, { raw_content: 'x' })]) })
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 100)
        expect([...view.copies.keys()]).toEqual([2, 3])
        const asked = of(ARCHIVE_SHOW).length
        const changed = copiesChanged
        view.receive({
            kind: 'comment',
            at: NOW,
            body: JSON.stringify({ comments: [removed(2, 'deleted', { is_deleted: true }), live(3), live(4, { raw_content: '' })] }),
        })
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 100)
        // 2 is still the ban's removal, now in its deleted comment's place
        expect([...view.copies.entries()]).toEqual([[2, { copy: expect.objectContaining({ id: 2 }), source: 'nuke', deleted: true }]])
        expect(copiesChanged).toBe(changed + 2)
        expect(of(ARCHIVE_SHOW)).toHaveLength(asked)
        // an edit emptied 4: its copy goes
        expect(of(ARCHIVE_DROP)).toEqual([{ action: ARCHIVE_DROP, post: POST, ids: [4] }])
    })

    it('asks about deletions after the removals, and shows a copy that showed as removed for that removal', async () => {
        const copy = (id: number, removedBy?: string) => ({ id, author: 'a', text: 't', readAt: 1, created: 1, score: 1, edited: false, ...(removedBy && { removedBy }) })
        answer = msg =>
            msg.action === ARCHIVE_SHOW ? { ok: true, copies: [copy(1, 'communityFilter'), copy(3), copy(5, 'deleted'), copy(2)], later: [] } : { ok: true }
        const gone = (id: number) => live(id, { is_deleted: true, removal_source: 'deleted', author: '', raw_content: '' })
        const view = newView()
        view.receive({ kind: 'post', at: NOW, body: thread([gone(1), removed(2), gone(3), removed(4, 'moderator'), gone(5)]) })
        await vi.advanceTimersByTimeAsync(10)
        expect(of(ARCHIVE_SHOW).map(m => m.asks.map((a: { id: number; source: string }) => [a.id, a.source]))).toEqual([
            [
                [2, 'nuke'],
                [4, 'moderator'],
                [1, 'deleted'],
                [3, 'deleted'],
                [5, 'deleted'],
            ],
        ])
        // only a removal on the list is shown for: never "deleted", nor none
        expect([...view.copies.entries()]).toEqual([
            [1, { copy: copy(1, 'communityFilter'), source: 'communityFilter', deleted: true }],
            [2, { copy: copy(2), source: 'nuke' }],
        ])
        expect(of(ARCHIVE_DROP)).toEqual([])
    })

    it('asks about a comment Watch restores too, so its copy notes the removal it showed for', async () => {
        setRemovedSet([
            { id: 2, uuid: idToUuid(2), type: 'comment', community: 'TheDonald', removal_source: 'nuke', text: 'Watched words' },
            { id: 3, uuid: idToUuid(3), type: 'comment', community: 'TheDonald', removal_source: 'nuke', text: '' },
        ])
        const view = newView()
        view.receive({ kind: 'post', at: NOW, body: thread([removed(2), removed(3)]) })
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 100)
        expect(of(ARCHIVE_SHOW).map(m => m.asks)).toEqual([
            [
                { id: 2, edited: false, source: 'nuke' },
                { id: 3, edited: false, source: 'nuke' },
            ],
        ])
    })

    it('keeps at most 3,000 comments of a page view, in batches of 100, each sent once', async () => {
        const many = Array.from({ length: 3100 }, (_, i) => live(i + 1))
        const view = newView()
        view.receive({ kind: 'post', at: NOW, body: { comments: many } })
        await vi.advanceTimersByTimeAsync(60_000)
        const saves = of(ARCHIVE_SAVE)
        expect(saves.every(m => m.comments.length <= 100)).toBe(true)
        expect(saves.flatMap(m => m.comments)).toHaveLength(3000)
        view.receive({ kind: 'post', at: NOW + 1000, body: { comments: many.slice(0, 10) } })
        await vi.advanceTimersByTimeAsync(60_000)
        expect(of(ARCHIVE_SAVE).flatMap(m => m.comments)).toHaveLength(3000)
    })

    it('reads in idle slices: the data on its own turn, then 200 comments a turn', async () => {
        const view = newView()
        view.receive({ kind: 'post', at: NOW, body: thread(Array.from({ length: 1000 }, (_, i) => live(i + 1))) })
        expect(view.unread).toBe(1)
        await vi.advanceTimersToNextTimerAsync()
        expect(view.unread).toBe(1000)
        await vi.advanceTimersToNextTimerAsync()
        expect(view.unread).toBe(1000 - SLICE)
        await vi.advanceTimersToNextTimerAsync()
        expect(view.unread).toBe(1000 - 2 * SLICE)
        expect(sent).toEqual([])
    })

    it('sends what it read when the tab moves on, and nothing once turned off or cleared', async () => {
        const moving = newView()
        moving.receive({ kind: 'post', at: NOW, body: thread([live(1), removed(2)]) })
        await vi.advanceTimersByTimeAsync(10)
        moving.receive({ kind: 'comment', at: NOW, body: JSON.stringify({ comments: [removed(3)] }) })
        await vi.advanceTimersByTimeAsync(10)
        moving.stop()
        await vi.advanceTimersByTimeAsync(ASK_PAUSE_MS * 2)
        // A tab that's leaving doesn't ask for copies it won't show: 3, found within the
        // pause after the ask for 2, isn't asked about
        expect(sent.map(m => m.action)).toEqual([ARCHIVE_SHOW, ARCHIVE_SAVE])
        expect(of(ARCHIVE_SHOW).map(m => m.asks.map((a: { id: number }) => a.id))).toEqual([[2]])
        sent = []
        const off = newView()
        off.receive({ kind: 'post', at: NOW, body: thread([live(1)]) })
        await vi.advanceTimersByTimeAsync(10)
        off.stop(false)
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS * 2)
        expect(sent).toEqual([])
    })
})

describe('the thread data a page passes on', () => {
    it('is read only when it’s JSON of at most 5 MB, or the object the page asked for', () => {
        expect(threadComments(thread([live(1)]))).toHaveLength(1)
        expect(threadComments({ comments: [live(1), null, 'x'] })).toHaveLength(1)
        expect(threadComments('<html>busy</html>')).toBeNull()
        expect(threadComments('{"comments": 5}')).toBeNull()
        expect(threadComments(7)).toBeNull()
        const big = JSON.stringify({ comments: [live(1, { raw_content: 'a'.repeat(MAX_THREAD_BYTES) })] })
        expect(threadComments(big)).toBeNull()
    })

    it('keeps no comment its data can’t make a copy of', () => {
        expect(pageComment(live(1, { raw_content: 'a'.repeat(40001) }) as any, POST, NOW)).toBeNull()
        expect(pageComment(live(1, { author: '' }) as any, POST, NOW)).toBeNull()
        expect(pageComment(live(1, { id: '1' }) as any, POST, NOW)).toBeNull()
        expect(pageComment(live(1) as any, POST, NOW)).toMatchObject({ id: 1, parent: 0, text: 'Words' })
    })

    it('is dropped unread while the archive is off', async () => {
        stateAnswer = { ok: false, error: 'off' }
        receiveThreadData({ kind: 'post', at: NOW, body: thread([live(1)]) })
        await vi.advanceTimersByTimeAsync(10)
        const parse = vi.spyOn(JSON, 'parse')
        receiveThreadData({ kind: 'post', at: NOW, body: thread([live(2)]) })
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS * 2)
        expect(parse).not.toHaveBeenCalled()
        expect(sentByPage.map(m => m.action)).toEqual(['archive-state'])
    })

    it('waits for the background’s answer, then reads what came meanwhile, for the address’s thread only', async () => {
        receiveThreadData({ kind: 'post', at: NOW, body: thread([live(1)]) })
        receiveThreadData({ kind: 'comment', at: NOW, body: JSON.stringify({ comments: [live(2), live(3, { parent_id: OTHER })] }) })
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 100)
        expect(sentByPage.filter(m => m.action === 'archive-state')).toHaveLength(1)
        expect(sentByPage.filter(m => m.action === ARCHIVE_SAVE).flatMap(m => m.comments.map((c: { id: number }) => c.id))).toEqual([1, 2])
        // A page that shows no thread keeps nothing
        sentByPage.length = 0
        page.pathname = '/u/someone/'
        receiveThreadData({ kind: 'post', at: NOW, body: thread([live(4)]) })
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 100)
        expect(sentByPage).toEqual([])
    })
})

describe('the copies a page shows, for the note at the top of the thread', () => {
    it('lists them, those its comments aren’t drawn for too, tells who follows them, and has none for another thread', async () => {
        const kept = { id: 2, author: 'someone', text: 'Kept words', readAt: NOW - 1000, created: NOW - 5000, score: 3, edited: false }
        pageAnswer = msg => (msg.action === ARCHIVE_SHOW ? { ok: true, copies: [kept], later: [] } : { ok: true })
        let told = 0
        onCopiesChange(() => told++)
        receiveThreadData({ kind: 'post', at: NOW, body: thread([live(1), removed(2, 'nuke')]) })
        await vi.advanceTimersByTimeAsync(SEND_EVERY_MS + 100)
        expect(shownCopies()).toEqual([{ id: 2, author: 'someone', text: 'Kept words', source: 'nuke', deleted: false }])
        expect(told).toBe(1)
        page.pathname = `/p/${idToUuid(OTHER)}/another/`
        expect(shownCopies()).toEqual([])
    })
})
