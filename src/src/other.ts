// Detection for comments authored by OTHER users that the viewer chose to watch.
// Unlike your own content (detected via the authenticated profile feed), these are
// detected from the PUBLIC post thread — the same anonymous `post/post.json` call the
// site makes to render a thread. One request per watched post returns the whole
// comment tree (removed comments included, with is_removed/removal_source), so we
// batch by post rather than per comment. No /raw, no recovery of others' content: we
// only read removal *status* and reuse the text we captured while it was visible.
import { apiGet, idToUuid, normalizeProfileComment, type ItemType } from './win-api'
import { foldRemoval } from './monitoring'
import { isAuthorDeletion } from './removal-sources'
import {
    getOtherItems,
    updateOtherItems,
    addOtherItem,
    getRemoved,
    addRemovedRecord,
    forgetDeletedWords,
    keepsDeletedWords,
    markReapproved,
    getNotifiedIds,
    addNotifiedIds,
    removeNotifiedIds,
    pushChange,
    getUnseenCount,
    getOtherCursor,
    setOtherCursor,
    OTHER_POSTS_PER_CYCLE,
    MAX_AUTO_PER_POST,
    MAX_AUTO_TOTAL,
    getSources,
    updateSources,
    getSourceCursor,
    setSourceCursor,
    SOURCES_PER_CYCLE,
    MAX_SOURCE_ITEMS,
    SOURCE_PAGE_READS_PER_CYCLE,
    SOURCE_RECHECK_MS,
    type OtherItem,
    type RemovedRecord,
    type WatchSource,
} from './storage'
import { setUnseenBadge } from './common'
import { note, idList } from './diaglog'

// Capture a post/comment the user just clicked Watch on. Given only the ids from the
// page, fetch the public thread once to fill in author/title/text/created accurately
// (no fragile DOM scraping), then store it. Best-effort: still watches if the fetch fails.
export async function watchOtherFromPage(
    origin: string,
    item: {
        id: number
        uuid: string
        type: ItemType
        post_id: number
        post_uuid: string
        watch_comments?: boolean // post only: also watch every comment in the thread
        removed?: boolean // the page showed it as removed when the user clicked Watch
    },
): Promise<void> {
    let author = ''
    let community = ''
    let created = 0
    let title = ''
    let text = ''
    let isRemoved = false
    let removalSource = ''
    try {
        const data = await apiGet<{ posts?: any[]; comments?: any[] }>(
            origin,
            `post/post.json?id=${item.post_id}&comments=true`,
        )
        community = (data?.posts && data.posts[0]?.community) || ''
        const subject =
            item.type === 'post'
                ? (data?.posts || []).find((p: any) => p.id === item.id) || data?.posts?.[0]
                : (data?.comments || []).find((c: any) => c.id === item.id)
        // a subject its author deleted keeps no words
        if (subject && !isAuthorDeletion(subject)) {
            author = subject.author || ''
            created = subject.created || 0
            title = item.type === 'post' ? subject.title || '' : ''
            text = subject.raw_content || subject.content || ''
            // Already removed, as the page showed when the user clicked: the tooltip told
            // them this watch alerts on a re-approval, so the removal isn't news.
            isRemoved = item.removed === true && subject.is_removed === true
            removalSource = subject.removal_source || ''
        }
    } catch {
        /* best-effort — watch with what we have */
    }
    await addOtherItem({
        id: item.id,
        uuid: item.uuid,
        type: item.type,
        post_id: item.post_id,
        post_uuid: item.post_uuid,
        author,
        community,
        created,
        title,
        text,
        watch_comments: item.watch_comments,
        is_removed: isRemoved,
        removal_source: removalSource,
    })
}

export type OtherObservation = 'live' | 'removed' | 'deleted' | 'absent' | 'unknown'

// What the site's data says about one item: its author deleted it (asked first, as a
// deletion can carry is_removed too), it's removed, or it's live.
export function observe(item: { is_removed?: unknown; is_deleted?: unknown; removal_source?: unknown }): 'deleted' | 'removed' | 'live' {
    return isAuthorDeletion(item) ? 'deleted' : item.is_removed === true ? 'removed' : 'live'
}

