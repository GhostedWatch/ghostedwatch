import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// In-memory chrome.storage that hands out copies, as the real one does, so a missing
// write can't pass by mutating the stored object itself.
const store: { local: Record<string, unknown>; sync: Record<string, unknown> } = { local: {}, sync: {} }
const area = (bag: Record<string, unknown>) => ({
    get: (keys: string[]) => {
        const out: Record<string, unknown> = {}
        for (const k of keys) if (k in bag) out[k] = structuredClone(bag[k])
        return Promise.resolve(out)
    },
    set: (obj: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(obj)) bag[k] = structuredClone(v)
        return Promise.resolve()
    },
})
;(globalThis as any).chrome = {
    storage: { local: area(store.local), sync: area(store.sync) },
    action: { setBadgeBackgroundColor() {}, setBadgeText() {} },
}

// fetch stand-in for apiGet: `respond` answers each request by URL
let respond: (url: string) => Promise<unknown> = async () => ({})
const requested: string[] = []
;(globalThis as any).fetch = async (url: string) => {
    requested.push(url)
    const body = await respond(url)
    return { ok: true, status: 200, json: async () => body }
}

import { runOtherCycle, runSourceCycle, watchOtherFromPage } from '../other'
import { beginCheck, endCheck, getLogLines } from '../diaglog'
import {
    getRemoved,
    addRemovedRecord,
    addOtherItem,
    removeOtherItem,
    addSource,
    removeSource,
    getOtherItems,
    getOtherIds,
    getSources,
    capOtherItems,
    MAX_OTHER,
    MAX_OWN,
    MAX_REMOVED,
    MAX_AUTO_PER_POST,
    MAX_AUTO_TOTAL,
    REMOVAL_CONFIRM_THRESHOLD,
    REAPPROVAL_CONFIRM_THRESHOLD,
    SOURCE_PAGE_READS_PER_CYCLE,
    SOURCE_RECHECK_MS,
    type OtherItem,
    type RemovedRecord,
} from '../storage'

const ORIGIN = 'https://patriots.win'

const item = (over: Partial<OtherItem> = {}): OtherItem => ({
    id: 5,
    uuid: 'u5',
    type: 'comment',
    post_id: 1,
    post_uuid: 'p1',
    author: 'someone',
    community: 'TheDonald',
    created: 1,
    title: '',
    text: 'hi',
    watched_at: 1,
    is_removed: false,
    removal_source: '',
    removal_count: 0,
    visible_count: 0,
    recorded: false,
    ...over,
})

// a post.json answer for post `postId` with the given comments
const thread = (postId: number, comments: Array<{ id: number; is_removed?: boolean; is_deleted?: boolean; removal_source?: string; author?: string; raw_content?: string }>) => ({
    posts: [{ id: postId, title: 't', community: 'TheDonald', author: 'op', is_removed: false }],
    comments: comments.map(c => ({ uuid: `c${c.id}`, author: 'someone', created: 1, raw_content: 'words', ...c })),
})

// Hold every request until release(), to act while a cycle is in its network part.
function holdRequests(answer: (url: string) => unknown) {
    let release!: () => void
    const gate = new Promise<void>(r => (release = r))
    respond = async url => {
        await gate
        return answer(url)
    }
    return release
}
async function untilRequested(): Promise<void> {
    while (requested.length === 0) await new Promise(r => setTimeout(r, 0))
}

beforeEach(() => {
    for (const k of Object.keys(store.local)) delete store.local[k]
    for (const k of Object.keys(store.sync)) delete store.sync[k]
    requested.length = 0
    respond = async () => ({})
})

describe('watching while a check is running', () => {
    it("keeps a watch added during the cycle's fetches", async () => {
        store.local.other_items = { 5: item() }
        const release = holdRequests(() => thread(1, [{ id: 5 }]))
        const cycle = runOtherCycle(ORIGIN)
        await untilRequested()
        await addOtherItem({ id: 9, uuid: 'u9', type: 'comment', post_id: 2, post_uuid: 'p2', author: 'a', community: 'c', created: 1, title: '', text: 't' })
        release()
        await cycle
        const items = await getOtherItems()
        expect(Object.keys(items).sort()).toEqual(['5', '9'])
    })

    it("keeps an unwatch made during the cycle's fetches", async () => {
        store.local.other_items = { 5: item(), 6: item({ id: 6, uuid: 'u6' }) }
        const release = holdRequests(() => thread(1, [{ id: 5 }, { id: 6 }]))
        const cycle = runOtherCycle(ORIGIN)
        await untilRequested()
        await removeOtherItem(6)
        release()
        await cycle
        expect(Object.keys(await getOtherItems())).toEqual(['5'])
    })

    it('keeps a source added, and one removed, during the cycle', async () => {
        await addSource('user', 'alice')
        await addSource('user', 'carol')
        const release = holdRequests(() => ({ content: [] }))
        const cycle = runSourceCycle(ORIGIN)
        await untilRequested()
        await addSource('user', 'bob')
        await removeSource('user:carol')
        release()
        await cycle
        expect(Object.keys(await getSources()).sort()).toEqual(['user:alice', 'user:bob'])
    })
})

