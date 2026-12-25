// What the popup and the welcome page say about your own posts and comments, and what the
// popup lists. They say only what was checked, with the time of the last check. Nothing
// here reads storage or the clock, so every state has a test (status.test.ts).
import { siteName } from './constants'
import { pillLabel } from './removal-sources'
import { foundTime, isOwnRecord, type Login, type RemovedRecord } from './storage'
import { agoInWords, clockTime, postedOn, shortAgo } from './time'

// What's known of your own checks (use-checked.ts reads it)
export interface Checked {
    login: Login
    // this account's history was read once
    firstCheckDone: boolean
    // when a check last finished, when one last read past the first page of your profile,
    // and since when the site hasn't answered: 0 for never
    lastCheck: number
    olderCheck: number
    noAnswerSince: number
    // how many of your posts and comments are followed, how many of those one check saw
    // removed and no second one has yet, and how many are removed with no record of it
    tracked: number
    unsure: number
    unlisted: number
    removed: RemovedRecord[]
    // minutes between checks
    interval: number
}

export interface OwnStatus {
    // the band's color: nothing to say yet, nothing removed, something removed, or trouble
    band: 'start' | 'ok' | 'alarm' | 'warn'
    title: string
    text: string
}

// What the checks read again (poller.ts): the first page of your profile every time, and
// the three after it every 6 hours. Past that, only the first check read them.
const PAGE = 25
export const READ_AGAIN = 4 * PAGE

// Still removed, as far as is known: not re-approved since, nor deleted by its author
const standing = (r: RemovedRecord) => !r.reapproved_utc && r.status !== 'deleted'
const are = (n: number) => (n === 1 ? 'is' : 'are')
const sentences = (...parts: Array<string | false>) => parts.filter(Boolean).join(' ')

export function ownStatus(c: Checked, watching: boolean, now = Date.now()): OwnStatus {
    const site = siteName(c.login.origin)
    const newest = agoInWords(c.lastCheck, now)
    const older = c.tracked > PAGE && c.olderCheck > 0 ? agoInWords(c.olderCheck, now) : newest
    const lastCheck =
        c.lastCheck > 0 &&
        (older === newest ? `Last check ${newest}.` : `Your newest were checked ${newest}, older ones ${older}.`)
    const every = c.interval === 1 ? 'every minute' : `every ${c.interval} minutes`

    if (c.login.state === 'never') {
        return watching
            ? {
                  band: 'start',
                  title: 'Log in to check your own posts too',
                  text: "What you watch is checked already. Your own posts and comments are checked once you're logged in to a .win site.",
              }
            : {
                  band: 'start',
                  title: 'Log in to start',
                  text: "GhostedWatch checks your own posts and comments once you're logged in to a .win site. Nothing is checked yet.",
              }
    }
    if (c.login.state === 'lost') {
        return {
            band: 'warn',
            title: `You're logged out of ${site}.`,
            text: sentences(
                "Your own posts and comments aren't being checked.",
                watching && 'What you watch still is.',
                c.lastCheck > 0 && `Yours were last checked ${agoInWords(c.lastCheck, now)}.`,
            ),
        }
    }
    if (c.noAnswerSince > 0) {
        return {
            band: 'warn',
            title: `No answer from ${site} since ${clockTime(c.noAnswerSince, now)}.`,
            text: sentences(
                `It keeps trying ${every}.`,
                c.lastCheck > 0 ? `Last check that worked: ${clockTime(c.lastCheck, now)}.` : 'No check has worked yet.',
            ),
        }
    }
    if (!c.firstCheckDone) {
        return {
            band: 'start',
            title: 'First check running…',
            text: `It reads back through your own posts and comments once. After that it checks ${every}.`,
        }
    }

    const yours = c.removed.filter(r => isOwnRecord(r, c.login.user) && standing(r))
    const n = yours.length + c.unlisted
    if (n === 0 && c.unsure > 0) {
        return {
            band: 'warn',
            title:
                c.unsure === 1
                    ? 'One of your posts or comments looks removed.'
                    : `${c.unsure} of your posts and comments look removed.`,
            text: sentences('Another check will make sure.', lastCheck),
        }
    }
    if (n === 0) return { band: 'ok', title: noneRemoved(c.tracked), text: sentences(lastCheck) }

    const hidden = yours.filter(r => r.hidden).length
    const allListed = c.unlisted === 0
    return {
        band: 'alarm',
        title:
            allListed && yours.every(r => r.backfill)
                ? `${n} of your older posts and comments ${are(n)} removed.`
                : someRemoved(n, c.tracked),
        text: sentences(
            allListed && yours.every(r => r.first_check) && 'Found on the first check, so not new.',
            hidden > 0 && `${hidden} ${are(hidden)} hidden from others entirely.`,
            c.unsure > 0 && `${c.unsure} more ${c.unsure === 1 ? 'looks' : 'look'} removed, and another check will make sure.`,
            lastCheck,
        ),
    }
}