// Pure transition for one watched-comment observation (unit-tested). 'unknown'
// (incomplete tree / fetch failed) is inconclusive and changes nothing. 'deleted' (its
// author deleted it) is no removal and no re-approval, and nothing is alerted: the words
// go, at once, unless a removal was recorded first. That one stays a moderator's
// removal, words and all, and any re-approval streak ends there.
export function applyOtherObservation(
    prev: OtherItem,
    observed: OtherObservation,
    removalSource = '',
): { next: OtherItem; newlyRemoved: boolean; newlyReapproved: boolean } {
    if (observed === 'unknown') return { next: prev, newlyRemoved: false, newlyReapproved: false }
    if (observed === 'deleted') {
        const next: OtherItem = prev.recorded
            ? { ...prev, deleted: true, is_removed: true, visible_count: 0 }
            : { ...prev, text: '', title: '', deleted: true, is_removed: false, removal_count: 0, visible_count: 0 }
        return { next, newlyRemoved: false, newlyReapproved: false }
    }
    const observedRemoved = observed === 'removed' || observed === 'absent'
    const f = foldRemoval(prev, observedRemoved)
    const next: OtherItem = {
        ...prev,
        is_removed: f.next.is_removed,
        removal_count: f.next.removal_count,
        visible_count: f.next.visible_count,
        recorded: f.next.recorded,
        removal_source: removalSource || prev.removal_source,
    }
    return { next, newlyRemoved: f.newlyRemoved, newlyReapproved: f.newlyReapproved }
}

interface RemovableItem {
    id: number
    uuid?: string
    is_removed?: boolean
    is_deleted?: boolean
    removal_source?: string
    author?: string
    created?: number
    raw_content?: string
    content?: string
}

// Build an OtherItem for a comment discovered inside a whole-watched post's thread.
function autoComment(c: RemovableItem, post: OtherItem): OtherItem {
    return {
        id: c.id,
        uuid: c.uuid || idToUuid(c.id),
        type: 'comment',
        post_id: post.id,
        post_uuid: post.post_uuid,
        author: c.author || '',
        community: post.community,
        created: c.created || 0,
        title: '',
        text: c.raw_content || c.content || '',
        watched_at: Date.now(),
        is_removed: false,
        removal_source: '',
        removal_count: 0,
        visible_count: 0,
        recorded: false,
        auto: true,
    }
}
interface PostThreadResponse {
    posts?: RemovableItem[] // the post itself carries its own removal state
    comments?: RemovableItem[]
    has_more_entries?: boolean
    // an answer that's no thread: { status: false, error: '…' }
    status?: unknown
    error?: unknown
}

// Collects what one cycle confirmed, for commitOutcomes.
interface Outcomes {
    alreadyRemoved: Record<string, RemovedRecord>
    removed: Array<{ w: OtherItem; hidden: boolean }>
    reapproved: OtherItem[]
    // ids its author deleted while not recorded as removed, whose removal record (one
    // since re-approved) still has its words: the record loses them
    deleted: number[]
}

// Fold one observation of a watched item into `items` and collect a confirmed
// removal/re-approval. A re-approval counts even without a removal record: an item that
// was already removed when we started watching it starts out recorded, and its coming
// back is exactly what that watch waits for. Muted items are neither checked nor alerted.
function foldInto(
    items: Record<string, OtherItem>,
    w: OtherItem,
    observed: OtherObservation,
    src: string,
    out: Outcomes,
    folded: Set<number>,
): void {
    folded.add(w.id)
    const prevRec = out.alreadyRemoved[String(w.id)]
    if (observed === 'deleted') {
        // even a muted item gives up the words its author deleted, once: a record
        // already without them isn't noted again at every check. A recorded removal
        // keeps its words, and so does its record.
        items[String(w.id)] = applyOtherObservation(w, 'deleted').next
        if (!w.recorded && keepsDeletedWords(prevRec)) out.deleted.push(w.id)
        return
    }
    if (w.muted) return
    const r = applyOtherObservation(w, observed, src)
    items[String(w.id)] = r.next
    if (r.newlyRemoved && (!prevRec || prevRec.reapproved_utc)) {
        out.removed.push({ w: r.next, hidden: observed === 'absent' })
    } else if (r.newlyReapproved && !prevRec?.reapproved_utc) {
        out.reapproved.push(r.next)
    }
}

