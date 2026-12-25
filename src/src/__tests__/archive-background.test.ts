// The personal archive's background (archive-background.ts), on a fake IndexedDB
// and an in-memory chrome.storage: who may use it, which thread a save is bound
// to, what a save keeps, the write queue, showing and dropping copies, the switch,
// Clear, room on a full disk, and the daily prune and its line.
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// In-memory chrome.storage that hands out copies, as the real one does
const store: { local: Record<string, unknown>; session: Record<string, unknown> } = { local: {}, session: {} }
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
    remove: (keys: string | string[]) => {
        for (const k of [keys].flat()) delete bag[k]
        return Promise.resolve()
    },
})
const sent: Array<{ tabId: number; message: any }> = []
let openTabs: chrome.tabs.Tab[] = []
;(globalThis as any).chrome = {
    storage: { local: area(store.local), session: area(store.session), sync: area({}) },
    runtime: { getURL: (path: string) => `chrome-extension://ghost/${path}` },
    tabs: {
        query: async () => openTabs,
        sendMessage: async (tabId: number, message: unknown) => {
            sent.push({ tabId, message })
        },
    },
}

import {
    handleArchiveMessage,
    noteTabAddress,
    forgetTab,
    archiveSettingsChanged,
    pruneArchiveDaily,
    _resetArchiveBackground,
    _archiveLimits,
} from '../archive-background'
import { postOf } from '../thread-address'
import { closeArchiveStore, keepComments, archiveUsage } from '../archive-store'
import { ARCHIVE_SETTINGS_KEY, getArchiveSettings } from '../storage'
import { LOG_KEY } from '../diaglog'
import { idToUuid } from '../win-api'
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
    ARCHIVE_ACTIONS,
    ARCHIVE_PAGE_ACTIONS,
    ARCHIVE_EXTENSION_ACTIONS,
    type PageComment,
} from '../archive-messages'

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const POST = 123456
const OTHER = 654321
const THREAD = (post: number, host = 'patriots.win') => `https://${host}/p/${idToUuid(post)}/a-title/`
const OPTIONS_URL = 'chrome-extension://ghost/src/options.html'
const FORBIDDEN = { ok: false, error: 'forbidden' }

const tabAt = (url: string, over: Partial<chrome.tabs.Tab> & { cookieStoreId?: string } = {}) =>
    ({ id: 5, url, incognito: false, ...over }) as chrome.tabs.Tab
const fromPage = (url = THREAD(POST), over: Record<string, unknown> = {}, tab = tabAt(url)) => ({
    tab,
    frameId: 0,
    url,
    ...over,
})
const fromOptions = (withTab = false) => ({
    url: OPTIONS_URL,
    ...(withTab && { tab: tabAt(OPTIONS_URL, { id: 9 }) }),
})
const send = (request: Record<string, unknown>, sender: unknown = fromPage()) =>
    handleArchiveMessage(request, sender as chrome.runtime.MessageSender)
const turnOn = () => send({ action: ARCHIVE_SET, on: true }, fromOptions())
const usage = async () => {
    const u = (await send({ action: ARCHIVE_USAGE }, fromOptions())) as unknown as { comments: number }
    return u.comments
}

const comment = (id: number, over: Partial<PageComment> = {}): PageComment => ({
    id,
    uuid: idToUuid(id),
    post: POST,
    postUuid: idToUuid(POST),
    parent: 0,
    community: 'TheDonald',
    author: 'someone',
    created: Date.now() - 60 * MINUTE,
    score: 1,
    edited: false,
    text: 'Words',
    seen: Date.now() - 1000,
    ...over,
})
const of = (post: number) => ({ post, postUuid: idToUuid(post) })
const save = (comments: unknown[], sender: unknown = fromPage()) => send({ action: ARCHIVE_SAVE, comments }, sender)

const logLines = () => (store.local[LOG_KEY] as string[] | undefined) || []
const lastLine = () => logLines()[logLines().length - 1]

beforeEach(async () => {
    for (const bag of [store.local, store.session]) for (const k of Object.keys(bag)) delete bag[k]
    sent.length = 0
    openTabs = []
    _resetArchiveBackground()
    closeArchiveStore()
    await new Promise(resolve => {
        const r = indexedDB.deleteDatabase('personal-archive')
        r.onsuccess = r.onerror = r.onblocked = resolve
    })
})
afterEach(() => {
    vi.restoreAllMocks()
})

