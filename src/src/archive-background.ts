// The personal archive in the background: the one door to its store
// (archive-store.ts). Every archive message passes one guard first. A .win tab may
// save the comments of the thread pages it loaded, ask for copies of the removed
// ones under the thread it shows, and of the ones their authors deleted, whose copies
// go unless they showed as removed first, and drop the copies of comments an edit
// emptied. The extension's own pages read the usage line, change the switch
// and the days, and clear. Nothing else can reach it: the one page outside that may
// send a message (externally_connectable), the report form's, gets a report's details
// and nothing more. Ported from Reveddit Real-Time's archive-background.ts.
// Version 1 makes no requests, so there are no checks here
// (ghostedwatch-archive-plan/ARCHIVE-PLAN.md).
import api from './api'
import { WIN_TAB_PATTERNS } from './constants'
import { logEvent } from './diaglog'
import { idToUuid } from './win-api'
import { isWinPage, postOf } from './thread-address'
import {
    ARCHIVE_SETTINGS_KEY,
    archiveSettingsOf,
    getArchiveSettings,
    setArchiveSettings,
    getAuth,
    locked,
    type ArchiveSettings,
} from './storage'
import {
    ARCHIVE_STATE,
    ARCHIVE_SAVE,
    ARCHIVE_SHOW,
    ARCHIVE_DROP,
    ARCHIVE_USAGE,
    ARCHIVE_SET,
    ARCHIVE_CLEAR,
    ARCHIVE_CHANGED,
    ARCHIVE_DROPPED,
    ARCHIVE_PAGE_ACTIONS,
    ARCHIVE_DAYS,
    ASKED_PER_MINUTE,
    DELETED_SOURCE,
    MAX_SAVE_BATCH,
    MAX_ASKED,
    MAX_KEPT_TEXT,
    SHOWN_SOURCES,
    type PageComment,
    type ShownCopy,
} from './archive-messages'
import {
    keepComments,
    showCopies,
    dropCopies,
    archiveUsage,
    clearArchive,
    pruneArchive,
    type CopyAsk,
} from './archive-store'

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
// The most the copies may take, and the most one thread's may, so one page's data
// can't push every other thread out of the cap; tests lower them
export const _archiveLimits = { capBytes: 250 * 1024 * 1024, threadBytes: 20 * 1024 * 1024 }
// A tab's late batch from the thread it just left still lands for this long
const PREVIOUS_POST_MS = MINUTE_MS
const PRUNED_AT_KEY = 'personal_archive_pruned_at'
const ROOM_MADE_KEY = 'personal_archive_room_made'
const DAY_KEY = 'personal_archive_day'
const TAB_POSTS_KEY = 'personal_archive_tab_posts'

const isFresh = (t: number, ttl: number, now: number): boolean => now - t >= 0 && now - t < ttl

const localRead = async <T>(key: string, fallback: T): Promise<T> =>
    ((await api.storage.local.get([key]))[key] as T) ?? fallback

// --- Who's asking ---

// A private window's tab, or a Firefox container's: never saved from, shown in, or
// noted. The manifest has no "incognito": "split", so in both browsers such tabs
// share this background and its database.
const isOtherIdentity = (tab: chrome.tabs.Tab | undefined): boolean => {
    if (!tab) return false
    if (tab.incognito) return true
    const store = (tab as chrome.tabs.Tab & { cookieStoreId?: string }).cookieStoreId
    return store !== undefined && store !== 'firefox-default'
}

