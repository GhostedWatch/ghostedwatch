// The background itself (background.ts) in a stand-in browser: what installing opens, the
// "!" and the one alert about a lost login, alerts turned off, the first check's alert, and
// what the pages ask of it. The clock is the test's own: a minute passing fires the check
// timer, as in the browser, and nothing else moves by itself.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const MIN = 60 * 1000
const HOUR = 60 * MIN
const HOME = 'chrome-extension://ghost/'

type Bag = Record<string, any>
type Tab = {
    id: number
    windowId: number
    url: string
    active: boolean
    incognito?: boolean
    lastAccessed?: number
    discarded?: boolean
    frozen?: boolean
}
// What the browser keeps while the background worker stops and starts
let disk: { local: Bag; sync: Bag; session: Bag }
let tabs: Tab[]
let alerts: Array<{ id: string; title: string; message: string }>
let cleared: string[]
let badge: string
let focusedWindow: number
let asked: Array<{ tab: number; action: string }>
let timer: Bag | undefined
let heldUp: number // the id of a tab that a script can't get into, and that never says so
let scripted: number[] // the tabs that got the page script
let noWindow: boolean // every window is closed, and the browser runs on
// What the site says: about the login, and on the account's profile. 'unsaid' answers for
// the profile alone, and a slow site doesn't answer in this test's time. `visible`: the
// items anyone can still see, whatever the profile says. `second`: a second account's own.
let site: {
    login: 'good' | 'refused' | 'unsaid' | 'no answer'
    slow?: boolean
    items: Bag[]
    second?: Bag[]
    visible?: number[]
}

const event = () => {
    const listeners: Array<(...args: any[]) => unknown> = []
    return { addListener: (f: (...args: any[]) => unknown) => void listeners.push(f), fire: (...args: any[]) => listeners.map(f => f(...args)) }
}
let on: Record<'installed' | 'startup' | 'alarm' | 'message' | 'removed' | 'clicked' | 'changed', ReturnType<typeof event>>

const area = (name: 'local' | 'sync' | 'session') => ({
    get: async (keys: string | string[]) =>
        Object.fromEntries([keys].flat().filter(k => k in disk[name]).map(k => [k, structuredClone(disk[name][k])])),
    set: async (values: Bag) => {
        const changes: Bag = {}
        for (const [k, v] of Object.entries(values)) {
            if (JSON.stringify(disk[name][k]) === JSON.stringify(v)) continue
            changes[k] = { oldValue: disk[name][k], newValue: structuredClone(v) }
            disk[name][k] = structuredClone(v)
        }
        if (Object.keys(changes).length) on.changed.fire(changes, name)
    },
    remove: async (keys: string | string[]) => {
        for (const k of [keys].flat()) delete disk[name][k]
    },
})
const openTab = (url: string, over: Partial<Tab> = {}): Tab => {
    const tab = { id: 100 + tabs.length, windowId: 1, url, active: false, ...over }
    if (tab.active) for (const t of tabs) if (t.windowId === tab.windowId) t.active = false
    tabs.push(tab)
    return tab
}
const isWin = (url: string) => /^https:\/\/([\w-]+\.)*(patriots\.win|scored\.co)\//.test(url)

