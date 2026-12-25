import type { CommentStatus, ItemType } from './win-api'
import { DEFAULT_ORIGIN, isInterval } from './common'
import api from './api'
import { ARCHIVE_DAYS, ARCHIVE_DAYS_BEFORE, ARCHIVE_DEFAULT_DAYS } from './archive-messages'

// Storage layout. Only tiny `options` lives in chrome.storage.sync — sync has an
// 8KB-per-item limit, and the removed/changes maps (which hold recovered text)
// blow past it. Everything else uses chrome.storage.local (10MB, no per-item cap).
//   local.removed, local.changes, local.own_items, local.notified_ids,
//   local.notif_targets, local.tab_focus, local.last_*, local.backfilled_users,
//   local.deep_checked, local.auth, local.session_checks, local.login_lost,
//   local.login_alert_at, local.no_answer_since
//   sync.options

// One of the user's own comments we've seen (via post-time capture or the
// authenticated profile poll), plus the state needed to detect a removal.
export interface OwnItem {
    id: number
    uuid: string
    type: ItemType
    title: string // post title (posts only)
    post_id: number // numeric post id; used to build permalinks / fetch the thread
    post_uuid: string // base62 post id; used to build permalinks
    community: string
    created: number
    // best-known text: captured at post time, or recovered later. '' if unknown.
    text: string
    // last observed removal state from the profile poll
    is_removed: boolean
    removal_source: string
    // consecutive removed observations, for confirmation before alerting
    removal_count: number
    // consecutive visible observations while recorded-removed, for confirming a
    // re-approval (symmetric with removal_count — see applyProfileObservation)
    visible_count: number
    // whether this removal has already been recorded + notified
    recorded: boolean
    // the profile calls it removed, but others can still see it (unrecordRemoval)
    still_public?: boolean
    // whose it is, by the check that read it last, or because only one account was used here
    // before another one logged in (markAccount)
    account?: string
}

export interface RemovedRecord {
    id: number
    uuid: string
    type: ItemType
    post_uuid: string
    community: string
    title: string
    text: string
    text_loading: boolean // true while we still need to recover the content
    status: CommentStatus
    removal_source: string
    created: number // when the item was posted (ms); for the created→removed interval
    observed_utc: number // when the removal was observed (ms)
    unseen: boolean
    // 'own' (default) = your own content; 'other' = someone else's comment you chose
    // to watch — those carry the author so the UI can attribute them.
    source?: 'own' | 'other'
    author?: string
    // your own: whose it is (see OwnItem)
    account?: string
    // set when a recorded removal later becomes visible again (re-approved); ms
    reapproved_utc?: number
    // set by the anonymous public-view audit:
    audited?: boolean // we've checked what a logged-out visitor sees
    hidden?: boolean // others can't see the comment at all (vs. a removal placeholder)
    // text recoveries and public-view audits that came back empty or failed (poller.ts)
    text_attempts?: number
    audit_attempts?: number
    // found by a read of older pages (the first-run history scan, or the 6-hourly read
    // past page 1): observed_utc is when that read ran, not when the item was removed,
    // so timings leave it out, and lists show when it was posted instead
    backfill?: boolean
    // found by the first-run history scan itself, so it isn't news (from 0.0.11 on)
    first_check?: boolean
}

// Is a removal the user's own? Their own check records theirs. A watch can find one too:
// watching a whole thread takes in their comments there, and a removal the watch sees
// first is saved as watched, with their name as its author. That one is matched to the
// signed-in account, case aside, as the personal archive matches its copies (the user,
// 12-17). Before the first login it can't be told, and stays a watched one.
type Name = string | null | undefined
const sameName = (a: Name, b: Name): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase()
export const isOwnRecord = (r: Pick<RemovedRecord, 'source' | 'author' | 'account'>, user: Name): boolean =>
    r.source === 'other' ? sameName(r.author, user) : isAccounts(r, user)
// Your items and removals are the signed-in account's, apart from those noted as another
// one's
export const isAccounts = (i: { account?: string }, user: Name): boolean =>
    !i.account || !user || sameName(i.account, user)

// A post or comment authored by SOMEONE ELSE that the user chose to watch for removal.
// Unlike OwnItem (your own content, detected via the authenticated profile feed), these
// are detected from the public post thread — for a watched post, post.json returns the
// post's own is_removed; for a watched comment, it's in the thread's comment list. We
// keep the text we saw while it was still visible (so a later removal can show "here's
// what it said" — no /raw).
export interface OtherItem {
    id: number
    uuid: string
    type: ItemType
    post_id: number
    post_uuid: string
    author: string
    community: string
    created: number
    title: string // post title (posts only); '' for comments
    text: string // body text, captured while visible at watch time
    watched_at: number
    // detection state (same anti-flap hysteresis as OwnItem)
    is_removed: boolean
    removal_source: string
    removal_count: number
    visible_count: number
    recorded: boolean
    // whole-post watch: on a type:'post' item, also watch every comment in its thread
    watch_comments?: boolean
    // this comment was auto-added by a whole-post watch (vs. clicked individually);
    // removed when its parent whole-post watch is dropped
    auto?: boolean
    // a comment the user stopped watching inside a whole-post watch: kept, so the thread
    // watch doesn't add it back, but never checked or alerted on
    muted?: boolean
    // its author deleted it: settled. Its words are gone from here, and it's no removal,
    // unless a removal was recorded first: that stays a moderator's removal, words and all
    deleted?: boolean
    // a watched user's or feed's item missing from the listing: when its own page was
    // last read; cleared when the listing has it again
    checked_at?: number
}