describe('whole-post watches and the watch cap', () => {
    it("caps the user's own watches; a post's auto-added comments don't count and go with it", () => {
        const map: Record<string, OtherItem> = {}
        // the whole-post watch, made first (oldest), and 250 of its comments
        map['1000'] = item({ id: 1000, type: 'post', post_id: 1000, watched_at: 1, watch_comments: true })
        for (let i = 0; i < 250; i++) map[String(5000 + i)] = item({ id: 5000 + i, post_id: 1000, watched_at: 100, auto: true })
        // MAX_OTHER more watches, all newer than the post
        for (let i = 0; i < MAX_OTHER; i++) map[String(10 + i)] = item({ id: 10 + i, post_id: 2, watched_at: 10 + i })
        const out = capOtherItems(map)
        expect(Object.values(out).filter(w => !w.auto)).toHaveLength(MAX_OTHER)
        // the oldest watch (the post) is the one dropped, and its comments leave with it
        expect(out['1000']).toBeUndefined()
        expect(Object.values(out).some(w => w.auto)).toBe(false)

        // under the cap, nothing of the post goes
        delete map['10']
        const kept = capOtherItems(map)
        expect(kept['1000']).toBeDefined()
        expect(Object.values(kept).filter(w => w.auto)).toHaveLength(250)
    })

    it('a new explicit watch never evicts the whole-post watch for its auto comments', async () => {
        store.local.other_items = { 1000: item({ id: 1000, uuid: 'P', type: 'post', post_id: 1000, post_uuid: 'P', watched_at: 1, watch_comments: true }) }
        respond = async () => thread(1000, Array.from({ length: 250 }, (_, i) => ({ id: 5000 + i })))
        await runOtherCycle(ORIGIN)
        respond = async () => ({})
        await addOtherItem({ id: 9, uuid: 'u9', type: 'comment', post_id: 2, post_uuid: 'p2', author: 'a', community: 'c', created: 1, title: '', text: 't' })
        const items = await getOtherItems()
        expect(items['1000']).toBeDefined()
        expect(items['9']).toBeDefined()
    })

    it('follows at most MAX_AUTO_PER_POST comments of one thread', async () => {
        store.local.other_items = { 1000: item({ id: 1000, uuid: 'P', type: 'post', post_id: 1000, post_uuid: 'P', watch_comments: true }) }
        respond = async () => thread(1000, Array.from({ length: MAX_AUTO_PER_POST + 25 }, (_, i) => ({ id: 5000 + i })))
        await runOtherCycle(ORIGIN)
        expect(Object.values(await getOtherItems()).filter(w => w.auto)).toHaveLength(MAX_AUTO_PER_POST)
    })

    it('follows at most MAX_AUTO_TOTAL comments across all whole-post watches (storage.local quota)', async () => {
        // a whole-post watch that already follows the whole budget, and a new one
        const map: Record<string, OtherItem> = {
            2: item({ id: 2, uuid: 'P2', type: 'post', post_id: 2, post_uuid: 'P2', watched_at: 1, watch_comments: true }),
            1: item({ id: 1, uuid: 'P1', type: 'post', post_id: 1, post_uuid: 'P1', watched_at: 2, watch_comments: true }),
        }
        for (let i = 0; i < MAX_AUTO_TOTAL; i++) map[String(100000 + i)] = item({ id: 100000 + i, post_id: 2, auto: true })
        store.local.other_items = map
        respond = async url =>
            /id=1&/.test(url)
                ? thread(1, Array.from({ length: 10 }, (_, i) => ({ id: 50 + i })))
                : { ...thread(2, []), has_more_entries: true }
        await runOtherCycle(ORIGIN)
        const items = Object.values(await getOtherItems())
        expect(items.filter(w => w.auto && w.post_id === 1)).toHaveLength(0)
        expect(items.filter(w => w.auto)).toHaveLength(MAX_AUTO_TOTAL)
    })

    it("unwatching one of a whole-post watch's comments sticks: muted, not re-added or alerted", async () => {
        store.local.other_items = { 1000: item({ id: 1000, uuid: 'P', type: 'post', post_id: 1000, post_uuid: 'P', watch_comments: true }) }
        respond = async () => thread(1000, [{ id: 7 }])
        await runOtherCycle(ORIGIN) // auto-adds comment 7
        expect(await getOtherIds()).toContain(7)

        await removeOtherItem(7)
        expect(await getOtherIds()).not.toContain(7)

        respond = async () => thread(1000, [{ id: 7, is_removed: true, removal_source: 'moderator' }])
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD + 1; i++) {
            expect((await runOtherCycle(ORIGIN)).removed).toHaveLength(0)
        }
        const w = (await getOtherItems())['7']
        expect(w.muted).toBe(true)
        expect(w.recorded).toBe(false)

        // watching it again makes it the user's own watch
        await addOtherItem({ id: 7, uuid: 'c7', type: 'comment', post_id: 1000, post_uuid: 'P', author: 'a', community: 'c', created: 1, title: '', text: '' })
        const again = (await getOtherItems())['7']
        expect(again.muted).toBe(false)
        expect(again.auto).toBe(false)
        expect(await getOtherIds()).toContain(7)
    })
})

