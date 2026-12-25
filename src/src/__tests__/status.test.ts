// What the popup says and lists (status.ts), state by state, in the words people read.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

;(globalThis as any).chrome = { runtime: {}, storage: { local: {}, sync: {} } }
import { MAX_ROWS, ownStatus, popupRows, rowLabel, rowTime, type Checked } from '../status'
import { foundTime, type Login, type RemovedRecord } from '../storage'

const MIN = 60 * 1000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const NOW = new Date(2026, 11, 22, 14, 30).getTime()

// Times as an American reader sees them, whatever language this computer is in
beforeEach(() => {
    for (const name of ['toLocaleTimeString', 'toLocaleDateString'] as const) {
        const real = Date.prototype[name]
        vi.spyOn(Date.prototype, name).mockImplementation(function (this: Date, _: any, o?: any) {
            return real.call(this, 'en-US', o)
        })
    }
})
afterEach(() => vi.restoreAllMocks())

let ids = 0
const rec = (over: Partial<RemovedRecord> = {}): RemovedRecord => ({
    id: ++ids,
    uuid: `u${ids}`,
    type: 'comment',
    post_uuid: 'p',
    community: 'Gardening',
    title: '',
    text: 'words',
    text_loading: false,
    status: 'publicly_removed',
    removal_source: 'moderator',
    created: NOW - 5 * DAY,
    observed_utc: NOW - HOUR,
    unseen: false,
    source: 'own',
    ...over,
})
const others = (over: Partial<RemovedRecord> = {}) => rec({ source: 'other', author: 'alice', ...over })
const IN: Login = { state: 'in', user: 'me', origin: 'https://patriots.win' }
const LOST: Login = { ...IN, state: 'lost' }
const NEVER: Login = { state: 'never', user: '', origin: 'https://patriots.win' }
const checked = (over: Partial<Checked> = {}): Checked => ({
    login: IN,
    firstCheckDone: true,
    lastCheck: NOW - 2 * MIN - 5000,
    olderCheck: 0,
    noAnswerSince: 0,
    tracked: 23,
    unsure: 0,
    unlisted: 0,
    removed: [],
    interval: 1,
    ...over,
})
const says = (over: Partial<Checked> = {}, watching = false) => {
    const { band, title, text } = ownStatus(checked(over), watching, NOW)
    return [band, title, text]
}

describe('the status before anything was checked', () => {
    it('never logged in: what to do, and that nothing is checked yet', () => {
        expect(says({ login: NEVER, firstCheckDone: false, lastCheck: 0 })).toEqual([
            'start',
            'Log in to start',
            "GhostedWatch checks your own posts and comments once you're logged in to a .win site. Nothing is checked yet.",
        ])
    })
    it('never logged in, but watching others: those are checked already', () => {
        expect(says({ login: NEVER, firstCheckDone: false, lastCheck: 0 }, true)).toEqual([
            'start',
            'Log in to check your own posts too',
            "What you watch is checked already. Your own posts and comments are checked once you're logged in to a .win site.",
        ])
    })
    it('just logged in: the first check is running, and nothing says that all is well', () => {
        expect(says({ firstCheckDone: false, lastCheck: 0, tracked: 0 })).toEqual([
            'start',
            'First check running…',
            'It reads back through your own posts and comments once. After that it checks every minute.',
        ])
    })
})

describe('the status when the checks can’t run', () => {
    it('logged out: which site, what isn’t checked, what still is, and when yours last were', () => {
        expect(says({ login: LOST, lastCheck: NOW - 3 * HOUR })).toEqual([
            'warn',
            "You're logged out of patriots.win.",
            "Your own posts and comments aren't being checked. Yours were last checked 3 hours ago.",
        ])
        expect(says({ login: { ...LOST, origin: 'https://www.scored.co' }, lastCheck: 0 }, true)).toEqual([
            'warn',
            "You're logged out of scored.co.",
            "Your own posts and comments aren't being checked. What you watch still is.",
        ])
    })
    it('logged out wins over an older "no answer" and over what was found', () => {
        expect(says({ login: LOST, noAnswerSince: NOW - HOUR, removed: [rec()] })[1]).toBe("You're logged out of patriots.win.")
    })
    it('no answer: since when, that it goes on trying, and the last check that worked', () => {
        const since = new Date(2026, 11, 22, 14, 14).getTime()
        expect(says({ noAnswerSince: since, lastCheck: since - MIN })).toEqual([
            'warn',
            'No answer from patriots.win since 2:14 PM.',
            'It keeps trying every minute. Last check that worked: 2:13 PM.',
        ])
        expect(says({ noAnswerSince: since - 2 * DAY, lastCheck: 0, interval: 5, firstCheckDone: false })).toEqual([
            'warn',
            'No answer from patriots.win since Dec 20, 2:14 PM.',
            'It keeps trying every 5 minutes. No check has worked yet.',
        ])
    })
    it('no answer never reads as all well, whatever was found before', () => {
        expect(says({ noAnswerSince: NOW - HOUR })[0]).toBe('warn')
        expect(says({ noAnswerSince: NOW - HOUR, removed: [rec()] })[0]).toBe('warn')
    })
})

