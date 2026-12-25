import { APP_NAME, WIN_TAB_PATTERNS } from './src/constants'
import { ALARM_NAME, clampInterval, setAlarm, createNotification, alertOpens } from './src/common'
import api from './src/api'
import {
    LOGIN_ALERT_ID,
    alertLostLogin,
    clearLoginAlert,
    openInFront,
    openSite,
    openWelcome,
    refreshBadge,
} from './src/login'
import { runCycle } from './src/poller'
import { runOtherCycle, runSourceCycle, watchOtherFromPage } from './src/other'
import { beginCheck, endCheck, errorText, logEvent, note } from './src/diaglog'
import { isArchiveAction } from './src/archive-messages'
import { watchButtonsChanged } from './src/watch-tabs'
import { takeReport } from './src/report'
import {
    handleArchiveMessage,
    forgetTab,
    archiveSettingsChanged,
    pruneArchiveDaily,
} from './src/archive-background'
import {
    getOptions,
    changeOptions,
    addOwnItem,
    isFreshOwnReport,
    removeOtherItem,
    setWatchComments,
    getOtherItems,
    watchedIds,
    autoCommentRoom,
    addSource,
    removeSource,
    getSourceKeys,
    setAuth,
    getAuth,
    getLogin,
    getRemoved,
    isOwnRecord,
    markAllRemovedSeen,
    setNotifTargets,
    getNotifTargets,
    setTabFocus,
    takeTabFocus,
    getLastOrigin,
    setLastAlarm,
    getLastAlarm,
    INTERVAL_DEFAULT,
    type Auth,
    type Options,
    type OwnItem,
    type OtherItem,
} from './src/storage'

const WIN_TABS = WIN_TAB_PATTERNS

// Dev-build breadcrumbs, mirrored by the content script's (see content.ts).
const dlog = (...args: unknown[]) => { if (__DEV__) console.log('[GhostedWatch bg]', ...args) }

const NO_CHANGES: { removed: OtherItem[]; reapproved: OtherItem[] } = { removed: [], reapproved: [] }

// One check soon after you post, however many reports a page sends meanwhile
let checkPending: ReturnType<typeof setTimeout> | undefined
function checkSoon(ms: number) {
    if (checkPending) return
    checkPending = setTimeout(() => {
        checkPending = undefined
        cycle()
    }, ms)
}

// Whether it ran: one at a time
let cycling = false
async function cycle(): Promise<boolean> {
    if (cycling) return false
    cycling = true
    // A check is mostly fetches, and Chrome stops an idle MV3 worker after 30 s without
    // an extension API call (a pending fetch doesn't count), which would cut a long
    // history scan or watch pass off part-way. A cheap call every 20 s keeps it running.
    const keepAlive = setInterval(() => api.runtime.getPlatformInfo().catch(() => {}), 20000)
    // what this check did goes in the diagnostic log a problem report carries
    beginCheck()
    const failed = (part: string) => (e: unknown) => {
        dlog(`${part} check failed:`, e)
        note(`${part} check failed: ${errorText(e)}`)
    }
    try {
        // Each part stores its own removals as notified before the alerts go out below,
        // so one part failing must not keep the others' alerts from being sent.
        const own = await runCycle().catch(e => (failed('own-content')(e), null))
        const origin = await getLastOrigin()
        const o1 = await runOtherCycle(origin).catch(e => (failed('watched-items')(e), NO_CHANGES))
        const o2 = await runSourceCycle(origin).catch(e => (failed('watched-sources')(e), NO_CHANGES))
        await notifyCycle({
            ownRemoved: own?.removed || [],
            ownReapproved: own?.reapproved || [],
            backfill: own?.backfill || false,
            otherRemoved: [...o1.removed, ...o2.removed],
            otherReapproved: [...o1.reapproved, ...o2.reapproved],
        })
        await refreshBadge()
        refreshOpenTabs()
    } finally {
        clearInterval(keepAlive)
        await endCheck().catch(() => {})
        cycling = false
        if (loginWaits) {
            loginWaits = false
            cycle()
        }
    }
    return true
}
// A login is checked at once. One that comes during a check, which began without it, gets
// its own right after: the popup already says that its first check is running.
let loginWaits = false
function checkNewLogin() {
    if (cycling) loginWaits = true
    else cycle()
}

interface NotifItem {
    uuid: string
    post_uuid: string
    type: 'post' | 'comment'
}