// Fold one fetched thread into the watched-items map: every watched item in the post,
// plus, for a whole-post watch, every comment in the thread.
function foldThread(map: Record<string, OtherItem>, postId: number, data: PostThreadResponse, out: Outcomes): void {
    const complete = !data?.has_more_entries
    const byId = new Map<number, RemovableItem>((data?.comments || []).map(c => [c.id, c]))
    // the post itself (for watched posts); its removal state lives on the post object
    const post = (data?.posts || []).find(p => p.id === postId) || data?.posts?.[0]
    const folded = new Set<number>()

    // explicitly-watched items in this post (the post and/or individual comments)
    for (const w of Object.values(map)) {
        if (w.post_id !== postId) continue
        // a watched POST reads its status from the post object; a watched COMMENT
        // from the thread's comment list (absent-from-a-complete-tree = removed)
        const subject = w.type === 'post' ? post : byId.get(w.id)
        let observed: OtherObservation
        let src = ''
        if (subject) {
            observed = observe(subject)
            src = subject.removal_source || ''
        } else if (w.type === 'post') {
            // the post wasn't returned at all (a post its author deleted still is, flagged)
            observed = 'absent'
        } else {
            observed = complete ? 'absent' : 'unknown' // comment: absent only counts if tree complete
        }
        foldInto(map, w, observed, src, out, folded)
    }

    // whole-post: also watch every comment in the thread (auto-add new ones; a
    // comment that vanishes from a complete tree is a removal)
    const postItem = map[String(postId)]
    if (postItem?.type === 'post' && postItem.watch_comments) {
        let autos = Object.values(map).filter(v => v.auto && v.post_id === postId).length
        let allAutos = Object.values(map).filter(v => v.auto).length
        for (const c of data?.comments || []) {
            let w = map[String(c.id)]
            if (!w) {
                // nothing to follow in a comment its author deleted
                if (isAuthorDeletion(c)) continue
                // a huge thread: follow the first ones only; all threads: stay in the storage budget
                if (autos >= MAX_AUTO_PER_POST || allAutos >= MAX_AUTO_TOTAL) continue
                autos++
                allAutos++
                w = autoComment(c, postItem)
                map[String(c.id)] = w
                if (c.is_removed === true) {
                    // already removed when we started watching → baseline silently
                    w.is_removed = true
                    w.recorded = true
                    folded.add(c.id)
                    continue
                }
            }
            if (!folded.has(c.id)) foldInto(map, w, observe(c), c.removal_source || '', out, folded)
        }
        if (complete) {
            for (const w of Object.values(map)) {
                if (w.type === 'comment' && w.post_id === postId && !byId.has(w.id) && !folded.has(w.id)) {
                    foldInto(map, w, 'absent', '', out, folded)
                }
            }
        }
    }
}

// Run one watch-detection pass against `origin` (the user's active .win origin;
// post.json is anonymous so no tokens are used). Returns the newly removed / newly
// re-approved watched comments for the background to notify.
export async function runOtherCycle(origin: string): Promise<{
    removed: OtherItem[]
    reapproved: OtherItem[]
}> {
    const all = Object.values(await getOtherItems())
    if (all.length === 0) return { removed: [], reapproved: [] }

    // one fetch per post covers every watched item in it
    const postIds = [...new Set(all.map(w => w.post_id))]

    // round-robin a slice of posts this cycle so we never exceed the request budget
    let cursor = await getOtherCursor()
    if (cursor >= postIds.length) cursor = 0
    const slice = postIds.slice(cursor, cursor + OTHER_POSTS_PER_CYCLE)
    if (slice.length < OTHER_POSTS_PER_CYCLE && postIds.length > slice.length) {
        slice.push(...postIds.slice(0, OTHER_POSTS_PER_CYCLE - slice.length))
    }
    await setOtherCursor((cursor + slice.length) % Math.max(1, postIds.length))

    // The network part first, holding no state: these fetches take seconds, and the
    // user can watch or unwatch something meanwhile.
    const threads = new Map<number, PostThreadResponse>()
    for (const postId of new Set(slice)) {
        try {
            threads.set(postId, await apiGet<PostThreadResponse>(origin, `post/post.json?id=${postId}&comments=true`))
        } catch {
            /* inconclusive this cycle; leave these items' state untouched */
        }
    }
    if (threads.size === 0) return { removed: [], reapproved: [] }

    // Then fold the results into the map as it is now, so those changes stand.
    const out: Outcomes = { alreadyRemoved: await getRemoved(), removed: [], reapproved: [], deleted: [] }
    await updateOtherItems(map => {
        for (const [postId, data] of threads) foldThread(map, postId, data, out)
    })
    return commitOutcomes(out)
}