export interface Options {
    interval: number // minutes
    watchButtons: boolean // show the in-page "Watch" buttons on posts/comments
    // 'each' = yours and others' in separate alerts; 'summary' = one alert for each
    // check; 'off' = none. The icon counts new removals either way.
    notifyMode: NotifyMode
}
export const NOTIFY_MODES = ['each', 'summary', 'off'] as const
export type NotifyMode = (typeof NOTIFY_MODES)[number]

export const INTERVAL_DEFAULT = 1
export const MAX_OWN = 500 // of each account's
export const MAX_REMOVED = 200 // of what you watch; yours have room of their own (capRemoved)
export const MAX_CHANGES = 100
// Watching other users' comments: cap how many can be watched, and how many distinct
// posts we'll fetch per cycle (each post = one request covering all watched comments
// in it). Beyond the per-cycle budget we round-robin so the site isn't hammered.
export const MAX_OTHER = 200
export const OTHER_POSTS_PER_CYCLE = 20
// a whole-post watch follows at most this many of a thread's comments
export const MAX_AUTO_PER_POST = 300
// and all whole-post watches together at most this many. An auto-added comment with its
// text is about 0.6 KB, and without this, 200 thread watches could hold 60,000 of them,
// far past Chrome's 10 MB storage.local quota, where every write to storage.local fails.
// 3,000 is about 2 MB, leaving room for full watch sources (50 × 200 items) and the rest.
export const MAX_AUTO_TOTAL = 3000
// Require this many consecutive "removed" observations before notifying, to ride
// out transient API failures / thread paging quirks.
export const REMOVAL_CONFIRM_THRESHOLD = 2
// Symmetrically, require this many consecutive "visible again" observations before
// declaring a recorded removal re-approved. This is the key anti-flap guard: a lone
// transient "looks visible" blip never fires a re-approval (and never resets the
// recorded state), so it can't cause remove/re-approve notification storms.
export const REAPPROVAL_CONFIRM_THRESHOLD = 2

export const DEFAULT_OPTIONS: Options = { interval: INTERVAL_DEFAULT, watchButtons: true, notifyMode: 'each' }

function localGet<T>(key: string, fallback: T): Promise<T> {
    return api.storage.local.get([key]).then(res => (res[key] as T) ?? fallback)
}
function localSet(obj: Record<string, unknown>): Promise<void> {
    return api.storage.local.set(obj).then(() => undefined)
}
function syncGet<T>(key: string, fallback: T): Promise<T> {
    return api.storage.sync.get([key]).then(res => (res[key] as T) ?? fallback)
}
function syncSet(obj: Record<string, unknown>): Promise<void> {
    return api.storage.sync.set(obj).then(() => undefined)
}

// One read-modify-write at a time per local key. Every write to storage.local happens
// in the background (pages and content scripts only read it, or ask the background by
// message), so queueing here keeps two writers from interleaving: a check cycle's write
// can't undo a watch or an unwatch that landed while it was busy.
const queues = new Map<string, Promise<unknown>>()
export function locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (queues.get(key) || Promise.resolve()).then(fn)
    queues.set(key, run.catch(() => undefined))
    return run
}

