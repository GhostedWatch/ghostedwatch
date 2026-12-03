// What the background tells .win tabs about their Watch buttons (watch-tabs.ts): the
// watched ids, the room whole-post watches have left, and whether the buttons are
// on, each only when it changed, to every .win tab, private windows' and containers'
// included.
import { describe, it, expect, beforeEach } from 'vitest'

const sent: Array<{ tabId: number; message: any }> = []
const queried: unknown[] = []
let openTabs: chrome.tabs.Tab[] = []
let query: () => Promise<chrome.tabs.Tab[]> = async () => openTabs
let refuse = new Set<number>()
;(globalThis as any).chrome = {
    tabs: {
        query: (q: unknown) => {
            queried.push(q)
            return query()
        },
        sendMessage: async (tabId: number, message: unknown) => {
            if (refuse.has(tabId)) throw new Error('Could not establish connection. Receiving end does not exist.')
            sent.push({ tabId, message })
        },
    },
}

import { watchButtonsChanged, watchStateChange } from '../watch-tabs'
import { WATCH_STATE, WIN_TAB_PATTERNS } from '../constants'
import { MAX_AUTO_TOTAL, type OtherItem } from '../storage'

const POST = 1000
const item = (id: number, over: Partial<OtherItem> = {}): OtherItem => ({
    id,
    uuid: `u${id}`,
    type: 'comment',
    post_id: POST,
    post_uuid: `u${POST}`,
    author: 'someone',
    community: 'TheDonald',
    created: 1,
    title: '',
    text: 'words',
    watched_at: 1,
    is_removed: false,
    removal_source: '',
    removal_count: 0,
    visible_count: 0,
    recorded: false,
    ...over,
})
const map = (...items: OtherItem[]): Record<string, OtherItem> => Object.fromEntries(items.map(w => [String(w.id), w]))
const items = (oldValue: unknown, newValue: unknown) => ({ other_items: { oldValue, newValue } })
const options = (oldValue: unknown, newValue: unknown) => ({ options: { oldValue, newValue } })
const tab = (id: number, url: string, over: Partial<chrome.tabs.Tab> & { cookieStoreId?: string } = {}) =>
    ({ id, url, incognito: false, ...over }) as chrome.tabs.Tab

beforeEach(() => {
    sent.length = 0
    queried.length = 0
    refuse = new Set()
    query = async () => openTabs
    openTabs = [tab(5, 'https://patriots.win/p/x/')]
})