// A .win page in a tab's top frame, judged by the page's own address: in Chrome a
// page being left, or put in the back/forward cache, sends its last batch with
// another frameId, while its tab may show the next page already. A prerendered page
// waits until it's shown (archive-page.ts). Or one of the extension's own pages,
// with or without a tab (the popup has none). Not a private window's tab, nor a
// Firefox container's.
type PageSender = { tab: chrome.tabs.Tab & { id: number }; url: string }
type Sender = PageSender | { extensionPage: true }
const senderOf = (sender: chrome.runtime.MessageSender | undefined): Sender | undefined => {
    const url = String(sender?.url || '')
    if (url.startsWith(api.runtime.getURL(''))) return { extensionPage: true }
    const tab = sender?.tab
    const { frameType, documentLifecycle } = (sender || {}) as { frameType?: string; documentLifecycle?: string }
    const pageFrame = sender?.frameId === 0 || (frameType === 'outermost_frame' && documentLifecycle !== 'prerender')
    if (tab?.id === undefined || !pageFrame || !isWinPage(url) || isOtherIdentity(tab)) return undefined
    return { tab: tab as chrome.tabs.Tab & { id: number }, url }
}

// --- The tabs' threads ---

// Each tab's post now, and the one it showed before, with when it moved, as each
// message's tab says: a move counts from the page's next message. Not from
// tabs.onUpdated, which in Chrome would start the stopped worker at every change of
// every tab, archive on or off. Chrome's worker stops between events, so it's kept
// in session storage there too. Firefox's background page keeps its memory, and it
// has none.
type TabPost = { post: number; previous?: number; movedAt?: number }
let tabPosts: Record<string, TabPost> = {}
let tabPostsLoaded: Promise<void> | undefined
const workerSession = () => (typeof window === 'undefined' ? api.storage.session : undefined)
const loadTabPosts = () =>
    (tabPostsLoaded ??= (async () => {
        const stored = await workerSession()
            ?.get([TAB_POSTS_KEY])
            .catch(() => undefined)
        tabPosts = { ...(stored?.[TAB_POSTS_KEY] as Record<string, TabPost> | undefined), ...tabPosts }
    })())
const keepTabPosts = () =>
    workerSession()
        ?.set({ [TAB_POSTS_KEY]: tabPosts })
        .catch(() => {})

// Only for a tab whose messages the guard takes, and only while the archive is on:
// nothing is noted about where a private window's or container's tab goes
export const noteTabAddress = async (tab: chrome.tabs.Tab | undefined, url: string | undefined, now = Date.now()) => {
    const tabId = tab?.id
    if (tabId === undefined || isOtherIdentity(tab)) return
    if (!(await currentSettings()).on) return
    await loadTabPosts()
    const post = postOf(url)
    const was = tabPosts[tabId]
    if (!was ? !post : was.post === post) return
    tabPosts[tabId] = { post, ...(was?.post ? { previous: was.post, movedAt: now } : {}) }
    keepTabPosts()
}
export const forgetTab = async (tabId: number) => {
    asked.delete(tabId)
    await loadTabPosts()
    if (!(tabId in tabPosts)) return
    delete tabPosts[tabId]
    keepTabPosts()
}
// The thread a tab shows, and the one it just left. A move heard after now was read,
// as one heard while a message waited on storage, is as fresh as can be.
const threadsOf = (tab: chrome.tabs.Tab & { id: number }, now: number): number[] => {
    const { post, previous, movedAt = 0 } = tabPosts[tab.id] || { post: postOf(tab.url) }
    return [post, ...(previous && isFresh(movedAt, PREVIOUS_POST_MS, Math.max(now, movedAt)) ? [previous] : [])].filter(
        Boolean,
    )
}
// The thread a page shows: the one its tab shows, or the page's own address
const showsPost = (tab: chrome.tabs.Tab, url: string, post: number) => post === postOf(tab.url) || post === postOf(url)
// The threads a page's message may name: the one the page shows, and those its tab
// shows and just left, for a page the site moved on from within the document
const threadsFor = (tab: chrome.tabs.Tab & { id: number }, url: string, now: number): number[] => [
    ...new Set([postOf(url), ...threadsOf(tab, now)].filter(Boolean)),
]

// --- The switch ---

// Read once, then kept up by the background's own storage listener and its writes
let settings: Promise<ArchiveSettings> | undefined
const currentSettings = () =>
    (settings ??= getArchiveSettings().catch(() => {
        settings = undefined
        return archiveSettingsOf(undefined)
    }))

