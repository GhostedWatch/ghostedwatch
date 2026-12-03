// The in-page Watch buttons (watch-ui.ts) hear from here what they show: the ids
// watched, the room whole-post watches have left, and whether the buttons are on. A
// storage listener in the content script would be handed the old and new value of
// every write, in every .win tab, even the writes it ignores, Watch's whole
// other_items map at each check among them. The background hears every change
// anyway, so it tells the tabs, and only when what the buttons show changed.
import api from './api'
import { WIN_TAB_PATTERNS, WATCH_STATE } from './constants'
import { watchedIds, autoCommentRoom, type OtherItem } from './storage'

// What the tabs are told: each part only when it changed
export interface WatchState {
    ids?: number[]
    autoRoom?: number
    on?: boolean
}

type Items = Record<string, OtherItem>

const sameIds = (a: number[], b: number[]): boolean => {
    const was = new Set(a)
    return was.size === new Set(b).size && b.every(id => was.has(id))
}

// The watchButtons option as the buttons read it: on unless turned off
const buttonsOn = (options: unknown): boolean =>
    (options as { watchButtons?: unknown } | undefined)?.watchButtons !== false

// What one storage change means for the buttons, or undefined when it changes
// nothing they show. A check rewrites the map with every item's counts, and Firefox
// reports writes that change nothing.
export function watchStateChange(
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
): WatchState | undefined {
    const news: WatchState = {}
    const items = area === 'local' ? changes.other_items : undefined
    if (items) {
        const was = (items.oldValue || {}) as Items
        const now = (items.newValue || {}) as Items
        const ids = watchedIds(now)
        if (!sameIds(watchedIds(was), ids)) news.ids = ids
        const autoRoom = autoCommentRoom(now)
        if (autoCommentRoom(was) !== autoRoom) news.autoRoom = autoRoom
    }
    const options = area === 'sync' ? changes.options : undefined
    if (options && buttonsOn(options.oldValue) !== buttonsOn(options.newValue)) {
        news.on = buttonsOn(options.newValue)
    }
    return Object.keys(news).length ? news : undefined
}

// Every .win tab hears, a private window's or a container's too, since the buttons
// show there (the archive's messages leave those tabs out). One change's messages go
// after the last one's, so a tab can't end on an older word.
let telling: Promise<void> = Promise.resolve()
export function watchButtonsChanged(
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
): Promise<void> {
    const news = watchStateChange(changes, area)
    if (!news) return telling
    telling = telling
        .then(async () => {
            const tabs = await api.tabs.query({ url: WIN_TAB_PATTERNS })
            for (const t of tabs) {
                if (t.id != null) api.tabs.sendMessage(t.id, { action: WATCH_STATE, ...news }).catch(() => {})
            }
        })
        .catch(() => {})
    return telling
}