const makeBrowser = () => ({
    storage: { local: area('local'), sync: area('sync'), session: area('session'), onChanged: on.changed },
    runtime: {
        id: 'ghost',
        getURL: (path: string) => HOME + path,
        getManifest: () => ({ version: '0.0.0' }),
        getPlatformInfo: async () => ({}),
        openOptionsPage: async () => {},
        onInstalled: on.installed,
        onStartup: on.startup,
        onMessage: on.message,
        onMessageExternal: { addListener: () => {} },
    },
    alarms: {
        get: async () => timer,
        clear: async () => (timer = undefined),
        create: (name: string, o: Bag) => (timer = { name, ...o }),
        onAlarm: on.alarm,
    },
    action: {
        setBadgeText: ({ text }: { text: string }) => (badge = text),
        setBadgeBackgroundColor() {},
    },
    notifications: {
        create: async (id: string, o: { title: string; message: string }) => alerts.push({ id, title: o.title, message: o.message }),
        clear: async (id: string) => cleared.push(id),
        onClicked: on.clicked,
    },
    scripting: {
        executeScript: ({ target }: { target: { tabId: number } }) =>
            target.tabId === heldUp ? new Promise(() => {}) : Promise.resolve(void scripted.push(target.tabId)),
    },
    tabs: {
        query: async (q: { url?: string[] }) => tabs.filter(t => !q.url || isWin(t.url)),
        create: async ({ url, active }: { url: string; active: boolean }) => {
            if (noWindow) throw new Error('No current window')
            return openTab(url, { active })
        },
        update: async (id: number) => {
            const tab = tabs.find(t => t.id === id)!
            for (const t of tabs) if (t.windowId === tab.windowId) t.active = t === tab
        },
        sendMessage: async (tab: number, message: { action: string }) => {
            asked.push({ tab, action: message.action })
            throw new Error('Could not establish connection. Receiving end does not exist.')
        },
        onRemoved: on.removed,
    },
    windows: {
        update: async (id: number) => (focusedWindow = id),
        create: async ({ url }: { url: string }) => ({ tabs: [openTab(url, { active: true, windowId: 9 })] }),
    },
})

// Everything in here answers at once, so what an event set off is done in a few turns
const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r))
}
// A worker starts: a new copy of the code, with what the browser kept
async function startWorker() {
    on = { installed: event(), startup: event(), alarm: event(), message: event(), removed: event(), clicked: event(), changed: event() }
    ;(globalThis as any).chrome = makeBrowser()
    vi.resetModules()
    await import('../../background')
    await settle()
}
const install = async (reason = 'install') => {
    on.installed.fire({ reason, previousVersion: '0.0.10' })
    await settle()
}
// Minutes pass, and the check timer goes off every `step` of them
async function pass(minutes: number, step = 1) {
    for (let m = 0; m < minutes; m += step) {
        vi.setSystemTime(Date.now() + step * MIN)
        on.alarm.fire({ name: timer?.name })
        await settle()
    }
}
// The site answers nothing until the function this returns is called
const holdAnswers = () => {
    const answer = globalThis.fetch
    let letGo!: () => void
    const held = new Promise<void>(r => (letGo = r))
    ;(globalThis as any).fetch = async (url: string) => (await held, answer(url))
    return async () => (letGo(), settle())
}
const send = async (message: unknown): Promise<any> => {
    let answer: unknown
    on.message.fire(message, {}, (a: unknown) => (answer = a))
    await settle()
    return answer
}
let logins = 0
// A .win page sends its session: each login has keys of its own
const logIn = async (origin = 'https://patriots.win', user = 'me') => {
    site.login = 'good'
    await send({ action: 'set-auth', auth: { user, origin, apiKey: `key ${++logins}`, apiSecret: 's' } })
}
// What the popup says about your own, from what's stored
const popupStatus = async () => {
    const [{ readChecked }, { ownStatus }] = [await import('../use-checked'), await import('../status')]
    return ownStatus(await readChecked(), false)
}
const popupSays = async (): Promise<string> => (await popupStatus()).title
// The site stops taking the login, and the hourly question about it comes due
const loseLogin = async () => {
    site.login = 'refused'
    disk.local.session_checks = {}
    await pass(1)
}
const item = (id: number, over: Bag = {}) => ({
    id,
    uuid: `u${id}`,
    comment_parent_id: 0,
    parent_id: 1,
    parent_uuid: 'p1',
    community: 'Gardening',
    created: Date.now() - HOUR,
    is_removed: false,
    removal_source: '',
    raw_content: `comment ${id}`,
    ...over,
})
const removed = (id: number, over: Bag = {}) => item(id, { is_removed: true, removal_source: 'communityFilter', ...over })
// A post on the profile names no parent
const AS_POST = { comment_parent_id: undefined, parent_id: undefined, parent_uuid: undefined, title: 'A post' }

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date(2026, 11, 22, 9))
    disk = { local: {}, sync: {}, session: {} }
    tabs = []
    alerts = []
    cleared = []
    asked = []
    badge = ''
    focusedWindow = 0
    timer = undefined
    heldUp = 0
    scripted = []
    noWindow = false
    site = { login: 'good', items: [] }
    ;(globalThis as any).fetch = async (url: string) => {
        if (site.slow) return new Promise(() => {})
        const aboutLogin = url.includes('user/about.json')
        if (site.login === 'no answer' || (site.login === 'unsaid' && aboutLogin)) throw new TypeError('Failed to fetch')
        const thread = Number(url.match(/comment\/thread\?id=(\d+)/)?.[1])
        const body = aboutLogin
            ? site.login === 'good'
                ? { status: true, users: [{ username: 'me' }] }
                : { status: false, error: 'invalid user' }
            : thread
              ? { status: true, comments: site.visible?.includes(thread) ? [{ id: thread, raw_content: 'still here' }] : [] }
              : { status: true, content: (url.includes('user=second') && site.second) || site.items, has_more_entries: false }
        const text = JSON.stringify(body)
        return { ok: true, status: 200, json: async () => JSON.parse(text) }
    }
    await startWorker()
})
afterEach(() => vi.useRealTimers())

