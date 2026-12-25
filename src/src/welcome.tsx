import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ARCHIVE_SETTINGS_KEY, getArchiveSettings, type ArchiveSettings } from './storage'
import { DEFAULT_ORIGIN } from './common'
import { siteName } from './constants'
import api from './api'
import { ARCHIVE_SET } from './archive-messages'
import { EyeMark } from './Ghost'
import { reportProblem } from './report'
import { ownStatus, type Checked } from './status'
import { sendMessage } from './ui-common'
import { useChecked, useNow } from './use-checked'

const SCORED = 'https://scored.co'
const openSite = (origin: string) => sendMessage({ action: 'open-site', origin }).catch(() => {})

// What a step of the page looks like: its number, or a check once it's done
function Step({ n, done, title, optional, children }: {
    n: number
    done?: boolean
    title: string
    optional?: boolean
    children: React.ReactNode
}) {
    return (
        <li className={`wel-step${done ? ' done' : ''}`}>
            <div className="wel-n" aria-hidden="true">
                {done ? '✓' : n}
            </div>
            <div className="wel-main">
                <h2>
                    {title} {optional ? <small>Optional</small> : null}
                </h2>
                {children}
            </div>
        </li>
    )
}

// Once you're logged in: the first check, and what it found
function firstCheck(checked: Checked, now: number): string {
    const { band, title, text } = ownStatus(checked, false, now)
    if (band === 'start') return title // running
    if (band === 'warn') return `${title} ${text}` // no answer
    return (
        `First check done: ${title[0].toLowerCase()}${title.slice(1)}` +
        (band === 'alarm' ? ' Click the toolbar icon to see which.' : '')
    )
}

function LogInStep() {
    const checked = useChecked()
    const now = useNow()
    if (checked && checked !== 'unreadable' && checked.login.state === 'in') {
        return (
            <Step n={1} done title={`Logged in as u/${checked.login.user}`}>
                <p role="status">{firstCheck(checked, now)}</p>
            </Step>
        )
    }
    const site = siteName(DEFAULT_ORIGIN)
    return (
        <Step n={1} title={`Log in to ${site}`}>
            <p>You log in on the site itself, not here. This page notices by itself.</p>
            <div className="wel-acts">
                <button className="gw-cta" onClick={() => openSite(DEFAULT_ORIGIN)}>
                    Open {site} to log in
                </button>
                <button className="gw-link" onClick={() => openSite(SCORED)}>
                    Use {siteName(SCORED)} instead
                </button>
            </div>
            <p className="wel-wait" role="status">
                Waiting for your login…
            </p>
        </Step>
    )
}

function CopiesStep() {
    const [settings, setSettings] = useState<ArchiveSettings | null>(null)
    const [failed, setFailed] = useState(false)
    useEffect(() => {
        const load = () => getArchiveSettings().then(setSettings, () => {})
        load()
        // turned on or off, or given other days, in Options
        const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
            if (area === 'local' && ARCHIVE_SETTINGS_KEY in changes) load()
        }
        api.storage.onChanged.addListener(changed)
        return () => api.storage.onChanged.removeListener(changed)
    }, [])

    // The background writes the setting; this page asks
    const turnOn = async () => {
        const answer = await sendMessage<{ ok: boolean; settings?: ArchiveSettings } | undefined>({
            action: ARCHIVE_SET,
            on: true,
        }).catch(() => undefined)
        setFailed(!answer?.ok)
        if (answer?.settings) setSettings(answer.settings)
    }

    return (
        <Step n={2} done={settings?.on} title="Keep copies of comments you read?" optional>
            {settings?.on ? (
                <p role="status">
                    On. Each copy is kept for {settings.days} days after you last see the comment. Change that, or
                    clear them, in{' '}
                    <button className="gw-link" onClick={() => api.runtime.openOptionsPage()}>
                        Options
                    </button>
                    .
                </p>
            ) : (
                <>
                    <p>
                        When moderators remove a comment you read, your copy shows in its place. Copies stay in this
                        browser, and private windows keep none.
                    </p>
                    <div className="wel-acts">
                        <button className="wel-turn-on" disabled={!settings} onClick={turnOn}>
                            Turn on
                        </button>
                        {failed ? (
                            <span className="wel-wrong" role="alert">
                                That didn't work. Try again.
                            </span>
                        ) : null}
                    </div>
                </>
            )}
        </Step>
    )
}

function Welcome() {
    return (
        <>
            <div className="gw-bar">
                <EyeMark size={26} />
                <div className="gw-bar-id">
                    <span className="gw-bar-title">GhostedWatch</span>
                    <span className="gw-bar-sub">Welcome</span>
                </div>
            </div>
            <div className="wel">
                <h1>Find out when your posts and comments are removed</h1>
                <p>
                    On patriots.win, scored.co and the other .win communities, a removed comment can still look normal
                    to the person who wrote it. GhostedWatch checks yours and tells you.
                </p>
                <ol className="wel-steps">
                    <LogInStep />
                    <CopiesStep />
                    <Step n={3} title="Watch someone else" optional>
                        <p>
                            No login needed. Press{' '}
                            <span className="wel-chip">
                                <EyeMark size={12} /> Watch
                            </span>{' '}
                            on any post or comment, or open someone's page and watch them from the toolbar icon.
                        </p>
                    </Step>
                </ol>
                <p className="wel-fine">
                    GhostedWatch never posts or votes for you, and what it finds stays in this browser.{' '}
                    <a href="help.html" target="_blank" rel="noreferrer">
                        How it works
                    </a>
                    {' · '}
                    <button className="gw-link" onClick={() => reportProblem()}>
                        Report a problem
                    </button>
                </p>
            </div>
        </>
    )
}

const root = document.getElementById('root')
if (root) createRoot(root).render(<Welcome />)