describe('what the buttons are told', () => {
    it('tells every .win tab of a watch made anywhere, a private window’s and a container’s too', async () => {
        openTabs = [
            tab(5, 'https://patriots.win/p/x/'),
            tab(6, 'https://scored.co/c/TheDonald'),
            tab(7, 'https://patriots.win/p/x/', { incognito: true }),
            tab(8, 'https://patriots.win/p/x/', { cookieStoreId: 'firefox-container-1' }),
            tab(9, 'https://patriots.win/p/x/', { cookieStoreId: 'firefox-private' }),
        ]
        await watchButtonsChanged(items({}, map(item(12345))), 'local')
        expect(queried).toEqual([{ url: WIN_TAB_PATTERNS }])
        expect(sent.map(s => s.tabId)).toEqual([5, 6, 7, 8, 9])
        for (const s of sent) expect(s.message).toEqual({ action: WATCH_STATE, ids: [12345] })
    })

    it('says nothing for a write that changes nothing the buttons show', async () => {
        const before = map(item(1), item(2, { auto: true }))
        // a check's write: every item's counts and state, the same watches
        const after = map(item(1, { visible_count: 2, removal_count: 1 }), item(2, { auto: true, text: '' }))
        await watchButtonsChanged(items(before, after), 'local')
        // Firefox reports a write that changes nothing
        await watchButtonsChanged(items(before, structuredClone(before)), 'local')
        // other keys, and the right keys in the wrong area
        await watchButtonsChanged({ own_items: { oldValue: {}, newValue: { 1: {} } } }, 'local')
        await watchButtonsChanged(items({}, map(item(1))), 'sync')
        await watchButtonsChanged(options({}, { watchButtons: false }), 'local')
        expect(sent).toEqual([])
        expect(queried).toEqual([])
    })

    it('sends what changed: the ids, the room, or both', () => {
        // an unwatch on the Watching page
        expect(watchStateChange(items(map(item(1), item(2)), map(item(2))), 'local')).toEqual({ ids: [2] })
        // the first watch, into empty storage, and storage cleared
        expect(watchStateChange(items(undefined, map(item(1))), 'local')).toEqual({ ids: [1] })
        expect(watchStateChange(items(map(item(1)), undefined), 'local')).toEqual({ ids: [] })
        // a whole-post watch follows two of its thread's comments
        const post = item(POST, { type: 'post', watch_comments: true })
        expect(
            watchStateChange(items(map(post), map(post, item(1, { auto: true }), item(2, { auto: true }))), 'local'),
        ).toEqual({ ids: [1, 2, POST], autoRoom: MAX_AUTO_TOTAL - 2 })
        // a Watch click on a comment the thread watch follows makes it the user's own:
        // the same ids, one more comment of room
        expect(
            watchStateChange(
                items(map(post, item(1, { auto: true })), map(post, item(1, { auto: false }))),
                'local',
            ),
        ).toEqual({ autoRoom: MAX_AUTO_TOTAL })
    })

    it('counts a muted comment as not watched', () => {
        const post = item(POST, { type: 'post', watch_comments: true })
        // stopped watching inside a whole-post watch: kept, muted
        expect(
            watchStateChange(
                items(map(post, item(1, { auto: true })), map(post, item(1, { auto: true, muted: true }))),
                'local',
            ),
        ).toEqual({ ids: [POST] })
    })

    it('tells of the option only when the buttons are turned off or on', async () => {
        const on = { interval: 1, watchButtons: true, notifyMode: 'each' }
        const off = { ...on, watchButtons: false }
        await watchButtonsChanged(options(on, { ...on, interval: 5 }), 'sync')
        await watchButtonsChanged(options(undefined, on), 'sync')
        expect(sent).toEqual([])
        await watchButtonsChanged(options(on, off), 'sync')
        await watchButtonsChanged(options(off, { ...off, notifyMode: 'summary' }), 'sync')
        await watchButtonsChanged(options(off, undefined), 'sync')
        expect(sent.map(s => s.message)).toEqual([
            { action: WATCH_STATE, on: false },
            { action: WATCH_STATE, on: true },
        ])
    })

    it('tells the changes in the order they came, when a tab query answers late', async () => {
        let release!: () => void
        const late = new Promise<void>(r => (release = r))
        let calls = 0
        query = async () => {
            if (calls++ === 0) await late
            return openTabs
        }
        const first = watchButtonsChanged(items({}, map(item(1))), 'local')
        const second = watchButtonsChanged(items(map(item(1)), map(item(1), item(2))), 'local')
        release()
        await Promise.all([first, second])
        expect(sent.map(s => s.message.ids)).toEqual([[1], [1, 2]])
    })

    it('goes on past a tab it can’t reach, and past a failed tab query', async () => {
        openTabs = [tab(5, 'https://patriots.win/'), tab(6, 'https://patriots.win/'), { url: 'https://patriots.win/' } as chrome.tabs.Tab]
        refuse = new Set([5])
        await watchButtonsChanged(items({}, map(item(1))), 'local')
        expect(sent.map(s => s.tabId)).toEqual([6])
        query = async () => {
            throw new Error('no tabs')
        }
        await watchButtonsChanged(items(map(item(1)), {}), 'local')
        query = async () => openTabs
        await watchButtonsChanged(items({}, map(item(2))), 'local')
        expect(sent.map(s => s.message.ids)).toEqual([[1], [2]])
    })
})
