// The personal archive's store (archive-store.ts), on a fake IndexedDB: what a
// save keeps, what a later read of the same comment changes, and what showing,
// dropping, pruning by age and by size, and clearing leave behind.
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import {
    keepComments,
    showCopies,
    dropCopies,
    archiveUsage,
    clearArchive,
    pruneArchive,
    closeArchiveStore,
    type KeptComment,
} from '../archive-store'
import type { PageComment } from '../archive-messages'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 2, 12)
const POST = 100
const OTHER_POST = 200

const comment = (id: number, changes: Partial<PageComment> = {}): PageComment => ({
    id,
    uuid: `u${id}`,
    post: POST,
    postUuid: 'pPost',
    parent: 0,
    community: 'TheDonald',
    author: 'someone',
    created: NOW - 2 * DAY,
    score: 5,
    edited: false,
    text: 'Words',
    seen: NOW - DAY,
    ...changes,
})

const openDb = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open('personal-archive')
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })

const all = async <T>(storeName: string): Promise<T[]> => {
    const db = await openDb()
    const rows = await new Promise<T[]>(resolve => {
        const r = db.transaction(storeName).objectStore(storeName).getAll()
        r.onsuccess = () => resolve(r.result as T[])
    })
    db.close()
    return rows
}

// Everything in the comments store, by id
const stored = async (): Promise<Record<number, KeptComment>> =>
    Object.fromEntries((await all<KeptComment>('comments')).map(record => [record.id, record]))

beforeEach(async () => {
    closeArchiveStore()
    await new Promise(resolve => {
        const r = indexedDB.deleteDatabase('personal-archive')
        r.onsuccess = r.onerror = r.onblocked = resolve
    })
})