// --- auth (so the background can poll the API without an open tab) ---
// Captured by the content script from the site's localStorage when you have a .win
// tab open; the header tokens authenticate independently of cookies.
export interface Auth {
    user: string
    origin: string
    apiKey: string
    apiSecret: string
}
const usableAuth = (a: Auth | null | undefined): Auth | null => (a && a.user && a.origin && a.apiKey ? a : null)
export async function getAuth(): Promise<Auth | null> {
    return usableAuth(await localGet<Auth | null>('auth', null))
}
export function setAuth(auth: Auth): Promise<void> {
    // Track where the user is active so permalinks/notification targets use the
    // origin they actually logged into (patriots.win vs scored.co), not a default.
    // Queued with forgetAuth, so a session stored while a refused one is being
    // forgotten isn't wiped along with it. A login ends a loss, and what the last
    // session's tries got back says nothing of this one's.
    return locked('auth', async () => {
        const { user } = await getLogin()
        if (!sameName(user, auth.user)) await markAccount(user).catch(() => {})
        await localSet({ auth, last_origin: auth.origin, login_lost: null, no_answer_since: 0 })
    })
}
// Another account is logging in. Every check notes whose profile it read. What none has noted
// is from before 0.0.11, or was just posted: it's the one account's that was used here so
// far, and isn't counted as the new one's. After two or more it can't be told. Then it counts
// for whichever is logged in, as all of it did before 0.0.11, until a check reads it.
async function markAccount(last: string): Promise<void> {
    const checked = await localGet<Record<string, boolean>>('backfilled_users', {})
    const [user, ...others] = [last, ...Object.keys(checked)].filter(Boolean)
    if (!user || others.some(u => !sameName(u, user))) return
    await updateOwnItems(map => {
        for (const i of Object.values(map)) i.account ||= user
        return map
    })
    await updateRemoved(map => {
        for (const r of Object.values(map)) if (r.source !== 'other') r.account ||= user
    })
}
// The site refused the stored session: forget it, unless a newer one arrived meanwhile
// (any other key or secret), and note when and whose it was. The icon shows a "!" until
// you're logged in again (login.ts).
export function forgetAuth(refused: { apiKey: string; apiSecret: string }): Promise<void> {
    return locked('auth', async () => {
        const a = await localGet<Auth | null>('auth', null)
        if (a?.apiKey !== refused.apiKey || a?.apiSecret !== refused.apiSecret) return
        const lost: LoginLoss = { at: Date.now(), origin: a.origin, user: a.user }
        await localSet({ auth: null, login_lost: lost })
    })
}
// A login that was there and is gone. `alerted`: its one alert went out.
export interface LoginLoss {
    at: number
    origin: string
    user: string
    alerted?: boolean
}
// Your login, from what's stored: there, lost (the site refused it since), or never
// there. Someone who never logged in is never told that they're logged out. `user` and
// `origin` are the last known ones once it's lost.
export interface Login {
    state: 'in' | 'lost' | 'never'
    user: string
    origin: string
}
export const LOGIN_KEYS = ['auth', 'login_lost', 'last_origin', 'backfilled_users'] as const
export function loginOf(stored: Record<string, unknown>): Login {
    const auth = usableAuth(stored.auth as Auth | null)
    if (auth) return { state: 'in', user: auth.user, origin: auth.origin }
    const lost = stored.login_lost as LoginLoss | null | undefined
    const origin = lost?.origin || (stored.last_origin as string | undefined)
    // Versions before 0.0.11 noted no loss. Only a login stores last_origin, and only
    // its first check fills backfilled_users.
    const had = !!origin || Object.keys((stored.backfilled_users as object | undefined) || {}).length > 0
    return { state: had ? 'lost' : 'never', user: lost?.user || '', origin: origin || DEFAULT_ORIGIN }
}
export const getLogin = async (): Promise<Login> => loginOf(await api.storage.local.get([...LOGIN_KEYS]))
// Is an alert about a lost login due? One that is counts as sent from here on, before it
// shows, so a worker stopped in between can lose an alert but never repeat it. It waits
// until the login has stayed gone for `after`; each loss gets one; and however often the
// login comes and goes, none follows another within `every`.
export function takeLoginAlert(after: number, every: number, now = Date.now()): Promise<Login | null> {
    return locked('auth', async () => {
        const login = await getLogin()
        if (login.state !== 'lost') return null
        const was = await localGet<LoginLoss | null>('login_lost', null)
        const wasSent = await localGet<number>('login_alert_at', 0)
        // A loss from before 0.0.11 has no time, so it counts from now. A time ahead of
        // now is from a clock that was set back since: it counts as now too, or the wait
        // would last until the clock caught up.
        const at = Math.min(was?.at || now, now)
        const sent = Math.min(wasSent, now)
        const due = !was?.alerted && now - at >= after && (!sent || now - sent >= every)
        if (due || at !== was?.at || sent !== wasSent) {
            const lost: LoginLoss = { at, origin: login.origin, user: login.user, ...((due || was?.alerted) && { alerted: true }) }
            await localSet({ login_lost: lost, login_alert_at: due ? now : sent })
        }
        return due ? login : null
    })
}
// When the poller next asks the site whose session this is, per API key. Tabs signed in
// on two sites hand the stored session back and forth, and each session keeps its own
// turn. An entry that is already due means the same as none, so writes drop those.
export async function getSessionCheckDue(apiKey: string): Promise<number> {
    const due = await localGet<Record<string, number>>('session_checks', {})
    return due[apiKey] || 0
}
export function setSessionCheckDue(apiKey: string, at: number): Promise<void> {
    return locked('session_checks', async () => {
        const due = await localGet<Record<string, number>>('session_checks', {})
        const now = Date.now()
        for (const k of Object.keys(due)) if (!(due[k] > now)) delete due[k]
        due[apiKey] = at
        await localSet({ session_checks: due })
    })
}

// --- options ---
export async function getOptions(): Promise<Options> {
    const stored = await syncGet<Partial<Options>>('options', {})
    return { ...DEFAULT_OPTIONS, ...stored }
}
// Change some options in one queued read-modify-write. Only the background writes them:
// the options page asks by message, so a change made as its tab closes still gets saved.
// A value an option can't take is left out.
export function changeOptions(changes: Partial<Options>): Promise<Options> {
    return locked('options', async () => {
        const { interval, watchButtons, notifyMode } = changes
        const next: Options = {
            ...(await getOptions()),
            ...(isInterval(interval) && { interval }),
            ...(typeof watchButtons === 'boolean' && { watchButtons }),
            ...(notifyMode && NOTIFY_MODES.includes(notifyMode) && { notifyMode }),
        }
        await syncSet({ options: next })
        return next
    })
}

// --- own items (your authored posts/comments) ---
export function getOwnItems(): Promise<Record<string, OwnItem>> {
    return localGet<Record<string, OwnItem>>('own_items', {})
}
export function setOwnItems(map: Record<string, OwnItem>): Promise<void> {
    return localSet({ own_items: map })
}
// Change the own-items map in one queued read-modify-write; `fn` returns the map to store.
export function updateOwnItems(fn: (map: Record<string, OwnItem>) => Record<string, OwnItem>): Promise<void> {
    return locked('own_items', async () => setOwnItems(fn(await getOwnItems())))
}

