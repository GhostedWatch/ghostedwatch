// "Report a problem" opens the feedback form, which asks the extension for the version, a
// status summary and the diagnostic log. They never name the account, and never reach the
// form's address: the browser's history keeps that, and Chrome uploads a synced history.
// Offline: the form is a stub served via route, which asks as the site's does.
import { chromium } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test as base, expect, launchArgs } from './fixtures.js'

// A browser of this file's own: its profile stays after it closes, so its history can be
// read, and no host resolves, whatever the other tests may reach.
const test = base.extend({
    // eslint-disable-next-line no-empty-pattern
    profile: async ({}, use) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghostedwatch-report-'))
        await use(dir)
        fs.rmSync(dir, { recursive: true, force: true })
    },
    context: async ({ profile }, use) => {
        const context = await chromium.launchPersistentContext(profile, {
            channel: 'chromium',
            headless: !process.env.WIN_E2E_HEADED,
            args: [...launchArgs, '--host-resolver-rules=MAP * ~NOTFOUND'],
        })
        await use(context)
        await context.close()
    },
})

const FORM = 'https://ghostedwatch.com/feedback'
// This build isn't the store's, so the form's address names the extension to ask
const STUB = `<!doctype html><title>feedback</title><script>
    const id = location.hash.replace('#from=', '')
    window.ask = action => new Promise(r => chrome.runtime.sendMessage(id, { action }, a => r(chrome.runtime.lastError ? 'refused' : a)))
    window.given = ask('report-details')
</script>`
const auth = { user: 'gw_tester', origin: 'https://patriots.win', apiKey: 'k-secret', apiSecret: 's-secret' }
const LINE = '11-14 10:05 check · post: HTTP 503 · removed: #456'
const url = (id, p) => `chrome-extension://${id}/src/${p}`

// The tabs that show the form: the only ones whose address the extension can't see, once the
// blank tab the browser starts with shows a page of its own
const formTabs = worker => worker.evaluate(async () => (await chrome.tabs.query({})).filter(t => !t.url))

// The form's page. Its tab's first load can begin before Playwright routes it, and then it
// fails, as no host resolves: that tab is loaded again.
async function formPage(context, worker) {
    let tab
    await expect.poll(async () => ([tab] = await formTabs(worker))[0]?.status, { timeout: 10000 }).toBe('complete')
    const find = () => context.pages().find(p => p.url().startsWith(FORM))
    if (!find()) await worker.evaluate(id => chrome.tabs.reload(id), tab.id)
    await expect.poll(() => !!find(), { timeout: 10000 }).toBe(true)
    return find()
}

for (const [where, page, label] of [
    ['the popup', 'popup.html', 'Report a problem'],
    ['the Help page', 'help.html', 'Report a problem or send feedback'],
    ['the Options page', 'options.html', 'Report a problem'],
    ['the welcome page', 'welcome.html', 'Report a problem'],
    // where Firefox's popup goes when Firefox has a question first (reportFromPopup)
    ['the top of the Help page', 'help.html#report', 'Open the report form'],
]) {
    test(`${where}'s report link fills in the form, without the account, and leaves only the form's address in the history`, async ({
        context,
        extensionId,
        profile,
    }) => {
        await context.route(`${FORM}**`, route => route.fulfill({ status: 200, contentType: 'text/html', body: STUB }))
        const [worker] = context.serviceWorkers()
        const [ext] = context.pages()
        const errors = []
        ext.on('pageerror', e => errors.push(String(e)))
        await ext.goto(url(extensionId, 'options.html'))
        await ext.evaluate(d => chrome.storage.local.set(d), { auth, last_check: Date.now() - 60_000, diag_log: [LINE] })
        await ext.goto(url(extensionId, page))
        await ext.getByText(label, { exact: true }).dblclick() // one form, even so

        const form = await formPage(context, worker)
        const d = await form.evaluate(() => window.given)
        expect(errors).toEqual([])
        expect(d.v).toMatch(/^\d+\.\d+\.\d+/)
        expect(d.b).toMatch(/Chrom/)
        expect(d.s).toContain('Connected (patriots.win)')
        expect(d.l).toContain(LINE)
        for (const secret of ['gw_tester', 'k-secret', 's-secret']) expect(JSON.stringify(d)).not.toContain(secret)
        expect(await formTabs(worker)).toHaveLength(1)

        // Given once. The page may ask for nothing else, the archive included.
        expect(await form.evaluate(() => window.ask('report-details'))).toBeNull()
        for (const action of ['get-auth-status', 'list-removed', 'archive-usage'])
            expect([action, await form.evaluate(a => window.ask(a), action)]).toEqual([action, 'refused'])

        await context.close() // writes the history out
        const history = new DatabaseSync(path.join(profile, 'Default', 'History'), { readOnly: true })
        const kept = history.prepare("select url from urls where url like '%ghostedwatch.com%'").all()
        history.close()
        expect(kept.map(r => r.url)).toEqual([`${FORM}#from=${extensionId}`])
    })
}