function noneRemoved(tracked: number): string {
    if (tracked === 0) return 'Found no posts or comments of yours yet.'
    if (tracked === 1) return "Your one recent post or comment isn't removed."
    return `None of your ${tracked > READ_AGAIN ? `${READ_AGAIN} most recent` : `${tracked} recent`} posts and comments are removed.`
}
function someRemoved(n: number, tracked: number): string {
    if (tracked > READ_AGAIN || n > tracked) return `${n} of your posts and comments ${are(n)} removed.`
    if (tracked === 1) return 'Your one recent post or comment is removed.'
    if (n === tracked) return `All ${n} of your recent posts and comments are removed.`
    return `${n} of your ${tracked} recent posts and comments ${are(n)} removed.`
}

// A popup row shows its newest change, so one that's back goes by when it came back
const changeTime = (r: RemovedRecord): number => r.reapproved_utc || foundTime(r)

export function rowTime(r: RemovedRecord, now = Date.now()): string {
    if (!r.reapproved_utc && r.backfill) return r.created ? `posted ${postedOn(r.created, now, true)}` : ''
    return shortAgo(changeTime(r), now)
}

// Who removed it, or what became of it since: "Removed by filter", "Post re-approved"
export function rowLabel(r: RemovedRecord): string {
    const what =
        r.status === 'deleted'
            ? 'Deleted by its author'
            : r.reapproved_utc
              ? 'Re-approved'
              : `${pillLabel(r.removal_source)}${r.hidden ? ', hidden' : ''}`
    return r.type === 'post' ? `Post ${what[0].toLowerCase()}${what.slice(1)}` : what
}

// The popup lists this many at most, and fewer where they'd take it past the 600 px a
// browser shows (popup.tsx)
export const MAX_ROWS = 4

// Which removals the popup lists: new ones first, and yours before others you watch. Each
// of the two keeps at least one row while it has any. In each, a removal that stands comes
// before one that's back, and the newest first.
export function popupRows(
    removed: RemovedRecord[],
    user: string,
    isNew: (r: RemovedRecord) => boolean,
    max: number,
): { yours: RemovedRecord[]; others: RemovedRecord[] } {
    const ranked = (list: RemovedRecord[]) =>
        [...list].sort(
            (a, b) =>
                Number(isNew(b)) - Number(isNew(a)) ||
                Number(standing(b)) - Number(standing(a)) ||
                changeTime(b) - changeTime(a),
        )
    const yours = ranked(removed.filter(r => isOwnRecord(r, user)))
    const others = ranked(removed.filter(r => !isOwnRecord(r, user)))
    const newOthers = Math.min(others.filter(isNew).length, max - Math.min(yours.filter(isNew).length, max))
    const most = others.length > 0 ? max - 1 : max
    const least = yours.length > 0 ? 1 : 0
    const mine = Math.max(least, Math.min(yours.length, max - newOthers, most))
    return { yours: yours.slice(0, mine), others: others.slice(0, max - mine) }
}