describe('watching an item that is already removed', () => {
    const watch = (removedOnPage: boolean) =>
        watchOtherFromPage(ORIGIN, { id: 7, uuid: 'c7', type: 'comment', post_id: 1, post_uuid: 'p1', removed: removedOnPage })

    it('reports no removal, then alerts on the re-approval it was watched for', async () => {
        respond = async () => thread(1, [{ id: 7, is_removed: true, removal_source: 'moderator' }])
        await watch(true)
        expect((await getOtherItems())['7'].recorded).toBe(true)
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD + 1; i++) {
            expect((await runOtherCycle(ORIGIN)).removed).toHaveLength(0)
        }
        respond = async () => thread(1, [{ id: 7 }])
        const reapprovals: number[] = []
        for (let i = 0; i < REAPPROVAL_CONFIRM_THRESHOLD; i++) {
            reapprovals.push(...(await runOtherCycle(ORIGIN)).reapproved.map(w => w.id))
        }
        expect(reapprovals).toEqual([7])
    })

    it('still reports a removal the page had not shown yet when the user clicked', async () => {
        respond = async () => thread(1, [{ id: 7, is_removed: true, removal_source: 'moderator' }])
        await watch(false)
        const removals: number[] = []
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD; i++) removals.push(...(await runOtherCycle(ORIGIN)).removed.map(w => w.id))
        expect(removals).toEqual([7])
    })
})

