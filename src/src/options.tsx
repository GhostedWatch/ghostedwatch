import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { getOptions, ARCHIVE_SETTINGS_KEY, type ArchiveSettings, type NotifyMode, type Options } from './storage'
import { clampInterval, isInterval, INTERVAL_MAX, INTERVAL_MIN } from './common'
import api from './api'
import { EyeMark } from './Ghost'
import { reportProblem } from './report'
import { ARCHIVE_CLEAR, ARCHIVE_DAYS, ARCHIVE_DEFAULT_DAYS, ARCHIVE_SET, ARCHIVE_USAGE } from './archive-messages'
import { archiveUsageLine, sendMessage } from './ui-common'

// Every control saves as it's changed, by a message to the background, which writes the
// settings. It says "Saved" beside the control once that's so, and says so when it isn't.
type Outcome = 'saved' | 'failed' | ''
function useOutcome(): [Outcome, (message: Record<string, unknown>) => Promise<boolean>] {
    const [outcome, setOutcome] = useState<Outcome>('')
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
    const save = async (message: Record<string, unknown>) => {
        const answer = await sendMessage<{ ok: boolean } | undefined>(message).catch(() => undefined)
        clearTimeout(timer.current)
        setOutcome(answer?.ok ? 'saved' : 'failed')
        if (answer?.ok) timer.current = setTimeout(() => setOutcome(''), 1600)
        return !!answer?.ok
    }
    return [outcome, save]
}
// Always there, so a screen reader hears its words change
function Said({ outcome }: { outcome: Outcome }) {
    return (
        <span className={`opt-said ${outcome}`} role="status">
            {outcome === 'saved' ? '✓ Saved' : outcome === 'failed' ? 'Not saved. Try again.' : ''}
        </span>
    )
}

// One setting: its name and what it does on the left, its control on the right
function Row({ name, children }: { name: React.ReactNode; children: React.ReactNode }) {
    return (
        <div className="opt-row">
            <div className="opt-row-main">{name}</div>
            <div className="opt-control">{children}</div>
        </div>
    )
}

function Toggle({ id, title, desc, on, disabled, message }: {
    id: string
    title: string
    desc: string
    on: boolean
    disabled?: boolean
    message: (on: boolean) => Record<string, unknown>
}) {
    const [outcome, save] = useOutcome()
    return (
        <Row
            name={
                <>
                    <span className="opt-row-title" id={`${id}-name`}>
                        {title}
                    </span>
                    <p className="opt-row-desc" id={`${id}-desc`}>
                        {desc}
                    </p>
                </>
            }
        >
            <Said outcome={outcome} />
            <button
                className={`opt-toggle${on ? ' on' : ''}`}
                role="switch"
                aria-checked={on}
                aria-labelledby={`${id}-name`}
                aria-describedby={`${id}-desc`}
                disabled={disabled}
                onClick={() => save(message(!on))}
            >
                <span className="opt-knob" />
            </button>
        </Row>
    )
}

function Choice<T extends string | number>({ id, title, desc, value, choices, disabled, message }: {
    id: string
    title: string
    desc: string
    value: T
    choices: Array<[T, string]>
    disabled?: boolean
    message: (value: T) => Record<string, unknown>
}) {
    const [outcome, save] = useOutcome()
    return (
        <Row
            name={
                <>
                    <label className="opt-row-title" htmlFor={id}>
                        {title}
                    </label>
                    <p className="opt-row-desc" id={`${id}-desc`}>
                        {desc}
                    </p>
                </>
            }
        >
            <Said outcome={outcome} />
            <select
                id={id}
                className="opt-select"
                aria-describedby={`${id}-desc`}
                value={value}
                disabled={disabled}
                onChange={e => save(message(choices[e.target.selectedIndex][0]))}
            >
                {choices.map(([v, words]) => (
                    <option key={v} value={v}>
                        {words}
                    </option>
                ))}
            </select>
        </Row>
    )
}