describe('the status after a check', () => {
    const LAST = 'Last check 2 min ago.'

    it('nothing removed: of how many, and when it was last checked', () => {
        expect(says()).toEqual(['ok', 'None of your 23 recent posts and comments are removed.', LAST])
        expect(says({ tracked: 1 })[1]).toBe("Your one recent post or comment isn't removed.")
        expect(says({ tracked: 0 })[1]).toBe('Found no posts or comments of yours yet.')
    })
    it('counts only what the checks read again: the newest 100', () => {
        expect(says({ tracked: 100 })[1]).toBe('None of your 100 recent posts and comments are removed.')
        expect(says({ tracked: 500 })[1]).toBe('None of your 100 most recent posts and comments are removed.')
        expect(says({ tracked: 500, removed: [rec(), rec(), rec()] })[1]).toBe('3 of your posts and comments are removed.')
    })
    it('past the 25 every check reads, says when the older ones were read', () => {
        const long = { tracked: 80, olderCheck: NOW - 3 * HOUR }
        const both = 'Your newest were checked 2 min ago, older ones 3 hours ago.'
        expect(says(long)).toEqual(['ok', 'None of your 80 recent posts and comments are removed.', both])
        expect(says({ ...long, removed: [rec()] })[2]).toBe(both)
        // all read at once just now, or all on that first page
        expect(says({ ...long, olderCheck: NOW - 2 * MIN - 5000 })[2]).toBe(LAST)
        expect(says({ ...long, tracked: 25 })[2]).toBe(LAST)
    })
    it('a removal only one check has seen: neither removed for sure nor "none removed"', () => {
        expect(says({ unsure: 1 })).toEqual([
            'warn',
            'One of your posts or comments looks removed.',
            `Another check will make sure. ${LAST}`,
        ])
        expect(says({ unsure: 3 })[1]).toBe('3 of your posts and comments look removed.')
        expect(says({ unsure: 1, removed: [rec()] })).toEqual([
            'alarm',
            '1 of your 23 recent posts and comments is removed.',
            `1 more looks removed, and another check will make sure. ${LAST}`,
        ])
    })
    it('counts a removal that has no record left to list', () => {
        expect(says({ unlisted: 1 })).toEqual(['alarm', '1 of your 23 recent posts and comments is removed.', LAST])
        const old = rec({ backfill: true, first_check: true })
        expect(says({ unlisted: 1, removed: [old] })).toEqual([
            'alarm',
            '2 of your 23 recent posts and comments are removed.',
            LAST,
        ])
    })
    it('some removed', () => {
        expect(says({ removed: [rec(), rec()] })).toEqual([
            'alarm',
            '2 of your 23 recent posts and comments are removed.',
            LAST,
        ])
        expect(says({ removed: [rec()] })[1]).toBe('1 of your 23 recent posts and comments is removed.')
        expect(says({ tracked: 1, removed: [rec()] })[1]).toBe('Your one recent post or comment is removed.')
        expect(says({ tracked: 2, removed: [rec(), rec()] })[1]).toBe('All 2 of your recent posts and comments are removed.')
        // records kept from before outnumber what's followed now
        expect(says({ tracked: 1, removed: [rec(), rec()] })[1]).toBe('2 of your posts and comments are removed.')
    })
    it('says how many nobody else sees at all', () => {
        expect(says({ removed: [rec({ hidden: true }), rec()] })[2]).toBe(`1 is hidden from others entirely. ${LAST}`)
        expect(says({ removed: [rec({ hidden: true }), rec({ hidden: true })] })[2]).toBe(
            `2 are hidden from others entirely. ${LAST}`,
        )
    })
    it('what the first check found is older, not new', () => {
        const old = () => rec({ backfill: true, first_check: true })
        expect(says({ removed: [old(), old()] })).toEqual([
            'alarm',
            '2 of your older posts and comments are removed.',
            `Found on the first check, so not new. ${LAST}`,
        ])
        // found by a later read of older pages: older too, but not on the first check
        expect(says({ removed: [old(), rec({ backfill: true })] })[2]).toBe(LAST)
        // and one that's news
        expect(says({ removed: [old(), rec()] })).toEqual([
            'alarm',
            '2 of your 23 recent posts and comments are removed.',
            LAST,
        ])
    })
    it('leaves others’ removals out of yours, and counts yours that a watch found', () => {
        expect(says({ removed: [others(), others()] })).toEqual([
            'ok',
            'None of your 23 recent posts and comments are removed.',
            LAST,
        ])
        expect(says({ removed: [others(), others({ author: 'Me' })] })[1]).toBe(
            '1 of your 23 recent posts and comments is removed.',
        )
    })
    it('leaves out what came back, and what its author deleted', () => {
        expect(says({ removed: [rec({ reapproved_utc: NOW - HOUR }), rec({ status: 'deleted' })] })[0]).toBe('ok')
    })
})

