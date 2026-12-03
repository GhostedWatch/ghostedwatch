import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
    getOptions,
    setOptions,
    INTERVAL_DEFAULT,
    ARCHIVE_SETTINGS_KEY,
    type ArchiveSettings,
    type Options,
} from './storage'
import { clampInterval } from './common'
import api from './api'
import { EyeMark } from './Ghost'
import { ARCHIVE_CLEAR, ARCHIVE_DAYS, ARCHIVE_SET, ARCHIVE_USAGE } from './archive-messages'
import { archiveUsageLine, sendMessage } from './ui-common'

interface ArchiveUsage {
    // Null when the store couldn't be read: the controls still work from the settings
    comments: number | null
    bytes: number | null
    settings: ArchiveSettings
}

// The personal archive's settings. They're the background's to write, so each
// control sends a message and acts at once, not through "Save changes".
function ArchiveSection() {
    const [usage, setUsage] = useState<ArchiveUsage | null>(null)
    const [busy, setBusy] = useState(false)
    const [confirming, setConfirming] = useState(false)
    const [failed, setFailed] = useState(false)

    const refresh = async () => {
        const answer = await sendMessage<({ ok: boolean } & ArchiveUsage) | undefined>({ action: ARCHIVE_USAGE }).catch(
            () => undefined,
        )
        if (answer?.ok) setUsage({ comments: answer.comments, bytes: answer.bytes, settings: answer.settings })
    }
    useEffect(() => {
        refresh()
        // Turned on from the popup, or changed on another options page
        const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
            if (area === 'local' && ARCHIVE_SETTINGS_KEY in changes) refresh()
        }
        // Copies kept while this page was out of sight
        const shown = () => {
            if (document.visibilityState === 'visible') refresh()
        }
        api.storage.onChanged.addListener(changed)
        document.addEventListener('visibilitychange', shown)
        return () => {
            api.storage.onChanged.removeListener(changed)
            document.removeEventListener('visibilitychange', shown)
        }
    }, [])

    const ask = async (message: Record<string, unknown>) => {
        setBusy(true)
        const answer = await sendMessage<{ ok: boolean } | undefined>(message).catch(() => undefined)
        setFailed(!answer?.ok)
        await refresh()
        setBusy(false)
    }
    const clear = () => {
        setConfirming(false)
        return ask({ action: ARCHIVE_CLEAR })
    }

    const settings = usage?.settings
    const on = !!settings?.on
    // Nothing was ever kept until it's been turned on
    const everOn = !!settings && (settings.on || settings.resetAt > 0)
    const ready = !!usage && !busy

    return (
        <>
            <div className="opt-section-label">Personal archive</div>

            <div className="opt-group">
                <div className="opt-row">
                    <div className="opt-row-main">
                        <div className="opt-row-title">
                            Keep a private copy of comments on thread pages you open (only in this browser)
                        </div>
                        <div className="opt-row-desc">
                            When moderators remove one later, your copy shows in its place. Private windows and
                            container tabs are left out.
                        </div>
                    </div>
                    <button
                        className={`opt-toggle${on ? ' on' : ''}`}
                        role="switch"
                        aria-checked={on}
                        aria-label="Keep a private copy of comments on thread pages you open"
                        disabled={!ready}
                        onClick={() => ask({ action: ARCHIVE_SET, on: !on })}
                    >
                        <span className="opt-knob" />
                    </button>
                </div>

                <div className="opt-divider" />

                <div className="opt-row">
                    <div className="opt-row-main">
                        <div className="opt-row-title">Keep for</div>
                        <div className="opt-row-desc">
                            Counted from the last time you saw a comment. Past 250 MB, the threads you opened longest
                            ago go first.
                        </div>
                    </div>
                    <select
                        className="opt-select"
                        aria-label="Keep for"
                        value={settings?.days ?? ARCHIVE_DAYS[0]}
                        disabled={!ready}
                        onChange={e => ask({ action: ARCHIVE_SET, days: Number(e.target.value) })}
                    >
                        {ARCHIVE_DAYS.map(days => (
                            <option key={days} value={days}>
                                {days} days
                            </option>
                        ))}
                    </select>
                </div>

                <div className="opt-divider" />

                <div className="opt-row">
                    <div className="opt-row-main">
                        <div className="opt-row-title">Saved copies</div>
                        <div className="opt-row-desc">
                            <span className="opt-archive-usage">
                                {usage ? archiveUsageLine(usage.comments, usage.bytes) : '…'}
                            </span>
                            . A nearly full disk can remove copies.
                        </div>
                    </div>
                    {confirming ? (
                        <div className="opt-control">
                            <button className="opt-btn opt-btn-danger" disabled={!ready} onClick={clear}>
                                Clear all
                            </button>
                            <button className="opt-btn" onClick={() => setConfirming(false)}>
                                Cancel
                            </button>
                        </div>
                    ) : (
                        <button className="opt-btn" disabled={!ready || !everOn} onClick={() => setConfirming(true)}>
                            Clear saved copies
                        </button>
                    )}
                </div>
            </div>

            {failed ? <div className="opt-note opt-note-warn">That didn’t work. Try again, or reload this page.</div> : null}
        </>
    )
}

