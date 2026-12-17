// The note at the top of a thread (thread-note.ts), without a page: which removals it
// lists and in what order, its status line, a line's first words, and what an alert's
// click opens and has its page scroll to (common.ts alertOpens, storage.ts tab focus).
import { describe, it, expect, beforeEach } from 'vitest'

const local: Record<string, unknown> = {}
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
;(globalThis as any).chrome = { storage: { local: area(local), sync: area({}) }, runtime: { id: 'ghost' } }

import { noteEntries, noteStatus, firstWords, focusIds, type NoteEntry } from '../thread-note'
import { alertOpens } from '../common'
import { setTabFocus, takeTabFocus, TAB_FOCUS_MS, type NotifTarget } from '../storage'
import { idToUuid } from '../win-api'
import type { RemovedLite } from '../highlight'
import type { CopyShown } from '../archive-page'

const POST = 7_301_552
const OTHER = 7_301_553
const P = idToUuid(POST)

const rec = (id: number, over: Partial<RemovedLite> = {}): RemovedLite => ({
    id,
    uuid: idToUuid(id),
    type: 'comment',
    community: 'TheDonald',
    removal_source: 'moderator',
    text: `words of ${id}`,
    title: '',
    post_uuid: P,
    source: 'other',
    author: `author${id}`,
    observed_utc: 1000,
    ...over,
})
const copy = (id: number, over: Partial<CopyShown> = {}): CopyShown => ({
    id,
    author: `reader${id}`,
    text: `copy of ${id}`,
    source: 'nuke',
    deleted: false,
    ...over,
})
const entry = (kind: NoteEntry['kind'], type: NoteEntry['type'] = 'comment'): NoteEntry => ({
    id: 1,
    uuid: 'x',
    postUuid: P,
    type,
    kind,
    author: '',
    words: '',
    source: '',
    hidden: false,
    deleted: false,
    at: 0,
})

describe('the note’s entries', () => {
    it('lists this thread’s removals, the post first, then yours, then the newest removal first', () => {
        const entries = noteEntries(
            [
                rec(11, { observed_utc: 3000 }),
                rec(12, { observed_utc: 5000, hidden: true }),
                rec(13, { source: 'own', author: undefined, observed_utc: 4000, removal_source: 'communityFilter' }),
                rec(POST, { uuid: P, type: 'post', title: 'The title', text: 'body', observed_utc: 1000 }),
                // another thread's, and a post record that isn't this thread's post
                rec(21, { post_uuid: idToUuid(OTHER) }),
                rec(OTHER, { uuid: idToUuid(OTHER), type: 'post' }),
            ],
            // a copy of a comment Watch has a record of is listed once, from the record
            [copy(31, { deleted: true }), copy(11)],
            POST,
        )
        expect(entries.map(e => [e.id, e.type, e.kind])).toEqual([
            [POST, 'post', 'watched'],
            [13, 'comment', 'own'],
            [12, 'comment', 'watched'],
            [11, 'comment', 'watched'],
            [31, 'comment', 'read'],
        ])
        expect(entries[0]).toMatchObject({ words: 'The title', author: `author${POST}` })
        expect(entries[1]).toMatchObject({ author: '', source: 'communityFilter' })
        expect(entries[2]).toMatchObject({ hidden: true, words: 'words of 12', author: 'author12', at: 5000, postUuid: P })
        expect(entries[3]).toMatchObject({ author: 'author11', words: 'words of 11', source: 'moderator' })
        expect(entries[4]).toEqual({
            id: 31,
            uuid: idToUuid(31),
            postUuid: P,
            type: 'comment',
            kind: 'read',
            author: 'reader31',
            words: 'copy of 31',
            source: 'nuke',
            hidden: false,
            deleted: true,
            at: 0,
        })
    })

    it('fills in from a copy what its record can’t say: words a blank record lacks, a deletion since', () => {
        const [blank, deleted] = noteEntries(
            [rec(11, { text: '', observed_utc: 2000 }), rec(12, { observed_utc: 1000 })],
            [copy(11), copy(12, { deleted: true })],
            POST,
        )
        expect(blank).toMatchObject({ id: 11, kind: 'watched', words: 'copy of 11', source: 'moderator', deleted: false })
        expect(deleted).toMatchObject({ id: 12, kind: 'watched', words: 'words of 12', source: 'moderator', deleted: true })
    })

    it('gives no time to one the history scan found, listed after those seen as they happened', () => {
        const entries = noteEntries([rec(11, { observed_utc: 9000, backfill: true }), rec(12, { observed_utc: 1000 })], [], POST)
        expect(entries.map(e => [e.id, e.at])).toEqual([
            [12, 1000],
            [11, 0],
        ])
    })

    it('lists yours before the others whatever their times, the newest of yours first', () => {
        const entries = noteEntries(
            [
                rec(11, { observed_utc: 9000 }),
                rec(12, { source: 'own', observed_utc: 1000 }),
                // found by the history scan: no time, so last of yours
                rec(13, { source: 'own', observed_utc: 8000, backfill: true }),
                rec(14, { source: 'own', observed_utc: 2000 }),
            ],
            [copy(31)],
            POST,
        )
        expect(entries.map(e => [e.id, e.kind])).toEqual([
            [14, 'own'],
            [12, 'own'],
            [13, 'own'],
            [11, 'watched'],
            [31, 'read'],
        ])
    })

    it('takes a record without a type as a comment, and lists nothing for a thread with none', () => {
        expect(noteEntries([rec(11, { type: undefined as never })], [], POST)[0].type).toBe('comment')
        expect(noteEntries([rec(21, { post_uuid: idToUuid(OTHER) })], [], POST)).toEqual([])
    })
})

