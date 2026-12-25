// What storage.ts knows of your login, the site's silence, the options and what's unseen:
// the rules behind the popup's status, the "!" and the one alert (background.test.ts runs
// them in the background as a whole).
import { describe, it, expect, beforeEach, vi } from 'vitest'

// In-memory chrome.storage that hands out copies, as the real one does, and counts writes
const store: { local: Record<string, any>; sync: Record<string, any> } = { local: {}, sync: {} }
let writes: string[][] = []
const area = (bag: Record<string, any>) => ({
    get: async (keys: string[]) =>
        Object.fromEntries(keys.filter(k => k in bag).map(k => [k, structuredClone(bag[k])])),
    set: async (values: Record<string, unknown>) => {
        writes.push(Object.keys(values))
        Object.assign(bag, structuredClone(values))
    },
})
;(globalThis as any).chrome = { storage: { local: area(store.local), sync: area(store.sync) } }

import {
    changeOptions,
    forgetAuth,
    getLogin,
    getOptions,
    loginOf,
    markAllRemovedSeen,
    noteNoAnswer,
    setAuth,
    setLastCheck,
    takeLoginAlert,
} from '../storage'

const MIN = 60 * 1000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const NOW = new Date(2026, 11, 22, 9).getTime()
const auth = { user: 'me', origin: 'https://scored.co', apiKey: 'k', apiSecret: 's' }

beforeEach(() => {
    for (const bag of [store.local, store.sync]) for (const k of Object.keys(bag)) delete bag[k]
    writes = []
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    return () => vi.useRealTimers()
})

describe('your login: there, lost, or never there', () => {
    it('is lost only if it was there', async () => {
        expect(await getLogin()).toEqual({ state: 'never', user: '', origin: 'https://patriots.win' })
        await setAuth(auth)
        expect(await getLogin()).toEqual({ state: 'in', user: 'me', origin: 'https://scored.co' })
        await forgetAuth(auth)
        expect(await getLogin()).toEqual({ state: 'lost', user: 'me', origin: 'https://scored.co' })
        expect(store.local.login_lost).toEqual({ at: NOW, user: 'me', origin: 'https://scored.co' })
        await setAuth(auth)
        expect((await getLogin()).state).toBe('in')
        expect(store.local.login_lost).toBeNull()
    })

    it('a newer session isn’t lost along with the one the site refused', async () => {
        await setAuth({ ...auth, apiKey: 'newer' })
        await forgetAuth(auth)
        expect((await getLogin()).state).toBe('in')
        expect(store.local.login_lost).toBeNull()
    })

    it('knows a loss that 0.0.10 and before noted nothing of', () => {
        expect(loginOf({ auth: null, last_origin: 'https://scored.co' })).toEqual({
            state: 'lost',
            user: '',
            origin: 'https://scored.co',
        })
        expect(loginOf({ backfilled_users: { me: 1 } }).state).toBe('lost')
        expect(loginOf({ backfilled_users: {} }).state).toBe('never')
    })
})

describe('the one alert about a lost login', () => {
    const take = (now: number) => takeLoginAlert(30 * MIN, DAY, now)
    const lose = (at: number, over = {}) =>
        Object.assign(store.local, { auth: null, login_lost: { at, user: 'me', origin: auth.origin, ...over } })

    it('is due once the login stayed gone for the wait, once', async () => {
        lose(NOW)
        expect(await take(NOW + 30 * MIN - 1)).toBeNull()
        expect(await take(NOW + 30 * MIN)).toMatchObject({ state: 'lost', origin: auth.origin })
        expect(await take(NOW + 31 * MIN)).toBeNull()
        expect(await take(NOW + 9 * DAY)).toBeNull()
    })

    it('a second loss within a day waits for the day to pass, and is told of then if it’s still gone', async () => {
        lose(NOW)
        await take(NOW + 30 * MIN)
        lose(NOW + 2 * HOUR)
        expect(await take(NOW + 3 * HOUR)).toBeNull()
        expect(await take(NOW + DAY + 29 * MIN)).toBeNull()
        expect(await take(NOW + DAY + 30 * MIN)).not.toBeNull()
    })

    it('a loss with no time counts from the first look at it', async () => {
        Object.assign(store.local, { auth: null, last_origin: auth.origin })
        expect(await take(NOW)).toBeNull()
        expect(await take(NOW + 29 * MIN)).toBeNull()
        expect(await take(NOW + 30 * MIN)).not.toBeNull()
    })

    it('times ahead of the clock, which was set back since, count as now', async () => {
        lose(NOW + 5 * DAY)
        store.local.login_alert_at = NOW + 5 * DAY
        expect(await take(NOW)).toBeNull()
        expect(await take(NOW + DAY)).not.toBeNull()
    })

    it('writes nothing while there’s nothing to change', async () => {
        lose(NOW)
        await take(NOW + MIN)
        await setAuth(auth)
        writes = []
        await take(NOW + 2 * MIN)
        lose(NOW)
        await take(NOW + 3 * MIN)
        expect(writes).toEqual([])
    })
})

describe('since when the site hasn’t answered', () => {
    it('is the first try of the run, until a check works or you log in again', async () => {
        await noteNoAnswer(NOW)
        await noteNoAnswer(NOW + 5 * MIN)
        expect(store.local.no_answer_since).toBe(NOW)
        await setLastCheck(NOW + 6 * MIN)
        expect(store.local).toMatchObject({ last_check: NOW + 6 * MIN, no_answer_since: 0 })
        await noteNoAnswer(NOW + 7 * MIN)
        expect(store.local.no_answer_since).toBe(NOW + 7 * MIN)
        await setAuth(auth)
        expect(store.local.no_answer_since).toBe(0)
        // the clock was set back since
        store.local.no_answer_since = NOW + DAY
        await noteNoAnswer(NOW)
        expect(store.local.no_answer_since).toBe(NOW)
    })
})

describe('changing options', () => {
    it('changes what it’s given, and keeps the rest', async () => {
        await changeOptions({ interval: 5 })
        await Promise.all([changeOptions({ notifyMode: 'summary' }), changeOptions({ watchButtons: false })])
        expect(await getOptions()).toEqual({ interval: 5, watchButtons: false, notifyMode: 'summary' })
        await changeOptions({ notifyMode: 'off' })
        expect((await getOptions()).notifyMode).toBe('off')
    })

    it('leaves out what an option can’t be', async () => {
        await changeOptions({ interval: 5 })
        for (const interval of [0, 61, 2.5, NaN, '9', null]) await changeOptions({ interval: interval as number })
        await changeOptions({ notifyMode: 'never' as 'off', watchButtons: 'no' as unknown as boolean })
        expect(await getOptions()).toEqual({ interval: 5, watchButtons: true, notifyMode: 'each' })
    })
})

describe('marking removals as seen', () => {
    it('writes only when something was new', async () => {
        store.local.removed = { 1: { id: 1, unseen: true }, 2: { id: 2, unseen: false } }
        await markAllRemovedSeen()
        expect(store.local.removed).toEqual({ 1: { id: 1, unseen: false }, 2: { id: 2, unseen: false } })
        writes = []
        await markAllRemovedSeen()
        expect(writes).toEqual([])
    })
})