describe('the address of a thread page', () => {
    it('names its post on every .win site, with or without a community before it', () => {
        expect(postOf(THREAD(POST))).toBe(POST)
        expect(postOf(THREAD(POST, 'scored.co'))).toBe(POST)
        expect(postOf(THREAD(POST, 'm.patriots.win'))).toBe(POST)
        expect(postOf(`https://scored.co/c/TheDonald/p/${idToUuid(POST)}/a-title/`)).toBe(POST)
        expect(postOf(`https://patriots.win/p/${idToUuid(POST)}/x/c/${idToUuid(77)}`)).toBe(POST)
        expect(postOf(`https://patriots.win/p/${idToUuid(POST)}`)).toBe(POST)
    })

    it('names none for other pages, other sites and malformed ids', () => {
        expect(postOf('https://patriots.win/')).toBe(0)
        expect(postOf('https://patriots.win/u/someone/')).toBe(0)
        expect(postOf(`https://example.com/p/${idToUuid(POST)}/`)).toBe(0)
        expect(postOf(`https://patriots.win.example.com/p/${idToUuid(POST)}/`)).toBe(0)
        expect(postOf(`http://patriots.win/p/${idToUuid(POST)}/`)).toBe(0)
        expect(postOf('https://patriots.win/p/!!!/')).toBe(0)
        expect(postOf(`https://patriots.win/x/p/${idToUuid(POST)}/`)).toBe(0)
        expect(postOf(undefined)).toBe(0)
    })
})

describe('who may use the archive', () => {
    it('refuses every page message from a private tab, a container tab, a subframe and any other page', async () => {
        await turnOn()
        await save([comment(1)])
        const url = THREAD(POST)
        const refused = [
            fromPage(url, {}, tabAt(url, { incognito: true })),
            fromPage(url, {}, tabAt(url, { cookieStoreId: 'firefox-container-1' })),
            fromPage(url, {}, tabAt(url, { cookieStoreId: 'firefox-private' })),
            fromPage(url, { frameId: 3 }),
            fromPage(url, { frameId: 3, frameType: 'sub_frame', documentLifecycle: 'active' }),
            fromPage(`https://example.com/p/${idToUuid(POST)}/`),
            fromPage(`http://patriots.win/p/${idToUuid(POST)}/`),
            { url },
            // no sender at all (undefined would take send's default)
            null,
        ]
        const requests = [
            { action: ARCHIVE_STATE },
            { action: ARCHIVE_SAVE, comments: [comment(2)] },
            { action: ARCHIVE_SHOW, post: POST, asks: [{ id: 1, edited: false, source: 'moderator' }] },
            { action: ARCHIVE_DROP, post: POST, ids: [1] },
        ]
        for (const [i, sender] of refused.entries())
            for (const request of requests) expect(await send(request, sender), `sender ${i}, ${request.action}`).toEqual(FORBIDDEN)
        expect(await usage()).toBe(1)
    })

    it('refuses the options page’s messages from a .win page', async () => {
        await turnOn()
        for (const action of ARCHIVE_EXTENSION_ACTIONS) expect(await send({ action, on: false })).toEqual(FORBIDDEN)
        expect((await getArchiveSettings()).on).toBe(true)
    })

    it('refuses a message that is no archive action, from anyone', async () => {
        await turnOn()
        expect(await send({ action: 'list-removed' })).toEqual(FORBIDDEN)
        expect(await send({ action: 'list-removed' }, fromOptions())).toEqual(FORBIDDEN)
    })

    it('takes the extension’s own pages, with a tab and without one', async () => {
        for (const sender of [fromOptions(), fromOptions(true), { url: 'chrome-extension://ghost/src/popup.html' }]) {
            expect(await send({ action: ARCHIVE_USAGE }, sender)).toMatchObject({ ok: true, comments: 0, bytes: 0 })
        }
    })

    it('waits for a prerendered page, and takes it once it’s shown', async () => {
        await turnOn()
        const url = THREAD(POST)
        const prerendered = fromPage(url, { frameId: 7, frameType: 'outermost_frame', documentLifecycle: 'prerender' })
        expect(await save([comment(1)], prerendered)).toEqual(FORBIDDEN)
        expect(await save([comment(1)], fromPage(url))).toEqual({ ok: true, kept: 1 })
    })

    it('takes the last batch of a page going into the back/forward cache, sent with another frameId', async () => {
        await turnOn()
        const left = THREAD(POST)
        // The tab shows the next thread already
        const sender = fromPage(left, { frameId: 4, frameType: 'outermost_frame', documentLifecycle: 'active' }, tabAt(THREAD(OTHER)))
        expect(await save([comment(1)], sender)).toEqual({ ok: true, kept: 1 })
    })

    it('notes nothing about where a private or container tab goes, nor anything while off', async () => {
        await noteTabAddress(tabAt(THREAD(POST)), THREAD(POST))
        expect(store.session).toEqual({})
        await turnOn()
        await noteTabAddress(tabAt(THREAD(POST), { incognito: true }), THREAD(POST))
        await noteTabAddress(tabAt(THREAD(POST), { cookieStoreId: 'firefox-container-2' }), THREAD(POST))
        expect(store.session).toEqual({})
        await noteTabAddress(tabAt(THREAD(POST)), THREAD(POST))
        expect(Object.keys(store.session)).toEqual(['personal_archive_tab_posts'])
    })
})