interface CycleEvents {
    ownRemoved: OwnItem[]
    ownReapproved: OwnItem[]
    backfill: boolean
    otherRemoved: OtherItem[]
    otherReapproved: OtherItem[]
}

async function notifyCycle(e: CycleEvents): Promise<void> {
    const { notifyMode } = await getOptions()
    if (notifyMode === 'off') return
    if (notifyMode === 'summary') {
        notifySummary(e)
        return
    }
    if (e.ownRemoved.length) notifyRemovals(e.ownRemoved, e.backfill)
    if (e.ownReapproved.length) notifyReapprovals(e.ownReapproved)
    if (e.otherRemoved.length) notifyOtherRemovals(e.otherRemoved)
    if (e.otherReapproved.length) notifyOtherReapprovals(e.otherReapproved)
}

function notifySummary(e: CycleEvents): void {
    const removedItems = [...e.ownRemoved, ...e.otherRemoved]
    const reappItems = [...e.ownReapproved, ...e.otherReapproved]
    if (removedItems.length + reappItems.length === 0) return
    const parts: string[] = []
    if (removedItems.length) parts.push(`${removedItems.length} removed`)
    if (reappItems.length) parts.push(`${reappItems.length} re-approved`)
    const yours = e.ownRemoved.length + e.ownReapproved.length
    const watched = e.otherRemoved.length + e.otherReapproved.length
    const detail = [yours ? `${yours} yours` : '', watched ? `${watched} watched` : ''].filter(Boolean).join(', ')
    const targets: NotifItem[] = [...removedItems, ...reappItems].map(w => ({
        uuid: w.uuid,
        post_uuid: w.post_uuid,
        type: w.type,
    }))
    fireNotification(`summary-${Date.now()}`, APP_NAME, `${parts.join(' · ')} — ${detail}`, targets)
}

function pluralNoun(items: NotifItem[]): string {
    return items.every(r => r.type === 'post')
        ? 'posts'
        : items.every(r => r.type === 'comment')
          ? 'comments'
          : 'posts and comments'
}

function fireNotification(notifId: string, title: string, body: string, items: NotifItem[]) {
    // One id for the notification and its click targets, so a click finds what to open
    // (createNotification keeps an id that already has a '|' as it is).
    const id = `${notifId}|${Date.now()}`
    createNotification({ notificationId: id, title, message: body })
    setNotifTargets(
        id,
        items.map(r => ({ uuid: r.uuid, post_uuid: r.post_uuid, type: r.type })),
    )
}

function notifyRemovals(removed: OwnItem[], backfill: boolean) {
    const count = removed.length
    const noun = pluralNoun(removed)
    let title = APP_NAME
    let body: string
    if (backfill) {
        // When these were removed isn't known, only that the first check found them
        title = 'First check done'
        body = `${count} of your older ${noun} ${count === 1 ? 'is' : 'are'} removed. New removals get their own alert.`
    } else if (count === 1) {
        title = `Your ${removed[0].type} was removed`
        body = `In c/${removed[0].community}. Click the extension to view it.`
    } else body = `${count} of your ${noun} were removed.`
    fireNotification(backfill ? 'backfill-summary' : `removed-${Date.now()}`, title, body, removed)
}

function notifyReapprovals(reapproved: OwnItem[]) {
    const count = reapproved.length
    let title = APP_NAME
    let body: string
    if (count === 1) {
        title = `Your ${reapproved[0].type} was re-approved`
        body = `In c/${reapproved[0].community}. It's visible to others again.`
    } else body = `${count} of your ${pluralNoun(reapproved)} were re-approved.`
    fireNotification(`reapproved-${Date.now()}`, title, body, reapproved)
}

function otherTargets(items: OtherItem[]): NotifItem[] {
    return items.map(w => ({ uuid: w.uuid, post_uuid: w.post_uuid, type: w.type }))
}
function notifyOtherRemovals(removed: OtherItem[]) {
    const count = removed.length
    let title = APP_NAME
    const body =
        count === 1
            ? `A ${removed[0].type} you're watching (by ${removed[0].author}) was removed in c/${removed[0].community}.`
            : `${count} items you're watching were removed.`
    if (count === 1) title = `Watched ${removed[0].type} removed`
    fireNotification(`watched-removed-${Date.now()}`, title, body, otherTargets(removed))
}
function notifyOtherReapprovals(reapproved: OtherItem[]) {
    const count = reapproved.length
    let title = APP_NAME
    const body =
        count === 1
            ? `A ${reapproved[0].type} you're watching (by ${reapproved[0].author}) is visible again in c/${reapproved[0].community}.`
            : `${count} items you're watching were re-approved.`
    if (count === 1) title = `Watched ${reapproved[0].type} re-approved`
    fireNotification(`watched-reapproved-${Date.now()}`, title, body, otherTargets(reapproved))
}