describe('installing', () => {
    const opened = () => tabs.map(t => `${t.url}${t.active ? ' in front' : ''}`)

    it('opens its own page in front, with patriots.win behind it', async () => {
        await install()
        expect(opened()).toEqual([`${HOME}src/welcome.html in front`, 'https://patriots.win/'])
    })

    it('with a .win tab open, opens its own page alone', async () => {
        openTab('https://scored.co/c/Gardening', { active: true })
        await install()
        expect(opened()).toEqual(['https://scored.co/c/Gardening', `${HOME}src/welcome.html in front`])
    })

    it('opens its page also when an open tab holds up, or sent its login already', async () => {
        heldUp = openTab('https://patriots.win/').id
        const next = openTab('https://patriots.win/new')
        await install()
        expect(opened()).toContain(`${HOME}src/welcome.html in front`)
        expect(scripted).toContain(next.id) // the tab after it is reached all the same

        tabs = []
        heldUp = 0
        await logIn()
        await install()
        expect(opened()).toContain(`${HOME}src/welcome.html in front`)
    })

    it('a .win tab that sleeps can’t send its login, so patriots.win loads behind the page too', async () => {
        for (const asleep of [{ discarded: true }, { frozen: true }]) {
            tabs = []
            openTab('https://scored.co/', asleep)
            await install()
            expect(opened()).toEqual(['https://scored.co/', `${HOME}src/welcome.html in front`, 'https://patriots.win/'])
        }
    })

    it('opens nothing at an update', async () => {
        await install('update')
        expect(tabs).toEqual([])
    })
})