// Record a post or comment captured at post time (gives us its text/title up front).
// A page reports your post or comment the moment you make it (inject.ts), so a real
// report is fresh and well-formed. Any script on the page can send one too, and items
// dated ahead would push real ones that no check has read yet out of the list (trimOwnItems
// keeps the newest MAX_OWN), so a report that isn't is dropped.
export const OWN_REPORT_WINDOW_MS = 60 * 60 * 1000
export function isFreshOwnReport(
    c: Pick<OwnItem, 'id' | 'uuid' | 'type' | 'created' | 'title' | 'text'>,
    now = Date.now(),
): boolean {
    return (
        Number.isSafeInteger(c.id) &&
        c.id > 0 &&
        typeof c.uuid === 'string' &&
        /^[A-Za-z0-9_-]{1,40}$/.test(c.uuid) &&
        (c.type === 'post' || c.type === 'comment') &&
        typeof c.created === 'number' &&
        Math.abs(now - c.created) <= OWN_REPORT_WINDOW_MS &&
        typeof c.title === 'string' &&
        c.title.length <= 1000 &&
        typeof c.text === 'string' &&
        c.text.length <= 100_000
    )
}

export function addOwnItem(
    c: Pick<OwnItem, 'id' | 'uuid' | 'type' | 'title' | 'post_id' | 'post_uuid' | 'community' | 'created' | 'text'>,
): Promise<void> {
    return updateOwnItems(map => {
        const key = String(c.id)
        if (map[key]) {
            if (c.text && !map[key].text) map[key].text = c.text
            if (c.title && !map[key].title) map[key].title = c.title
        } else {
            map[key] = { ...c, is_removed: false, removal_source: '', removal_count: 0, visible_count: 0, recorded: false }
        }
        return trimOwnItems(map)
    })
}

export function trimOwnItems(map: Record<string, OwnItem>): Record<string, OwnItem> {
    const newest = Object.values(map).sort((a, b) => b.created - a.created)
    return Object.fromEntries(newestOfEach(newest).map(i => [String(i.id), i]))
}
// The first MAX_OWN of each account's in a list, so one that posts a lot never pushes out
// another one's. Those not noted with an account have room of their own too.
function newestOfEach<T extends { account?: string }>(newest: T[]): T[] {
    const kept = new Map<string, number>()
    return newest.filter(i => {
        const whose = (i.account || '').toLowerCase()
        const n = (kept.get(whose) || 0) + 1
        kept.set(whose, n)
        return n <= MAX_OWN
    })
}

// --- other items (someone else's posts/comments the user chose to watch) ---
export function getOtherItems(): Promise<Record<string, OtherItem>> {
    return localGet<Record<string, OtherItem>>('other_items', {})
}
export function setOtherItems(map: Record<string, OtherItem>): Promise<void> {
    return localSet({ other_items: map })
}
// Change the watched-items map in one queued read-modify-write (`fn` edits it in place).
export function updateOtherItems(fn: (map: Record<string, OtherItem>) => void): Promise<void> {
    return locked('other_items', async () => {
        const map = await getOtherItems()
        fn(map)
        await setOtherItems(capOtherItems(map))
    })
}
// Cap the watches the user made at MAX_OTHER, newest first. The comments a whole-post
// watch added go with their post: they don't count toward the cap, so they can't push
// out a watch the user made (the post itself included), and they leave with it.
export function capOtherItems(map: Record<string, OtherItem>): Record<string, OtherItem> {
    const kept = new Set(
        Object.values(map)
            .filter(w => !w.auto)
            .sort((a, b) => b.watched_at - a.watched_at)
            .slice(0, MAX_OTHER)
            .map(w => w.id),
    )
    const out: Record<string, OtherItem> = {}
    for (const [k, w] of Object.entries(map)) if (kept.has(w.auto ? w.post_id : w.id)) out[k] = w
    return out
}
// Start watching a post or comment (captured from the visible page). For a post,
// `watch_comments` also watches every comment in its thread. Updates the flag if
// already watched (e.g. upgrading post-only → post + comments). An item that was
// already removed when the user clicked starts out recorded as removed: its next
// change is a re-approval, so an old removal isn't reported as a new one.
export function addOtherItem(
    c: Pick<
        OtherItem,
        'id' | 'uuid' | 'type' | 'post_id' | 'post_uuid' | 'author' | 'community' | 'created' | 'title' | 'text'
    > & { watch_comments?: boolean; is_removed?: boolean; removal_source?: string },
): Promise<void> {
    return updateOtherItems(map => {
        const key = String(c.id)
        const w = map[key]
        if (w) {
            // a Watch click on a comment a whole-post watch covers makes it the user's own watch
            w.auto = false
            w.muted = false
            if (c.watch_comments) w.watch_comments = true // upgrade to whole-post
        } else {
            const removed = c.is_removed === true
            map[key] = {
                ...c,
                watched_at: Date.now(),
                is_removed: removed,
                removal_source: c.removal_source || '',
                removal_count: 0,
                visible_count: 0,
                recorded: removed,
            }
        }
    })
}
export function removeOtherItem(id: number): Promise<void> {
    return updateOtherItems(map => {
        const w = map[String(id)]
        if (!w) return
        const parent = map[String(w.post_id)]
        if (w.type === 'comment' && parent?.type === 'post' && parent.watch_comments) {
            // its post's whole-thread watch would add it straight back: keep it, muted
            w.auto = true
            w.muted = true
            return
        }
        delete map[String(id)]
        // dropping a whole-post watch also drops the comments it auto-added
        if (w.type === 'post' && w.watch_comments) {
            for (const [k, v] of Object.entries(map)) if (v.auto && v.post_id === w.id) delete map[k]
        }
    })
}
// Toggle a watched post's "also watch every comment" flag in place. Turning it off
// drops the comments that whole-post watch had auto-added; turning it on lets the
// next cycle pick them up.
export function setWatchComments(id: number, watch_comments: boolean): Promise<void> {
    return updateOtherItems(map => {
        const w = map[String(id)]
        if (!w || w.type !== 'post') return
        w.watch_comments = watch_comments
        if (!watch_comments) {
            for (const [k, v] of Object.entries(map)) if (v.auto && v.post_id === w.id) delete map[k]
        }
    })
}
// How many more comments whole-post watches may add, across all threads (MAX_AUTO_TOTAL).
// At 0, a thread watch follows no new comments until one is dropped, which the Watching
// page and the in-page post menu say.
export function autoCommentRoom(map: Record<string, OtherItem>): number {
    return Math.max(0, MAX_AUTO_TOTAL - Object.values(map).filter(v => v.auto).length)
}
// The ids the in-page Watch buttons show as watched (muted comments aren't).
export function watchedIds(map: Record<string, OtherItem>): number[] {
    return Object.values(map)
        .filter(w => !w.muted)
        .map(w => w.id)
}
// Just the ids, for the content script to render each comment's button state.
export async function getOtherIds(): Promise<number[]> {
    return watchedIds(await getOtherItems())
}
// Round-robin cursor so we poll a different slice of watched posts each cycle.
export function getOtherCursor(): Promise<number> {
    return localGet<number>('watch_cursor', 0)
}
export function setOtherCursor(n: number): Promise<void> {
    return localSet({ watch_cursor: n })
}