async function refreshOpenTabs() {
    const tabs = await api.tabs.query({ url: WIN_TABS })
    for (const t of tabs) if (t.id != null) api.tabs.sendMessage(t.id, { action: 'refresh' }).catch(() => {})
}

async function init() {
    const options = await getOptions()
    setAlarm(options.interval || INTERVAL_DEFAULT)
    await refreshBadge()
}

// Give every open .win tab a live content script: tabs that were open before an
// install/update (their old copy died with the old version) or before the extension
// was enabled. Tabs whose copy answers a ping are skipped. Returns how many .win tabs
// are open.
async function injectIntoOpenTabs(): Promise<number> {
    try {
        if (!api.scripting?.executeScript) return 0
        const tabs = await api.tabs.query({ url: WIN_TABS })
        const open = tabs.filter(t => t.id != null)
        // all at once: a frozen or still-loading tab may not answer for a long time
        await Promise.all(
            open.map(async t => {
                if (await hasLiveContentScript(t.id!)) return
                try { await api.scripting.executeScript({ target: { tabId: t.id! }, files: ['src/content.js'] }) } catch {}
            }),
        )
        return open.length
    } catch {
        return 0
    }
}

async function hasLiveContentScript(tabId: number): Promise<boolean> {
    try {
        return (await api.tabs.sendMessage(tabId, { action: 'ping' }))?.ok === true
    } catch {
        return false // no receiver: never injected, or only a dead copy from before an update
    }
}

api.runtime.onInstalled.addListener(async (details: chrome.runtime.InstalledDetails) => {
    dlog('onInstalled:', details.reason)
    const version = api.runtime.getManifest().version
    logEvent(
        details.reason === 'update'
            ? `updated from ${details.previousVersion} to ${version}`
            : `${details.reason === 'install' ? 'installed' : details.reason} ${version}`,
    ).catch(() => {})
    await init()
    const reaching = injectIntoOpenTabs()
    // Whatever the tabs do: a sleeping one can hold its script up, and one that's logged in
    // can send its session before this gets here
    if (details.reason === 'install') await openWelcome().catch(() => {})
    dlog('content script live in', await reaching, 'open .win tab(s)')
    if (await getAuth()) {
        dlog('auth already stored — starting cycle')
        cycle()
    }
})
api.runtime.onStartup.addListener(() => {
    logEvent('browser started').catch(() => {})
    init()
    cycle()
})

api.alarms.get(ALARM_NAME).then(a => {
    if (!a) getOptions().then(o => setAlarm(o.interval || INTERVAL_DEFAULT))
})

// Runs on every service-worker start, which MV3 does about once a minute (the alarm
// wakes a stopped worker). That's the only hook for "extension just enabled", and
// tabs that already have a live copy are skipped, so re-running it is cheap.
injectIntoOpenTabs()

async function alarmWatchdog() {
    // eslint-disable-next-line no-constant-condition
    while (true) {
        await new Promise(r => setTimeout(r, 65000))
        const interval = clampInterval((await getOptions()).interval || INTERVAL_DEFAULT)
        // the alarm is lost only once two of the user's own periods pass without it
        if (Date.now() - (await getLastAlarm()) > 2 * interval * 60000 + 10000) {
            logEvent('the check timer had stopped: restarted it').catch(() => {})
            setAlarm(interval)
        }
    }
}
alarmWatchdog()

api.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === ALARM_NAME) {
        dlog('alarm fired — running cycle')
        setLastAlarm(Date.now())
        // Decided on the timer alone, and after a check of its own: not as the browser
        // starts, when a tab that's just opening may be about to send the login
        cycle()
            .catch(() => true)
            .then(ran => (ran ? alertLostLogin() : undefined))
            .catch(() => {})
        // once a day at most: the personal archive's prune and its line
        pruneArchiveDaily().catch(() => {})
    }
})

// A closed tab's threads are forgotten (archive-background.ts). Where a tab goes is
// heard from its page's own archive messages, not from tabs.onUpdated, which in
// Chrome would start the stopped worker at every change of every tab.
api.tabs.onRemoved.addListener((tabId: number) => {
    forgetTab(tabId).catch(() => {})
})

