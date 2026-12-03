// Which thread a .win address shows, for the personal archive (archive-page.ts and
// archive-background.ts): a thread is /p/<uuid>/…, or /c/<community>/p/<uuid>/… on
// scored.co, and a comment's own page adds /c/<uuid> after it. The uuid must be the
// site's own encoding of a whole number (win-api.ts), so a made-up one names none.
import { winDomainOf } from './constants'
import { idToUuid, uuidToId } from './win-api'

const THREAD_PATH = /^(?:\/c\/[^/]+)?\/p\/([0-9A-Za-z]{1,16})(?:\/|$)/

// The post a path shows, or 0
export function postOfPath(pathname: string): number {
    const m = THREAD_PATH.exec(pathname)
    if (!m) return 0
    try {
        const id = uuidToId(m[1])
        return Number.isSafeInteger(id) && id > 0 && idToUuid(id) === m[1] ? id : 0
    } catch {
        return 0
    }
}

// An https page on one of the .win sites the extension covers
export function isWinPage(url: string | undefined): boolean {
    try {
        const u = new URL(String(url))
        return u.protocol === 'https:' && winDomainOf(u.hostname) !== null
    } catch {
        return false
    }
}

// The post a .win address shows, or 0 for any other page or site
export function postOf(url: string | undefined): number {
    return isWinPage(url) ? postOfPath(new URL(String(url)).pathname) : 0
}