// --- watch sources (a whole user's history, or a community feed) ---
// Each source is one polling unit (1 request/cycle): a user's public profile feed, or
// a community's NEW feed. We keep per-item state so removals are detected by diffing
// against what was visible last time (see runSourceCycle). `items` reuses OtherItem.
export interface WatchSource {
    key: string // 'user:<name>' or 'feed:<community>'
    kind: 'user' | 'feed'
    name: string // username or community
    added: number
    items: Record<string, OtherItem>
}
export const MAX_SOURCES = 50
export const MAX_SOURCE_ITEMS = 200
export const SOURCES_PER_CYCLE = 10
// An item missing from its source's listing is either removed or deleted by its author,
// and only its own page says which (runSourceCycle). At most this many such pages are
// read in one check; the rest wait for the next.
export const SOURCE_PAGE_READS_PER_CYCLE = 10
// While it stays missing and isn't a known removal, its page is read again this often, so
// a later removal is still found. A known removal's page is never read again: its author
// deleting it afterwards leaves it a moderator's removal (pageReadDue).
export const SOURCE_RECHECK_MS = 60 * 60 * 1000

export function sourceKey(kind: 'user' | 'feed', name: string): string {
    return `${kind}:${name.toLowerCase()}`
}
export function getSources(): Promise<Record<string, WatchSource>> {
    return localGet<Record<string, WatchSource>>('watch_sources', {})
}
export function setSources(map: Record<string, WatchSource>): Promise<void> {
    return localSet({ watch_sources: map })
}
// Change the sources map in one queued read-modify-write (`fn` edits it in place).
export function updateSources(fn: (map: Record<string, WatchSource>) => void): Promise<void> {
    return locked('watch_sources', async () => {
        const map = await getSources()
        fn(map)
        await setSources(map)
    })
}
export function addSource(kind: 'user' | 'feed', name: string): Promise<void> {
    return locked('watch_sources', async () => {
        const map = await getSources()
        const key = sourceKey(kind, name)
        if (!map[key]) {
            map[key] = { key, kind, name, added: Date.now(), items: {} }
            // cap: drop the oldest-added source if over the limit
            const entries = Object.values(map).sort((a, b) => b.added - a.added)
            const trimmed: Record<string, WatchSource> = {}
            for (const e of entries.slice(0, MAX_SOURCES)) trimmed[e.key] = e
            await setSources(trimmed)
        }
    })
}
export function removeSource(key: string): Promise<void> {
    return locked('watch_sources', async () => {
        const map = await getSources()
        if (map[key]) {
            delete map[key]
            await setSources(map)
        }
    })
}
export async function getSourceKeys(): Promise<string[]> {
    return Object.keys(await getSources())
}
export function getSourceCursor(): Promise<number> {
    return localGet<number>('source_cursor', 0)
}
export function setSourceCursor(n: number): Promise<void> {
    return localSet({ source_cursor: n })
}

// --- removed records ---
export function getRemoved(): Promise<Record<string, RemovedRecord>> {
    return localGet<Record<string, RemovedRecord>>('removed', {})
}
// Change the removed-records map in one queued read-modify-write. `fn` edits it in
// place and returns false when nothing changed (nothing is written then).
function updateRemoved(fn: (map: Record<string, RemovedRecord>) => boolean | void): Promise<void> {
    return locked('removed', async () => {
        const map = await getRemoved()
        if (fn(map) !== false) await localSet({ removed: map })
    })
}
export function addRemovedRecord(rec: RemovedRecord): Promise<void> {
    return locked('removed', async () => {
        const map = await getRemoved()
        map[String(rec.id)] = rec
        await localSet({ removed: capRemoved(map) })
    })
}
// The time a removal goes by: when it was found. One a read of older pages found was
// removed at some unknown time before that, so it goes by when it was posted.
export const foundTime = (r: Pick<RemovedRecord, 'backfill' | 'created' | 'observed_utc'>): number =>
    r.backfill && r.created ? r.created : r.observed_utc
