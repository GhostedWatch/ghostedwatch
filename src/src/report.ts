// "Report a problem": the feedback form on ghostedwatch.com, opened with the version,
// a status summary and the diagnostic log (diaglog.ts) filled in. Nothing leaves the
// machine until the person presses Send there. On Firefox they come along only when it
// allows them (detailsAllowed). The form can also post the report as a public GitHub
// issue. It can hide the item ids, and always does in a public one.
//
// The browser's history keeps the form's address, and Chrome uploads a synced history, so
// the details stay out of it:
// - On Chrome and Edge they wait here until the form's page asks for them (takeReport).
//   The manifest's externally_connectable lets that page ask, and nothing else.
// - Firefox lets no page ask, so there they're in the link's #fragment, which the browser
//   never sends to the server. Its history keeps no address over 2,000 characters, and
//   reportUrl makes every link longer than that.
//
// What goes in never names the account: no username, tokens, post text, or the names of
// the people and communities watched.
import api from './api'
import { getLogLines } from './diaglog'
import {
    getAuth,
    getDeepCheckedAt,
    getLastAlarm,
    getLastCheck,
    getOptions,
    getOtherItems,
    getOwnItems,
    getRemoved,
    getSources,
} from './storage'
import { prettyAgo } from './time'

export const FEEDBACK_URL = 'https://ghostedwatch.com/feedback'
// The extension's id in the Chrome Web Store, which the form's page asks. Any other copy,
// like one loaded from a folder, has an id of its own, and says which in the form's address.
export const STORE_ID = 'efdcoockmbaphgmdjpcgdajnanpaiobn'
// Where the details wait for the form's page, in memory only, and for how long. If it
// never opens, they shouldn't fill in some later visit.
const WAITING = 'report_details'
export const REPORT_WAIT_MS = 5 * 60 * 1000
// Firefox's link carries the log, so it's kept to the newest lines that fit: a link of a
// few tens of KB opens fine in every version this supports.
export const REPORT_LOG_MAX_CHARS = 16000

export interface ReportDetails {
    v: string // version
    b: string // browser and system
    s: string // status summary
    l: string // diagnostic log, oldest first
    t: number // when this was put together
}