// An alert's click opens what it was about. A page of a thread then scrolls to it, or
// to the note listing a thread's removals (thread-note.ts): the tab asks once for what
// this click was about, so nothing goes in the address. Its page's ask waits for what
// it asks for to be stored.
let focusStored: Promise<unknown> = Promise.resolve()
async function openFromAlert(notifId: string): Promise<void> {
    if (notifId === LOGIN_ALERT_ID) {
        clearLoginAlert()
        return openSite((await getLogin()).origin)
    }
    const targets = await getNotifTargets(notifId)
    const { url, focus } = alertOpens(targets, await getLastOrigin(), api.runtime.getURL('src/history.html'))
    const opening = openInFront(url)
    focusStored = opening.then(tab => (focus.length && tab?.id != null ? setTabFocus(tab.id, focus) : undefined)).catch(() => {})
    await opening // nothing opened: the alert's removals stay unseen
    await focusStored
    api.notifications.clear(notifId)
    await markAllRemovedSeen()
    await refreshBadge()
}
api.notifications.onClicked.addListener((notifId: string) => {
    openFromAlert(notifId).catch(() => {})
})
// The end-to-end tests click an alert this way: a system notification can't be clicked
// from them. Development builds only.
if (__DEV__) (globalThis as { __gwOpenAlert?: (id: string) => Promise<void> }).__gwOpenAlert = openFromAlert

api.storage.onChanged.addListener((changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local') archiveSettingsChanged(changes)
    // .win tabs' Watch buttons hear what changed for them from here (watch-tabs.ts)
    watchButtonsChanged(changes, area)
    if (area === 'sync' && changes.options) {
        const o = (changes.options.newValue || {}) as { interval?: number; notifyMode?: string; watchButtons?: boolean }
        const interval = o.interval || INTERVAL_DEFAULT
        setAlarm(interval)
        logEvent(
            `options: checks every ${clampInterval(interval)} min, alerts ${o.notifyMode || 'each'}, ` +
                `Watch buttons ${o.watchButtons === false ? 'off' : 'on'}`,
        ).catch(() => {})
    }
})

type Message =
    | {
          action: 'watch-own'
          comment: Pick<
              OwnItem,
              'id' | 'uuid' | 'type' | 'title' | 'post_id' | 'post_uuid' | 'community' | 'created' | 'text'
          >
      }
    | {
          action: 'watch-other'
          item: Pick<OtherItem, 'id' | 'uuid' | 'type' | 'post_id' | 'post_uuid'> & {
              watch_comments?: boolean
              removed?: boolean // the page showed it as removed
          }
      }
    | { action: 'unwatch-other'; id: number }
    | { action: 'set-watch-comments'; id: number; watch_comments: boolean }
    | { action: 'watch-source'; kind: 'user' | 'feed'; name: string }
    | { action: 'unwatch-source'; key: string }
    | { action: 'list-other' }
    | { action: 'set-auth'; auth: Auth }
    | { action: 'check-now' }
    | { action: 'mark-seen' }
    | { action: 'open-options' }
    | { action: 'set-options'; options: Partial<Options> }
    | { action: 'get-auth-status' }
    | { action: 'open-site'; origin: string }
    | { action: 'list-removed' }
    | { action: 'take-focus' }

