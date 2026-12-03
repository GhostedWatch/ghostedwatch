// The personal archive's store: the comments a person's .win thread pages
// loaded, kept in this browser's IndexedDB by the background alone. A content
// script's IndexedDB would be the site's, which the site's own scripts can read.
// Ported from Reveddit Real-Time's archive-store.ts, keyed by the site's numeric
// ids. Two stores, written together in one transaction:
// - comments, by id, found by their post and by when they were last seen;
// - threads, by post id, with each one's comment count and bytes, so pruning by
//   size, the cap and the usage line add up those totals instead of reading
//   every comment. Sizes are the records' JSON in UTF-8: approximate.
import { DELETED_SOURCE, type PageComment } from './archive-messages'

const DB_NAME = 'personal-archive'
const COMMENTS = 'comments'
const THREADS = 'threads'
const BY_POST = 'post'
const BY_LAST_SEEN = 'lastSeen'
const BY_LAST_VISIT = 'lastVisit'
const DAY_MS = 24 * 60 * 60 * 1000

export interface KeptComment extends Omit<PageComment, 'seen'> {
    firstSeen: number
    // When it was last read live: the time its copy's note says
    readAt: number
    // When it was last read live or shown in place: what its age is counted from
    lastSeen: number
    bytes: number
    // The removal its copy showed for, and when it last did: a copy that showed as
    // removed stays, and shows, once its author deletes the comment. A live read since
    // (a re-approval) ends it.
    removedBy?: string
    removedAt?: number
}

interface KeptThread {
    post: number
    community: string
    lastVisit: number
    count: number
    bytes: number
}
type ThreadChange = Pick<KeptThread, 'community' | 'lastVisit' | 'count' | 'bytes'>

// A removed comment a page asks about: its id, whether the site's data marks it
// edited, and the removal's source, or DELETED_SOURCE for one its author deleted
export interface CopyAsk {
    id: number
    edited: boolean
    source: string
}

const request = <T>(r: IDBRequest<T>): Promise<T> =>
    new Promise((resolve, reject) => {
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
    })

let opened: Promise<IDBDatabase> | undefined
const open = (): Promise<IDBDatabase> => {
    if (opened) return opened
    const opening: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open(DB_NAME, 1)
        r.onupgradeneeded = () => {
            const comments = r.result.createObjectStore(COMMENTS, { keyPath: 'id' })
            comments.createIndex(BY_POST, 'post')
            comments.createIndex(BY_LAST_SEEN, 'lastSeen')
            r.result.createObjectStore(THREADS, { keyPath: 'post' }).createIndex(BY_LAST_VISIT, 'lastVisit')
        }
        r.onsuccess = () => {
            r.result.onversionchange = () => closeArchiveStore()
            // Closed under it, as when the extension's data is cleared or a write
            // fails on disk: the next transaction opens it again
            r.result.onclose = () => {
                if (opened === opening) opened = undefined
            }
            resolve(r.result)
        }
        r.onerror = () => reject(r.error)
    }).catch(e => {
        if (opened === opening) opened = undefined
        throw e
    })
    opened = opening
    return opening
}

// A connection closing under it before its close event says so: once more, with
// a new one
const transaction = async (mode: IDBTransactionMode) => {
    try {
        return (await open()).transaction([COMMENTS, THREADS], mode)
    } catch (e) {
        if ((e as Error)?.name !== 'InvalidStateError') throw e
        closeArchiveStore()
        return (await open()).transaction([COMMENTS, THREADS], mode)
    }
}

export const closeArchiveStore = () => {
    const was = opened
    opened = undefined
    was?.then(db => db.close()).catch(() => {})
}

// One transaction over both stores. It ends when run's last request does, so run
// awaits only this store's requests.
const inTransaction = async <T>(
    mode: IDBTransactionMode,
    run: (comments: IDBObjectStore, threads: IDBObjectStore) => Promise<T>,
): Promise<T> => {
    const tx = await transaction(mode)
    const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error || new Error('aborted'))
    })
    let result: T
    try {
        result = await run(tx.objectStore(COMMENTS), tx.objectStore(THREADS))
    } catch (e) {
        try {
            tx.abort()
        } catch {
            /* already over */
        }
        await done.catch(() => {})
        // A write that failed (a full disk, say) ended it: that's the cause, not
        // the AbortError a later request got. An abort of ours has none.
        throw tx.error || e
    }
    await done
    return result
}

