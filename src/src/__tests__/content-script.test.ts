// The content script on a .win thread page (content.ts), run on a fake page: it adds
// no storage listener, and its Watch buttons still follow a watch made or dropped
// elsewhere and the Options switch, as the background tells them (watch-tabs.ts).
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'

type Listener = (message: any, sender: unknown, sendResponse: (response?: unknown) => void) => unknown

const NS = 'ghostedwatch'

// The little of the DOM the content script touches on this page
class FakeEl {
    tag: string
    attrs = new Map<string, string>()
    classes = new Set<string>()
    children: FakeEl[] = []
    parentElement: FakeEl | null = null
    style: Record<string, string> = {}
    textContent = ''
    label: FakeEl | null = null
    constructor(tag: string) {
        this.tag = tag
    }
    get className() {
        return [...this.classes].join(' ')
    }
    set className(value: string) {
        this.classes = new Set(value.split(/\s+/).filter(Boolean))
    }
    get classList() {
        return {
            add: (c: string) => void this.classes.add(c),
            contains: (c: string) => this.classes.has(c),
            toggle: (c: string, on = !this.classes.has(c)) => {
                if (on) this.classes.add(c)
                else this.classes.delete(c)
                return on
            },
        }
    }
    // a Watch button's markup: its ghost and its label
    set innerHTML(html: string) {
        this.label = html.includes(`${NS}-watch-label`) ? new FakeEl('span') : null
    }
    get childElementCount() {
        return this.children.length
    }
    setAttribute(name: string, value: string) {
        this.attrs.set(name, value)
    }
    getAttribute(name: string) {
        return this.attrs.get(name) ?? null
    }
    appendChild(child: FakeEl) {
        child.parentElement = this
        this.children.push(child)
        return child
    }
    remove() {
        if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this)
        this.parentElement = null
    }
    addEventListener() {}
    querySelector(selector: string): FakeEl | null {
        const cls = selector.startsWith('.') ? selector.slice(1) : ''
        if (cls === `${NS}-watch-label`) return this.label
        return this.children.find(c => cls && c.classes.has(cls)) ?? null
    }
    querySelectorAll(): FakeEl[] {
        return this.children
    }
}

// Two comments, each with its action bar and permalink
const POST = 1000
const A = 12345
const B = 54321
const permalinks: FakeEl[] = []
const bars: FakeEl[] = []
const buttons = () => bars.flatMap(bar => bar.children.filter(c => c.classes.has(`${NS}-watch`)))
const label = (id: number) => buttons().find(b => b.getAttribute('data-cid') === String(id))?.label?.textContent

const location = { href: 'https://patriots.win/p/tqd3A/a-thread', origin: 'https://patriots.win', pathname: '/p/tqd3A/a-thread' }
;(globalThis as any).window = { location, addEventListener() {}, scrollX: 0, scrollY: 0 }
Object.defineProperty(globalThis, 'location', { value: location, configurable: true, writable: true })
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null }, configurable: true, writable: true })
;(globalThis as any).MutationObserver = class {
    observe() {}
    disconnect() {}
}
;(globalThis as any).document = {
    documentElement: new FakeEl('html'),
    head: new FakeEl('head'),
    body: new FakeEl('body'),
    prerendering: false,
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: () => null,
    addEventListener() {},
    querySelectorAll: (selector: string) => {
        if (selector === 'a[href*="/c/"]' || selector === 'a, button, span') return permalinks
        if (selector === `.${NS}-watch`) return buttons()
        if (selector === `.${NS}-watch:not(.${NS}-watch-own)`) {
            return buttons().filter(b => !b.classes.has(`${NS}-watch-own`))
        }
        return []
    },
}

// chrome.storage, handing out copies, with the background's own storage listener
// (background.ts) hearing every write, as the browser has it; and every listener any
// part of the content script adds to storage
const storageListeners: string[] = []
const event = (name: string) => ({
    addListener: () => void storageListeners.push(name),
    removeListener() {},
    hasListener: () => false,
})
const local: Record<string, unknown> = {}
const sync: Record<string, unknown> = {}
const heard: Array<Promise<void>> = []
const area = (name: string, bag: Record<string, unknown>) => ({
    get: async (keys: string[]) =>
        Object.fromEntries(keys.filter(k => k in bag).map(k => [k, structuredClone(bag[k])])),
    set: async (values: Record<string, unknown>) => {
        const changes: Record<string, chrome.storage.StorageChange> = {}
        for (const [k, v] of Object.entries(values)) {
            changes[k] = { oldValue: bag[k], newValue: structuredClone(v) }
            bag[k] = structuredClone(v)
        }
        heard.push(watchButtonsChanged(changes, name))
    },
    onChanged: event(`storage.${name}.onChanged`),
})
// The background's answer to the page's first read (background.ts 'list-other')
const answerFromStorage = async () => {
    const map = (local.other_items || {}) as Record<string, OtherItem>
    return { ids: watchedIds(map), sources: [], autoRoom: autoCommentRoom(map) }
}
let listOther: () => Promise<unknown> = answerFromStorage
// What the page's listeners hear from the background
const tabListeners: Listener[] = []
const delivered: unknown[] = []
;(globalThis as any).chrome = {
    runtime: {
        id: 'ghost',
        getURL: (path: string) => `chrome-extension://ghost/${path}`,
        sendMessage: async (message: any) => {
            if (message?.action === 'list-other') return listOther()
            if (message?.action === 'list-removed') return { removed: [] }
            return { ok: true }
        },
        onMessage: { addListener: (fn: Listener) => void tabListeners.push(fn) },
    },
    storage: {
        local: area('local', local),
        sync: area('sync', sync),
        session: area('session', {}),
        onChanged: event('storage.onChanged'),
    },
    tabs: {
        query: async () => [{ id: 7, url: location.href, incognito: false }],
        sendMessage: async (_tabId: number, message: unknown) => {
            delivered.push(message)
            for (const fn of tabListeners) fn(message, { id: 'ghost' }, () => {})
        },
    },
}