// The number is saved when you leave the box, press Enter or use its arrows, and as the
// page goes away. A wrong one is said to be wrong, and isn't saved.
const minutesOf = (typed: string) => (/^\d+$/.test(typed.trim()) ? Number(typed) : NaN)
function Minutes({ saved }: { saved: number }) {
    const [typed, setTyped] = useState(String(saved))
    const [wrong, setWrong] = useState(false)
    const [outcome, save] = useOutcome()
    const box = useRef<HTMLInputElement>(null)
    const last = useRef(saved)

    // changed on another Options page, or on another computer
    useEffect(() => {
        if (saved === last.current) return
        last.current = saved
        setTyped(String(saved))
        setWrong(false)
    }, [saved])

    useEffect(() => {
        const el = box.current!
        const done = () => {
            const minutes = minutesOf(el.value)
            setWrong(!isInterval(minutes))
            if (!isInterval(minutes) || minutes === last.current) return
            const was = last.current
            last.current = minutes
            save({ action: 'set-options', options: { interval: minutes } }).then(ok => {
                if (!ok && last.current === minutes) last.current = was // the next try sends it again
            })
        }
        // the box's own change event (React's is every key pressed)
        el.addEventListener('change', done)
        window.addEventListener('pagehide', done)
        return () => {
            el.removeEventListener('change', done)
            window.removeEventListener('pagehide', done)
        }
    }, [])

    return (
        <Row
            name={
                <>
                    <label className="opt-row-title" htmlFor="interval">
                        Minutes between checks
                    </label>
                    <p className="opt-row-desc" id="interval-desc">
                        Default 1. A longer time finds removals later.
                    </p>
                    <p className="opt-row-wrong" id="interval-wrong" role="alert">
                        {wrong ? `Not saved: enter a whole number of minutes, ${INTERVAL_MIN} to ${INTERVAL_MAX}.` : ''}
                    </p>
                </>
            }
        >
            <Said outcome={outcome} />
            <input
                id="interval"
                ref={box}
                className="opt-num"
                type="number"
                min={INTERVAL_MIN}
                max={INTERVAL_MAX}
                value={typed}
                aria-invalid={wrong}
                aria-describedby="interval-desc interval-wrong"
                onChange={e => {
                    setTyped(e.target.value)
                    if (isInterval(minutesOf(e.target.value))) setWrong(false)
                }}
            />
        </Row>
    )
}

const ALERTS: Array<[NotifyMode, string]> = [
    ['each', "Yours and others' in separate alerts"],
    ['summary', 'One alert for each check'],
    ['off', 'Off'],
]
const set = (options: Partial<Options>) => ({ action: 'set-options', options })

function ChecksSection() {
    const [options, setOptions] = useState<Options | null>(null)
    useEffect(() => {
        const load = () => getOptions().then(setOptions, () => {})
        load()
        const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
            if (area === 'sync' && changes.options) load()
        }
        api.storage.onChanged.addListener(changed)
        return () => api.storage.onChanged.removeListener(changed)
    }, [])
    if (!options) return null // a moment, so no control shows a value that isn't yours
    return (
        <>
            <h2>Checks and alerts</h2>
            <div className="opt-group">
                <Minutes saved={clampInterval(options.interval)} />
                <Choice
                    id="alerts"
                    title="Alerts"
                    desc="The icon counts new removals either way."
                    value={options.notifyMode}
                    choices={ALERTS}
                    message={notifyMode => set({ notifyMode })}
                />
            </div>
            <h2>On .win pages</h2>
            <div className="opt-group">
                <Toggle
                    id="watch-buttons"
                    title="Watch buttons on posts and comments"
                    desc="Press one to be told if that post or comment is removed. Yours are checked without it."
                    on={options.watchButtons}
                    message={watchButtons => set({ watchButtons })}
                />
            </div>
        </>
    )
}

interface ArchiveUsage {
    // Null when the store couldn't be read: the controls still work from the settings
    comments: number | null
    bytes: number | null
    settings: ArchiveSettings
}