describe('the thread a save is bound to', () => {
    it('keeps only the comments of the thread the page or its tab shows, one by one', async () => {
        await turnOn()
        expect(await save([comment(1), comment(2, of(OTHER)), comment(3)])).toEqual({ ok: true, kept: 2 })
        // A page that shows no thread, in a tab that showed none, keeps nothing
        const front = 'https://patriots.win/'
        expect(await save([comment(4)], fromPage(front, {}, tabAt(front, { id: 6 })))).toEqual({ ok: true, kept: 0 })
        expect(await usage()).toBe(2)
    })

    it('takes a late batch from the thread a tab just left for a minute, and not after', async () => {
        await turnOn()
        const t0 = Date.now()
        const tab = tabAt(THREAD(OTHER))
        await noteTabAddress(tabAt(THREAD(POST)), THREAD(POST), t0)
        await noteTabAddress(tab, THREAD(OTHER), t0)
        // The site moved the page within the document, so it reports the new address
        const late = fromPage(THREAD(OTHER), {}, tab)
        vi.spyOn(Date, 'now').mockReturnValue(t0 + 30 * 1000)
        expect(await save([comment(1, { seen: t0 - 1000 })], late)).toEqual({ ok: true, kept: 1 })
        vi.spyOn(Date, 'now').mockReturnValue(t0 + 61 * 1000)
        expect(await save([comment(2, { seen: t0 - 1000 })], late)).toEqual({ ok: true, kept: 0 })
    })

    it('still knows the thread a tab left after the worker stopped in between', async () => {
        await turnOn()
        const t0 = Date.now()
        const tab = tabAt(THREAD(OTHER))
        await noteTabAddress(tabAt(THREAD(POST)), THREAD(POST), t0)
        await noteTabAddress(tab, THREAD(OTHER), t0)
        _resetArchiveBackground()
        expect(await save([comment(1)], fromPage(THREAD(OTHER), {}, tab))).toEqual({ ok: true, kept: 1 })
    })

    it('forgets a closed tab, and forgets where tabs went once it’s turned off', async () => {
        await turnOn()
        await noteTabAddress(tabAt(THREAD(POST)), THREAD(POST))
        await noteTabAddress(tabAt(THREAD(POST), { id: 6 }), THREAD(POST))
        await forgetTab(5)
        expect(Object.keys(store.session.personal_archive_tab_posts as object)).toEqual(['6'])
        const was = store.local[ARCHIVE_SETTINGS_KEY]
        await send({ action: ARCHIVE_SET, on: false }, fromOptions())
        archiveSettingsChanged({ [ARCHIVE_SETTINGS_KEY]: { oldValue: was, newValue: store.local[ARCHIVE_SETTINGS_KEY] } })
        expect(store.session.personal_archive_tab_posts).toEqual({})
    })
})