describe("a watched comment its author deletes", () => {
    // the shape measured on 2026-12-02: both flags, the author's name blank
    const deletedShape = { is_removed: true, is_deleted: true, removal_source: 'deleted', author: '', raw_content: '' }

    it('is never recorded or alerted as removed, and its words go', async () => {
        store.local.other_items = { 5: item({ text: 'words the author later deleted' }) }
        respond = async () => thread(1, [{ id: 5, ...deletedShape }])
        let alerted = 0
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD + 1; i++) alerted += (await runOtherCycle(ORIGIN)).removed.length
        expect(alerted).toBe(0)
        expect(await getRemoved()).toEqual({})
        const w = (await getOtherItems())['5']
        expect(w.text).toBe('')
        expect(w.deleted).toBe(true)
    })

    it('a removal recorded before the deletion stays a removal, its record and words kept', async () => {
        store.local.other_items = { 5: item({ text: 'words a moderator removed' }) }
        respond = async () => thread(1, [{ id: 5, is_removed: true, removal_source: 'moderator', raw_content: '' }])
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD; i++) await runOtherCycle(ORIGIN)
        const before = (await getRemoved())['5']
        expect(before.text).toBe('words a moderator removed')

        // a moderator removed it, then its author deleted it: still a moderator's removal
        respond = async () => thread(1, [{ id: 5, ...deletedShape }])
        for (let i = 0; i < 3; i++) {
            beginCheck()
            expect(await runOtherCycle(ORIGIN)).toEqual({ removed: [], reapproved: [] })
            await endCheck()
        }
        expect((await getRemoved())['5']).toEqual(before)
        expect((await getOtherItems())['5']).toMatchObject({ text: 'words a moderator removed', recorded: true, deleted: true })
        expect((await getLogLines()).filter(line => line.includes('deleted by their authors'))).toEqual([])
    })

    it('a removal re-approved before the deletion loses its words, noted in the log once', async () => {
        store.local.other_items = { 5: item({ text: 'words a moderator removed, then approved' }) }
        respond = async () => thread(1, [{ id: 5, is_removed: true, removal_source: 'moderator', raw_content: '' }])
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD; i++) await runOtherCycle(ORIGIN)
        respond = async () => thread(1, [{ id: 5 }])
        for (let i = 0; i < REAPPROVAL_CONFIRM_THRESHOLD; i++) await runOtherCycle(ORIGIN)
        expect((await getRemoved())['5'].reapproved_utc).toBeTruthy()

        respond = async () => thread(1, [{ id: 5, ...deletedShape }])
        for (let i = 0; i < 3; i++) {
            beginCheck()
            await runOtherCycle(ORIGIN)
            await endCheck()
        }
        const noted = (await getLogLines()).filter(line => line.includes('deleted by their authors'))
        expect(noted).toHaveLength(1)
        const rec = (await getRemoved())['5']
        expect([rec.text, rec.status]).toEqual(['', 'deleted'])
        expect((await getOtherItems())['5'].text).toBe('')
    })

    it("a whole-post watch doesn't follow a comment its author deleted", async () => {
        store.local.other_items = { 1: item({ id: 1, uuid: 'p1', type: 'post', post_id: 1, watch_comments: true }) }
        respond = async () => thread(1, [{ id: 7 }, { id: 8, ...deletedShape }])
        await runOtherCycle(ORIGIN)
        const ids = Object.keys(await getOtherItems()).sort()
        expect(ids).toEqual(['1', '7'])
    })

    it('a muted comment gives up the words too', async () => {
        store.local.other_items = {
            1: item({ id: 1, uuid: 'p1', type: 'post', post_id: 1, watch_comments: true }),
            5: item({ text: 'words', auto: true, muted: true }),
        }
        respond = async () => thread(1, [{ id: 5, ...deletedShape }])
        await runOtherCycle(ORIGIN)
        expect((await getOtherItems())['5'].text).toBe('')
    })

    it("a watched user's item that comes back deleted is no removal", async () => {
        await addSource('user', 'alice')
        const raw = (over: Record<string, unknown>) => ({ id: 40, uuid: 'u40', parent_id: 1, parent_uuid: 'p1', comment_parent_id: 0, community: 'TheDonald', created: 5, author: 'alice', raw_content: 'hello', ...over })
        respond = async () => ({ content: [raw({}), raw({ id: 41, uuid: 'u41', created: 4 })] })
        await runSourceCycle(ORIGIN)
        respond = async () => ({ content: [raw({ ...deletedShape }), raw({ id: 41, uuid: 'u41', created: 4 })] })
        let alerted = 0
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD + 1; i++) alerted += (await runSourceCycle(ORIGIN)).removed.length
        expect(alerted).toBe(0)
        const src = (await getSources())['user:alice']
        expect(src.items['40'].text).toBe('')
        expect(src.items['40'].deleted).toBe(true)
    })

    it("a watched user's removal that comes back deleted keeps its record and words", async () => {
        await addSource('user', 'alice')
        const raw = (over: Record<string, unknown>) => ({ id: 40, uuid: 'u40', parent_id: 1, parent_uuid: 'p1', comment_parent_id: 0, community: 'TheDonald', created: 5, author: 'alice', raw_content: 'hello', ...over })
        const older = raw({ id: 41, uuid: 'u41', created: 4 })
        respond = async () => ({ content: [raw({}), older] })
        await runSourceCycle(ORIGIN)
        respond = async () => ({ content: [raw({ raw_content: '', is_removed: true, removal_source: 'moderator' }), older] })
        const removed: number[] = []
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD; i++) removed.push(...(await runSourceCycle(ORIGIN)).removed.map(w => w.id))
        expect(removed).toEqual([40])
        const before = (await getRemoved())['40']
        expect(before.text).toBe('hello')

        respond = async () => ({ content: [raw({ ...deletedShape }), older] })
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD + 1; i++) expect(await runSourceCycle(ORIGIN)).toEqual({ removed: [], reapproved: [] })
        expect((await getRemoved())['40']).toEqual(before)
        expect((await getSources())['user:alice'].items['40']).toMatchObject({ text: 'hello', recorded: true, deleted: true })
    })
})