describe('a login the site no longer takes', () => {
    beforeEach(async () => {
        await logIn()
        await pass(3)
        expect(badge).toBe('')
    })

    it('shows "!" on the icon until you log in again', async () => {
        await loseLogin()
        expect(badge).toBe('!')
        await pass(3)
        expect(badge).toBe('!')
        await send({ action: 'mark-seen' }) // the popup was opened
        expect(badge).toBe('!')
        // at once, not when the check that starts then is done
        site.slow = true
        await logIn()
        expect(badge).toBe('')
    })

    it('back after 5 minutes: no alert', async () => {
        await loseLogin()
        await pass(5)
        await logIn()
        await pass(3 * 60, 5)
        expect(alerts).toEqual([])
    })

    it('gone for 31 minutes: one alert, which goes once you’re logged in again', async () => {
        await loseLogin()
        await pass(29)
        expect(alerts).toEqual([])
        await pass(2)
        expect(alerts).toEqual([
            {
                id: 'login-lost|',
                title: "You're logged out of patriots.win",
                message: "Your own posts and comments aren't being checked. Log in there again to go on.",
            },
        ])
        // and no more of them, days on
        await pass(3 * 24 * 60, 30)
        expect(alerts).toHaveLength(1)
        cleared = []
        await logIn()
        expect(cleared).toContain('login-lost|')
    })

    it('gone and back five times in a day: one alert, and one more a day later', async () => {
        for (let round = 0; round < 5; round++) {
            await loseLogin()
            await pass(45, 5)
            await logIn()
            await pass(2 * 60, 10)
        }
        expect(alerts).toHaveLength(1)
        await pass(24 * 60, 30)
        await loseLogin()
        await pass(45, 5)
        expect(alerts).toHaveLength(2)
    })

    it('a worker that stops before the alert, and after it: one alert', async () => {
        await loseLogin()
        await pass(10)
        await startWorker()
        await pass(25)
        expect(alerts).toHaveLength(1)
        await startWorker()
        await pass(60, 5)
        expect(alerts).toHaveLength(1)
    })

    it('no answer from the site is not a lost login: no "!", no alert, and the popup knows since when', async () => {
        const since = Date.now() + MIN
        site.login = 'no answer'
        await pass(3 * 60, 1)
        expect(badge).toBe('')
        expect(alerts).toEqual([])
        expect(disk.local.no_answer_since).toBe(since)
        // it answers again, but not for the question about the login
        site.login = 'unsaid'
        disk.local.session_checks = {}
        await pass(60)
        expect(disk.local.no_answer_since).toBe(0)
        expect(badge).toBe('')
        expect(alerts).toEqual([])
    })

    it('with alerts off: the "!" alone', async () => {
        await send({ action: 'set-options', options: { notifyMode: 'off' } })
        await loseLogin()
        await pass(60, 5)
        expect(badge).toBe('!')
        expect(alerts).toEqual([])
    })

    it('a click on the alert brings the site’s tab to the front and counts nothing as seen', async () => {
        site.items = [item(1)]
        await pass(1)
        site.items = [removed(1)]
        await pass(2)
        await loseLogin()
        await pass(31)
        const tab = openTab('https://patriots.win/new', { windowId: 7 })
        openTab('https://example.com/', { windowId: 7, active: true })
        on.clicked.fire(alerts[alerts.length - 1].id)
        await settle()
        expect(tab.active).toBe(true)
        expect(focusedWindow).toBe(7)
        expect(disk.local.removed[1].unseen).toBe(true)
    })
})

describe('the lost-login alert and the browser', () => {
    it('waits for a check of its own as the browser starts, when a tab may be about to send the login', async () => {
        await logIn()
        await loseLogin()
        const nextMorning = async () => {
            vi.setSystemTime(Date.now() + 10 * HOUR)
            await startWorker()
            on.startup.fire()
            on.alarm.fire({ name: timer?.name })
            await settle()
        }
        await nextMorning()
        expect(alerts).toEqual([])
        await logIn()
        await pass(2)
        expect(alerts).toEqual([])

        // still gone a minute later: then it goes out
        await loseLogin()
        await nextMorning()
        expect(alerts).toEqual([])
        await pass(1)
        expect(alerts).toHaveLength(1)
    })

    it('with every window closed, a click on it opens the site in a new one', async () => {
        await logIn()
        await loseLogin()
        await pass(31)
        noWindow = true
        on.clicked.fire(alerts[0].id)
        await settle()
        expect(tabs.map(t => t.url)).toEqual(['https://patriots.win/'])
    })
})

describe('without a login to lose', () => {
    it('someone who never logged in sees no "!" and gets no alert', async () => {
        await install()
        await pass(5 * 60, 5)
        expect(badge).toBe('')
        expect(alerts).toEqual([])
    })

    it('a login lost with an older version, which noted nothing, gets its "!" and one alert', async () => {
        disk.local = { auth: null, last_origin: 'https://scored.co', backfilled_users: { me: 1 } }
        await install('update')
        expect(badge).toBe('!')
        await pass(30)
        expect(alerts).toEqual([])
        await pass(60, 1)
        expect(alerts.map(a => a.title)).toEqual(["You're logged out of scored.co"])
    })
})

describe('a login that comes while a check is running', () => {
    it('gets its first check right after that one, not at the next one an hour later', async () => {
        disk.sync.options = { interval: 60 }
        disk.local.watch_sources = { 'user:bob': { key: 'user:bob', kind: 'user', name: 'bob', added: Date.now(), items: {} } }
        const letGo = holdAnswers()
        await pass(60, 60) // bob's page is being read
        site.items = [item(1), removed(2)]
        await logIn()
        expect(disk.local.backfilled_users).toBeUndefined()

        await letGo()
        expect(disk.local.backfilled_users).toEqual({ me: true })
        expect(Object.keys(disk.local.removed)).toEqual(['2'])
    })
})