describe('what a save keeps', () => {
    it('checks every field, and takes names starting with - or _', async () => {
        await turnOn()
        const now = Date.now()
        const bad: Array<Partial<Record<keyof PageComment, unknown>>> = [
            { id: 0 },
            { id: 1.5 },
            { id: '7' },
            { uuid: idToUuid(8) },
            { postUuid: idToUuid(OTHER) },
            { parent: -1 },
            { parent: '3' },
            { community: 'The Donald' },
            { community: '' },
            { author: 'some one' },
            { author: '' },
            { author: 'a'.repeat(33) },
            { author: '<b>' },
            { created: Date.UTC(2018, 11, 31) },
            { created: now + 2 * DAY },
            { created: '1' },
            { score: 1.5 },
            { score: 1e9 },
            { score: -1e9 },
            { score: undefined },
            { edited: 'no' },
            { text: '' },
            { text: '   ' },
            { text: 'a'.repeat(40001) },
            { text: 7 },
            { seen: NaN },
        ]
        for (const change of bad) {
            expect(await save([{ ...comment(7), ...change }]), JSON.stringify(change)).toEqual({ ok: true, kept: 0 })
        }
        expect(await save([null, 'x', 7])).toEqual({ ok: true, kept: 0 })
        const good = [
            comment(11, { author: '-dash' }),
            comment(12, { author: '_under', community: 'Great_Awakening-2' }),
            comment(13, { parent: 11, score: -999999999, text: 'a'.repeat(40000) }),
            comment(14, { created: now + DAY - 1000 }),
        ]
        expect(await save(good)).toEqual({ ok: true, kept: 4 })
    })

    it('keeps no field a page adds', async () => {
        await turnOn()
        await save([{ ...comment(1), html: '<img src=x>', extra: 1 }])
        const shown = (await send({ action: ARCHIVE_SHOW, post: POST, asks: [{ id: 1, edited: false, source: 'moderator' }] })) as any
        expect(Object.keys(shown.copies[0]).sort()).toEqual(['author', 'created', 'edited', 'id', 'readAt', 'score', 'text'])
    })

    it('refuses a comment read before it was last turned off or cleared, and one read in the future', async () => {
        await turnOn()
        const now = Date.now()
        await send({ action: ARCHIVE_CLEAR }, fromOptions())
        const { resetAt } = await getArchiveSettings()
        expect(resetAt).toBeGreaterThanOrEqual(now)
        expect(await save([comment(1, { seen: resetAt - 1 })])).toEqual({ ok: true, kept: 0 })
        expect(await save([comment(2, { seen: Date.now() + 2 * MINUTE })])).toEqual({ ok: true, kept: 0 })
        expect(await save([comment(3, { seen: Date.now() })])).toEqual({ ok: true, kept: 1 })
    })

    it('skips the reader’s own comments', async () => {
        await turnOn()
        store.local.auth = { user: 'Me_Myself', origin: 'https://patriots.win', apiKey: 'k', apiSecret: 's' }
        expect(await save([comment(1, { author: 'me_myself' }), comment(2)])).toEqual({ ok: true, kept: 1 })
    })

    it('refuses a batch over 100, and anything while off', async () => {
        expect(await save([comment(1)])).toEqual({ ok: false, error: 'off' })
        expect(await send({ action: ARCHIVE_STATE })).toEqual({ ok: false, error: 'off' })
        await turnOn()
        expect(await send({ action: ARCHIVE_STATE })).toEqual({ ok: true, on: true })
        const many = Array.from({ length: 101 }, (_, i) => comment(i + 1))
        expect(await save(many)).toEqual(FORBIDDEN)
        expect(await save(many.slice(0, 100))).toEqual({ ok: true, kept: 100 })
    })
})

describe('the write queue', () => {
    it('refuses a batch read before a Clear that arrives after it', async () => {
        await turnOn()
        const batch = [comment(1), comment(2)]
        expect(await save(batch)).toEqual({ ok: true, kept: 2 })
        await send({ action: ARCHIVE_CLEAR }, fromOptions())
        expect(await usage()).toBe(0)
        expect(await save(batch)).toEqual({ ok: true, kept: 0 })
        expect(await usage()).toBe(0)
    })

    it('leaves nothing of a batch on its way while a Clear runs, whichever turn comes first', async () => {
        await turnOn()
        const batch = [comment(1), comment(2)]
        const saving = save(batch)
        const clearing = send({ action: ARCHIVE_CLEAR }, fromOptions())
        await Promise.all([saving, clearing])
        expect(await usage()).toBe(0)
    })

    it('saves nothing from a batch that lands after it was turned off', async () => {
        await turnOn()
        const turningOff = send({ action: ARCHIVE_SET, on: false }, fromOptions())
        const saving = save([comment(1)])
        await turningOff
        expect(((await saving) as { kept?: number }).kept ?? 0).toBe(0)
        expect(await usage()).toBe(0)
    })

    it('keeps a comment read after a Clear, sent after it', async () => {
        await turnOn()
        await send({ action: ARCHIVE_CLEAR }, fromOptions())
        const later = Date.now() + 5
        vi.spyOn(Date, 'now').mockReturnValue(later)
        expect(await save([comment(1, { seen: later })])).toEqual({ ok: true, kept: 1 })
    })
})