// Every .win tab in this browser's own windows, told something
const messageWinTabs = async (message: Record<string, unknown>) => {
    const tabs = await api.tabs.query({ url: WIN_TAB_PATTERNS }).catch(() => [] as chrome.tabs.Tab[])
    for (const t of tabs) {
        if (t.id == null || isOtherIdentity(t)) continue
        api.tabs.sendMessage(t.id, message).catch(() => {})
    }
}

// .win tabs hear of a change: their savers stop when it's turned off or cleared, and
// start when it's on. Content scripts don't watch storage themselves.
export const archiveSettingsChanged = (changes: Record<string, chrome.storage.StorageChange>) => {
    if (!(ARCHIVE_SETTINGS_KEY in changes)) return
    const was = archiveSettingsOf(changes[ARCHIVE_SETTINGS_KEY].oldValue)
    const now = archiveSettingsOf(changes[ARCHIVE_SETTINGS_KEY].newValue)
    settings = Promise.resolve(now)
    if (!now.on && Object.keys(tabPosts).length) {
        // Nothing is kept of where tabs went while it's off
        tabPosts = {}
        keepTabPosts()
    }
    if (was.on === now.on && was.resetAt === now.resetAt) return
    messageWinTabs({ action: ARCHIVE_CHANGED, on: now.on, reset: now.resetAt !== was.resetAt })
}

// --- What a page may send ---

// Names are letters, digits, _ and -, in any position (measured up to 20 long,
// some starting with - or _); communities the same
const AUTHOR = /^[A-Za-z0-9_-]{1,32}$/
const COMMUNITY = /^[A-Za-z0-9_-]{1,64}$/
const SITE_START = Date.UTC(2019, 0, 1)
const isId = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0
export const isPageComment = (c: any, now: number): c is PageComment =>
    !!c &&
    typeof c === 'object' &&
    isId(c.id) &&
    c.uuid === idToUuid(c.id) &&
    isId(c.post) &&
    c.postUuid === idToUuid(c.post) &&
    (c.parent === 0 || isId(c.parent)) &&
    typeof c.community === 'string' &&
    COMMUNITY.test(c.community) &&
    typeof c.author === 'string' &&
    AUTHOR.test(c.author) &&
    typeof c.created === 'number' &&
    c.created >= SITE_START &&
    c.created <= now + DAY_MS &&
    Number.isSafeInteger(c.score) &&
    Math.abs(c.score) < 1e9 &&
    typeof c.edited === 'boolean' &&
    typeof c.text === 'string' &&
    c.text.trim() !== '' &&
    c.text.length <= MAX_KEPT_TEXT &&
    typeof c.seen === 'number' &&
    Number.isFinite(c.seen)
const isIds = (ids: unknown): ids is number[] => Array.isArray(ids) && ids.length <= MAX_ASKED && ids.every(isId)
const isAsks = (asks: unknown): asks is CopyAsk[] =>
    Array.isArray(asks) &&
    asks.length <= MAX_ASKED &&
    asks.every(
        a =>
            !!a &&
            typeof a === 'object' &&
            isId(a.id) &&
            typeof a.edited === 'boolean' &&
            (SHOWN_SOURCES.includes(a.source) || a.source === DELETED_SOURCE),
    )

// What each tab asked about in the minute so far. Kept in memory: a worker that
// stops only starts a tab's minute over.
type Minute = { since: number; count: number }
const asked = new Map<number, Minute>()
const takeAsks = (tabId: number, wanted: number, now: number) => {
    let minute = asked.get(tabId)
    if (!minute || !isFresh(minute.since, MINUTE_MS, now)) asked.set(tabId, (minute = { since: now, count: 0 }))
    const granted = Math.max(0, Math.min(wanted, ASKED_PER_MINUTE - minute.count))
    minute.count += granted
    return granted
}

