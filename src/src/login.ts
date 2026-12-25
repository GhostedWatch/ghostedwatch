// What a login, or its loss, shows for: the toolbar icon, the one alert about a lost
// login, and the .win tab to log in on. All of it runs in the background; the rules on
// what counts as lost are in storage.ts (loginOf, takeLoginAlert).
import api from './api'
import { createNotification, setUnseenBadge, setWarningBadge, DEFAULT_ORIGIN } from './common'
import { WIN_TAB_PATTERNS, hostOf, siteName, winDomainOf } from './constants'
import { logEvent } from './diaglog'
import { getLogin, getOptions, getUnseenCount, locked, takeLoginAlert } from './storage'

// The toolbar icon: "!" while the login is lost, otherwise how many removals you haven't
// seen. The "!" wins, because it needs you to do something, and the popup says how many
// are new. One at a time, so the last one asked for draws what's stored by then.
export function refreshBadge(): Promise<void> {
    return locked('badge', async () => {
        if ((await getLogin()).state === 'lost') setWarningBadge()
        else setUnseenBadge(await getUnseenCount())
    })
}

// The alert about a lost login waits this long, so one that's back by then is never
// mentioned, and none follows another within a day, however often the login comes and goes
// (proposed for the user's "i dont want to spam people", 2026-12-21).
export const LOGIN_ALERT_AFTER_MS = 30 * 60 * 1000
export const LOGIN_ALERT_EVERY_MS = 24 * 60 * 60 * 1000
// One id for all of them, so a new one replaces one still on screen (createNotification
// keeps an id that already has a '|' as it is)
export const LOGIN_ALERT_ID = 'login-lost|'

export async function alertLostLogin(now = Date.now()): Promise<void> {
    if ((await getOptions()).notifyMode === 'off') return
    const login = await takeLoginAlert(LOGIN_ALERT_AFTER_MS, LOGIN_ALERT_EVERY_MS, now)
    if (!login) return
    logEvent('alert: logged out').catch(() => {})
    await createNotification({
        notificationId: LOGIN_ALERT_ID,
        title: `You're logged out of ${siteName(login.origin)}`,
        message: "Your own posts and comments aren't being checked. Log in there again to go on.",
    })
}
// Logged in again: an alert still on screen says something that's no longer so
export function clearLoginAlert(): void {
    api.notifications.clear(LOGIN_ALERT_ID)
}

// A page in a new tab, in front. On a Mac the browser runs on with its last window closed,
// and then a tab has no window to open in. (Firefox for Android has no windows.)
export async function openInFront(url: string): Promise<chrome.tabs.Tab | undefined> {
    try {
        return await api.tabs.create({ url, active: true })
    } catch (e) {
        if (!api.windows) throw e
        return (await api.windows.create({ url, focused: true }))?.tabs?.[0]
    }
}

// The site to log in on, in front: a tab of it that's open, or a new one. Private windows'
// tabs don't count. Every open .win tab is asked for its session too, so someone who is
// logged in already is connected without doing anything there.
export async function openSite(origin: string): Promise<void> {
    const domain = winDomainOf(hostOf(origin))
    const tabs = await api.tabs.query({ url: WIN_TAB_PATTERNS })
    for (const t of tabs) if (t.id != null) api.tabs.sendMessage(t.id, { action: 'send-auth-now' }).catch(() => {})
    const [tab] = tabs
        .filter(t => t.id != null && !t.incognito && domain && winDomainOf(hostOf(t.url)) === domain)
        .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))
    if (!tab) {
        await openInFront(`${domain ? origin : DEFAULT_ORIGIN}/`)
        return
    }
    await api.tabs.update(tab.id!, { active: true })
    await api.windows?.update(tab.windowId, { focused: true })
}

// Right after installing: GhostedWatch's own page says what it does and what to do, and
// patriots.win loads in a tab behind it, so someone already logged in there is connected
// without a click. With a .win tab open, that one is asked instead (injectIntoOpenTabs),
// unless the browser has put it to sleep: then it answers only once it's looked at.
export async function openWelcome(): Promise<void> {
    const winTabs = await api.tabs.query({ url: WIN_TAB_PATTERNS })
    await openInFront(api.runtime.getURL('src/welcome.html'))
    if (winTabs.every(t => t.discarded || t.frozen)) await api.tabs.create({ url: `${DEFAULT_ORIGIN}/`, active: false })
}