describe('showing copies', () => {
    const ask = (...ids: number[]) => ids.map(id => ({ id, edited: false, source: 'moderator' }))
    const deleted = (...ids: number[]) => ids.map(id => ({ id, edited: false, source: 'deleted' }))

    it('shows the copies under the thread the page shows, and only there', async () => {
        await turnOn()
        await save([comment(1, { text: 'First' }), comment(2)])
        const shown = (await send({ action: ARCHIVE_SHOW, post: POST, asks: ask(1, 2, 3) })) as any
        expect(shown.ok).toBe(true)
        expect(shown.copies.map((c: { id: number }) => c.id)).toEqual([1, 2])
        expect(shown.copies[0]).toMatchObject({ id: 1, author: 'someone', text: 'First', score: 1, edited: false })
        expect(shown.later).toEqual([])
        expect(await send({ action: ARCHIVE_SHOW, post: OTHER, asks: ask(1) })).toEqual(FORBIDDEN)
        expect(await send({ action: ARCHIVE_SHOW, post: POST, asks: [{ id: 1 }] })).toEqual(FORBIDDEN)
        // a source on the list, or a deletion, and nothing else
        for (const source of [undefined, '', 'somethingNew', 'constructor', 1]) {
            expect(await send({ action: ARCHIVE_SHOW, post: POST, asks: [{ id: 1, edited: false, source }] })).toEqual(FORBIDDEN)
        }
        expect(await send({ action: ARCHIVE_SHOW, post: POST, asks: ask(...Array.from({ length: 61 }, (_, i) => i + 1)) })).toEqual(
            FORBIDDEN,
        )
    })

    it('asks over 60 a minute from one tab wait for the next minute', async () => {
        await turnOn()
        const t0 = Date.now()
        const first = (await send({ action: ARCHIVE_SHOW, post: POST, asks: ask(...Array.from({ length: 50 }, (_, i) => i + 1)) })) as any
        expect(first.later).toEqual([])
        const second = (await send({ action: ARCHIVE_SHOW, post: POST, asks: ask(51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62) })) as any
        expect(second.later).toEqual(ask(61, 62))
        // Another tab has a minute of its own
        const otherTab = fromPage(THREAD(POST), {}, tabAt(THREAD(POST), { id: 6 }))
        expect(((await send({ action: ARCHIVE_SHOW, post: POST, asks: ask(61, 62) }, otherTab)) as any).later).toEqual([])
        vi.spyOn(Date, 'now').mockReturnValue(t0 + MINUTE + 1000)
        expect(((await send({ action: ARCHIVE_SHOW, post: POST, asks: ask(61, 62) })) as any).later).toEqual([])
    })

    it('holds back a copy saved unedited of a comment the data now marks edited', async () => {
        await turnOn()
        await save([comment(1), comment(2, { edited: true })])
        const shown = (await send({
            action: ARCHIVE_SHOW,
            post: POST,
            asks: [
                { id: 1, edited: true, source: 'moderator' },
                { id: 2, edited: true, source: 'moderator' },
            ],
        })) as any
        expect(shown.copies.map((c: { id: number }) => c.id)).toEqual([2])
    })

    it('of comments their authors deleted, shows a copy that showed as removed for that removal, and drops the rest', async () => {
        await turnOn()
        await save([comment(1, { text: 'Banned words' }), comment(2), comment(3)])
        const first = (await send({ action: ARCHIVE_SHOW, post: POST, asks: [{ id: 1, edited: false, source: 'nuke' }] })) as any
        expect(first.copies[0]).not.toHaveProperty('removedBy')
        openTabs = [tabAt(THREAD(POST)), tabAt(THREAD(POST), { id: 6 })]
        const shown = (await send({ action: ARCHIVE_SHOW, post: POST, asks: deleted(1, 2, 3) })) as any
        expect(shown.copies).toEqual([expect.objectContaining({ id: 1, text: 'Banned words', removedBy: 'nuke' })])
        expect(await usage()).toBe(1)
        // only the copies dropped come off other tabs' pages
        expect(sent.map(s => [s.tabId, s.message])).toEqual([
            [5, { action: ARCHIVE_DROPPED, post: POST, ids: [2, 3] }],
            [6, { action: ARCHIVE_DROPPED, post: POST, ids: [2, 3] }],
        ])
        // asked again, it shows again, and tells no tab
        sent.length = 0
        expect(((await send({ action: ARCHIVE_SHOW, post: POST, asks: deleted(1) })) as any).copies.map((c: { id: number }) => c.id)).toEqual([1])
        expect(sent).toEqual([])
    })

    it('drops no copy of a deletion asked about past the minute’s asks until it’s asked again', async () => {
        await turnOn()
        await save([comment(1)])
        await send({ action: ARCHIVE_SHOW, post: POST, asks: ask(...Array.from({ length: 60 }, (_, i) => i + 100)) })
        expect(((await send({ action: ARCHIVE_SHOW, post: POST, asks: deleted(1) })) as any).later).toEqual(deleted(1))
        expect(await usage()).toBe(1)
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + MINUTE + 1000)
        expect(((await send({ action: ARCHIVE_SHOW, post: POST, asks: deleted(1) })) as any).later).toEqual([])
        expect(await usage()).toBe(0)
    })

    it('never shows the reader’s own', async () => {
        await turnOn()
        await save([comment(1, { author: 'Later_Me' })])
        store.local.auth = { user: 'later_me', origin: 'https://patriots.win', apiKey: 'k', apiSecret: 's' }
        expect(((await send({ action: ARCHIVE_SHOW, post: POST, asks: ask(1) })) as any).copies).toEqual([])
    })
})