describe('what the popup says is what the checks saw', () => {
    const NONE = 'None of your 2 recent posts and comments are removed.'

    it('a removal that one check has seen is neither removed for sure nor "none removed"', async () => {
        site.items = [item(1), item(2)]
        await logIn()
        expect(await popupSays()).toBe(NONE)
        site.items = [item(1), removed(2)]
        await pass(1)
        expect(await popupSays()).toBe('One of your posts or comments looks removed.')
        await pass(1)
        expect(await popupSays()).toBe('1 of your 2 recent posts and comments is removed.')
    })

    it('one the profile calls removed, but others can still see, doesn’t come and go', async () => {
        site.items = [item(1), item(2)]
        await logIn()
        site.items = [item(1), removed(2)]
        site.visible = [2]
        await pass(2)
        for (let i = 0; i < 4; i++) {
            expect(await popupSays()).toBe(NONE)
            await pass(1)
        }
        // back to normal on the profile, then removed for everyone: seen again at once
        site.items = [item(1), item(2)]
        await pass(1)
        site.items = [item(1), removed(2)]
        site.visible = []
        await pass(1)
        expect(await popupSays()).toBe('One of your posts or comments looks removed.')
    })

    it('the older ones go by the time of their own read, every 6 hours', async () => {
        site.items = Array.from({ length: 40 }, (_, i) => item(i + 1))
        await logIn()
        await pass(180, 60)
        expect((await popupStatus()).text).toBe('Your newest were checked just now, older ones 3 hours ago.')
    })

    it('one that a check has seen removed once, and that no check reads again, is left out', async () => {
        site.items = [item(1), item(2)]
        await logIn()
        site.items = [item(1), removed(2)]
        await pass(1)
        expect(await popupSays()).toBe('One of your posts or comments looks removed.')
        // a hundred newer ones come before it
        site.items = Array.from({ length: 100 }, (_, i) => item(i + 11, { created: Date.now() - i }))
        await pass(1)
        expect(await popupSays()).toBe('None of your 100 most recent posts and comments are removed.')
    })

    it('a first check that finds hundreds lists them all, and keeps what you watch', async () => {
        const watched = removed(1000, { source: 'other', author: 'bob', observed_utc: Date.now() - HOUR })
        disk.local.removed = { 1000: watched }
        site.items = Array.from({ length: 300 }, (_, i) => removed(i + 1, { created: Date.now() - (i + 1) * HOUR }))
        await logIn()
        for (let i = 0; i < 500 && !disk.local.backfilled_users; i++) await settle()
        expect(Object.keys(disk.local.removed)).toHaveLength(301)
        expect(await popupSays()).toBe('300 of your older posts and comments are removed.')
    })

    it('another account’s posts and removals aren’t counted as this one’s, and are again once it’s back', async () => {
        const { popupRows } = await import('../status')
        for (const firstIsLost of [false, true]) {
            disk.local = {}
            site.items = [item(1), removed(2), removed(3)]
            await logIn()
            expect(await popupSays()).toBe('2 of your older posts and comments are removed.')
            if (firstIsLost) await loseLogin()

            site.items = [item(11)]
            await logIn('https://patriots.win', 'second')
            expect(await popupSays()).toBe("Your one recent post or comment isn't removed.")
            const { yours, others } = popupRows(Object.values(disk.local.removed), 'second', () => false, 4)
            expect([yours, others.map(r => r.account)]).toEqual([[], ['me', 'me']])

            site.items = [item(1), removed(2), removed(3)]
            await logIn()
            expect(await popupSays()).toBe('2 of your older posts and comments are removed.')
        }
    })

    // As 0.0.10 left it: nothing says whose anything is
    const withoutNames = () => {
        for (const kept of [disk.local.own_items, disk.local.removed]) for (const i of Object.values<Bag>(kept)) delete i.account
    }

    it('what’s from before 0.0.11 is the one account’s that was used then', async () => {
        for (const then of ['logged in', 'lost', 'spelled two ways']) {
            disk.local = {}
            site.items = [item(1), removed(2), removed(3)]
            await logIn()
            withoutNames()
            if (then === 'lost') disk.local.auth = null // 0.0.10 noted nothing else about it
            if (then === 'spelled two ways') disk.local.backfilled_users.ME = true

            site.items = [item(11)]
            await logIn('https://patriots.win', 'second')
            expect(await popupSays()).toBe("Your one recent post or comment isn't removed.")
        }
    })

    it('with two used then, a check names what it reads, and the rest gets no wrong name', async () => {
        for (const secondChecked of [true, false]) {
            disk.local = {}
            site.items = [item(1), removed(2), removed(3)]
            await logIn()
            withoutNames()
            disk.local.auth.user = 'second'
            if (secondChecked) disk.local.backfilled_users.second = true

            site.items = [item(1), removed(2)] // 3 is too old to be read again
            await logIn()
            const whose = (kept: Record<string, Bag>) => Object.values(kept).map(i => i.account)
            expect([whose(disk.local.own_items), whose(disk.local.removed)]).toEqual([['me', 'me', undefined], ['me', undefined]])
            expect(await popupSays()).toBe('2 of your older posts and comments are removed.')
        }
    })

    it('another account that posts a lot doesn’t push yours out of what’s followed', async () => {
        const longAgo = { created: Date.now() - 1000 * HOUR }
        site.items = [item(1, longAgo), item(2, longAgo)]
        await logIn()
        for (let id = 1001; id <= 1500; id++) disk.local.own_items[id] = item(id, { account: 'second' })
        await pass(1)
        site.items = [item(1, longAgo), removed(2, longAgo)]
        await pass(2)
        expect(await popupSays()).toBe('1 of your 2 recent posts and comments is removed.')
        expect(alerts.map(a => a.title)).toEqual(['Your comment was removed'])
    })

    it('what a first check finds is its own account’s, also when another one logs in meanwhile', async () => {
        site.items = [removed(2)]
        site.second = [item(11)]
        const letGo = holdAnswers()
        await logIn()
        await logIn('https://patriots.win', 'second')
        await letGo()
        await settle()
        expect(await popupSays()).toBe("Your one recent post or comment isn't removed.")
        await logIn()
        expect(await popupSays()).toBe('1 of your older posts and comments is removed.')
    })
})