describe('a row’s time and label', () => {
    it('goes by when it was found, or by when it was posted if a read of older pages found it', () => {
        const old = rec({ backfill: true, created: new Date(2026, 2, 26, 9).getTime() })
        expect(rowTime(rec({ observed_utc: NOW - 6 * HOUR - 20 * MIN }), NOW)).toBe('6h ago')
        expect(rowTime(old, NOW)).toBe('posted Mar 26')
        expect(rowTime(rec({ backfill: true, created: new Date(2025, 2, 26, 9).getTime() }), NOW)).toBe('posted Mar 2025')
        expect(foundTime(old)).toBe(old.created)
        expect(foundTime(rec({ observed_utc: 5 }))).toBe(5)
        // it came back: that's the newest thing about it
        expect(rowTime({ ...old, reapproved_utc: NOW - 2 * DAY }, NOW)).toBe('2d ago')
        // no time to show rather than a wrong one
        expect(rowTime(rec({ backfill: true, created: 0 }), NOW)).toBe('')
    })
    it('says who removed it, or what became of it', () => {
        expect(rowLabel(rec())).toBe('Removed by moderators')
        expect(rowLabel(rec({ type: 'post', removal_source: 'spamFilter' }))).toBe('Post removed by filter')
        expect(rowLabel(rec({ removal_source: 'nuke', hidden: true }))).toBe('Removed: author banned, hidden')
        expect(rowLabel(rec({ removal_source: 'something new' }))).toBe('Removed')
        expect(rowLabel(rec({ hidden: true, reapproved_utc: 5 }))).toBe('Re-approved')
        expect(rowLabel(rec({ type: 'post', status: 'deleted' }))).toBe('Post deleted by its author')
        expect(rowLabel(rec({ status: 'deleted', reapproved_utc: 5 }))).toBe('Deleted by its author')
    })
})

describe('which removals the popup lists', () => {
    const pick = (list: RemovedRecord[], max = MAX_ROWS) => {
        const { yours, others } = popupRows(list, 'me', r => r.unseen, max)
        return [yours.map(r => r.id), others.map(r => r.id)]
    }
    const id = (r: RemovedRecord) => r.id

    it('no more than four, yours apart from others’, and each keeps a row', () => {
        const mine = [1, 2, 3, 4, 5].map(h => rec({ observed_utc: NOW - h * HOUR }))
        const theirs = [1, 2, 3, 4, 5].map(h => others({ observed_utc: NOW - h * HOUR }))
        expect(pick([...theirs, ...mine])).toEqual([mine.slice(0, 3).map(id), theirs.slice(0, 1).map(id)])
        expect(pick(mine)).toEqual([mine.slice(0, 4).map(id), []])
        expect(pick(theirs)).toEqual([[], theirs.slice(0, 4).map(id)])
        expect(pick([...theirs, mine[0]])).toEqual([[mine[0].id], theirs.slice(0, 3).map(id)])
        expect(pick([...theirs, ...mine], 3)).toEqual([mine.slice(0, 2).map(id), theirs.slice(0, 1).map(id)])
    })
    it('new ones first, also when they’re others’', () => {
        const mine = [1, 2, 3, 4].map(h => rec({ observed_utc: NOW - h * HOUR }))
        const old = others({ observed_utc: NOW - MIN })
        const fresh = [5, 6, 7].map(h => others({ observed_utc: NOW - h * HOUR, unseen: true }))
        expect(pick([...mine, old, ...fresh])).toEqual([[mine[0].id], fresh.map(id)])
        const freshMine = mine.map(r => ({ ...r, unseen: true }))
        expect(pick([...freshMine, old, ...fresh])).toEqual([freshMine.slice(0, 3).map(id), [fresh[0].id]])
    })
    it('then what’s still removed, before what came back', () => {
        const back = rec({ observed_utc: NOW - HOUR, reapproved_utc: NOW - MIN })
        const gone = rec({ observed_utc: NOW - DAY })
        expect(pick([back, gone])[0]).toEqual([gone.id, back.id])
    })
    it('yours that a watch found is listed as yours', () => {
        const found = others({ author: 'ME' })
        expect(pick([found, others()])[0]).toEqual([found.id])
    })
})