// Record confirmed removals/re-approvals and return the ones to notify (each id alerts
// at most once ever). Shared by the post-based and source-based cycles.
async function commitOutcomes(out: Outcomes): Promise<{ removed: OtherItem[]; reapproved: OtherItem[] }> {
    const { removed: newlyRemoved, reapproved: newlyReapproved } = out
    const now = Date.now()
    if (out.deleted.length) {
        note(`watched, deleted by their authors: ${out.deleted.length}`)
        await forgetDeletedWords(out.deleted)
    }
    if (newlyRemoved.length) note(`watched, removed: ${idList(newlyRemoved.map(x => x.w))}`)
    if (newlyReapproved.length) note(`watched, re-approved: ${idList(newlyReapproved)}`)
    for (const { w, hidden } of newlyRemoved) await recordOtherRemoval(w, hidden)
    for (const w of newlyReapproved) {
        await markReapproved(w.id, now)
        await pushChange({ id: w.id, status: 'live', ts: now, community: w.community })
    }
    if (newlyReapproved.length) await removeNotifiedIds(newlyReapproved.map(w => w.id))
    setUnseenBadge(await getUnseenCount())
    const notified = new Set(await getNotifiedIds())
    const toNotify = newlyRemoved.map(x => x.w).filter(w => !notified.has(w.id))
    if (toNotify.length) await addNotifiedIds(toNotify.map(w => w.id))
    return { removed: toNotify, reapproved: newlyReapproved }
}

async function recordOtherRemoval(w: OtherItem, hidden: boolean): Promise<void> {
    await addRemovedRecord({
        id: w.id,
        uuid: w.uuid,
        type: w.type,
        post_uuid: w.post_uuid,
        community: w.community,
        title: w.title || '',
        text: w.text || '',
        text_loading: false, // captured at watch time — nothing to recover
        status: 'publicly_removed',
        removal_source: w.removal_source || '',
        created: w.created || 0,
        observed_utc: Date.now(),
        unseen: true,
        source: 'other',
        author: w.author,
        // we detected this from the authoritative public thread, so the self-audit
        // step can skip it; `hidden` = it was absent from the tree (vs. a placeholder)
        audited: true,
        hidden,
    })
    await pushChange({ id: w.id, status: 'publicly_removed', ts: Date.now(), community: w.community })
}

// ============================ watch sources (user / feed) ============================
// One request per source per cycle, diffed against what we saw last time. An item that
// leaves the listing WHILE OLDER items are still listed was removed or deleted by its
// author (vs. one that simply scrolled off the bottom of the feed), and the listing can't
// say which: a community's feed leaves out both. So nothing is recorded from the absence
// itself; the item's own page is read, logged out, and its flags decide.

// What an item's own page says about it: the post's page for a post, the comment's
// permalink thread for a comment. Not on its own page at all, as a thread without it or
// the site's answer for a comment it doesn't have says: hidden from others entirely.
// Any other answer, such as an error, says nothing about the item: unknown.
export interface PageReading {
    observed: OtherObservation
    source: string
}
// measured 2026-12-03, logged out
const COMMENT_NOT_FOUND = 'comment not found'
export function readOwnPage(type: ItemType, id: number, data: PostThreadResponse): PageReading {
    const list = type === 'post' ? data?.posts : data?.comments
    if (!Array.isArray(list)) {
        const notFound = type === 'comment' && data?.status === false && data?.error === COMMENT_NOT_FOUND
        return { observed: notFound ? 'absent' : 'unknown', source: '' }
    }
    const subject = type === 'post' ? list.find(p => p?.id === id) || list[0] : list.find(c => c?.id === id)
    if (!subject) return { observed: 'absent', source: '' }
    return { observed: observe(subject), source: subject.removal_source || '' }
}

// Its next read settles something: never read since it went missing, or a removal or a
// re-approval waits on its confirming sighting.
const pageReadUrgent = (w: OtherItem): boolean =>
    w.checked_at === undefined || (w.recorded ? w.visible_count > 0 : w.removal_count > 0)

