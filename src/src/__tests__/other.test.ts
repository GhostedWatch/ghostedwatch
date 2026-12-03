import { describe, it, expect } from 'vitest'
import { applyOtherObservation, observe, readOwnPage, pageReadDue } from '../other'
import { REMOVAL_CONFIRM_THRESHOLD, REAPPROVAL_CONFIRM_THRESHOLD, SOURCE_RECHECK_MS, type OtherItem } from '../storage'

const base = (over: Partial<OtherItem> = {}): OtherItem => ({
    id: 5,
    uuid: 'u5',
    type: 'comment',
    post_id: 1,
    post_uuid: 'p1',
    author: 'Someone',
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

describe('applyOtherObservation (watched-comment transition)', () => {
    it('confirms a removal after REMOVAL_CONFIRM_THRESHOLD consecutive "removed"', () => {
        let w = base()
        let fired = 0
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD; i++) {
            const r = applyOtherObservation(w, 'removed', 'communityFilter')
            w = r.next
            if (r.newlyRemoved) fired++
        }
        expect(fired).toBe(1)
        expect(w.recorded).toBe(true)
        expect(w.removal_source).toBe('communityFilter')
    })

    it('treats "absent" (gone from a complete tree) as removed', () => {
        let w = base()
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD; i++) w = applyOtherObservation(w, 'absent').next
        expect(w.recorded).toBe(true)
    })

    it('"unknown" (incomplete tree / fetch failed) is inconclusive — no change, no fire', () => {
        const w = base({ removal_count: 1 })
        const r = applyOtherObservation(w, 'unknown')
        expect(r.newlyRemoved).toBe(false)
        expect(r.next).toBe(w) // same reference, untouched
        expect(r.next.removal_count).toBe(1)
    })

    it('a "live" observation abandons an unconfirmed removal streak', () => {
        let w = applyOtherObservation(base(), 'removed').next
        expect(w.removal_count).toBe(1)
        w = applyOtherObservation(w, 'live').next
        expect(w.removal_count).toBe(0)
        expect(w.recorded).toBe(false)
    })

    it('re-approval needs REAPPROVAL_CONFIRM_THRESHOLD consecutive "live" after a recorded removal', () => {
        let w = base()
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD; i++) w = applyOtherObservation(w, 'removed').next
        expect(w.recorded).toBe(true)
        const first = applyOtherObservation(w, 'live')
        expect(first.newlyReapproved).toBe(false) // not yet
        let r = first
        for (let i = 1; i < REAPPROVAL_CONFIRM_THRESHOLD; i++) r = applyOtherObservation(r.next, 'live')
        expect(r.newlyReapproved).toBe(true)
        expect(r.next.recorded).toBe(false)
    })

    it('a transient "live" blip then removed does NOT flap a recorded removal (anti-flap)', () => {
        let w = base()
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD; i++) w = applyOtherObservation(w, 'removed').next
        const blip = applyOtherObservation(w, 'live')
        expect(blip.newlyReapproved).toBe(false)
        const back = applyOtherObservation(blip.next, 'removed')
        expect(back.newlyRemoved).toBe(false) // already recorded → no duplicate notification
        expect(back.next.recorded).toBe(true)
        expect(back.next.visible_count).toBe(0)
    })
})

describe('author deletions (never shown, never a removal, a recorded removal aside)', () => {
    // as measured 2026-12-02: a deletion can carry is_removed too
    const bothFlags = { is_removed: true, is_deleted: true, removal_source: 'deleted' }

    it('reads a deletion first, even when the item also says removed', () => {
        expect(observe(bothFlags)).toBe('deleted')
        expect(observe({ is_deleted: true, removal_source: 'deleted' })).toBe('deleted')
        expect(observe({ is_removed: true, removal_source: 'deleted' })).toBe('deleted')
        expect(observe({ is_removed: true, removal_source: 'nuke' })).toBe('removed')
        expect(observe({ is_removed: false })).toBe('live')
    })

    it('drops the words at once and never confirms a removal', () => {
        let w = base({ title: 'a title', text: 'words the author deleted' })
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD + 1; i++) {
            const r = applyOtherObservation(w, 'deleted')
            expect(r.newlyRemoved).toBe(false)
            expect(r.newlyReapproved).toBe(false)
            w = r.next
        }
        expect(w.text).toBe('')
        expect(w.title).toBe('')
        expect(w.deleted).toBe(true)
        expect(w.is_removed).toBe(false)
        expect(w.recorded).toBe(false)
    })

    it('a removal recorded before its author deleted it stays a removal, words and all', () => {
        let w = base({ title: 'a title', text: 'words a moderator removed' })
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD; i++) w = applyOtherObservation(w, 'removed', 'moderator').next
        expect(w.recorded).toBe(true)
        const r = applyOtherObservation(w, 'deleted')
        expect(r.newlyRemoved).toBe(false)
        expect(r.newlyReapproved).toBe(false)
        expect(r.next).toMatchObject({ text: 'words a moderator removed', title: 'a title', recorded: true, is_removed: true, removal_source: 'moderator', deleted: true })
        // settled: its page is never read again
        expect(pageReadDue(r.next, 10 * SOURCE_RECHECK_MS)).toBe(false)
    })

    it('a deletion ends a re-approval streak: the removal stands', () => {
        let w = base()
        for (let i = 0; i < REMOVAL_CONFIRM_THRESHOLD; i++) w = applyOtherObservation(w, 'removed', 'moderator').next
        w = applyOtherObservation(w, 'live').next
        expect(w.visible_count).toBe(1)
        const r = applyOtherObservation(w, 'deleted')
        expect(r.newlyReapproved).toBe(false)
        expect(r.next).toMatchObject({ recorded: true, is_removed: true, visible_count: 0, text: 'hi' })
    })
})