// The store's writes, one after another, each reading the switch and the reset time
// in its turn, so a save asked for after a Clear reads the time of the Clear before
// it writes
let storeTurn: Promise<unknown> = Promise.resolve()
const inTurn = <T>(task: () => Promise<T>): Promise<T> => {
    const run = storeTurn.then(task)
    storeTurn = run.catch(() => {})
    return run
}

const isQuotaError = (e: unknown) => (e as { name?: string } | null)?.name === 'QuotaExceededError'

// A full disk, or the browser's share of it: the oldest fifth goes, once. Until a
// save gets through again, a later failure makes no more room, since the disk is
// full for other reasons and pruning again would only empty the archive. Kept in
// storage, as Chrome's worker stops between saves.
let roomMade: Promise<boolean> | undefined
const wasRoomMade = () =>
    (roomMade ??= localRead<boolean>(ROOM_MADE_KEY, false).then(
        made => made === true,
        () => false,
    ))
const makeRoomOnce = async (): Promise<boolean> => {
    if (await wasRoomMade()) return false
    roomMade = Promise.resolve(true)
    await api.storage.local.set({ [ROOM_MADE_KEY]: true }).catch(() => {})
    const { bytes } = await archiveUsage()
    await pruneArchive((await currentSettings()).days, Math.floor(bytes * 0.8), Date.now())
    return true
}
const roomFound = async () => {
    if (!(await wasRoomMade())) return
    roomMade = Promise.resolve(false)
    await api.storage.local.remove(ROOM_MADE_KEY).catch(() => {})
}

// The cap holds between the daily prunes too: a page can send large comments faster
// than a day. Checked from the stored totals, at most once a minute.
let capCheckedAt = -Infinity
const keepUnderCap = async (now: number) => {
    if (isFresh(capCheckedAt, MINUTE_MS, now)) return
    capCheckedAt = now
    if ((await archiveUsage()).bytes > _archiveLimits.capBytes) {
        await pruneArchive((await currentSettings()).days, _archiveLimits.capBytes, now)
    }
}

// --- The day's line ---

// What the daily log line says, gathered over the day: whether saves worked or
// failed, how many copies were shown (counted to 10, the top bucket), and whether a
// removal by a source not on the list held one back. Never how many comments were
// kept, which says how much someone reads, and never an id, a name, a community or
// a thread. Written only when one of these changes, a few times a day at most.
interface Day {
    saved: boolean
    failed: boolean
    shown: number
    held: boolean
}
const dayOf = (stored: unknown): Day => {
    const d = (stored && typeof stored === 'object' ? stored : {}) as Partial<Day>
    return {
        saved: d.saved === true,
        failed: d.failed === true,
        shown: Math.min(10, Math.max(0, Number(d.shown) || 0)),
        held: d.held === true,
    }
}
const noteDay = (change: { saved?: true; failed?: true; shown?: number; held?: true }) =>
    locked(DAY_KEY, async () => {
        const was = dayOf(await localRead<unknown>(DAY_KEY, null))
        const next: Day = {
            saved: was.saved || change.saved === true,
            failed: was.failed || change.failed === true,
            shown: Math.min(10, was.shown + (change.shown || 0)),
            held: was.held || change.held === true,
        }
        if (JSON.stringify(next) !== JSON.stringify(was)) await api.storage.local.set({ [DAY_KEY]: next })
    }).catch(() => {})
export const dayLine = (d: Day): string =>
    'personal archive: ' +
    (d.saved && d.failed
        ? 'saving worked, with some saves failing'
        : d.saved
          ? 'saving worked'
          : d.failed
            ? 'saving failed'
            : 'nothing saved') +
    `, copies shown: ${d.shown === 0 ? 'none' : d.shown < 10 ? '1 to 9' : '10 or more'}` +
    (d.held ? ', some held back for an unknown removal source' : '')

// --- The messages ---

const FORBIDDEN = { ok: false, error: 'forbidden' }