// Each record a cursor walks, until visit returns false
const walk = (r: IDBRequest<IDBCursorWithValue | null>, visit: (cursor: IDBCursorWithValue) => boolean | void) =>
    new Promise<void>((resolve, reject) => {
        r.onsuccess = () => {
            const cursor = r.result
            if (!cursor || visit(cursor) === false) resolve()
            else cursor.continue()
        }
        r.onerror = () => reject(r.error)
    })

const encoder = new TextEncoder()
const sizeOf = (record: object) => encoder.encode(JSON.stringify(record)).length

const addChange = (changes: Map<number, ThreadChange>, post: number, change: Partial<ThreadChange>) => {
    const was = changes.get(post) || { community: '', lastVisit: 0, count: 0, bytes: 0 }
    changes.set(post, {
        community: change.community || was.community,
        lastVisit: Math.max(was.lastVisit, change.lastVisit || 0),
        count: was.count + (change.count || 0),
        bytes: was.bytes + (change.bytes || 0),
    })
}

const applyChanges = async (threads: IDBObjectStore, changes: Map<number, ThreadChange>) => {
    for (const [post, change] of changes) {
        const was: KeptThread | undefined = await request(threads.get(post))
        const count = (was?.count || 0) + change.count
        if (count <= 0) {
            threads.delete(post)
            continue
        }
        threads.put({
            post,
            community: change.community || was?.community || '',
            lastVisit: Math.max(was?.lastVisit || 0, change.lastVisit),
            count,
            bytes: Math.max(0, (was?.bytes || 0) + change.bytes),
        } satisfies KeptThread)
    }
}

// What a thread page loaded. A later read replaces the words, the score and the
// edited mark, so an author's edits are respected, and keeps when it was first
// seen. An earlier read arriving late changes only the times, and a copy that
// showed as removed stays so unless read live after it last did. A record never
// moves to another post, since a comment's post never changes. A thread keeps at
// most threadCapBytes: past that, a new comment or longer words are left out, so
// one page's data can't push every other thread out of the cap. Returns how many
// it kept.
export const keepComments = (comments: PageComment[], threadCapBytes = Infinity): Promise<number> =>
    inTransaction('readwrite', async (store, threads) => {
        const changes = new Map<number, ThreadChange>()
        // Each thread's bytes as stored, read once, and what this batch adds
        const storedBytes = new Map<number, number>()
        const threadBytes = async (post: number) => {
            if (!storedBytes.has(post)) {
                const thread: KeptThread | undefined = await request(threads.get(post))
                storedBytes.set(post, thread?.bytes || 0)
            }
            return storedBytes.get(post)! + (changes.get(post)?.bytes || 0)
        }
        let kept = 0
        for (const { seen, ...comment } of comments) {
            const was: KeptComment | undefined = await request(store.get(comment.id))
            if (was && was.post !== comment.post) continue
            const words = !was || seen >= was.readAt ? comment : was
            const record: KeptComment = {
                id: comment.id,
                uuid: comment.uuid,
                post: comment.post,
                postUuid: comment.postUuid,
                parent: was?.parent || comment.parent,
                community: words.community,
                author: words.author,
                created: words.created,
                score: words.score,
                edited: words.edited,
                text: words.text,
                firstSeen: Math.min(was?.firstSeen ?? seen, seen),
                readAt: Math.max(was?.readAt ?? 0, seen),
                lastSeen: Math.max(was?.lastSeen ?? 0, seen),
                bytes: 0,
            }
            if (was?.removedBy && seen <= (was.removedAt ?? 0)) {
                record.removedBy = was.removedBy
                record.removedAt = was.removedAt
            }
            record.bytes = sizeOf(record)
            const grows = record.bytes - (was?.bytes || 0)
            if (grows > 0 && threadCapBytes < Infinity && (await threadBytes(comment.post)) + grows > threadCapBytes) {
                continue
            }
            store.put(record)
            addChange(changes, comment.post, {
                community: comment.community,
                lastVisit: seen,
                count: was ? 0 : 1,
                bytes: grows,
            })
            kept++
        }
        await applyChanges(threads, changes)
        return kept
    })

