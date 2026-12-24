import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

// In-memory chrome.storage that hands out copies, as the real one does.
type Bag = Record<string, unknown>
const store: { local: Bag; sync: Bag; session: Bag } = { local: {}, sync: {}, session: {} }
const area = (bag: Bag) => ({
    get: (keys: string[]) => {
        const out: Record<string, unknown> = {}
        for (const k of keys) if (k in bag) out[k] = structuredClone(bag[k])
        return Promise.resolve(out)
    },
    set: (obj: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(obj)) bag[k] = structuredClone(v)
        return Promise.resolve()
    },
    remove: (key: string) => {
        delete bag[key]
        return Promise.resolve()
    },
})
// The tabs opened, by address. Chrome's and Firefox's APIs are separate objects, as in the
// browsers, each with its own permissions.request, so a test sees which one was asked.
// Firefox's permissions.contains only looks for a yes.
const tabs: string[] = []
const session = area(store.session)
// a copy loaded from a folder, unless a test makes it the store's
const FOLDER_ID = 'abcdefghijklmnopabcdefghijklmnop'
const runtime = { id: FOLDER_ID, getManifest: () => ({ version: '0.0.6' }), getURL: (page: string) => `moz-extension://ghost/${page}` }
const shared = {
    storage: { local: area(store.local), sync: area(store.sync), session },
    runtime,
    tabs: { create: ({ url }: { url: string }) => (tabs.push(url), Promise.resolve({})) },
}
const chromeAsks = vi.fn()
const firefoxAsks = vi.fn()
const firefoxLooks = vi.fn()
;(globalThis as any).chrome = { ...shared, permissions: { request: chromeAsks } }
// Firefox's storage.session came in 115, and nothing on Firefox may need it
;(globalThis as any).browser = {
    ...shared,
    storage: { local: shared.storage.local, sync: shared.storage.sync },
    permissions: { request: firefoxAsks, contains: firefoxLooks },
}
// Node has a navigator of its own, which can't be assigned to. Defined, not
// stubbed, so the vi.unstubAllGlobals() after each test leaves it.
Object.defineProperty(globalThis, 'navigator', {
    value: {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
    },
    configurable: true,
})

import {
    browserName,
    newestLines,
    reportUrl,
    buildReportDetails,
    openReport,
    reportFromPopup,
    reportProblem,
    takeReport,
    FEEDBACK_URL,
    REPORT_WAIT_MS,
    STORE_ID,
    type ReportDetails,
} from '../report'

const LINE = '11-14 10:05 check · removed: #456'
// what the feedback form does with Firefox's link: base64url JSON after #r=
function decode(url: string): ReportDetails {
    const b64 = url.split('#r=')[1].replace(/-/g, '+').replace(/_/g, '/')
    const bin = atob(b64)
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))))
}

beforeEach(() => {
    for (const bag of Object.values(store)) for (const k of Object.keys(bag)) delete bag[k]
    runtime.id = FOLDER_ID
    tabs.length = 0
    chromeAsks.mockReset()
    firefoxAsks.mockReset()
    firefoxLooks.mockReset()
})
afterEach(() => {
    vi.unstubAllGlobals() // back to the Chrome build vitest.config.ts defines
})