function OptionsPage() {
    const [interval, setIntervalValue] = useState(INTERVAL_DEFAULT)
    const [watchButtons, setWatchButtons] = useState(true)
    const [notifyMode, setNotifyMode] = useState<'each' | 'summary'>('each')
    const [saved, setSaved] = useState(false)

    useEffect(() => {
        getOptions().then(o => {
            setIntervalValue(o.interval)
            setWatchButtons(o.watchButtons)
            setNotifyMode(o.notifyMode)
        })
    }, [])

    const flashSaved = () => {
        setSaved(true)
        setTimeout(() => setSaved(false), 1500)
    }
    // Merge into what's saved, so a switch saves only itself, never an interval still
    // being typed (that's saved, clamped, by Save changes).
    const persist = async (over: Partial<Options>) => {
        await setOptions({ ...(await getOptions()), ...over })
        flashSaved()
    }
    const saveChanges = async () => {
        const clamped = clampInterval(interval)
        setIntervalValue(clamped)
        await persist({ interval: clamped })
    }
    const toggleButtons = async () => {
        const v = !watchButtons
        setWatchButtons(v)
        await persist({ watchButtons: v })
    }
    const changeNotifyMode = async (v: 'each' | 'summary') => {
        setNotifyMode(v)
        await persist({ notifyMode: v })
    }

    return (
        <div className="opt-wrap">
            <div className="opt-card">
                <div className="opt-head">
                    <EyeMark size={26} />
                    <div className="opt-head-title">GhostedWatch</div>
                    <a
                        className="opt-head-link"
                        href="#"
                        onClick={() => api.tabs.create({ url: api.runtime.getURL('src/help.html') })}
                    >
                        How it works →
                    </a>
                </div>

                <div className="opt-body">
                    <div className="opt-section-label">Monitoring</div>

                    <div className="opt-group">
                        <div className="opt-row">
                            <div className="opt-row-main">
                                <div className="opt-row-title">Check interval</div>
                                <div className="opt-row-desc">
                                    How often we poll your profile. Lower = faster detection, more requests.
                                </div>
                            </div>
                            <div className="opt-control">
                                <input
                                    id="interval"
                                    className="opt-num"
                                    type="number"
                                    min={1}
                                    max={60}
                                    value={interval}
                                    onChange={e => setIntervalValue(Number(e.target.value))}
                                />
                                <span className="opt-unit">min</span>
                            </div>
                        </div>

                        <div className="opt-divider" />

                        <div className="opt-row">
                            <div className="opt-row-main">
                                <div className="opt-row-title">Show “Watch” buttons in-page</div>
                                <div className="opt-row-desc">
                                    Adds a Watch button to others' posts and comments. Your own content is watched
                                    automatically.
                                </div>
                            </div>
                            <button
                                className={`opt-toggle${watchButtons ? ' on' : ''}`}
                                role="switch"
                                aria-checked={watchButtons}
                                aria-label="Show Watch buttons in-page"
                                onClick={toggleButtons}
                            >
                                <span className="opt-knob" />
                            </button>
                        </div>

                        <div className="opt-divider" />

                        <div className="opt-row">
                            <div className="opt-row-main">
                                <div className="opt-row-title">Notifications</div>
                                <div className="opt-row-desc">
                                    “Digest” collapses everything from one check into a single alert — good for busy
                                    feeds.
                                </div>
                            </div>
                            <select
                                className="opt-select"
                                value={notifyMode}
                                onChange={e => changeNotifyMode(e.target.value as 'each' | 'summary')}
                            >
                                <option value="each">One per removal</option>
                                <option value="summary">Digest per check</option>
                            </select>
                        </div>
                    </div>

                    <div className="opt-save-row">
                        <button className="opt-save" onClick={saveChanges}>
                            Save changes
                        </button>
                        {saved ? <span className="opt-saved">✓ Saved</span> : null}
                    </div>

                    <ArchiveSection />

                    <div className="opt-about">
                        <span className="opt-ver">v{__VERSION__}</span>
                        <span className="opt-about-txt">
                            Monitors removals, recovers your text, audits the public view.
                        </span>
                    </div>
                </div>
            </div>
        </div>
    )
}

const root = document.getElementById('root')
if (root) createRoot(root).render(<OptionsPage />)