// A removal recorded from its absence alone, as Watch did before it read pages: the
// listing couldn't say whether its author had deleted it instead. Its one page read says.
const absenceOnly = (w: OtherItem): boolean => w.recorded && !w.removal_source && w.checked_at === undefined

// Is the page of an item missing from its listing due a read? Not when its author deleted
// it: that's settled. Nor when it's a known removal with no re-approval to confirm: its
// page can't change it, as its author deleting it afterwards leaves it a moderator's
// removal and a re-approval puts it back in its listing. Known means the data named its
// source, or its page was read. Otherwise when the read is urgent, or SOURCE_RECHECK_MS
// after the last one (a time ahead of now means the clock went back).
const knownRemoval = (w: OtherItem): boolean => w.recorded && !(w.visible_count > 0) && !absenceOnly(w)
export function pageReadDue(w: OtherItem, now: number): boolean {
    if (w.deleted || w.muted) return false
    if (knownRemoval(w)) return false
    if (pageReadUrgent(w)) return true
    const at = w.checked_at ?? 0
    return now - at >= SOURCE_RECHECK_MS || at > now
}

// The items a source knew that its fresh listing no longer has, though older ones are
// still listed. One older than everything listed may just have scrolled off.
function missingFromListing(src: WatchSource, listed: OtherItem[]): OtherItem[] {
    if (listed.length === 0) return []
    const ids = new Set(listed.map(i => i.id))
    const oldest = Math.min(...listed.map(i => i.created || 0))
    return Object.values(src.items).filter(w => !ids.has(w.id) && (w.created || 0) > oldest)
}

// Read the due pages of items missing from their listings, at most
// SOURCE_PAGE_READS_PER_CYCLE: the urgent ones first, then the longest unread. An item in
// two sources is read once. A page that doesn't answer is left out, to be read next check;
// one that answers something else counts as read, and changes nothing else.
async function readMissingPages(
    origin: string,
    sources: Record<string, WatchSource>,
    fetched: Map<string, OtherItem[]>,
    now: number,
): Promise<Map<number, PageReading>> {
    const due = new Map<number, OtherItem>()
    for (const [key, items] of fetched) {
        if (!sources[key]) continue
        for (const w of missingFromListing(sources[key], items)) if (!due.has(w.id) && pageReadDue(w, now)) due.set(w.id, w)
    }
    const order = [...due.values()].sort(
        (a, b) => Number(pageReadUrgent(b)) - Number(pageReadUrgent(a)) || (a.checked_at ?? 0) - (b.checked_at ?? 0),
    )
    const pages = new Map<number, PageReading>()
    for (const w of order.slice(0, SOURCE_PAGE_READS_PER_CYCLE)) {
        const path = w.type === 'post' ? `post/post.json?id=${w.id}` : `comment/thread?id=${w.id}`
        try {
            pages.set(w.id, readOwnPage(w.type, w.id, await apiGet<PostThreadResponse>(origin, path)))
        } catch {
            /* inconclusive this cycle */
        }
    }
    return pages
}

function fromProfile(raw: Record<string, any>): OtherItem {
    const p = normalizeProfileComment(raw)
    return {
        id: p.id,
        uuid: p.uuid,
        type: p.type,
        post_id: p.post_id,
        post_uuid: p.post_uuid,
        author: raw.author || '',
        community: p.community,
        created: p.created,
        title: p.title,
        text: p.text,
        watched_at: 0,
        is_removed: p.is_removed,
        removal_source: p.removal_source,
        removal_count: 0,
        visible_count: 0,
        recorded: false,
        ...(isAuthorDeletion(raw) && { deleted: true }),
    }
}

function fromFeedPost(p: Record<string, any>): OtherItem {
    return {
        id: p.id,
        uuid: p.uuid || idToUuid(p.id),
        type: 'post',
        post_id: p.id,
        post_uuid: p.uuid || idToUuid(p.id),
        author: p.author || '',
        community: p.community || '',
        created: p.created || 0,
        title: p.title || '',
        text: p.raw_content || p.content || '',
        watched_at: 0,
        is_removed: p.is_removed === true,
        removal_source: p.removal_source || '',
        removal_count: 0,
        visible_count: 0,
        recorded: false,
        ...(isAuthorDeletion(p) && { deleted: true }),
    }
}