// The newest of yours, as many as your items that are followed, and the newest MAX_REMOVED
// of what you watch, so a busy community never pushes yours out.
function capRemoved(map: Record<string, RemovedRecord>): Record<string, RemovedRecord> {
    const newest = Object.values(map).sort((a, b) => foundTime(b) - foundTime(a))
    const yours = newestOfEach(newest.filter(r => r.source !== 'other'))
    const watched = newest.filter(r => r.source === 'other').slice(0, MAX_REMOVED)
    return Object.fromEntries([...yours, ...watched].map(r => [String(r.id), r]))
}
// A watched item's removal record that still has its words, or isn't yet marked
// deleted: what forgetDeletedWords has left to do once its author deletes the item
export const keepsDeletedWords = (r: RemovedRecord | undefined): r is RemovedRecord =>
    !!r && r.source === 'other' && !(r.status === 'deleted' && !r.text && !r.title)
// Watched items their authors deleted while no removal stood: one re-approved since its
// removal was recorded, or one whose removal was recorded from an absence its page
// shows was a deletion. The record stays, marked deleted, without the words, which are
// never shown once an author deletes them. (A removal that stands when its author
// deletes the item keeps its record as it is.)
export function forgetDeletedWords(ids: number[]): Promise<void> {
    if (ids.length === 0) return Promise.resolve()
    return updateRemoved(map => {
        let changed = false
        for (const id of ids) {
            const r = map[String(id)]
            if (!keepsDeletedWords(r)) continue
            r.text = ''
            r.title = ''
            r.text_loading = false
            r.status = 'deleted'
            changed = true
        }
        return changed
    })
}
export function markAllRemovedSeen(): Promise<void> {
    return updateRemoved(map => {
        const unseen = Object.values(map).filter(r => r.unseen)
        for (const r of unseen) r.unseen = false
        return unseen.length > 0
    })
}
export async function getUnseenCount(): Promise<number> {
    const map = await getRemoved()
    return Object.values(map).filter(r => r.unseen).length
}
// How many times a record's text recovery or public-view audit may come back empty or
// fail before we stop asking (each try is a request to the site, once per cycle).
export const MAX_TEXT_ATTEMPTS = 5
export const MAX_AUDIT_ATTEMPTS = 5

// Removed items we haven't yet checked against the logged-out view, newest first, with
// the type so the poller can pick the right public endpoint (comment/thread vs post).
export async function getRemovedNeedingAudit(limit = 10): Promise<Array<{ id: number; type: ItemType }>> {
    const map = await getRemoved()
    return Object.values(map)
        .filter(r => !r.audited && !r.reapproved_utc)
        .sort((a, b) => b.observed_utc - a.observed_utc)
        .slice(0, limit)
        .map(r => ({ id: r.id, type: r.type === 'post' ? 'post' : 'comment' }))
}
// The public-view audit of a record failed again. After MAX_AUDIT_ATTEMPTS it counts as
// done (hidden stays unknown), so a gone thread isn't fetched every cycle forever.
export function noteAuditAttempt(id: number): Promise<void> {
    return updateRemoved(map => {
        const r = map[String(id)]
        if (!r) return false
        r.audit_attempts = (r.audit_attempts || 0) + 1
        if (r.audit_attempts >= MAX_AUDIT_ATTEMPTS) r.audited = true
    })
}
// A recorded removal became visible again. Keep it in history (so the lifecycle is
// shown) but stamp the re-approval time, flip its status to live, and mark it
// audited so it's neither re-audited nor highlighted in-page anymore.
export function markReapproved(id: number, ts: number): Promise<void> {
    return updateRemoved(map => {
        const r = map[String(id)]
        if (!r) return false
        r.reapproved_utc = ts
        r.status = 'live'
        r.audited = true
        r.unseen = true
    })
}
// Keep the removed records at what your profile says now. Each one's removal_source: fills
// it in for records that lack it (older ones, or ones first detected via blanked content),
// and follows a change, such as a "…Pending" source once the review is settled. And whose
// each one is.
export function fillRemoved(
    items: Array<{ id: number; is_removed: boolean; removal_source: string; account?: string }>,
): Promise<void> {
    if (items.length === 0) return Promise.resolve()
    return updateRemoved(map => {
        let changed = false
        for (const i of items) {
            const r = map[String(i.id)]
            if (!r) continue
            if (i.is_removed && i.removal_source && r.removal_source !== i.removal_source) {
                r.removal_source = i.removal_source
                changed = true
            }
            if (i.account && r.source !== 'other' && r.account !== i.account) {
                r.account = i.account
                changed = true
            }
        }
        return changed
    })
}
// Apply the result of the anonymous public-view audit.
export function setRemovedAudit(id: number, hidden: boolean): Promise<void> {
    return updateRemoved(map => {
        const r = map[String(id)]
        if (!r) return false
        r.audited = true
        r.hidden = hidden
    })
}
// False-positive correction: the comment is publicly visible after all. Drop the
// record and reset its tracked state so a genuine future removal still registers.
export async function unrecordRemoval(id: number): Promise<void> {
    await updateRemoved(map => {
        if (!map[String(id)]) return false
        delete map[String(id)]
    })
    await updateOwnItems(tracked => {
        const t = tracked[String(id)]
        if (t) {
            t.is_removed = false
            t.removal_count = 0
            t.recorded = false
            t.still_public = true
        }
        return tracked
    })
}
// ids of this account's removed COMMENTS whose text we never captured, newest first —
// candidates for author-view recovery via the authenticated comment/thread endpoint.
// Posts get their title/body from the profile feed directly, and other people's
// records, or another account's of yours, can't be recovered that way (it blanks their
// removed content), so all of those are left out, as is a record that has used up its tries.
export async function getRemovedMissingTextIds(user: string, limit = 10): Promise<number[]> {
    const map = await getRemoved()
    return Object.values(map)
        .filter(r => r.type !== 'post' && !r.text && r.source !== 'other' && isAccounts(r, user))
        .filter(r => (r.text_attempts || 0) < MAX_TEXT_ATTEMPTS)
        .sort((a, b) => b.observed_utc - a.observed_utc)
        .slice(0, limit)
        .map(r => r.id)
}
// A text recovery came back without the text. After MAX_TEXT_ATTEMPTS, stop asking and
// stop showing the record as loading.
export function noteTextAttempt(id: number): Promise<void> {
    return updateRemoved(map => {
        const r = map[String(id)]
        if (!r || r.text) return false
        r.text_attempts = (r.text_attempts || 0) + 1
        if (r.text_attempts >= MAX_TEXT_ATTEMPTS) r.text_loading = false
    })
}
export function setRemovedText(id: number, text: string): Promise<void> {
    return updateRemoved(map => {
        const r = map[String(id)]
        if (!r || r.text) return false
        r.text = text
        r.text_loading = false
    })
}

