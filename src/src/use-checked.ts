// What's stored about your login and your own checks, for the popup and the welcome page.
// It's read again whenever any of it changes, so a login on the site or a finished check
// shows without a reload.
import { useEffect, useState } from 'react'
import api from './api'
import { clampInterval } from './common'
import { READ_AGAIN, type Checked } from './status'
import {
    DEFAULT_OPTIONS,
    getOptions,
    isAccounts,
    LOGIN_KEYS,
    loginOf,
    type OwnItem,
    type RemovedRecord,
} from './storage'

const KEYS = [...LOGIN_KEYS, 'last_check', 'deep_checked', 'no_answer_since', 'own_items', 'removed']

export async function readChecked(): Promise<Checked> {
    const [stored, options] = await Promise.all([
        api.storage.local.get(KEYS) as Promise<Record<string, any>>,
        getOptions().catch(() => DEFAULT_OPTIONS),
    ])
    const login = loginOf(stored)
    const removed: Record<string, RemovedRecord> = stored.removed || {}
    const yours = (Object.values(stored.own_items || {}) as OwnItem[])
        .filter(i => isAccounts(i, login.user))
        .sort((a, b) => b.created - a.created)
    return {
        login,
        firstCheckDone: !!stored.backfilled_users?.[login.user],
        lastCheck: stored.last_check || 0,
        olderCheck: stored.deep_checked?.[login.user] || 0,
        noAnswerSince: stored.no_answer_since || 0,
        tracked: yours.length,
        // (past the ones that are read again, no check is coming to make sure)
        unsure: yours.slice(0, READ_AGAIN).filter(i => i.is_removed && !i.recorded && !i.still_public).length,
        unlisted: yours.filter(i => i.is_removed && i.recorded && !removed[i.id]).length,
        removed: Object.values(removed),
        interval: clampInterval(options.interval),
    }
}

// Null until it's first read, and 'unreadable' when the browser can't read it (a damaged
// browser profile)
export function useChecked(): Checked | null | 'unreadable' {
    const [checked, setChecked] = useState<Checked | null | 'unreadable'>(null)
    useEffect(() => {
        let latest = 0
        const load = () => {
            const mine = ++latest
            readChecked().then(
                c => mine === latest && setChecked(c),
                () => mine === latest && setChecked('unreadable'),
            )
        }
        load()
        const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
            if ((area === 'local' && KEYS.some(k => k in changes)) || (area === 'sync' && changes.options)) load()
        }
        api.storage.onChanged.addListener(onChanged)
        return () => {
            latest = -1
            api.storage.onChanged.removeListener(onChanged)
        }
    }, [])
    return checked
}

// The time, kept fresh, for "2 min ago"
export function useNow(everyMs = 15000): number {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), everyMs)
        return () => clearInterval(id)
    }, [everyMs])
    return now
}