describe('dropping copies', () => {
    it('drops the copies of comments an edit emptied, and tells the other tabs in this browser’s windows', async () => {
        await turnOn()
        await save([comment(1), comment(2)])
        openTabs = [
            tabAt(THREAD(POST)),
            tabAt(THREAD(POST, 'scored.co'), { id: 6 }),
            tabAt(THREAD(POST), { id: 7, incognito: true }),
            tabAt(THREAD(POST), { id: 8, cookieStoreId: 'firefox-container-1' }),
        ]
        expect(await send({ action: ARCHIVE_DROP, post: POST, ids: [1, 9] })).toEqual({ ok: true, dropped: 1 })
        expect(await usage()).toBe(1)
        expect(sent.map(s => s.tabId).sort()).toEqual([5, 6])
        expect(sent[0].message).toEqual({ action: ARCHIVE_DROPPED, post: POST, ids: [1] })
    })

    it('tells no tab when nothing was dropped, and drops only under the page’s own thread', async () => {
        await turnOn()
        await save([comment(1)])
        openTabs = [tabAt(THREAD(POST))]
        expect(await send({ action: ARCHIVE_DROP, post: POST, ids: [9] })).toEqual({ ok: true, dropped: 0 })
        expect(sent).toEqual([])
        expect(await send({ action: ARCHIVE_DROP, post: OTHER, ids: [1] })).toEqual(FORBIDDEN)
        expect(await send({ action: ARCHIVE_DROP, post: POST, ids: ['1'] })).toEqual(FORBIDDEN)
        expect(await usage()).toBe(1)
    })
})

describe('the switch and Clear', () => {
    it('is off by default, and makes no database before the first turn-on', async () => {
        expect(await send({ action: ARCHIVE_USAGE }, fromOptions())).toEqual({
            ok: true,
            comments: 0,
            bytes: 0,
            settings: { on: false, days: 30, resetAt: 0, picked: false },
        })
        expect(await send({ action: ARCHIVE_CLEAR }, fromOptions())).toEqual({ ok: true })
        await pruneArchiveDaily()
        expect(await save([comment(1)])).toEqual({ ok: false, error: 'off' })
        expect((await indexedDB.databases()).map(d => d.name)).not.toContain('personal-archive')
        expect(store.local[ARCHIVE_SETTINGS_KEY]).toBeUndefined()
    })

    const set = (changes: Record<string, unknown>) => send({ action: ARCHIVE_SET, ...changes }, fromOptions())

    it('takes only a listed number of days, and sets the reset time when turned off', async () => {
        expect(await set({ days: 90 })).toMatchObject({ settings: { days: 90 } })
        expect(await set({ days: 45 })).toMatchObject({ settings: { days: 90 } })
        expect(await set({ days: '30' })).toMatchObject({ settings: { days: 90 } })
        expect(await set({ on: 'yes' })).toMatchObject({ settings: { on: false } })
        expect(await set({ on: true })).toMatchObject({ settings: { on: true, resetAt: 0 } })
        const before = Date.now()
        const off = (await set({ on: false })) as any
        expect(off.settings.on).toBe(false)
        expect(off.settings.resetAt).toBeGreaterThanOrEqual(before)
        expect(await getArchiveSettings()).toEqual(off.settings)
    })

    // What 0.0.10 and before stored, which kept copies 7 days unless you picked 30 or 90
    const stored = async (settings: Record<string, unknown>) => {
        store.local[ARCHIVE_SETTINGS_KEY] = settings
        return (await getArchiveSettings()).days
    }

    it('keeps copies 30 days for whoever turns them on from now on', async () => {
        expect(await set({ on: true })).toMatchObject({ settings: { on: true, days: 30 } })
        // The invite was turned down, so they were never on
        expect(await stored({ on: false, days: 7, resetAt: 0, answered: true })).toBe(30)
        expect(await set({ on: true })).toMatchObject({ settings: { on: true, days: 30 } })
        // They were on, and off again
        expect(await stored({ on: false, days: 7, resetAt: 5, answered: true })).toBe(7)
        expect(await set({ on: true })).toMatchObject({ settings: { on: true, days: 30 } })
    })

    it('leaves copies that are on already at the days they had', async () => {
        expect(await stored({ on: true, days: 7, resetAt: 0, answered: true })).toBe(7)
        expect(await set({ on: true })).toMatchObject({ settings: { days: 7 } })
        expect(await stored({ on: true })).toBe(7)
        expect(await stored({ on: true, days: 90, resetAt: 0, answered: true })).toBe(90)
    })

    it('goes on with the days you picked, also after they were off for a while', async () => {
        await set({ on: true })
        await set({ days: 7 })
        await set({ on: false })
        expect(await set({ on: true })).toMatchObject({ settings: { on: true, days: 7 } })
        expect(await stored({ on: false, days: 90, resetAt: 5, answered: true })).toBe(90)
        expect(await set({ on: true })).toMatchObject({ settings: { on: true, days: 90 } })
    })

    it('tells .win tabs in this browser’s own windows when it’s turned on, off or cleared', async () => {
        openTabs = [
            tabAt(THREAD(POST)),
            tabAt(THREAD(POST), { id: 7, incognito: true }),
            tabAt(THREAD(POST), { id: 8, cookieStoreId: 'firefox-container-1' }),
        ]
        const change = (oldValue: unknown, newValue: unknown) =>
            archiveSettingsChanged({ [ARCHIVE_SETTINGS_KEY]: { oldValue, newValue } })
        await change(undefined, { on: true, days: 7, resetAt: 0 })
        await change({ on: true, days: 7, resetAt: 0 }, { on: true, days: 30, resetAt: 0 })
        await change({ on: true, days: 30, resetAt: 0 }, { on: true, days: 30, resetAt: 5 })
        await change({ on: true, days: 30, resetAt: 5 }, { on: false, days: 30, resetAt: 9 })
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(sent).toEqual([
            { tabId: 5, message: { action: ARCHIVE_CHANGED, on: true, reset: false } },
            { tabId: 5, message: { action: ARCHIVE_CHANGED, on: true, reset: true } },
            { tabId: 5, message: { action: ARCHIVE_CHANGED, on: false, reset: true } },
        ])
    })

    it('clears every copy and stays on', async () => {
        await turnOn()
        await save([comment(1), comment(2, of(OTHER))], fromPage())
        await save([comment(3, of(OTHER))], fromPage(THREAD(OTHER)))
        expect(await usage()).toBe(2)
        expect(await send({ action: ARCHIVE_CLEAR }, fromOptions())).toEqual({ ok: true })
        expect(await usage()).toBe(0)
        expect((await getArchiveSettings()).on).toBe(true)
        expect(logLines().some(line => line.endsWith('personal archive: cleared'))).toBe(true)
    })

    it('answers with the settings when the copies can’t be read, so it can still be turned off', async () => {
        await turnOn()
        closeArchiveStore()
        vi.spyOn(indexedDB, 'open').mockImplementation(() => {
            throw new DOMException('broken', 'UnknownError')
        })
        expect(await send({ action: ARCHIVE_USAGE }, fromOptions())).toMatchObject({
            ok: true,
            comments: null,
            bytes: null,
            settings: { on: true },
        })
        expect(await send({ action: ARCHIVE_SET, on: false }, fromOptions())).toMatchObject({
            ok: true,
            settings: { on: false },
        })
    })
})