// Copies of what you read (the personal archive). Container tabs are Firefox's.
const NO_COPIES_IN = __BUILT_FOR__ === 'firefox' ? 'Private windows and container tabs' : 'Private windows'
function CopiesSection() {
    const [usage, setUsage] = useState<ArchiveUsage | null>(null)
    const [asking, setAsking] = useState(false)
    const [cleared, clear] = useOutcome()

    const refresh = async () => {
        const answer = await sendMessage<({ ok: boolean } & ArchiveUsage) | undefined>({ action: ARCHIVE_USAGE }).catch(
            () => undefined,
        )
        if (answer?.ok) setUsage({ comments: answer.comments, bytes: answer.bytes, settings: answer.settings })
    }
    useEffect(() => {
        refresh()
        // Changed here, on the welcome page, or on another options page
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

    const settings = usage?.settings
    // Nothing was ever kept until it's been turned on
    const everOn = !!settings && (settings.on || settings.resetAt > 0)
    const clearAll = async () => {
        setAsking(false)
        await clear({ action: ARCHIVE_CLEAR })
        await refresh()
    }

    return (
        <>
            <h2>Copies of what you read</h2>
            <div className="opt-group">
                <Toggle
                    id="copies"
                    title="Keep a private copy of comments you read"
                    desc={`Only in this browser. When moderators remove one, your copy shows in its place. ${NO_COPIES_IN} keep none.`}
                    on={!!settings?.on}
                    disabled={!usage}
                    message={on => ({ action: ARCHIVE_SET, on })}
                />
                <Choice
                    id="copy-days"
                    title="Keep each copy for"
                    desc="Counted from the last time you saw the comment. Past 250 MB, the threads you opened longest ago go first."
                    value={settings?.days ?? ARCHIVE_DEFAULT_DAYS}
                    choices={ARCHIVE_DAYS.map(days => [days, `${days} days`])}
                    disabled={!usage}
                    message={days => ({ action: ARCHIVE_SET, days })}
                />
                <Row
                    name={
                        asking ? (
                            <div role="alert">
                                <span className="opt-row-title">Clear all copies?</span>
                                <p className="opt-row-desc">It can't be undone.</p>
                            </div>
                        ) : (
                            <>
                                <span className="opt-row-title opt-archive-usage">
                                    {usage ? archiveUsageLine(usage.comments, usage.bytes) : '…'}
                                </span>
                                <p className="opt-row-desc">A nearly full disk can make the browser remove them.</p>
                            </>
                        )
                    }
                >
                    <Said outcome={cleared === 'saved' ? '' : cleared} />
                    {asking ? (
                        <button className="opt-btn opt-btn-danger" onClick={clearAll}>
                            Clear
                        </button>
                    ) : null}
                    {/* The button that asks turns into Cancel, in the same place and size and with
                        the focus still on it, so a double click or a held Enter clears nothing */}
                    <button className="opt-btn opt-btn-asks" disabled={!everOn} onClick={() => setAsking(!asking)}>
                        <span className={asking ? 'off' : ''}>Clear all copies</span>
                        <span className={asking ? '' : 'off'}>Cancel</span>
                    </button>
                </Row>
            </div>
        </>
    )
}

function OptionsPage() {
    return (
        <>
            <div className="gw-bar">
                <EyeMark size={26} />
                <div className="gw-bar-id">
                    <span className="gw-bar-title">GhostedWatch</span>
                    <span className="gw-bar-sub">Options</span>
                </div>
                <a className="gw-bar-link" href="help.html" target="_blank" rel="noreferrer">
                    How it works
                </a>
            </div>
            <div className="opt">
                <p className="opt-lead">Changes save as you make them.</p>
                <ChecksSection />
                <CopiesSection />
                <p className="opt-foot">
                    <span className="opt-ver">v{__VERSION__}</span>
                    <a href="help.html" target="_blank" rel="noreferrer">
                        How it works
                    </a>
                    {' · '}
                    <button className="gw-link" onClick={() => reportProblem()}>
                        Report a problem
                    </button>
                    {' · '}
                    <a href="https://ghostedwatch.com/" target="_blank" rel="noreferrer">
                        ghostedwatch.com
                    </a>
                </p>
            </div>
        </>
    )
}

const root = document.getElementById('root')
if (root) createRoot(root).render(<OptionsPage />)