describe("a watched user's or feed's item that leaves the listing", () => {
    // A community's feed leaves out removed posts and posts their authors deleted alike,
    // so only the item's own page tells which. Shapes measured on 2026-12-03, logged out.
    const feedPost = (id: number, over: Record<string, unknown> = {}) => ({
        id,
        uuid: `u${id}`,
        community: 'TheDonald',
        created: id,
        author: 'op',
        title: `title ${id}`,
        raw_content: `words ${id}`,
        is_removed: false,
        ...over,
    })
    const feed = (...ids: number[]) => ({ posts: ids.map(id => feedPost(id)) })
    const profileComment = (id: number, over: Record<string, unknown> = {}) => ({
        id,
        uuid: `u${id}`,
        parent_id: 1,
        parent_uuid: 'p1',
        comment_parent_id: 0,
        community: 'TheDonald',
        created: id,
        author: 'alice',
        raw_content: `words ${id}`,
        is_removed: false,
        ...over,
    })
    const profile = (...ids: number[]) => ({ content: ids.map(id => profileComment(id)) })
    const blank = { author: '', title: '', raw_content: '', content: '' }
    const deletedFlags = { is_removed: false, is_deleted: true, removal_source: 'deleted' }
    const postPage = (id: number, over: Record<string, unknown>) => ({
        status: true,
        error: '',
        posts: [{ id, community: 'TheDonald', author: 'op', title: `title ${id}`, raw_content: `words ${id}`, is_removed: false, is_deleted: false, removal_source: '', ...over }],
    })
    const commentPage = (id: number, over: Record<string, unknown>) => ({
        status: true,
        error: '',
        comments: [{ id, author: 'alice', raw_content: `words ${id}`, is_removed: false, is_deleted: false, removal_source: '', ...over }],
    })
    const deletedPostPage = (id: number) => postPage(id, { ...blank, ...deletedFlags })
    const removedPostPage = (id: number) => postPage(id, { title: '', raw_content: '', is_removed: true, removal_source: 'communityFilterPending' })
    const deletedCommentPage = (id: number) => commentPage(id, { ...blank, ...deletedFlags })

    // Answer a source's listing, and the own pages of items missing from it, by id (an
    // Error makes that page fail).
    function site(listing: unknown, pages: Record<number, unknown> = {}) {
        respond = async url => {
            const m = /(?:comment\/thread|post\/post\.json)\?id=(\d+)$/.exec(url)
            if (!m) return listing
            const page = pages[Number(m[1])]
            if (page instanceof Error) throw page
            if (page === undefined) throw new Error(`no page for ${m[1]} in this test`)
            return page
        }
    }
    const pageReads = (id: number) => requested.filter(u => new RegExp(`(comment/thread|post/post\\.json)\\?id=${id}$`).test(u)).length
    async function cycles(n: number): Promise<{ removed: number[]; reapproved: number[] }> {
        const out = { removed: [] as number[], reapproved: [] as number[] }
        for (let i = 0; i < n; i++) {
            const r = await runSourceCycle(ORIGIN)
            out.removed.push(...r.removed.map(w => w.id))
            out.reapproved.push(...r.reapproved.map(w => w.id))
        }
        return out
    }
    const feedItem = async (id: number) => (await getSources())['feed:thedonald'].items[String(id)]

    afterEach(() => vi.useRealTimers())

    it('a post its author deleted: no alert or record, its words go, and its page is read once', async () => {
        await addSource('feed', 'TheDonald')
        site(feed(10, 11, 12))
        await runSourceCycle(ORIGIN)
        site(feed(10, 12), { 11: deletedPostPage(11) })
        expect((await cycles(REMOVAL_CONFIRM_THRESHOLD + 2)).removed).toEqual([])
        expect(await getRemoved()).toEqual({})
        const w = await feedItem(11)
        expect(w.deleted).toBe(true)
        expect([w.title, w.text]).toEqual(['', ''])
        expect(pageReads(11)).toBe(1)
    })

    it('a comment its author deleted, gone from their profile: no alert or record, its words go', async () => {
        await addSource('user', 'alice')
        site(profile(40, 41, 42))
        await runSourceCycle(ORIGIN)
        // the permalink thread can give a deletion both flags
        site(profile(40, 42), { 41: commentPage(41, { ...blank, ...deletedFlags, is_removed: true }) })
        expect((await cycles(REMOVAL_CONFIRM_THRESHOLD + 1)).removed).toEqual([])
        expect(await getRemoved()).toEqual({})
        const w = (await getSources())['user:alice'].items['41']
        expect(w.deleted).toBe(true)
        expect(w.text).toBe('')
        expect(requested.filter(u => u.endsWith('comment/thread?id=41'))).toHaveLength(1)
    })

    it("a post removed from the feed is recorded with its page's source, as a notice others see", async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(1_000_000)
        await addSource('feed', 'TheDonald')
        site(feed(10, 11, 12))
        await runSourceCycle(ORIGIN)
        site(feed(10, 12), { 11: removedPostPage(11) })
        expect((await cycles(REMOVAL_CONFIRM_THRESHOLD)).removed).toEqual([11])
        const rec = (await getRemoved())['11']
        expect(rec.removal_source).toBe('communityFilterPending')
        expect(rec.hidden).toBe(false)
        expect([rec.title, rec.text]).toEqual(['title 11', 'words 11'])
        // recorded: a known removal's page is never read again
        const reads = pageReads(11)
        expect((await cycles(2)).removed).toEqual([])
        vi.setSystemTime(1_000_000 + 2 * SOURCE_RECHECK_MS)
        expect((await cycles(2)).removed).toEqual([])
        expect(pageReads(11)).toBe(reads)
    })

    it("a comment its own page doesn't have at all is recorded hidden from others", async () => {
        await addSource('user', 'alice')
        site(profile(40, 41, 42))
        await runSourceCycle(ORIGIN)
        // the site's answer for a comment it doesn't have
        site(profile(40, 42), { 41: { error: 'comment not found', status: false } })
        expect((await cycles(REMOVAL_CONFIRM_THRESHOLD)).removed).toEqual([41])
        const rec = (await getRemoved())['41']
        expect(rec.hidden).toBe(true)
        expect(rec.text).toBe('words 41')
    })

    it("records nothing from an answer that isn't the item's page, and reads it again after SOURCE_RECHECK_MS", async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(1_000_000)
        await addSource('user', 'alice')
        site(profile(40, 41, 42))
        await runSourceCycle(ORIGIN)
        // an error, not the site's answer for a comment it doesn't have
        site(profile(40, 42), { 41: { status: false, error: 'something else' } })
        expect((await cycles(REMOVAL_CONFIRM_THRESHOLD + 1)).removed).toEqual([])
        expect(await getRemoved()).toEqual({})
        expect(pageReads(41)).toBe(1)
        vi.setSystemTime(1_000_000 + SOURCE_RECHECK_MS)
        site(profile(40, 42), { 41: { error: 'comment not found', status: false } })
        expect((await cycles(REMOVAL_CONFIRM_THRESHOLD)).removed).toEqual([41])
        expect((await getRemoved())['41'].hidden).toBe(true)
    })

    it("records nothing while the page doesn't answer, and reads it again each check", async () => {
        await addSource('user', 'alice')
        site(profile(40, 41, 42))
        await runSourceCycle(ORIGIN)
        site(profile(40, 42), { 41: new Error('offline') })
        expect((await cycles(REMOVAL_CONFIRM_THRESHOLD + 1)).removed).toEqual([])
        expect(await getRemoved()).toEqual({})
        expect(pageReads(41)).toBe(REMOVAL_CONFIRM_THRESHOLD + 1)
        site(profile(40, 42), { 41: commentPage(41, { raw_content: '', is_removed: true, removal_source: 'moderator' }) })
        expect((await cycles(REMOVAL_CONFIRM_THRESHOLD)).removed).toEqual([41])
        expect((await getRemoved())['41'].removal_source).toBe('moderator')
    })

    it("an item its page shows live is no removal, and that page is read again only after SOURCE_RECHECK_MS", async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(1_000_000)
        await addSource('feed', 'TheDonald')
        site(feed(10, 11, 12))
        await runSourceCycle(ORIGIN)
        site(feed(10, 12), { 11: postPage(11, {}) })
        expect((await cycles(3)).removed).toEqual([])
        expect(pageReads(11)).toBe(1)
        vi.setSystemTime(1_000_000 + SOURCE_RECHECK_MS)
        await runSourceCycle(ORIGIN)
        expect(pageReads(11)).toBe(2)
        // a clock set back: read again rather than wait
        vi.setSystemTime(1_000_000)
        await runSourceCycle(ORIGIN)
        expect(pageReads(11)).toBe(3)
        expect(await getRemoved()).toEqual({})
    })

    it('once the listing has an item again, its next absence is read at once', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(1_000_000)
        await addSource('feed', 'TheDonald')
        site(feed(10, 11, 12))
        await runSourceCycle(ORIGIN)
        site(feed(10, 12), { 11: postPage(11, {}) })
        await runSourceCycle(ORIGIN)
        site(feed(10, 11, 12))
        await runSourceCycle(ORIGIN)
        expect((await feedItem(11)).checked_at).toBeUndefined()
        site(feed(10, 12), { 11: removedPostPage(11) })
        expect((await cycles(REMOVAL_CONFIRM_THRESHOLD)).removed).toEqual([11])
        expect(pageReads(11)).toBe(1 + REMOVAL_CONFIRM_THRESHOLD)
    })

    it('a removal recorded from the profile is never read when it leaves, and keeps its words', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(1_000_000)
        await addSource('user', 'alice')
        site(profile(40, 41, 42))
        await runSourceCycle(ORIGIN)
        // a profile still lists a nuked comment, flagged and blanked
        site({ content: [profileComment(40), profileComment(41, { raw_content: '', is_removed: true, removal_source: 'nuke' }), profileComment(42)] })
        expect((await cycles(REMOVAL_CONFIRM_THRESHOLD)).removed).toEqual([41])
        expect((await getRemoved())['41'].text).toBe('words 41')
        // its author deletes it and it leaves the profile: still a moderator's removal,
        // and a read could only take its words down
        site(profile(40, 42), { 41: deletedCommentPage(41) })
        expect(await cycles(2)).toEqual({ removed: [], reapproved: [] })
        vi.setSystemTime(1_000_000 + 2 * SOURCE_RECHECK_MS)
        expect(await cycles(1)).toEqual({ removed: [], reapproved: [] })
        expect(pageReads(41)).toBe(0)
        const rec = (await getRemoved())['41']
        expect(rec.text).toBe('words 41')
        expect(rec.status).toBe('publicly_removed')
    })

    it('a removal recorded from its absence alone, before Watch read pages, is none once its page shows it deleted', async () => {
        await addSource('feed', 'TheDonald')
        site(feed(10, 11, 12))
        await runSourceCycle(ORIGIN)
        // as Watch recorded it before it read pages: from the absence alone, no source
        const sources = await getSources()
        const w = sources['feed:thedonald'].items['11']
        sources['feed:thedonald'].items['11'] = { ...w, is_removed: true, removal_count: REMOVAL_CONFIRM_THRESHOLD, recorded: true }
        store.local.watch_sources = sources
        await addRemovedRecord({
            id: 11,
            uuid: 'u11',
            type: 'post',
            post_uuid: 'u11',
            community: 'TheDonald',
            title: 'title 11',
            text: 'words 11',
            text_loading: false,
            status: 'publicly_removed',
            removal_source: '',
            created: 11,
            observed_utc: 1,
            unseen: true,
            source: 'other',
            author: 'op',
            audited: true,
            hidden: true,
        })

        site(feed(10, 12), { 11: deletedPostPage(11) })
        expect(await cycles(2)).toEqual({ removed: [], reapproved: [] })
        expect(pageReads(11)).toBe(1)
        const rec = (await getRemoved())['11']
        expect([rec.title, rec.text, rec.status]).toEqual(['', '', 'deleted'])
        expect(await feedItem(11)).toMatchObject({ recorded: false, deleted: true, title: '', text: '' })
    })

    it('an item already known deleted leaves the listing without a read or an alert', async () => {
        await addSource('user', 'alice')
        site(profile(40, 41, 42))
        await runSourceCycle(ORIGIN)
        site({ content: [profileComment(40), profileComment(41, { ...blank, ...deletedFlags }), profileComment(42)] })
        await runSourceCycle(ORIGIN)
        site(profile(40, 42))
        expect((await cycles(REMOVAL_CONFIRM_THRESHOLD + 1)).removed).toEqual([])
        expect(pageReads(41)).toBe(0)
        expect(await getRemoved()).toEqual({})
    })

    it('reads at most SOURCE_PAGE_READS_PER_CYCLE pages a check, those that settle something first', async () => {
        const t0 = 1_000_000
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(t0)
        await addSource('feed', 'TheDonald')
        // more missing posts than one check reads, each shown live on its page
        const live = Array.from({ length: SOURCE_PAGE_READS_PER_CYCLE + 2 }, (_, i) => 11 + i)
        const top = 100
        site(feed(10, ...live, 50, top))
        await runSourceCycle(ORIGIN)
        const pages: Record<number, unknown> = { ...Object.fromEntries(live.map(id => [id, postPage(id, {})])), 50: removedPostPage(50) }
        site(feed(10, 50, top), pages)
        const reads = () => live.reduce((n, id) => n + pageReads(id), 0)
        await runSourceCycle(ORIGIN)
        expect(reads()).toBe(SOURCE_PAGE_READS_PER_CYCLE)
        await runSourceCycle(ORIGIN)
        expect(reads()).toBe(live.length)
        // post 50 goes missing, its page says removed: one more read confirms it
        vi.setSystemTime(t0 + SOURCE_RECHECK_MS - 1000)
        site(feed(10, top), pages)
        expect((await cycles(1)).removed).toEqual([])
        // an hour after the first reads, all of those are due again, yet 50's confirming read comes first
        vi.setSystemTime(t0 + SOURCE_RECHECK_MS)
        expect((await cycles(1)).removed).toEqual([50])
        expect(pageReads(50)).toBe(2)
        expect(reads()).toBe(live.length + SOURCE_PAGE_READS_PER_CYCLE - 1)
    })
})