describe('what a page is told', () => {
    it('whose each removal is, also while the login is lost', async () => {
        site.items = [removed(2)]
        site.second = [removed(11)]
        await logIn('https://patriots.win', 'second')
        await logIn()
        const told = async () =>
            (await send({ action: 'list-removed' })).removed.map((r: Bag) => [r.id, r.source, r.author])
        const whose = [[2, 'own', ''], [11, 'other', 'second']]
        expect(await told()).toEqual(whose)
        await loseLogin()
        expect(await told()).toEqual(whose)
    })

    it('something about what’s watched, also when nothing can be read', async () => {
        ;(globalThis as any).chrome.storage.local.get = () => Promise.reject(new Error('Internal error'))
        let answered = 0
        on.message.fire({ action: 'list-other' }, {}, () => answered++)
        await settle()
        expect(answered).toBe(1)
    })
})

describe('a removal whose record is missing', () => {
    it('is listed again, and isn’t news', async () => {
        site.items = [item(1), removed(2)]
        await logIn()
        delete disk.local.removed['2'] // as versions before 0.0.11 could, to make room
        expect(await popupSays()).toBe('1 of your 2 recent posts and comments is removed.')
        await send({ action: 'mark-seen' })
        alerts = []
        await pass(1)
        expect(disk.local.removed['2']).toMatchObject({ backfill: true, unseen: false })
        expect([alerts, badge]).toEqual([[], ''])
    })

    it('that never got its alert either gets it now', async () => {
        site.items = [item(1), removed(2)]
        await logIn()
        // as if the browser had closed between two writes
        delete disk.local.removed['2']
        disk.local.notified_ids = []
        alerts = []
        await pass(1)
        expect(disk.local.removed['2']).toMatchObject({ unseen: true })
        expect(alerts).toHaveLength(1)
    })
})