export const handleArchiveMessage = async (request: any, rawSender: chrome.runtime.MessageSender | undefined) => {
    const sender = senderOf(rawSender)
    const action = request?.action
    if (!sender) return FORBIDDEN
    if ('extensionPage' in sender) return extensionPageMessage(action, request)
    if (!ARCHIVE_PAGE_ACTIONS.includes(action)) return FORBIDDEN
    const { tab, url } = sender
    const now = Date.now()
    // Each message says where its tab is
    await noteTabAddress(tab, tab.url, now)
    if (!(await currentSettings()).on) return { ok: false, error: 'off' }
    if (action === ARCHIVE_STATE) return { ok: true, on: true }
    if (action === ARCHIVE_SAVE) return save(tab, url, request.comments)
    if (action === ARCHIVE_SHOW) {
        const { post, asks } = request
        // Only for the thread the page shows
        if (!isId(post) || !isAsks(asks) || !showsPost(tab, url, post)) return FORBIDDEN
        if (request.held === true) noteDay({ held: true })
        const granted = takeAsks(tab.id, asks.length, now)
        const taken = asks.slice(0, granted)
        const copies = granted ? await shownCopies(post, taken, now) : []
        if (copies.length) noteDay({ shown: copies.length })
        // Comments their authors deleted: a copy that never showed as removed goes
        const deleted = taken.filter(a => a.source === DELETED_SOURCE).map(a => a.id)
        if (deleted.length) await dropAndTell(post, deleted, true)
        return { ok: true, copies, later: asks.slice(granted) }
    }
    if (action === ARCHIVE_DROP) {
        const { post, ids } = request
        // By the page of their thread, or one the site moved on from
        if (!isId(post) || !isIds(ids) || !threadsFor(tab, url, now).includes(post)) return FORBIDDEN
        return { ok: true, dropped: await dropAndTell(post, ids) }
    }
    return FORBIDDEN
}

const extensionPageMessage = async (action: unknown, request: any) => {
    if (action === ARCHIVE_USAGE) {
        const now = await currentSettings()
        // Never turned on: no database to open, so none is made. A store that can't
        // be read leaves the counts unknown, and the switch and Clear still answer.
        const usage =
            !now.on && !now.resetAt
                ? { comments: 0, bytes: 0 }
                : await archiveUsage().catch(() => ({ comments: null, bytes: null }))
        return { ok: true, ...usage, settings: now }
    }
    if (action === ARCHIVE_SET) {
        const changes = {
            ...(typeof request?.on === 'boolean' && { on: request.on as boolean }),
            ...(ARCHIVE_DAYS.includes(request?.days) && { days: request.days as number }),
            ...(request?.answered === true && { answered: true as const }),
        }
        const next = await inTurn(async () => {
            const written = await setArchiveSettings(changes)
            settings = Promise.resolve(written)
            return written
        })
        if ('on' in changes) await logEvent(`personal archive: turned ${next.on ? 'on' : 'off'}`).catch(() => {})
        return { ok: true, settings: next }
    }
    if (action === ARCHIVE_CLEAR) {
        const cleared = await inTurn(async () => {
            const was = await currentSettings()
            // Never turned on: nothing to clear, and no database to make
            if (!was.on && !was.resetAt) return false
            try {
                settings = Promise.resolve(await setArchiveSettings({ cleared: true }))
            } catch {
                // The copies go even if the setting's write failed, and the setting is
                // read afresh
                settings = undefined
            }
            await clearArchive()
            return true
        })
        if (cleared) await logEvent('personal archive: cleared').catch(() => {})
        return { ok: true }
    }
    return FORBIDDEN
}