describe('the room removal records have', () => {
    const record = (id: number, over: Partial<RemovedRecord>): RemovedRecord => ({
        id,
        uuid: `u${id}`,
        type: 'comment',
        post_uuid: 'p1',
        community: 'TheDonald',
        title: '',
        text: 'words',
        text_loading: false,
        status: 'publicly_removed',
        removal_source: 'moderator',
        created: id,
        observed_utc: id,
        unseen: false,
        ...over,
    })
    const watched = (id: number) => record(id, { source: 'other', author: 'someone' })

    it('what you watch never pushes out a removal of yours', async () => {
        await addRemovedRecord(record(1, {}))
        store.local.removed = {
            ...(await getRemoved()),
            ...Object.fromEntries(Array.from({ length: MAX_REMOVED }, (_, i) => [i + 2, watched(i + 2)])),
        }
        await addRemovedRecord(watched(MAX_REMOVED + 2))
        const kept = Object.keys(await getRemoved()).map(Number)
        expect(kept).toHaveLength(MAX_REMOVED + 1)
        expect(kept).toContain(1)
        expect(kept).not.toContain(2) // the oldest watched one made room
        expect(kept).toContain(MAX_REMOVED + 2)
    })

    it('is each account’s own: one with many removals doesn’t push out another’s', async () => {
        const seconds = Array.from({ length: MAX_OWN }, (_, i) => [i + 2, record(i + 2, { account: i % 2 ? 'second' : 'Second' })])
        store.local.removed = Object.fromEntries(seconds)
        await addRemovedRecord(record(1, { account: 'me' }))
        expect(Object.keys(await getRemoved())).toHaveLength(MAX_OWN + 1)
        await addRemovedRecord(record(MAX_OWN + 2, { account: 'second' }))
        const kept = Object.keys(await getRemoved()).map(Number)
        expect(kept).toHaveLength(MAX_OWN + 1)
        expect(kept).toContain(1)
        expect(kept).not.toContain(2)
    })

    it('is for the newest: a read of older pages stores the oldest ones last', async () => {
        const old = (id: number, created: number) => record(id, { backfill: true, created, observed_utc: id })
        store.local.removed = Object.fromEntries(Array.from({ length: MAX_OWN }, (_, i) => [i + 1, old(i + 1, 9000 - i)]))
        await addRemovedRecord(old(MAX_OWN + 1, 1))
        const kept = Object.keys(await getRemoved()).map(Number)
        expect(kept).toHaveLength(MAX_OWN)
        expect(kept).toContain(1)
        expect(kept).not.toContain(MAX_OWN + 1)
    })
})