describe('the note’s status line', () => {
    it('says what was removed here, by whose it is', () => {
        expect(noteStatus([])).toBe('')
        expect(noteStatus([entry('own')])).toBe('Removed in this thread: your comment')
        expect(noteStatus([entry('own'), entry('own')])).toBe('Removed in this thread: 2 of your comments')
        expect(noteStatus([entry('watched')])).toBe('Removed in this thread: 1 comment you watch')
        expect(noteStatus(Array(4).fill(entry('watched')))).toBe('Removed in this thread: 4 comments you watch')
        expect(noteStatus([entry('own', 'post'), entry('read'), entry('read')])).toBe(
            'Removed in this thread: your post, 2 comments you read',
        )
        expect(
            noteStatus([entry('watched', 'post'), entry('own'), entry('watched'), entry('watched'), entry('read')]),
        ).toBe('Removed in this thread: the post, your comment, 2 comments you watch, 1 comment you read')
    })
})

describe('a line’s first words', () => {
    it('flattens whitespace and keeps a short text whole', () => {
        expect(firstWords('  one\n\n two\tthree ')).toBe('one two three')
    })
    it('cuts a long one at a word near the cut', () => {
        const out = firstWords('alpha beta gamma delta epsilon', 20)
        expect(out).toBe('alpha beta gamma…')
    })
    it('cuts one long word between whole characters', () => {
        const out = firstWords('😀'.repeat(100), 10)
        expect(Array.from(out)).toEqual([...Array(10).fill('😀'), '…'])
    })
})

describe('what an alert was about, on its page', () => {
    const c = (id: number, post = P): NotifTarget => ({ uuid: idToUuid(id), post_uuid: post, type: 'comment' })
    it('takes this thread’s post and comments, once each', () => {
        expect(focusIds([c(11), { uuid: P, post_uuid: P, type: 'post' }, c(12), c(11)], POST)).toEqual([11, POST, 12])
    })
    it('passes over another thread’s, and anything that isn’t a target', () => {
        expect(focusIds([c(11, idToUuid(OTHER))], POST)).toEqual([])
        expect(focusIds([null, 3, { post_uuid: P }, { uuid: 'no-such!', post_uuid: P }, { uuid: '00', post_uuid: P }], POST)).toEqual([])
        expect(focusIds({ uuid: idToUuid(11), post_uuid: P }, POST)).toEqual([])
        expect(focusIds(undefined, POST)).toEqual([])
    })
})

describe('what a click on an alert opens', () => {
    const origin = 'https://patriots.win'
    const history = 'chrome-extension://x/src/history.html'
    const c = (id: number, post = P): NotifTarget => ({ uuid: idToUuid(id), post_uuid: post, type: 'comment' })
    it('opens one item’s own page, scrolled to it', () => {
        expect(alertOpens([c(11)], origin, history)).toEqual({ url: `${origin}/p/${P}/x/c/${idToUuid(11)}`, focus: [c(11)] })
        const post: NotifTarget = { uuid: P, post_uuid: P, type: 'post' }
        expect(alertOpens([post], origin, history)).toEqual({ url: `${origin}/p/${P}/`, focus: [post] })
    })
    it('opens the thread several share, scrolled to the note', () => {
        const targets = [c(11), c(12), c(13)]
        expect(alertOpens(targets, origin, history)).toEqual({ url: `${origin}/p/${P}/`, focus: targets })
    })
    it('opens History for items in more than one thread, or none', () => {
        expect(alertOpens([c(11), c(21, idToUuid(OTHER))], origin, history)).toEqual({ url: history, focus: [] })
        expect(alertOpens([], origin, history)).toEqual({ url: history, focus: [] })
    })
})

describe('the tab an alert opened', () => {
    const t = (id: number): NotifTarget => ({ uuid: idToUuid(id), post_uuid: P, type: 'comment' })
    const NOW = Date.UTC(2026, 11, 17, 12)
    beforeEach(() => {
        for (const k of Object.keys(local)) delete local[k]
    })

    it('hands its page what the alert was about, once', async () => {
        await setTabFocus(7, [t(11), t(12)], NOW)
        await setTabFocus(8, [t(13)], NOW)
        expect(await takeTabFocus(7, NOW + 1000)).toEqual([t(11), t(12)])
        expect(await takeTabFocus(7, NOW + 1000)).toEqual([])
        // another tab's stays for its page
        expect(await takeTabFocus(8, NOW + 2000)).toEqual([t(13)])
        expect(local.tab_focus).toEqual({})
    })

    it('forgets one its page never asked for, and one from a clock gone back', async () => {
        await setTabFocus(7, [t(11)], NOW)
        expect(await takeTabFocus(7, NOW + TAB_FOCUS_MS)).toEqual([])
        await setTabFocus(7, [t(11)], NOW)
        expect(await takeTabFocus(7, NOW - 1)).toEqual([])
        // stale ones go when another tab asks, or another is set
        await setTabFocus(7, [t(11)], NOW)
        expect(await takeTabFocus(9, NOW + TAB_FOCUS_MS)).toEqual([])
        expect(local.tab_focus).toEqual({})
        await setTabFocus(7, [t(11)], NOW)
        await setTabFocus(8, [t(12)], NOW + TAB_FOCUS_MS)
        expect(Object.keys(local.tab_focus as object)).toEqual(['8'])
    })

    it('keeps at most 20 tabs’ worth, the newest set', async () => {
        // tab ids out of the order they're set in
        for (let n = 1; n <= 25; n++) await setTabFocus(100 - n, [t(n)], NOW + n)
        const kept = Object.keys(local.tab_focus as object).map(Number)
        expect(kept).toHaveLength(20)
        expect(kept).toContain(75)
        expect(kept).not.toContain(99)
        expect(await takeTabFocus(75, NOW + 30)).toEqual([t(25)])
    })
})
