import { MAX_AUTO_PER_POST, MAX_AUTO_TOTAL, type RemovedRecord } from './storage'
import api from './api'
import { fullTimestamp } from './time'

const LIMIT = `the ${MAX_AUTO_TOTAL.toLocaleString('en-US')}-comment limit is reached`
// What a whole-post watch can't follow, if anything, for its row on the Watching page.
// `followed` is how many of its comments it follows; `room` is autoCommentRoom().
// A post at its own cap first: making room elsewhere wouldn't help it.
export function threadLimitNote(followed: number, room: number): string {
    if (followed >= MAX_AUTO_PER_POST) return `New comments aren't followed: ${MAX_AUTO_PER_POST} is the most for one post.`
    if (room <= 0) {
        const which = followed ? 'New comments' : 'Its comments'
        return `${which} aren't followed: ${LIMIT}. Turn off All comments on another post to make room.`
    }
    return ''
}
// The in-page post menu's note on "Watch post + all comments" when there's no room.
export const MENU_FULL_NOTE = `Comments won't be followed: ${LIMIT}. Make room on the Watching page.`

export function sendMessage<T = any>(message: unknown): Promise<T> {
    return api.runtime.sendMessage(message)
}

// The personal archive's usage line on the options page: "1,234 comments kept, about
// 3.1 MB". Null counts are a store that couldn't be read.
export function archiveUsageLine(comments: number | null, bytes: number | null): string {
    if (comments === null || bytes === null) return "The copies couldn't be counted just now"
    if (!(comments > 0)) return 'No copies kept yet'
    const count = `${comments.toLocaleString('en-US')} ${comments === 1 ? 'comment' : 'comments'}`
    const KB = 1024
    const MB = KB * KB
    const size =
        bytes < 1000 * KB
            ? `${Math.max(1, Math.round(bytes / KB))} KB`
            : `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`
    return `${count} kept, about ${size}`
}

// A removed item's state for styling. The public-view audit marks an item hidden from
// others with `hidden`; detection itself only records publicly_removed or deleted.
export function displayStatus(rec: RemovedRecord): string {
    if (rec.reapproved_utc) return 'reapproved'
    if (rec.status === 'deleted') return 'deleted'
    if (rec.hidden || rec.status === 'shadow_removed') return 'shadow_removed'
    return rec.status
}

// When a removal was found and its item posted, in full, for the tooltip on its time
export const foundAndPosted = (rec: RemovedRecord): string =>
    `found ${fullTimestamp(rec.observed_utc)}${rec.created ? ` · posted ${fullTimestamp(rec.created)}` : ''}`

// Short, human label for a removed item's status (no "publicly_" noise).
export function statusLabel(rec: RemovedRecord): string {
    const s = displayStatus(rec)
    return s === 'reapproved' ? 're-approved' : s === 'deleted' ? 'deleted' : s === 'shadow_removed' ? 'hidden' : 'removed'
}