const save = async (tab: chrome.tabs.Tab & { id: number }, url: string, comments: unknown) => {
    if (!Array.isArray(comments) || comments.length > MAX_SAVE_BATCH) return FORBIDDEN
    const at = Date.now()
    const threads = threadsFor(tab, url, at)
    // The reader's own comments are GhostedWatch's other business, not the archive's
    const own = (await getAuth().catch(() => null))?.user?.toLowerCase()
    const attempt = () =>
        inTurn(async () => {
            const { on, resetAt } = await currentSettings()
            // Not a comment's shape, or of a thread this page or tab didn't show, or
            // read before it was last turned off or cleared, or claiming a later time
            // than now, or the reader's own: dropped, and the rest kept
            const fit = (comments as unknown[]).filter(
                (c): c is PageComment =>
                    on &&
                    isPageComment(c, at) &&
                    threads.includes(c.post) &&
                    c.seen >= resetAt &&
                    c.seen <= at + MINUTE_MS &&
                    c.author.toLowerCase() !== own,
            )
            if (!fit.length) return 0
            const saved = await keepComments(fit, _archiveLimits.threadBytes)
            await keepUnderCap(at)
            return saved
        })
    try {
        const kept = await attempt().catch(async e => {
            // Out of room: room is made once, and the batch tried again
            if (!isQuotaError(e) || !(await inTurn(makeRoomOnce).catch(() => false))) throw e
            return attempt()
        })
        // Only a save that wrote got through: one that kept nothing says nothing of room
        if (kept) {
            roomFound().catch(() => {})
            noteDay({ saved: true })
        }
        return { ok: true, kept }
    } catch {
        noteDay({ failed: true })
        return { ok: false, error: 'not saved' }
    }
}

// What a page gets of the copies it shows: never the reader's own
const shownCopies = async (post: number, asks: CopyAsk[], now: number): Promise<ShownCopy[]> => {
    const own = (await getAuth().catch(() => null))?.user?.toLowerCase()
    return (await inTurn(() => showCopies(post, asks, now)))
        .filter(kept => kept.author.toLowerCase() !== own)
        .map(({ id, author, text, readAt, created, score, edited, removedBy }) => ({
            id,
            author,
            text,
            readAt,
            created,
            score,
            edited,
            ...(removedBy && { removedBy }),
        }))
}

// Drops the copies (of deleted comments, those that never showed as removed), and a
// page showing one of them, in any tab, takes it down. Returns how many it dropped.
const dropAndTell = async (post: number, ids: number[], deleted = false) => {
    const dropped = await inTurn(() => dropCopies(post, ids, deleted))
    if (dropped.length) await messageWinTabs({ action: ARCHIVE_DROPPED, post, ids: dropped })
    return dropped.length
}

// Once a day, on the check alarm: comments past their days and over the cap go, and
// the day's line is written. The day's start is kept before the prune runs, so a
// prune that fails or stops the worker isn't tried again at every tick. It keeps
// pruning while off, until the copies age out or are cleared.
export const pruneArchiveDaily = async (now = Date.now()) => {
    const { on, days, resetAt } = await currentSettings()
    // Never turned on: nothing to prune, and no database to make
    if (!on && !resetAt) return
    const prunedAt = Number(await localRead<number>(PRUNED_AT_KEY, 0)) || 0
    if (isFresh(prunedAt, DAY_MS, now)) return
    await api.storage.local.set({ [PRUNED_AT_KEY]: now })
    try {
        await inTurn(() => pruneArchive(days, _archiveLimits.capBytes, now))
    } catch (e) {
        await logEvent(
            `personal archive: the daily prune failed (${String((e as { name?: string })?.name || e)})`,
        ).catch(() => {})
    }
    const day = await locked(DAY_KEY, async () => {
        const was = dayOf(await localRead<unknown>(DAY_KEY, null))
        await api.storage.local.remove(DAY_KEY)
        return was
    }).catch(() => dayOf(null))
    // A first prune follows a turn-on, with no day behind it yet
    if (on && prunedAt) await logEvent(dayLine(day)).catch(() => {})
}

export const _resetArchiveBackground = () => {
    tabPosts = {}
    tabPostsLoaded = undefined
    settings = undefined
    asked.clear()
    storeTurn = Promise.resolve()
    capCheckedAt = -Infinity
    roomMade = undefined
}