export function browserName(ua: string): string {
    const name = [
        ['Firefox', 'Firefox'],
        ['Edg', 'Edge'],
        ['OPR', 'Opera'],
        ['HeadlessChrome', 'Headless Chrome'],
        ['Chrome', 'Chrome'],
    ]
        .map(([token, label]) => {
            const m = ua.match(new RegExp(`\\b${token}/(\\d+)`))
            return m ? `${label} ${m[1]}` : ''
        })
        .find(Boolean)
    const os = /Windows/.test(ua)
        ? 'Windows'
        : /CrOS/.test(ua)
          ? 'ChromeOS'
          : /Android/.test(ua)
            ? 'Android'
            : /Mac OS X|Macintosh/.test(ua)
              ? 'macOS'
              : /Linux/.test(ua)
                ? 'Linux'
                : ''
    return [name, os].filter(Boolean).join(', ') || 'unknown browser'
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const ago = (t: number) => (t ? prettyAgo(t) : 'never')

// The status summary: settings, the session, and how much is watched and found.
export async function statusSummary(): Promise<string> {
    const [options, auth, lastCheck, lastAlarm, own, removed, other, sources] = await Promise.all([
        getOptions(),
        getAuth(),
        getLastCheck(),
        getLastAlarm(),
        getOwnItems(),
        getRemoved(),
        getOtherItems(),
        getSources(),
    ])
    const records = Object.values(removed)
    const mine = records.filter(r => r.source !== 'other')
    const theirs = records.length - mine.length
    const items = Object.values(other)
    const posts = items.filter(w => w.type === 'post')
    const autos = items.filter(w => w.auto).length
    const kinds = Object.values(sources)
    let bytes = 0
    try {
        bytes = (await api.storage.local.getBytesInUse?.(null)) || 0
    } catch {
        /* not in every browser */
    }
    const deep = auth ? await getDeepCheckedAt(auth.user) : 0
    return [
        `Checks every ${options.interval} min · alerts: ${options.notifyMode} · Watch buttons ${options.watchButtons === false ? 'off' : 'on'}`,
        auth
            ? `Connected (${new URL(auth.origin).host}) · last check ${ago(lastCheck)} · check timer last fired ${ago(lastAlarm)} · read further back ${ago(deep)}`
            : `Not connected · last check ${ago(lastCheck)} · check timer last fired ${ago(lastAlarm)}`,
        `Your items: ${Object.keys(own).length} tracked · ${mine.filter(r => !r.reapproved_utc).length} removed ` +
            `(${mine.filter(r => r.hidden && !r.reapproved_utc).length} hidden from others) · ` +
            `${mine.filter(r => r.reapproved_utc).length} re-approved`,
        `Watching: ${plural(posts.length, 'post')} (${posts.filter(w => w.watch_comments).length} with all comments, ` +
            `following ${plural(autos, 'comment')}) · ${plural(items.filter(w => w.type === 'comment' && !w.auto).length, 'comment')} · ` +
            `${plural(kinds.filter(k => k.kind === 'user').length, 'user')} · ${plural(kinds.filter(k => k.kind === 'feed').length, 'feed')} · ` +
            `${theirs} watched removals recorded`,
        ...(bytes ? [`Storage: ${(bytes / 1048576).toFixed(1)} MB used`] : []),
    ].join('\n')
}

// The newest lines that fit in `max` characters, with a note when older ones were cut.
export function newestLines(lines: string[], max: number): string {
    const kept: string[] = []
    let size = 0
    for (let i = lines.length - 1; i >= 0; i--) {
        if (size + lines[i].length + 1 > max) {
            kept.unshift(`(${i + 1} older line${i ? 's' : ''} left out)`)
            break
        }
        kept.unshift(lines[i])
        size += lines[i].length + 1
    }
    return kept.join('\n')
}

export async function buildReportDetails(): Promise<ReportDetails> {
    return {
        v: api.runtime.getManifest().version,
        b: browserName(navigator.userAgent),
        s: await statusSummary(),
        l: newestLines(await getLogLines(), REPORT_LOG_MAX_CHARS),
        t: Date.now(),
    }
}

// Firefox's link: base64url of the details' JSON, as the form's `#r=` reads it. Spaces
// after the JSON make a short one too long for its history (browser.history.maxUrlLength).
export function reportUrl(d: ReportDetails): string {
    const bytes = new TextEncoder().encode(JSON.stringify(d).padEnd(2000))
    let bin = ''
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return `${FEEDBACK_URL}#r=${btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
}

// The form's address for these details, which on Chrome and Edge wait here for its page
async function formUrl(d: ReportDetails): Promise<string> {
    if (__BUILT_FOR__ === 'firefox') return reportUrl(d)
    await api.storage.session.set({ [WAITING]: d })
    return api.runtime.id === STORE_ID ? FEEDBACK_URL : `${FEEDBACK_URL}#from=${api.runtime.id}`
}

async function openForm(withDetails: boolean): Promise<void> {
    const url = withDetails ? await buildReportDetails().then(formUrl).catch(() => FEEDBACK_URL) : FEEDBACK_URL
    await api.tabs.create({ url })
}

// One at a time: a click while the last one still opens its page (a double click), or while
// Firefox's question is open, joins it. The details are given once, so a second form would
// come up without them, and Firefox would ask twice.
let opening: Promise<void> | undefined
const once = (open: () => Promise<void>): Promise<void> => (opening ??= open().finally(() => (opening = undefined)))

// The form, with the details, or bare when the browser's setting keeps them or they can't be
// read or left
export const openReport = (withDetails = true): Promise<void> => once(() => openForm(withDetails))

// The details waiting for the form's page, given once: null when there are none, or only
// some from too long ago.
export async function takeReport(): Promise<ReportDetails | null> {
    const d = (await api.storage.session.get([WAITING]))[WAITING] as ReportDetails | undefined
    await api.storage.session.remove(WAITING)
    return d && Date.now() - d.t < REPORT_WAIT_MS ? d : null
}

// Firefox's permissions, with the data_collection key that chrome's types lack
type AskOrLook = (permissions: { data_collection: string[] }) => Promise<boolean>
type DataCollectionPermissions = { request: AskOrLook; contains: AskOrLook }

// Whether the browser lets a report's details go. Firefox asks people about "technical and
// interaction data" (the manifest's optional data_collection), and the details are that,
// so they go only with a yes. `request` asks: once it has a yes, Firefox answers without
// asking, and after a no it asks again on the next click. `contains` only looks for a yes.
// A Firefox from before that setting (109 to 139) refuses the data_collection key: it has
// nothing to ask, so the details go, and the form shows all of them and sends nothing until
// the person does.
async function detailsAllowed(how: 'request' | 'contains'): Promise<boolean> {
    if (__BUILT_FOR__ !== 'firefox') return true
    try {
        const permissions = api.permissions as unknown as DataCollectionPermissions
        return (await permissions[how]({ data_collection: ['technicalAndInteraction'] })) === true
    } catch (e) {
        return /data_collection/.test(String((e as Error)?.message || e))
    }
}

// "Report a problem" on the Help page, or any other in a tab. Call it first in the click:
// Firefox asks only while the click still counts as the person's own action, so the request
// goes out before anything here waits.
export const reportProblem = (): Promise<void> => once(async () => openForm(await detailsAllowed('request')))

// "Report a problem" in the popup, which never asks: answering Firefox's question can close
// the popup, and the form that was to open next goes with it. On Windows the question even
// comes up behind the popup (Mozilla's bug 1798454). So the popup only looks for a yes, and
// without one opens the Help page at a button that asks, as nothing closes a tab.
const REPORT_PAGE = 'src/help.html#report'
export const reportFromPopup = (): Promise<void> =>
    once(async () => {
        if (await detailsAllowed('contains')) await openForm(true)
        else await api.tabs.create({ url: api.runtime.getURL(REPORT_PAGE) })
    })