// --- change log ---
export interface ChangeEntry {
    id: number
    status: CommentStatus
    ts: number
    community: string
}
export function pushChange(entry: ChangeEntry): Promise<void> {
    return locked('changes', async () => {
        const log = await localGet<ChangeEntry[]>('changes', [])
        log.unshift(entry)
        await localSet({ changes: log.slice(0, MAX_CHANGES) })
    })
}
export function getChanges(): Promise<ChangeEntry[]> {
    return localGet<ChangeEntry[]>("changes", [])
}

// --- notify-once-ever guard ---
// Ids we've already fired a notification for. Persisted and never cleared, so a
// removal notifies exactly once even if its record is later dropped + re-detected
// (e.g. by the public-view audit) or the tracked map is reset.
export async function getNotifiedIds(): Promise<number[]> {
    return localGet<number[]>('notified_ids', [])
}
export function addNotifiedIds(ids: number[]): Promise<void> {
    return locked('notified_ids', async () => {
        const set = new Set(await getNotifiedIds())
        for (const id of ids) set.add(id)
        let arr = [...set]
        if (arr.length > 5000) arr = arr.slice(arr.length - 5000) // cap
        await localSet({ notified_ids: arr })
    })
}
// Clear the notify-once flag for ids (used on re-approval) so that if the same item
// is removed again later, that fresh removal notifies again.
export function removeNotifiedIds(ids: number[]): Promise<void> {
    return locked('notified_ids', async () => {
        const set = new Set(await getNotifiedIds())
        let changed = false
        for (const id of ids) changed = set.delete(id) || changed
        if (changed) await localSet({ notified_ids: [...set] })
    })
}

// --- notification click targets ---
// What a notification should open when clicked, keyed by notification id.
export interface NotifTarget {
    uuid: string
    post_uuid: string
    type: ItemType
}
export function setNotifTargets(id: string, targets: NotifTarget[]): Promise<void> {
    return locked('notif_targets', async () => {
        const m = await localGet<Record<string, NotifTarget[]>>('notif_targets', {})
        m[id] = targets
        const keys = Object.keys(m)
        if (keys.length > 30) delete m[keys[0]] // cap
        await localSet({ notif_targets: m })
    })
}
export async function getNotifTargets(id: string): Promise<NotifTarget[]> {
    const m = await localGet<Record<string, NotifTarget[]>>('notif_targets', {})
    return m[id] || []
}

// --- what a page an alert opened scrolls to (thread-note.ts) ---
// By tab, for the page the click opened: the page asks once, as soon as its comments
// show, and the entry goes. One never asked for goes after TAB_FOCUS_MS. Nothing goes in
// the page's address.
export const TAB_FOCUS_MS = 2 * 60 * 1000
const MAX_TAB_FOCUS = 20
interface TabFocus {
    targets: NotifTarget[]
    at: number
}
// A time ahead of now means the clock went back: that one counts as gone
const freshFocus = (f: TabFocus | undefined, now: number): f is TabFocus =>
    !!f && Array.isArray(f.targets) && now >= f.at && now - f.at < TAB_FOCUS_MS
export function setTabFocus(tabId: number, targets: NotifTarget[], now = Date.now()): Promise<void> {
    return locked('tab_focus', async () => {
        const m = await localGet<Record<string, TabFocus>>('tab_focus', {})
        // the newest, by when each was set (keys that are numbers list in number order)
        const kept = Object.entries(m)
            .filter(([tab, f]) => tab !== String(tabId) && freshFocus(f, now))
            .sort(([, a], [, b]) => a.at - b.at)
            .slice(-(MAX_TAB_FOCUS - 1))
        await localSet({ tab_focus: Object.fromEntries([...kept, [String(tabId), { targets, at: now }]]) })
    })
}
// The tab's targets, once: what it asked for goes, and so does anything gone stale
export function takeTabFocus(tabId: number, now = Date.now()): Promise<NotifTarget[]> {
    return locked('tab_focus', async () => {
        const m = await localGet<Record<string, TabFocus>>('tab_focus', {})
        const all = Object.entries(m)
        const kept = all.filter(([tab, f]) => tab !== String(tabId) && freshFocus(f, now))
        if (kept.length !== all.length) await localSet({ tab_focus: Object.fromEntries(kept) })
        const mine = m[String(tabId)]
        return freshFocus(mine, now) ? mine.targets : []
    })
}