import { idToUuid } from '../win-api'
import { WATCH_STATE } from '../constants'
import { watchButtonsChanged } from '../watch-tabs'
import { startWatchButtons } from '../watch-ui'
import {
    addOtherItem,
    removeOtherItem,
    updateOtherItems,
    setOtherItems,
    getOptions,
    setOptions,
    watchedIds,
    autoCommentRoom,
    DEFAULT_OPTIONS,
    MAX_AUTO_TOTAL,
    type OtherItem,
} from '../storage'

for (const id of [A, B]) {
    const bar = new FakeEl('div')
    const permalink = new FakeEl('a')
    permalink.setAttribute('href', `/p/${idToUuid(POST)}/a-thread/c/${idToUuid(id)}`)
    permalink.textContent = 'permalink'
    bar.appendChild(permalink)
    bars.push(bar)
    permalinks.push(permalink)
}

// What the background stores for a Watch click on a comment (watch-other)
const watchOf = (id: number) => ({
    id,
    uuid: idToUuid(id),
    type: 'comment' as const,
    post_id: POST,
    post_uuid: idToUuid(POST),
    author: 'someone',
    community: 'TheDonald',
    created: 1,
    title: '',
    text: 'words',
})
const settle = async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve()
}
// the background has told the tab, and the page has taken it
const told = async () => {
    await Promise.all(heard.splice(0))
    await settle()
}

beforeAll(async () => {
    // the content script's session checks and timers stay still
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await import('../content')
    await settle()
})
afterAll(() => {
    vi.useRealTimers()
})

beforeEach(async () => {
    listOther = answerFromStorage
    await setOtherItems({})
    await setOptions(DEFAULT_OPTIONS)
    await told()
    delivered.length = 0
})

describe('the content script', () => {
    it('adds no storage.onChanged listener, to storage or to any of its areas', () => {
        expect(storageListeners).toEqual([])
        // it started: it listens to the background, and its buttons are on the page
        expect(tabListeners.length).toBeGreaterThan(0)
        expect(buttons()).toHaveLength(2)
        expect(label(A)).toBe('Watch')
    })

    it('shows a watch made in another tab, and an unwatch on the Watching page', async () => {
        await addOtherItem(watchOf(A))
        await told()
        expect(label(A)).toBe('Watching ✓')
        expect(label(B)).toBe('Watch')
        expect(delivered).toEqual([{ action: WATCH_STATE, ids: [A] }])

        // a check rewrites the map with every item's counts: the tab hears nothing
        await updateOtherItems(map => {
            map[A].visible_count = 1
        })
        await told()
        expect(delivered).toHaveLength(1)

        // the Watching page's Remove (unwatch-other)
        await removeOtherItem(A)
        await told()
        expect(label(A)).toBe('Watch')
        expect(delivered).toEqual([
            { action: WATCH_STATE, ids: [A] },
            { action: WATCH_STATE, ids: [] },
        ])
        expect(storageListeners).toEqual([])
    })

    it('takes the buttons off and puts them back with the Options switch, keeping up with watches meanwhile', async () => {
        await setOptions({ ...(await getOptions()), watchButtons: false })
        await told()
        expect(buttons()).toHaveLength(0)

        // a watch made while they're off, and an interval change, which the tab doesn't hear
        await addOtherItem(watchOf(B))
        await setOptions({ ...(await getOptions()), interval: 5 })
        await told()
        expect(delivered).toEqual([
            { action: WATCH_STATE, on: false },
            { action: WATCH_STATE, ids: [B] },
        ])
        expect(buttons()).toHaveLength(0)

        await setOptions({ ...(await getOptions()), watchButtons: true })
        await told()
        expect(buttons()).toHaveLength(2)
        expect(label(A)).toBe('Watch')
        expect(label(B)).toBe('Watching ✓')
    })

    it('keeps a change told while its first read is out over that read’s older answer', async () => {
        let answer!: (value: unknown) => void
        listOther = () => new Promise(resolve => (answer = resolve))
        const starting = startWatchButtons()
        await settle()
        // the read is out; a watch is made in another tab, and the tab is told
        await addOtherItem(watchOf(A))
        await told()
        // then the read answers with what it saw before that watch
        answer({ ids: [], sources: [], autoRoom: MAX_AUTO_TOTAL })
        await starting
        expect(buttons()).toHaveLength(2)
        expect(label(A)).toBe('Watching ✓')
    })
})