// The copies kept under this post of the comments a page asks about. A copy saved
// unedited of a removed comment the data now marks edited is held back: its author
// changed those words before the removal. Of a comment its author deleted, only a
// copy that showed as removed shows, as it did. Each shown copy's age then counts
// from now, and a removal's copy notes the removal, in a write of its own, so a full
// disk that refuses it still shows them.
export const showCopies = async (post: number, asks: CopyAsk[], now: number): Promise<KeptComment[]> => {
    const shown = await inTransaction('readonly', async store => {
        const found: Array<{ kept: KeptComment; source: string }> = []
        for (const ask of asks) {
            const kept: KeptComment | undefined = await request(store.get(ask.id))
            if (kept?.post !== post) continue
            if (ask.source === DELETED_SOURCE ? !kept.removedBy : ask.edited && !kept.edited) continue
            found.push({ kept, source: ask.source })
        }
        return found
    })
    if (shown.length) await markShown(post, shown, now).catch(() => {})
    return shown.map(({ kept }) => kept)
}
const markShown = (post: number, shown: Array<{ kept: KeptComment; source: string }>, now: number) =>
    inTransaction('readwrite', async (store, threads) => {
        for (const { kept: { id }, source } of shown) {
            const kept: KeptComment | undefined = await request(store.get(id))
            if (kept?.post !== post) continue
            const removal = source !== DELETED_SOURCE
            const noted = !removal || (kept.removedBy === source && (kept.removedAt ?? 0) >= now)
            if (kept.lastSeen >= now && noted) continue
            kept.lastSeen = Math.max(kept.lastSeen, now)
            if (removal) {
                kept.removedBy = source
                kept.removedAt = Math.max(kept.removedAt ?? 0, now)
            }
            store.put(kept)
        }
        await applyChanges(threads, new Map([[post, { community: '', lastVisit: now, count: 0, bytes: 0 }]]))
    })

// Drops the copies kept under this post of the comments asked about, but for comments
// their authors deleted, not a copy that showed as removed. Returns the ids dropped.
export const dropCopies = (post: number, ids: number[], deleted = false): Promise<number[]> =>
    inTransaction('readwrite', async (store, threads) => {
        const changes = new Map<number, ThreadChange>()
        const dropped: number[] = []
        for (const id of ids) {
            const kept: KeptComment | undefined = await request(store.get(id))
            if (kept?.post !== post || (deleted && kept.removedBy)) continue
            store.delete(id)
            addChange(changes, post, { count: -1, bytes: -kept.bytes })
            dropped.push(id)
        }
        await applyChanges(threads, changes)
        return dropped
    })

export const archiveUsage = (): Promise<{ comments: number; bytes: number }> =>
    inTransaction('readonly', async (_store, threads) =>
        ((await request(threads.getAll())) as KeptThread[]).reduce(
            (usage, thread) => ({ comments: usage.comments + thread.count, bytes: usage.bytes + thread.bytes }),
            { comments: 0, bytes: 0 },
        ),
    )

export const clearArchive = (): Promise<void> =>
    inTransaction('readwrite', async (store, threads) => {
        store.clear()
        threads.clear()
    })

// Comments not seen for days go, then whole threads, the longest unvisited
// first, until the rest fit in capBytes
export const pruneArchive = (days: number, capBytes: number, now: number) =>
    inTransaction('readwrite', async (store, threads) => {
        const changes = new Map<number, ThreadChange>()
        let byAge = 0
        await walk(store.index(BY_LAST_SEEN).openCursor(IDBKeyRange.upperBound(now - days * DAY_MS, true)), cursor => {
            const kept = cursor.value as KeptComment
            cursor.delete()
            addChange(changes, kept.post, { count: -1, bytes: -kept.bytes })
            byAge++
        })
        await applyChanges(threads, changes)
        let bytes = ((await request(threads.getAll())) as KeptThread[]).reduce((sum, t) => sum + t.bytes, 0)
        const over: KeptThread[] = []
        if (bytes > capBytes) {
            await walk(threads.index(BY_LAST_VISIT).openCursor(), cursor => {
                const thread = cursor.value as KeptThread
                over.push(thread)
                bytes -= thread.bytes
                return bytes > capBytes
            })
        }
        let bySize = 0
        for (const thread of over) {
            for (const id of await request(store.index(BY_POST).getAllKeys(thread.post))) store.delete(id)
            threads.delete(thread.post)
            bySize += thread.count
        }
        return { byAge, bySize }
    })