describe('room on a full disk', () => {
    // A put the browser refuses for space, as a full disk or a used-up quota does
    let failPuts = 0
    const storeProto = (globalThis as any).IDBObjectStore.prototype
    const realPut = storeProto.put
    beforeEach(() => {
        failPuts = 0
        storeProto.put = function (this: IDBObjectStore, ...args: unknown[]) {
            if (failPuts > 0 && this.name === 'comments') {
                failPuts--
                throw new DOMException('out of room', 'QuotaExceededError')
            }
            return realPut.apply(this, args)
        }
    })
    afterEach(() => {
        storeProto.put = realPut
    })

    it('makes room once, the longest-unvisited threads first, and tries the batch again', async () => {
        await turnOn()
        const now = Date.now()
        await save(
            [1, 2, 3, 4, 5].map(id => comment(id, { ...of(OTHER), seen: now - 2 * 60 * MINUTE })),
            fromPage(THREAD(OTHER)),
        )
        await save([6, 7, 8, 9, 10].map(id => comment(id, { seen: now - 60 * MINUTE })))
        failPuts = 1
        expect(await save([comment(11)])).toEqual({ ok: true, kept: 1 })
        // The other thread went to make room; this one and the new comment stayed
        expect(await usage()).toBe(6)
        // A save got through, so the next time out of room makes room again
        failPuts = 2
        expect(await save([comment(12)])).toEqual({ ok: false, error: 'not saved' })
        // Its one thread was the longest unvisited
        expect(await usage()).toBe(0)
    })

    it('makes no more room until a save gets through', async () => {
        await turnOn()
        const now = Date.now()
        await save([1, 2].map(id => comment(id, { ...of(OTHER), seen: now - 2 * 60 * MINUTE })), fromPage(THREAD(OTHER)))
        await save([3, 4].map(id => comment(id, { seen: now - 60 * MINUTE })))
        failPuts = 2
        expect(await save([comment(5)])).toEqual({ ok: false, error: 'not saved' })
        expect(await usage()).toBe(2)
        failPuts = 1
        expect(await save([comment(6)])).toEqual({ ok: false, error: 'not saved' })
        expect(await usage()).toBe(2)
    })

    it('counts a save that kept nothing as no save getting through', async () => {
        await turnOn()
        const now = Date.now()
        await save([1, 2].map(id => comment(id, { ...of(OTHER), seen: now - 2 * 60 * MINUTE })), fromPage(THREAD(OTHER)))
        await save([3, 4].map(id => comment(id, { seen: now - 60 * MINUTE })))
        failPuts = 2
        expect(await save([comment(5)])).toEqual({ ok: false, error: 'not saved' })
        expect(await usage()).toBe(2)
        // A thread this tab never showed: nothing written
        expect(await save([comment(6, of(777777))])).toEqual({ ok: true, kept: 0 })
        failPuts = 1
        expect(await save([comment(7)])).toEqual({ ok: false, error: 'not saved' })
        expect(await usage()).toBe(2)
    })
})