async function fetchSourceItems(origin: string, src: WatchSource): Promise<OtherItem[]> {
    if (src.kind === 'user') {
        const data = await apiGet<{ content?: Record<string, any>[] }>(
            origin,
            `content/profile.json?user=${encodeURIComponent(src.name)}`,
        )
        return (data?.content || []).filter(r => r?.id && r?.uuid).map(fromProfile)
    }
    const data = await apiGet<{ posts?: Record<string, any>[] }>(
        origin,
        `post/newv2.json?community=${encodeURIComponent(src.name)}`,
    )
    return (data?.posts || []).filter(p => p?.id).map(fromFeedPost)
}

// Fold one source's freshly fetched items, and the pages read for items missing from
// it, into its stored state.
function foldSource(src: WatchSource, items: OtherItem[], pages: Map<number, PageReading>, now: number, out: Outcomes): void {
    if (items.length === 0 && Object.keys(src.items).length === 0) return
    const folded = new Set<number>()

    // currently-visible items
    for (const it of items) {
        let w = src.items[String(it.id)]
        if (!w) {
            // nothing to follow in an item its author deleted
            if (it.deleted) continue
            w = { ...it, watched_at: Date.now() }
            src.items[String(it.id)] = w
            if (it.is_removed) {
                // already removed when we started watching → baseline silently
                w.is_removed = true
                w.recorded = true
                folded.add(it.id)
                continue
            }
        } else if (w.checked_at !== undefined) {
            // listed again: should it go missing later, its page is read afresh
            w = { ...w }
            delete w.checked_at
            src.items[String(it.id)] = w
        }
        if (!folded.has(it.id)) foldInto(src.items, w, it.deleted ? 'deleted' : it.is_removed ? 'removed' : 'live', it.removal_source, out, folded)
    }
    // items that left the listing: their pages say removed, deleted, live or unknown (only
    // the read's time is kept); one whose page wasn't read this time stays as it was. A
    // removal recorded from its absence alone that its page shows deleted was its
    // author's deletion all along, as far as anyone can tell: no removal.
    for (const w of missingFromListing(src, items)) {
        const page = pages.get(w.id)
        if (!page) continue
        const was = page.observed === 'deleted' && absenceOnly(w) ? { ...w, recorded: false } : w
        foldInto(src.items, { ...was, checked_at: now }, page.observed, page.source, out, folded)
    }
    // cap items per source (keep the most recent)
    const kept = Object.values(src.items)
        .sort((a, b) => (b.created || 0) - (a.created || 0))
        .slice(0, MAX_SOURCE_ITEMS)
    src.items = Object.fromEntries(kept.map(w => [String(w.id), w]))
}

export async function runSourceCycle(origin: string): Promise<{ removed: OtherItem[]; reapproved: OtherItem[] }> {
    const sources = await getSources()
    const keys = Object.keys(sources)
    if (keys.length === 0) return { removed: [], reapproved: [] }

    let cursor = await getSourceCursor()
    if (cursor >= keys.length) cursor = 0
    const slice = keys.slice(cursor, cursor + SOURCES_PER_CYCLE)
    if (slice.length < SOURCES_PER_CYCLE && keys.length > slice.length) {
        slice.push(...keys.slice(0, SOURCES_PER_CYCLE - slice.length))
    }
    await setSourceCursor((cursor + slice.length) % Math.max(1, keys.length))

    // the network part first, holding no state (see runOtherCycle)
    const fetched = new Map<string, OtherItem[]>()
    for (const key of new Set(slice)) {
        const src = sources[key]
        if (!src) continue
        try {
            fetched.set(key, await fetchSourceItems(origin, src))
        } catch {
            /* inconclusive this cycle */
        }
    }
    if (fetched.size === 0) return { removed: [], reapproved: [] }
    const now = Date.now()
    const pages = await readMissingPages(origin, await getSources(), fetched, now)

    // then fold into the sources as they are now: one unwatched meanwhile stays gone,
    // one added meanwhile stays
    const out: Outcomes = { alreadyRemoved: await getRemoved(), removed: [], reapproved: [], deleted: [] }
    await updateSources(current => {
        for (const [key, items] of fetched) if (current[key]) foldSource(current[key], items, pages, now, out)
    })
    return commitOutcomes(out)
}