api.runtime.onMessage.addListener((message: Message, sender: chrome.runtime.MessageSender, sendResponse: (response?: any) => void) => {
    dlog('message received:', message?.action)
    // The personal archive's messages, each through its guard first
    if (isArchiveAction((message as { action?: unknown } | undefined)?.action)) {
        handleArchiveMessage(message, sender).then(sendResponse, () => sendResponse({ ok: false, error: 'failed' }))
        return true
    }
    switch (message.action) {
        case 'watch-own':
            if (!isFreshOwnReport(message.comment)) {
                dlog('watch-own: dropped a report that is not a fresh post or comment')
                sendResponse({ ok: false })
                return false
            }
            addOwnItem(message.comment).then(() => {
                sendResponse({ ok: true })
                checkSoon(4000)
            })
            return true
        case 'watch-other':
            getLastOrigin()
                .then(origin => watchOtherFromPage(origin, message.item))
                .then(() => sendResponse({ ok: true }))
            return true
        case 'unwatch-other':
            removeOtherItem(message.id).then(() => sendResponse({ ok: true }))
            return true
        case 'set-watch-comments':
            setWatchComments(message.id, message.watch_comments).then(() => {
                sendResponse({ ok: true })
                if (message.watch_comments) setTimeout(cycle, 1500)
            })
            return true
        case 'watch-source':
            addSource(message.kind, message.name).then(() => {
                sendResponse({ ok: true })
                cycle()
            })
            return true
        case 'unwatch-source':
            removeSource(message.key).then(() => sendResponse({ ok: true }))
            return true
        case 'list-other':
            // autoRoom: whether a new whole-post watch can follow comments (the post menu says)
            Promise.all([getOtherItems(), getSourceKeys()]).then(
                ([map, sources]) => sendResponse({ ids: watchedIds(map), sources, autoRoom: autoCommentRoom(map) }),
                () => sendResponse(undefined),
            )
            return true
        case 'set-auth':
            getAuth().then(async prev => {
                const a = message.auth
                // Every page load and each tab's 5-minute timer send the session again.
                // Only a new or changed one is stored and checked at once; for the same
                // session the alarm keeps to the user's interval.
                const changed =
                    !prev ||
                    prev.user !== a.user ||
                    prev.origin !== a.origin ||
                    prev.apiKey !== a.apiKey ||
                    prev.apiSecret !== a.apiSecret
                if (changed) {
                    await setAuth(a)
                    clearLoginAlert()
                    refreshBadge().catch(() => {})
                    dlog('auth stored for', a.user, '@', a.origin)
                    // the log never names the account; a new or switched one is worth a line
                    const host = new URL(a.origin).host
                    if (!prev) logEvent(`connected (${host})`).catch(() => {})
                    else if (prev.user !== a.user) logEvent(`connected to another account (${host})`).catch(() => {})
                }
                sendResponse({ ok: true })
                if (changed) checkNewLogin()
            })
            return true
        case 'check-now':
            cycle()
            sendResponse({ ok: true })
            return true
        case 'mark-seen':
            markAllRemovedSeen()
                .then(refreshBadge)
                .then(() => sendResponse({ ok: true }))
            return true
        case 'open-options':
            api.runtime.openOptionsPage()
            sendResponse({ ok: true })
            return true
        case 'set-options':
            changeOptions(message.options || {}).then(
                () => sendResponse({ ok: true }),
                () => sendResponse({ ok: false }),
            )
            return true
        case 'get-auth-status':
            getAuth().then(a => sendResponse({ connected: !!a, user: a?.user || '' }))
            return true
        case 'open-site':
            // "Log in" in the popup and on the welcome page
            openSite(message.origin).then(
                () => sendResponse({ ok: true }),
                () => sendResponse({ ok: false }),
            )
            return true
        case 'list-removed':
            // the login, or the lost one, tells which removals are the user's own
            Promise.all([getRemoved(), getLogin().catch(() => null)]).then(([map, login]) =>
                sendResponse({
                    // an item its author deleted isn't marked removed on the page
                    removed: Object.values(map)
                        .filter(r => !r.reapproved_utc && r.status !== 'deleted')
                        .map(r => {
                            const own = isOwnRecord(r, login?.user)
                            return {
                                id: r.id,
                                uuid: r.uuid,
                                type: r.type,
                                community: r.community,
                                removal_source: r.removal_source,
                                hidden: r.hidden,
                                text: r.text,
                                title: r.title,
                                // for the note at the top of a thread (thread-note.ts)
                                post_uuid: r.post_uuid,
                                source: own ? 'own' : 'other',
                                author: own ? '' : r.author || r.account || '',
                                observed_utc: r.observed_utc,
                                backfill: r.backfill === true,
                            }
                        }),
                }),
            )
            return true
        case 'take-focus': {
            // what the alert that opened this tab was about, once (openFromAlert)
            const tabId = sender.tab?.id
            if (tabId == null) {
                sendResponse({ targets: [] })
                return false
            }
            focusStored
                .then(() => takeTabFocus(tabId))
                .then(
                    targets => sendResponse({ targets }),
                    () => sendResponse({ targets: [] }),
                )
            return true
        }
        default:
            return false
    }
})

// The report form's page asks for the details that Report a problem left for it. The
// manifest's externally_connectable lets no other page or extension ask. Firefox has no
// such key, and its form has them in its link (report.ts).
if (__BUILT_FOR__ === 'chrome')
    api.runtime.onMessageExternal.addListener((message, _sender, sendResponse) => {
        if (message?.action !== 'report-details') return false
        takeReport().then(sendResponse, () => sendResponse(null))
        return true
    })

// Last line of the module: if this prints, every listener above registered.
dlog('background started (v' + __VERSION__ + ', ' + __BUILT_FOR__ + ')')