describe('alerts about removals', () => {
    it('with every window closed, a click opens one, and only then are they seen', async () => {
        site.items = [removed(1)]
        await logIn()
        noWindow = true
        const { windows } = (globalThis as any).chrome
        const open = windows.create
        windows.create = async () => {
            throw new Error('No window either')
        }
        on.clicked.fire(alerts[0].id)
        await settle()
        expect(disk.local.removed['1'].unseen).toBe(true)

        windows.create = open
        on.clicked.fire(alerts[0].id)
        await settle()
        expect(tabs).toHaveLength(1)
        expect(disk.local.removed['1'].unseen).toBe(false)
    })

    it('the first check’s finds are older, and say so', async () => {
        site.items = [removed(1), removed(2, AS_POST), item(3)]
        await logIn()
        expect(alerts.map(a => [a.title, a.message])).toEqual([
            ['First check done', '2 of your older posts and comments are removed. New removals get their own alert.'],
        ])
        expect(disk.local.removed[1]).toMatchObject({ backfill: true, first_check: true })
        // one found after that is news
        site.items[2] = removed(3)
        await pass(2)
        expect(alerts[alerts.length - 1].title).toBe('Your comment was removed')
        expect(disk.local.removed[3].backfill).toBeUndefined()
    })

    it('one older find', async () => {
        site.items = [removed(1)]
        await logIn()
        expect(alerts[0].message).toBe('1 of your older comments is removed. New removals get their own alert.')
    })

    it('Off: none go out, and the icon still counts', async () => {
        site.items = [item(1)]
        await logIn()
        await send({ action: 'set-options', options: { notifyMode: 'off' } })
        site.items = [removed(1)]
        await pass(3)
        expect(alerts).toEqual([])
        expect(badge).toBe('1')
    })
})

describe('what the pages ask', () => {
    it('Options: a change is saved, the timer follows, and a wrong value changes nothing', async () => {
        await install()
        expect(await send({ action: 'set-options', options: { interval: 15 } })).toEqual({ ok: true })
        expect(disk.sync.options).toEqual({ interval: 15, watchButtons: true, notifyMode: 'each' })
        expect(timer?.periodInMinutes).toBe(15)
        await send({ action: 'set-options', options: { interval: 0, notifyMode: 'never', watchButtons: false } })
        expect(disk.sync.options).toEqual({ interval: 15, watchButtons: false, notifyMode: 'each' })
    })

    it('Log in: the site’s open tab comes to the front, and every .win tab is asked for its login', async () => {
        const older = openTab('https://patriots.win/', { lastAccessed: 1 })
        const newer = openTab('https://patriots.win/new', { lastAccessed: 2, windowId: 2 })
        const other = openTab('https://scored.co/', { lastAccessed: 3 })
        openTab('https://patriots.win/hot', { lastAccessed: 4, incognito: true, windowId: 3 })
        const before = tabs.length
        asked = []
        expect(await send({ action: 'open-site', origin: 'https://patriots.win' })).toEqual({ ok: true })
        expect(tabs).toHaveLength(before)
        expect(tabs.filter(t => t.active)).toEqual([newer])
        expect(focusedWindow).toBe(2)
        expect(asked.filter(a => a.action === 'send-auth-now').map(a => a.tab)).toEqual(
            expect.arrayContaining([older.id, newer.id, other.id]),
        )
    })

    it('Log in: with no tab of that site open, it opens the site, and only ever a .win one', async () => {
        openTab('https://patriots.win/')
        await send({ action: 'open-site', origin: 'https://scored.co' })
        expect(tabs[tabs.length - 1]).toMatchObject({ url: 'https://scored.co/', active: true })
        for (const origin of ['https://example.com', 'https://patriots.win.example.com', 'nonsense', undefined]) {
            tabs = []
            await send({ action: 'open-site', origin })
            expect(tabs.map(t => t.url)).toEqual(['https://patriots.win/'])
        }
    })
})
