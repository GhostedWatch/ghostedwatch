import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { isOwnRecord, type RemovedRecord } from './storage'
import { displayStatus, foundAndPosted, sendMessage } from './ui-common'
import { DEFAULT_ORIGIN, permalink } from './common'
import { hostOf, siteName, winDomainOf, HOME_COMMUNITY } from './constants'
import api from './api'
import { EyeMark } from './Ghost'
import { reportFromPopup } from './report'
import { MAX_ROWS, ownStatus, popupRows, rowLabel, rowTime, type OwnStatus } from './status'
import { useChecked, useNow } from './use-checked'

// Parse the active .win tab's URL into a watchable user or community feed, if any.
type Page = { kind: 'user' | 'feed'; name: string }
function parsePage(url?: string): Page | null {
    if (!url) return null
    let path: string
    let host: string
    try {
        const u = new URL(url)
        path = u.pathname
        host = u.hostname
    } catch {
        return null
    }
    const domain = winDomainOf(host)
    if (!domain) return null
    const um = path.match(/\/u\/([^/]+)/)
    if (um) return { kind: 'user', name: decodeURIComponent(um[1]) }
    if (/\/p\//.test(path)) return null // a post/thread page, not a feed
    const cm = path.match(/\/c\/([^/]+)/)
    if (cm) return { kind: 'feed', name: decodeURIComponent(cm[1]) }
    // a dedicated domain's front page is its home community's feed
    if (HOME_COMMUNITY[domain]) return { kind: 'feed', name: HOME_COMMUNITY[domain] }
    return null
}
const keyOf = (p: Page) => `${p.kind}:${p.name.toLowerCase()}`
const pageLabel = (p: Page) => (p.kind === 'user' ? `u/${p.name}` : `c/${p.name}`)

const openPage = (file: string) => api.tabs.create({ url: api.runtime.getURL(file), active: true })

// A compact, scannable removal row (the popup keeps it terse; the history page has full detail).
function RemovedRow({ rec, own, origin, now }: { rec: RemovedRecord; own: boolean; origin: string; now: number }) {
    const deleted = rec.status === 'deleted'
    const words = deleted ? '(words not kept)' : rec.type === 'post' ? rec.title : rec.text
    const whose = own ? '' : rec.author || rec.account
    // (another account's text is asked for once that one is back)
    const noWords =
        rec.type === 'post' ? '(title unavailable)' : own && rec.text_loading ? 'loading the text you posted…' : '(text unavailable)'
    return (
        <a
            className={`gw-rrow ${deleted ? 'deleted' : displayStatus(rec)}`}
            href={permalink(rec.post_uuid, rec.uuid, rec.type, origin)}
            target="_blank"
            rel="noreferrer"
        >
            <div className="gw-rrow-bar" />
            <div className="gw-rrow-main">
                <div className="gw-rrow-head">
                    <span className="gw-rrow-kind">{rowLabel(rec)}</span>
                    <span className="gw-rrow-sub">c/{rec.community}</span>
                    <span className="gw-rrow-ago" title={foundAndPosted(rec)}>
                        {rowTime(rec, now)}
                    </span>
                </div>
                <div className="gw-rrow-txt">
                    {whose ? <b>{whose}: </b> : null}
                    {words || noWords}
                </div>
            </div>
        </a>
    )
}

// "Yours" or "Others you watch", and how many of them the icon's number was about
function Group({ label, fresh, children }: { label: string; fresh: number; children: React.ReactNode }) {
    return (
        <>
            {label ? (
                <h2 className="gw-grp">
                    {label}
                    {fresh > 0 ? <span className="gw-grp-new"> {fresh} new</span> : null}
                </h2>
            ) : null}
            {children}
        </>
    )
}

// The page the popup opened over: watch that person or community, or stop
function PageRow({ page, watching, note, onClick }: { page: Page; watching: boolean; note: string; onClick: () => void }) {
    return (
        <div className={`gw-ctx${watching ? ' watching' : ''}`}>
            <div className="gw-ctx-main">
                <div className="gw-ctx-name">{pageLabel(page)}</div>
                <div className="gw-ctx-note">{note}</div>
            </div>
            <button onClick={onClick}>{watching ? 'Unwatch' : 'Watch'}</button>
        </div>
    )
}
const pageNote = (page: Page, watching: boolean, loggedIn: boolean): string => {
    if (watching) return page.kind === 'user' ? 'Watching their posts and comments.' : 'Watching its new posts.'
    if (!loggedIn) return 'Watching others needs no login.'
    return page.kind === 'user'
        ? 'Alerts you when a post or comment of theirs is removed.'
        : 'Alerts you when a new post is removed.'
}

// The band under the name: what was checked, and what that found
function StatusBand({ band, title, text }: OwnStatus) {
    return (
        <div className={`gw-status ${band}`}>
            {band === 'start' ? null : (
                <div className="gw-status-ico" aria-hidden="true">
                    {band === 'ok' ? '✓' : '⚠'}
                </div>
            )}
            <div>
                <h1 className="gw-status-title">{title}</h1>
                {text ? <p className="gw-status-txt">{text}</p> : null}
            </div>
        </div>
    )
}

const NAV: { label: string; icon: string; go: () => void }[] = [
    { label: 'History', icon: '≡', go: () => openPage('src/history.html') },
    { label: 'Insights', icon: '◔', go: () => openPage('src/insights.html') },
    { label: 'Watching', icon: '☆', go: () => openPage('src/manage.html') },
    { label: 'Options', icon: '⚙', go: () => api.runtime.openOptionsPage() },
]
// The buttons at the bottom, there in every state
function Buttons() {
    return (
        <>
            <div className="gw-nav">
                {NAV.map(n => (
                    <button key={n.label} className="gw-nav-btn" onClick={n.go}>
                        <span className="gw-nav-ico" aria-hidden="true">
                            {n.icon}
                        </span>
                        <span className="gw-nav-lbl">{n.label}</span>
                    </button>
                ))}
            </div>
            <div className="gw-foot">
                <button className="gw-report" onClick={() => reportFromPopup().then(() => window.close())}>
                    Report a problem
                </button>
            </div>
        </>
    )
}

function Unreadable() {
    return (
        <div className="gw-pop">
            <div className="gw-head">
                <EyeMark size={22} />
                <div className="gw-head-id">
                    <div className="gw-head-title">GhostedWatch</div>
                </div>
            </div>
            <StatusBand
                band="warn"
                title="GhostedWatch can't read what it saved."
                text="It may not be checking anything. Restarting the browser may help."
            />
            <Buttons />
        </div>
    )
}

// Browsers show no more than this of a popup. While that isn't enough (with the login button,
// say, or on a computer that draws letters taller), the popup lists one removal fewer, so its
// buttons stay in sight. One always stays listed.
const MAX_HEIGHT = 600
function useFewerRows(box: React.RefObject<HTMLDivElement | null>): number {
    const [fewer, setFewer] = useState(0)
    useLayoutEffect(() => {
        if (fewer < MAX_ROWS - 1 && box.current && box.current.offsetHeight > MAX_HEIGHT) setFewer(fewer + 1)
    })
    return fewer
}

function Popup() {
    const read = useChecked()
    const checked = read === 'unreadable' ? null : read
    const now = useNow()
    const [watched, setWatched] = useState<{ sources: string[]; any: boolean } | null>(null)
    const [tab, setTab] = useState<{ page: Page | null; origin: string } | null>(null)
    const [checking, setChecking] = useState(false)

    const loadWatched = () =>
        sendMessage<{ ids?: number[]; sources?: string[] } | undefined>({ action: 'list-other' })
            .catch(() => undefined)
            .then(a => {
                const sources = a?.sources || []
                setWatched({ sources, any: sources.length + (a?.ids?.length || 0) > 0 })
            })
    useEffect(() => {
        loadWatched()
        api.tabs
            .query({ active: true, currentWindow: true })
            .then(([t]) => setTab({ page: parsePage(t?.url), origin: winDomainOf(hostOf(t?.url)) ? new URL(t!.url!).origin : '' }))
            .catch(() => setTab({ page: null, origin: '' }))
    }, [])

    // Opening the popup counts as seeing them, so the icon's number goes. Which ones were
    // new is kept here, to list them first.
    const fresh = useRef(new Set<number>()).current
    const unseen = checked?.removed.filter(r => r.unseen) || []
    for (const r of unseen) fresh.add(r.id)
    const loaded = checked !== null
    useEffect(() => {
        if (loaded) sendMessage({ action: 'mark-seen' }).catch(() => {})
    }, [loaded, unseen.length > 0])
    const box = useRef<HTMLDivElement>(null)
    const fewer = useFewerRows(box)

    if (read === 'unreadable') return <Unreadable />
    // Nothing is said until it's known, so no wrong state flashes by
    if (!checked || !watched || !tab) return <div className="gw-pop" />

    const { login } = checked
    const status = ownStatus(checked, watched.any, now)
    const isNew = (r: RemovedRecord) => fresh.has(r.id)
    const { yours, others } = popupRows(checked.removed, login.user, isNew, MAX_ROWS - fewer)
    // (what the first check found isn't new, as the status says)
    const newOnes = checked.removed.filter(r => isNew(r) && !r.first_check)
    const newYours = newOnes.filter(r => isOwnRecord(r, login.user)).length
    const row = (own: boolean) => (rec: RemovedRecord) => (
        <RemovedRow key={rec.id} rec={rec} own={own} origin={login.origin} now={now} />
    )

    const checkNow = async () => {
        setChecking(true)
        await sendMessage({ action: 'check-now' }).catch(() => {})
        setTimeout(() => setChecking(false), 1500)
    }
    // Where to log in: the site whose login was lost, or for a first login the site the
    // popup opened over, if it's one. The click always ends on that site's page.
    const site = login.state === 'lost' ? login.origin : tab.origin || DEFAULT_ORIGIN
    const onSite = !!tab.origin && siteName(tab.origin) === siteName(site)
    const goLogIn = async () => {
        await sendMessage({ action: 'open-site', origin: site }).catch(() => {})
        window.close()
    }
    const watchPage = async (page: Page, watching: boolean) => {
        await sendMessage(
            watching
                ? { action: 'unwatch-source', key: keyOf(page) }
                : { action: 'watch-source', kind: page.kind, name: page.name },
        )
        await loadWatched()
    }
    const pageWatched = !!tab.page && watched.sources.includes(keyOf(tab.page))

    return (
        <div className="gw-pop" ref={box}>
            <div className="gw-head">
                <EyeMark size={22} />
                <div className="gw-head-id">
                    <div className="gw-head-title">GhostedWatch</div>
                    <div className="gw-head-sub">
                        {login.state === 'in' ? `u/${login.user}` : login.state === 'lost' ? 'Logged out' : 'Not logged in yet'}
                    </div>
                </div>
                {login.state === 'in' && (checked.firstCheckDone || checked.noAnswerSince > 0) ? (
                    <button className="gw-iconbtn" title="Check now" aria-label="Check now" onClick={checkNow} disabled={checking}>
                        {checking ? '…' : '⟳'}
                    </button>
                ) : null}
                <button className="gw-iconbtn" title="Options" aria-label="Options" onClick={() => api.runtime.openOptionsPage()}>
                    ⚙
                </button>
            </div>

            <StatusBand {...status} />

            <div className="gw-body">
                {login.state === 'in' ? null : (
                    <>
                        <button className="gw-cta" onClick={goLogIn}>
                            {login.state === 'lost' || onSite ? `Log in on ${siteName(site)}` : `Open ${siteName(site)} to log in`}
                        </button>
                        <p className="gw-login-note">
                            {onSite ? "Use the site's own login button. It connects by itself." : 'It connects by itself.'}
                        </p>
                    </>
                )}

                {yours.length > 0 ? (
                    // With one group there's no need to say whose they are, but a "!" on the
                    // icon hid the number of new ones
                    <Group label={others.length > 0 || (login.state === 'lost' && newYours > 0) ? 'Yours' : ''} fresh={newYours}>
                        {yours.map(row(true))}
                    </Group>
                ) : null}
                {others.length > 0 ? (
                    <Group label="Others you watch" fresh={newOnes.length - newYours}>
                        {others.map(row(false))}
                    </Group>
                ) : null}
                {checked.removed.length > yours.length + others.length ? (
                    <button className="gw-more gw-link" onClick={() => openPage('src/history.html')}>
                        See all {checked.removed.length} in History
                    </button>
                ) : null}

                {tab.page ? (
                    <PageRow
                        page={tab.page}
                        watching={pageWatched}
                        note={pageNote(tab.page, pageWatched, login.state === 'in')}
                        onClick={() => watchPage(tab.page!, pageWatched)}
                    />
                ) : null}
            </div>

            <Buttons />
        </div>
    )
}

const root = document.getElementById('root')
if (root) createRoot(root).render(<Popup />)