describe('the cap', () => {
    const limits = { ..._archiveLimits }
    afterEach(() => {
        Object.assign(_archiveLimits, limits)
    })
    // What one comment of these takes, kept in the other thread an hour before the rest
    const oneComment = async () => {
        await save([comment(1, { ...of(OTHER), seen: Date.now() - 2 * 60 * MINUTE })], fromPage(THREAD(OTHER)))
        return ((await send({ action: ARCHIVE_USAGE }, fromOptions())) as unknown as { bytes: number }).bytes
    }

    it('keeps no more of one thread than its share, so its page can’t push the others out', async () => {
        await turnOn()
        const one = await oneComment()
        _archiveLimits.threadBytes = Math.floor(one * 3.5)
        expect(await save([2, 3, 4, 5, 6].map(id => comment(id)))).toEqual({ ok: true, kept: 3 })
        expect(await usage()).toBe(4)
    })

    it('prunes the threads opened longest ago once the copies pass the cap', async () => {
        await turnOn()
        const one = await oneComment()
        _resetArchiveBackground()
        _archiveLimits.capBytes = one * 3
        expect(await save([2, 3, 4].map(id => comment(id, { seen: Date.now() - 60 * MINUTE })))).toEqual({
            ok: true,
            kept: 3,
        })
        // Four comments over a cap of three: the other thread, opened first, went
        expect(await usage()).toBe(3)
    })
})

describe('the daily prune and its line', () => {
    it('prunes once a day, past the days kept, and keeps pruning while off', async () => {
        await turnOn()
        const t0 = Date.now()
        await keepComments([comment(1, { seen: t0 - 31 * DAY }), comment(2, { seen: t0 - 28 * DAY })])
        await pruneArchiveDaily(t0)
        expect(await usage()).toBe(1)
        await send({ action: ARCHIVE_SET, on: false }, fromOptions())
        await keepComments([comment(3, { seen: t0 - 31 * DAY })])
        await pruneArchiveDaily(t0 + 60 * MINUTE)
        expect(await usage()).toBe(2)
        await pruneArchiveDaily(t0 + DAY)
        expect(await usage()).toBe(1)
    })

    it('says whether saving worked and how many copies showed, in buckets, and nothing about what was read', async () => {
        await turnOn()
        const t0 = Date.now()
        // The first prune after turning it on has no day behind it, so no line
        await pruneArchiveDaily(t0)
        const before = logLines().length
        expect(lastLine()).toMatch(/personal archive: turned on$/)
        await save([
            comment(987654, { author: 'Unique_Reader_Name', community: 'UniqueCommunity', text: 'Secret words' }),
            comment(2),
        ])
        await send({ action: ARCHIVE_SHOW, post: POST, asks: [{ id: 987654, edited: false, source: 'moderator' }], held: true })
        await pruneArchiveDaily(t0 + DAY)
        const added = logLines().slice(before)
        expect(added).toHaveLength(1)
        expect(added[0].replace(/^\S+ \S+ /, '')).toBe(
            'personal archive: saving worked, copies shown: 1 to 9, some held back for an unknown removal source',
        )
        for (const secret of ['987654', 'Unique_Reader_Name', 'UniqueCommunity', 'Secret', String(POST), idToUuid(POST)]) {
            expect(logLines().join('\n')).not.toContain(secret)
        }
        // A new day starts empty
        await pruneArchiveDaily(t0 + 2 * DAY)
        expect(lastLine().replace(/^\S+ \S+ /, '')).toBe('personal archive: nothing saved, copies shown: none')
    })

    it('counts ten or more copies shown as one bucket', async () => {
        await turnOn()
        const t0 = Date.now()
        await pruneArchiveDaily(t0)
        await save(Array.from({ length: 12 }, (_, i) => comment(i + 1)))
        await send({ action: ARCHIVE_SHOW, post: POST, asks: Array.from({ length: 12 }, (_, i) => ({ id: i + 1, edited: false, source: 'moderator' })) })
        await pruneArchiveDaily(t0 + DAY)
        expect(lastLine()).toMatch(/personal archive: saving worked, copies shown: 10 or more$/)
    })
})

describe('the messages', () => {
    it('are each a page action or an extension-page action', () => {
        expect([...ARCHIVE_PAGE_ACTIONS, ...ARCHIVE_EXTENSION_ACTIONS].sort()).toEqual([...ARCHIVE_ACTIONS].sort())
        expect(new Set(ARCHIVE_ACTIONS).size).toBe(ARCHIVE_ACTIONS.length)
    })
})