describe('a problem report', () => {
    it('names the browser and system', () => {
        expect(browserName((globalThis as any).navigator.userAgent)).toBe('Chrome 142, macOS')
        expect(browserName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0')).toBe(
            'Edge 142, Windows',
        )
        expect(browserName('Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0')).toBe('Firefox 145, Linux')
        expect(browserName('Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/142.0.0.0 Safari/537.36')).toBe('Headless Chrome 142, Linux')
        expect(browserName('curl/8')).toBe('unknown browser')
    })

    it('keeps the newest log lines that fit, and says when older ones were left out', () => {
        expect(newestLines(['a1', 'b2', 'c3'], 100)).toBe('a1\nb2\nc3')
        expect(newestLines(['a1', 'b2', 'c3'], 6)).toBe('(1 older line left out)\nb2\nc3')
    })

    it('carries its details in Firefox’s link, whatever the text', () => {
        const d: ReportDetails = { v: '0.0.6', b: 'Firefox 145, macOS', s: 'status ✓', l: 'log 😀 line', t: 1 }
        const url = reportUrl(d)
        expect(url.startsWith(`${FEEDBACK_URL}#r=`)).toBe(true)
        expect(url.split('#r=')[1]).toMatch(/^[A-Za-z0-9_-]+$/) // base64url: safe in a link as it is
        expect(decode(url)).toEqual(d)
    })

    it('never names the account, its session, or who and what is watched', async () => {
        store.local.auth = { user: 'alice', origin: 'https://patriots.win', apiKey: 'key-123', apiSecret: 'secret-456' }
        store.local.watch_sources = {
            'user:bobby': { key: 'user:bobby', kind: 'user', name: 'bobby', added: 1, items: {} },
            'feed:SomeCommunity': { key: 'feed:SomeCommunity', kind: 'feed', name: 'SomeCommunity', added: 1, items: {} },
        }
        store.local.diag_log = [LINE]
        const d = await buildReportDetails()
        expect(d.v).toBe('0.0.6')
        expect(d.s).toContain('Connected (patriots.win)')
        expect(d.s).toContain('1 user · 1 feed')
        expect(d.l).toBe(LINE)
        const all = JSON.stringify(d)
        for (const secret of ['alice', 'key-123', 'secret-456', 'bobby', 'SomeCommunity']) expect(all).not.toContain(secret)
    })

    it('opens the bare form, with nothing in its link, when the browser’s setting keeps the details', async () => {
        store.local.diag_log = ['11-14 10:05 a line that must not leave']
        await openReport(false)
        expect(tabs).toEqual([FEEDBACK_URL])
        expect(store.session).toEqual({}) // nor waiting for the form to ask
    })
})

// The browser's history keeps the form's address, and Chrome uploads a synced history before
// the person has pressed Send
describe('the form’s address', () => {
    beforeEach(() => {
        store.local.diag_log = [LINE]
    })

    it('is bare from the store’s copy, and the details wait for the form to ask', async () => {
        runtime.id = STORE_ID
        await openReport()
        expect(tabs).toEqual([FEEDBACK_URL])
        expect(await takeReport()).toMatchObject({ v: '0.0.6', l: LINE })
    })

    it('has only the extension’s own id from a copy loaded from a folder', async () => {
        await openReport()
        expect(tabs).toEqual([`${FEEDBACK_URL}#from=${FOLDER_ID}`])
        expect(await takeReport()).toMatchObject({ v: '0.0.6', l: LINE })
    })

    it('is too long for Firefox’s history to keep, however little it carries', () => {
        const least: ReportDetails = { v: '', b: '', s: '', l: '', t: 0 }
        expect(reportUrl(least).length).toBeGreaterThan(2000) // browser.history.maxUrlLength
        expect(decode(reportUrl(least))).toEqual(least)
    })

    it('is bare when the details can’t be read or left', async () => {
        const failing = vi.spyOn(session, 'set').mockRejectedValue(new Error('Session storage quota bytes exceeded.'))
        await openReport()
        failing.mockRestore()
        expect(tabs).toEqual([FEEDBACK_URL])
    })
})

describe('the details waiting for the form', () => {
    beforeEach(() => {
        store.local.diag_log = [LINE]
    })

    it('are given once', async () => {
        await openReport()
        expect((await takeReport())?.l).toBe(LINE)
        expect(await takeReport()).toBeNull()
    })

    it('are gone five minutes after the click', async () => {
        await openReport()
        const waiting = store.session.report_details as ReportDetails
        waiting.t = Date.now() - REPORT_WAIT_MS
        expect(await takeReport()).toBeNull()
        expect(store.session).toEqual({})
    })

    it('go to one form after a double click, and to another at a later click', async () => {
        await Promise.all([openReport(), openReport()])
        expect(tabs).toHaveLength(1)
        await openReport()
        expect(tabs).toHaveLength(2)
    })

    it('can be asked for by the form’s page alone, of the copy in the store', () => {
        const read = (file: string) => fs.readFileSync(path.resolve(__dirname, '../../..', file), 'utf8')
        expect(JSON.parse(read('src/manifest.json')).externally_connectable).toEqual({ matches: [FEEDBACK_URL] })
        expect(read('README.md')).toContain(`https://chromewebstore.google.com/detail/ghostedwatch/${STORE_ID})`)
    })
})