describe("an item's own page, read when it leaves a watched listing", () => {
    // as measured 2026-12-03, logged out: post/post.json for posts, comment/thread for comments
    const deleted = { author: '', title: '', raw_content: '', is_removed: false, is_deleted: true, removal_source: 'deleted' }

    it('reads a deletion, a removal with its source, a live item, or nothing there', () => {
        expect(readOwnPage('post', 7, { posts: [{ id: 7, ...deleted }] })).toEqual({ observed: 'deleted', source: 'deleted' })
        expect(readOwnPage('comment', 7, { comments: [{ id: 7, ...deleted, is_removed: true }] })).toEqual({ observed: 'deleted', source: 'deleted' })
        expect(readOwnPage('post', 7, { posts: [{ id: 7, is_removed: true, removal_source: 'communityFilterPending' }] })).toEqual({
            observed: 'removed',
            source: 'communityFilterPending',
        })
        expect(readOwnPage('comment', 7, { comments: [{ id: 7, is_removed: false, raw_content: 'hi' }] })).toEqual({ observed: 'live', source: '' })
        // a comment's thread can hold its replies but not the comment itself
        expect(readOwnPage('comment', 7, { comments: [{ id: 8, is_removed: false }] })).toEqual({ observed: 'absent', source: '' })
        expect(readOwnPage('post', 7, { posts: [] })).toEqual({ observed: 'absent', source: '' })
        // the site's answer for a comment it doesn't have
        expect(readOwnPage('comment', 7, { status: false, error: 'comment not found' })).toEqual({ observed: 'absent', source: '' })
    })

    it('reads any other answer as unknown, never as the item missing from its page', () => {
        for (const answer of [{ status: false, error: 'something else' }, { status: true }, {}, null, '<html>busy</html>']) {
            expect(readOwnPage('comment', 7, answer as any)).toEqual({ observed: 'unknown', source: '' })
            expect(readOwnPage('post', 7, answer as any)).toEqual({ observed: 'unknown', source: '' })
        }
        // a post's page answers no "comment not found"
        expect(readOwnPage('post', 7, { status: false, error: 'comment not found' })).toEqual({ observed: 'unknown', source: '' })
    })

    it('is due when it settles something, else once every SOURCE_RECHECK_MS', () => {
        const now = 10 * SOURCE_RECHECK_MS
        expect(pageReadDue(base(), now)).toBe(true) // never read since it went missing
        expect(pageReadDue(base({ checked_at: now }), now)).toBe(false)
        expect(pageReadDue(base({ checked_at: now, removal_count: 1 }), now)).toBe(true) // a removal to confirm
        expect(pageReadDue(base({ checked_at: now, recorded: true, removal_count: 2 }), now)).toBe(false)
        expect(pageReadDue(base({ checked_at: now, recorded: true, visible_count: 1 }), now)).toBe(true) // a re-approval to confirm
        // a known removal is never read again, its first absence or an hour on
        expect(pageReadDue(base({ recorded: true, is_removed: true, removal_count: 2, removal_source: 'nuke' }), now)).toBe(false)
        expect(pageReadDue(base({ checked_at: now - SOURCE_RECHECK_MS, recorded: true, is_removed: true }), now)).toBe(false)
        // one recorded from its absence alone, before Watch read pages, is read once
        expect(pageReadDue(base({ recorded: true, is_removed: true, removal_count: 2 }), now)).toBe(true)
        expect(pageReadDue(base({ checked_at: now, recorded: true, is_removed: true, removal_count: 2 }), now)).toBe(false)
        expect(pageReadDue(base({ checked_at: now - SOURCE_RECHECK_MS }), now)).toBe(true)
        expect(pageReadDue(base({ checked_at: now + 1 }), now)).toBe(true) // the clock went back
        expect(pageReadDue(base({ deleted: true }), now)).toBe(false) // its author deleted it: settled
        expect(pageReadDue(base({ muted: true }), now)).toBe(false)
    })
})