// --- misc local state ---
export function getLoggedInUser(): Promise<string> {
    return localGet<string>('last_logged_in_user', '')
}
export function setLoggedInUser(user: string): Promise<void> {
    return localSet({ last_logged_in_user: user })
}
// the .win origin where the user is active/logged in (for permalinks + context)
export function getLastOrigin(): Promise<string> {
    return localGet<string>('last_origin', DEFAULT_ORIGIN)
}
export function setLastOrigin(origin: string): Promise<void> {
    return localSet({ last_origin: origin })
}
// When a check last read past the first page of a user's profile (poller.ts: every 6
// hours it reads the next three too). The first-run scan counts.
export async function getDeepCheckedAt(user: string): Promise<number> {
    return (await localGet<Record<string, number>>('deep_checked', {}))[user] || 0
}
export function setDeepCheckedAt(user: string, at: number): Promise<void> {
    return locked('deep_checked', async () => {
        const m = await localGet<Record<string, number>>('deep_checked', {})
        m[user] = at
        await localSet({ deep_checked: m })
    })
}
// Whether we've done the one-time full-history backfill for a user. After that, checks
// read the first page of their profile, and every 6 hours the three after it.
export async function isBackfilled(user: string): Promise<boolean> {
    const m = await localGet<Record<string, boolean>>('backfilled_users', {})
    return !!m[user]
}
export function markBackfilled(user: string): Promise<void> {
    return locked('backfilled_users', async () => {
        const m = await localGet<Record<string, boolean>>('backfilled_users', {})
        m[user] = true
        await localSet({ backfilled_users: m })
    })
}
// A check of your own posts and comments finished, so the site answered
export function setLastCheck(ts: number): Promise<void> {
    return locked('last_check', () => localSet({ last_check: ts, no_answer_since: 0 }))
}
export function getLastCheck(): Promise<number> {
    return localGet<number>('last_check', 0)
}
// The site didn't answer a check: since when, for the popup. The first try of a run
// counts, unless the clock was set back since.
export function noteNoAnswer(now = Date.now()): Promise<void> {
    return locked('last_check', async () => {
        const since = await localGet<number>('no_answer_since', 0)
        if (!since || since > now) await localSet({ no_answer_since: now })
    })
}
// last time the alarm actually fired — used by the alarm watchdog
export function setLastAlarm(ts: number): Promise<void> {
    return localSet({ last_alarm: ts })
}
export function getLastAlarm(): Promise<number> {
    return localGet<number>('last_alarm', 0)
}

// --- the personal archive's settings (archive-*.ts) ---
// Kept in this browser only, apart from the synced options. Only the background
// writes them, under its lock: the options and welcome pages ask by message, and
// read them here. resetAt is when it was last turned off or cleared, so a batch read
// before then is refused.
//
// Copies are kept 30 days for whoever turns them on from 0.0.11 on (the user, 12-21).
// Versions before kept them 7, and stored that 7 whether or not it was picked. Copies
// that are on, or were, keep the days they had, and turning them on again starts at 30
// unless the days were picked: `picked`, noted from 0.0.11 on, or a 30 or 90 from before.
export const ARCHIVE_SETTINGS_KEY = 'personal_archive'
export interface ArchiveSettings {
    on: boolean
    days: number
    resetAt: number
    picked: boolean
}
const daysFromNow = (days: number) => (days === ARCHIVE_DAYS_BEFORE ? ARCHIVE_DEFAULT_DAYS : days)
export const archiveSettingsOf = (stored: unknown): ArchiveSettings => {
    const s = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>
    const on = s.on === true
    const resetAt = Number(s.resetAt) || 0
    const picked = s.picked === true
    const days = ARCHIVE_DAYS.includes(s.days as number) ? (s.days as number) : ARCHIVE_DAYS_BEFORE
    // never on: no copies to keep to the days they had
    return { on, days: on || resetAt || picked ? days : daysFromNow(days), resetAt, picked }
}
export const getArchiveSettings = async (): Promise<ArchiveSettings> =>
    archiveSettingsOf(await localGet<unknown>(ARCHIVE_SETTINGS_KEY, null))
export function setArchiveSettings(
    changes: { on?: boolean; days?: number; cleared?: true },
    now = Date.now(),
): Promise<ArchiveSettings> {
    return locked(ARCHIVE_SETTINGS_KEY, async () => {
        const was = await getArchiveSettings()
        const off = (changes.on === false && was.on) || changes.cleared === true
        const next = archiveSettingsOf({
            ...was,
            ...(changes.on !== undefined && { on: changes.on }),
            ...(changes.on && !was.on && !was.picked && { days: daysFromNow(was.days) }),
            ...(changes.days !== undefined && { days: changes.days, picked: true }),
            ...(off && { resetAt: now }),
        })
        await localSet({ [ARCHIVE_SETTINGS_KEY]: next })
        return next
    })
}