describe('the personal archive store', () => {
    it('keeps what a thread page loaded, with the totals the usage line adds up', async () => {
        expect(await keepComments([comment(1), comment(2, { post: OTHER_POST, postUuid: 'pOther' })])).toBe(2)
        const kept = await stored()
        expect(kept[1]).toMatchObject({
            uuid: 'u1',
            post: POST,
            postUuid: 'pPost',
            parent: 0,
            community: 'TheDonald',
            author: 'someone',
            created: NOW - 2 * DAY,
            score: 5,
            edited: false,
            text: 'Words',
            firstSeen: NOW - DAY,
            readAt: NOW - DAY,
            lastSeen: NOW - DAY,
        })
        expect(kept[1].bytes).toBeGreaterThan(100)
        expect(kept[1]).not.toHaveProperty('seen')
        expect(await archiveUsage()).toEqual({ comments: 2, bytes: kept[1].bytes + kept[2].bytes })
        expect(await all('threads')).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ post: POST, community: 'TheDonald', count: 1, lastVisit: NOW - DAY }),
                expect.objectContaining({ post: OTHER_POST, count: 1 }),
            ]),
        )
    })

    it('takes a later read’s words, score and edited mark, and keeps when it was first seen', async () => {
        await keepComments([comment(1)])
        await keepComments([comment(1, { text: 'Edited words', score: 9, edited: true, seen: NOW })])
        const kept = (await stored())[1]
        expect(kept).toMatchObject({
            text: 'Edited words',
            score: 9,
            edited: true,
            firstSeen: NOW - DAY,
            readAt: NOW,
            lastSeen: NOW,
        })
        const usage = await archiveUsage()
        expect(usage).toEqual({ comments: 1, bytes: kept.bytes })
    })

    it('keeps the newer words when an earlier read arrives late, and takes its earlier first-seen time', async () => {
        await keepComments([comment(1, { text: 'Newer', seen: NOW })])
        await keepComments([comment(1, { text: 'Older', seen: NOW - 2 * DAY })])
        expect((await stored())[1]).toMatchObject({
            text: 'Newer',
            firstSeen: NOW - 2 * DAY,
            readAt: NOW,
            lastSeen: NOW,
        })
    })

    it('never moves a comment to another post', async () => {
        await keepComments([comment(1)])
        expect(await keepComments([comment(1, { post: OTHER_POST, text: 'Moved', seen: NOW })])).toBe(0)
        expect((await stored())[1]).toMatchObject({ post: POST, text: 'Words' })
        expect(await archiveUsage()).toMatchObject({ comments: 1 })
    })

    it('shows only the copies kept under the post asked about, and counts their age from then', async () => {
        await keepComments([comment(1), comment(2, { post: OTHER_POST })])
        const shown = await showCopies(
            POST,
            [
                { id: 1, edited: false, source: 'moderator' },
                { id: 2, edited: false, source: 'moderator' },
                { id: 3, edited: false, source: 'moderator' },
            ],
            NOW,
        )
        expect(shown.map(c => c.id)).toEqual([1])
        const kept = await stored()
        expect(kept[1]).toMatchObject({ lastSeen: NOW, readAt: NOW - DAY })
        expect(kept[2].lastSeen).toBe(NOW - DAY)
        expect((await all<{ post: number; lastVisit: number }>('threads')).find(t => t.post === POST)?.lastVisit).toBe(
            NOW,
        )
    })

    it('shows the copies even when a full disk refuses the write that counts their age', async () => {
        await keepComments([comment(1)])
        const proto = (globalThis as any).IDBObjectStore.prototype
        const realPut = proto.put
        proto.put = function () {
            throw new DOMException('out of room', 'QuotaExceededError')
        }
        try {
            expect((await showCopies(POST, [{ id: 1, edited: false, source: 'moderator' }], NOW)).map(c => c.id)).toEqual([1])
        } finally {
            proto.put = realPut
        }
        expect((await stored())[1].lastSeen).toBe(NOW - DAY)
    })

    it('keeps no more of one thread than its cap: no new comment past it, nor longer words', async () => {
        await keepComments([comment(1)])
        const one = (await stored())[1].bytes
        const cap = one * 3 + Math.floor(one / 2)
        expect(await keepComments([comment(2), comment(3), comment(4), comment(5, { post: OTHER_POST })], cap)).toBe(3)
        expect(Object.keys(await stored()).map(Number).sort()).toEqual([1, 2, 3, 5])
        expect(await archiveUsage()).toMatchObject({ comments: 4 })
        // A kept comment's longer words are left out too; shorter ones are taken
        expect(await keepComments([comment(1, { text: 'Words'.repeat(100), seen: NOW })], cap)).toBe(0)
        expect((await stored())[1].text).toBe('Words')
        expect(await keepComments([comment(2, { text: 'Word', seen: NOW })], cap)).toBe(1)
        expect((await stored())[2].text).toBe('Word')
    })

    it('holds back a copy saved unedited of a comment the data now marks edited', async () => {
        await keepComments([comment(1), comment(2, { edited: true })])
        const shown = await showCopies(
            POST,
            [
                { id: 1, edited: true, source: 'moderator' },
                { id: 2, edited: true, source: 'moderator' },
            ],
            NOW,
        )
        expect(shown.map(c => c.id)).toEqual([2])
        expect((await stored())[1].lastSeen).toBe(NOW - DAY)
    })

    it('notes the removal a copy showed for, and shows it on once its author deletes the comment', async () => {
        await keepComments([comment(1), comment(2), comment(3)])
        await showCopies(POST, [{ id: 1, edited: false, source: 'nuke' }], NOW)
        expect((await stored())[1]).toMatchObject({ removedBy: 'nuke', removedAt: NOW, lastSeen: NOW })
        // A copy's later removal source is the one it shows for
        await showCopies(POST, [{ id: 2, edited: false, source: 'communityFilterPending' }], NOW)
        await showCopies(POST, [{ id: 2, edited: false, source: 'communityFilter' }], NOW + 1)
        expect((await stored())[2]).toMatchObject({ removedBy: 'communityFilter', removedAt: NOW + 1 })
        expect((await stored())[3]).not.toHaveProperty('removedBy')

        // Their authors delete all three: the two that showed as removed show on, the
        // edited mark aside, as they did; the other shows nothing and goes
        const deleted = [1, 2, 3].map(id => ({ id, edited: true, source: 'deleted' }))
        const shown = await showCopies(POST, deleted, NOW + DAY)
        expect(shown.map(c => [c.id, c.removedBy])).toEqual([
            [1, 'nuke'],
            [2, 'communityFilter'],
        ])
        expect((await stored())[1]).toMatchObject({ removedBy: 'nuke', removedAt: NOW, lastSeen: NOW + DAY })
        expect(await dropCopies(POST, [1, 2, 3], true)).toEqual([3])
        expect(Object.keys(await stored()).map(Number).sort()).toEqual([1, 2])
        expect(await archiveUsage()).toMatchObject({ comments: 2 })
    })

    it('ends a removal with a live read after it, as a re-approval, but not with an earlier read arriving late', async () => {
        await keepComments([comment(1), comment(2)])
        await showCopies(POST, [1, 2].map(id => ({ id, edited: false, source: 'moderator' })), NOW)
        await keepComments([comment(1, { seen: NOW - 1 }), comment(2, { text: 'Back', seen: NOW + 1 })])
        const kept = await stored()
        expect(kept[1]).toMatchObject({ removedBy: 'moderator', removedAt: NOW })
        expect(kept[2]).toMatchObject({ text: 'Back' })
        expect(kept[2]).not.toHaveProperty('removedBy')
        expect(kept[2]).not.toHaveProperty('removedAt')
        // Its author deletes it after the re-approval: it goes
        const deleted = [1, 2].map(id => ({ id, edited: false, source: 'deleted' }))
        expect((await showCopies(POST, deleted, NOW + 2)).map(c => c.id)).toEqual([1])
        expect(await dropCopies(POST, [1, 2], true)).toEqual([2])
    })

    it('drops a copy that showed as removed when an edit empties the comment', async () => {
        await keepComments([comment(1)])
        await showCopies(POST, [{ id: 1, edited: false, source: 'moderator' }], NOW)
        expect(await dropCopies(POST, [1])).toEqual([1])
        expect(await stored()).toEqual({})
    })

    it('drops only the copies kept under the post asked about, and the thread with its last one', async () => {
        await keepComments([comment(1), comment(2), comment(3, { post: OTHER_POST })])
        expect(await dropCopies(POST, [1, 3, 4])).toEqual([1])
        expect(Object.keys(await stored()).map(Number).sort()).toEqual([2, 3])
        const kept = await stored()
        expect(await archiveUsage()).toEqual({ comments: 2, bytes: kept[2].bytes + kept[3].bytes })
        expect(await dropCopies(POST, [2])).toEqual([2])
        expect((await all<{ post: number }>('threads')).map(t => t.post)).toEqual([OTHER_POST])
    })

    it('prunes comments not seen for the days kept, and a copy shown since stays', async () => {
        await keepComments([
            comment(1, { seen: NOW - 8 * DAY }),
            comment(2, { seen: NOW - 8 * DAY }),
            comment(3, { seen: NOW - 6 * DAY }),
        ])
        await showCopies(POST, [{ id: 2, edited: false, source: 'moderator' }], NOW - DAY)
        expect(await pruneArchive(7, 250 * 1024 * 1024, NOW)).toEqual({ byAge: 1, bySize: 0 })
        expect(Object.keys(await stored()).map(Number).sort()).toEqual([2, 3])
        expect(await archiveUsage()).toMatchObject({ comments: 2 })
    })

    it('prunes whole threads, the longest unvisited first, until the rest fit under the cap', async () => {
        await keepComments([comment(1, { post: 1, seen: NOW - 3 * DAY })])
        await keepComments([comment(2, { post: 2, seen: NOW - 2 * DAY }), comment(3, { post: 2, seen: NOW - 2 * DAY })])
        await keepComments([comment(4, { post: 3, seen: NOW - DAY })])
        const kept = await stored()
        const cap = kept[3].bytes + kept[4].bytes + kept[2].bytes - 1
        expect(await pruneArchive(7, cap, NOW)).toEqual({ byAge: 0, bySize: 3 })
        expect(Object.keys(await stored()).map(Number)).toEqual([4])
        expect((await all<{ post: number }>('threads')).map(t => t.post)).toEqual([3])
    })

    it('clears every copy and every thread', async () => {
        await keepComments([comment(1), comment(2, { post: OTHER_POST })])
        await clearArchive()
        expect(await stored()).toEqual({})
        expect(await all('threads')).toEqual([])
        expect(await archiveUsage()).toEqual({ comments: 0, bytes: 0 })
    })

    it('opens the database again after it was closed under it', async () => {
        await keepComments([comment(1)])
        closeArchiveStore()
        expect(await keepComments([comment(2)])).toBe(1)
        expect(await archiveUsage()).toMatchObject({ comments: 2 })
    })
})