describe('Report a problem', () => {
    beforeEach(() => {
        store.local.diag_log = [LINE]
    })

    it('never asks on Chrome and Edge, where the details always come along', async () => {
        for (const report of [reportProblem, reportFromPopup]) {
            await report()
            expect(chromeAsks).not.toHaveBeenCalled()
            expect(firefoxAsks).not.toHaveBeenCalled()
            expect((await takeReport())?.l).toBe(LINE)
        }
    })

    describe('on Firefox', () => {
        const withDetails = () => {
            expect(tabs).toHaveLength(1)
            expect(tabs[0].startsWith(`${FEEDBACK_URL}#r=`)).toBe(true)
            expect(tabs[0].length).toBeGreaterThan(2000)
            expect(decode(tabs[0]).l).toBe(LINE)
        }
        beforeEach(() => {
            vi.stubGlobal('__BUILT_FOR__', 'firefox')
        })

        it('asks first, before anything waits, and with a yes the form has the details', async () => {
            firefoxAsks.mockResolvedValue(true)
            const done = reportProblem()
            // still in the click, which Firefox must count as the person's own action to ask
            expect(firefoxAsks).toHaveBeenCalledWith({ data_collection: ['technicalAndInteraction'] })
            expect(chromeAsks).not.toHaveBeenCalled()
            await done
            withDetails()
        })

        it('opens the bare form after a no', async () => {
            firefoxAsks.mockResolvedValue(false)
            await reportProblem()
            expect(tabs).toEqual([FEEDBACK_URL])
        })

        it('sends the details on a Firefox from before the setting (109 to 139), which has nothing to ask', async () => {
            firefoxAsks.mockImplementation(() => {
                throw new Error('Type error for parameter permissions (Unexpected property "data_collection") for permissions.request.')
            })
            await reportProblem()
            withDetails()
        })

        it('opens the bare form when asking fails any other way', async () => {
            firefoxAsks.mockRejectedValue(new Error('permissions.request may only be called from a user input handler'))
            await reportProblem()
            expect(tabs).toEqual([FEEDBACK_URL])
        })

        it('asks once, however often it’s clicked while the question is open', async () => {
            let answer = (_yes: boolean) => {}
            firefoxAsks.mockReturnValue(new Promise(r => (answer = r)))
            const clicks = [reportProblem(), reportProblem()]
            answer(true)
            await Promise.all(clicks)
            expect(firefoxAsks).toHaveBeenCalledTimes(1)
            withDetails()
        })

        // Answering the question can close the popup, and what was to happen next goes with it
        describe('from the popup, which never asks', () => {
            const HELP = 'moz-extension://ghost/src/help.html#report'
            afterEach(() => expect(firefoxAsks).not.toHaveBeenCalled())

            it('opens the form with the details when Firefox has a yes already', async () => {
                firefoxLooks.mockResolvedValue(true)
                await reportFromPopup()
                expect(firefoxLooks).toHaveBeenCalledWith({ data_collection: ['technicalAndInteraction'] })
                withDetails()
            })

            it('opens the Help page, whose button asks, when it hasn’t, and one after a double click', async () => {
                firefoxLooks.mockResolvedValue(false)
                await Promise.all([reportFromPopup(), reportFromPopup()])
                expect(tabs).toEqual([HELP])
            })

            it('opens the Help page when looking fails', async () => {
                firefoxLooks.mockRejectedValue(new Error('An unexpected error occurred'))
                await reportFromPopup()
                expect(tabs).toEqual([HELP])
            })

            it('opens the form with the details on a Firefox from before the setting', async () => {
                firefoxLooks.mockImplementation(() => {
                    throw new Error('Type error for parameter permissions (Unexpected property "data_collection") for permissions.contains.')
                })
                await reportFromPopup()
                withDetails()
            })

            it('is what the popup’s button does, and the Help page’s ask', () => {
                const source = (file: string) => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8')
                expect(source('popup.tsx')).toContain('onClick={() => reportFromPopup()')
                expect(source('popup.tsx')).not.toMatch(/reportProblem|openReport|permissions/)
                expect(source('help.tsx')).toContain('onClick={() => reportProblem()}>Open the report form<')
                expect(source('help.tsx')).not.toMatch(/reportFromPopup|openReport|permissions\./)
            })
        })
    })
})
