// Loads the REAL built extension: what installing opens, that its pages render, and that
// Options saves as you change it. No login needed.
import { test, expect, credentials, tabAt } from './fixtures.js'

const url = (id, page) => `chrome-extension://${id}/src/${page}.html`
// The open tabs, as the extension sees them: the blank one each test starts with has no
// address for it
const tabs = (context, query = {}) =>
    context.serviceWorkers()[0].evaluate(
        async q =>
            (await chrome.tabs.query(q))
                .map(t => ({ id: t.id, url: t.pendingUrl || t.url || '', front: t.active }))
                .filter(t => t.url),
        query,
    )
const options = page => page.evaluate(() => chrome.storage.sync.get('options').then(s => s.options))

test('installing opens the welcome page in front, with patriots.win behind it', async ({ context, extensionId }) => {
    // (the site doesn't load here: no name resolves)
    const opened = async () => (await tabs(context)).map(t => [t.url, t.front])
    await expect.poll(opened).toEqual([
        [url(extensionId, 'welcome'), true],
        ['https://patriots.win/', false],
    ])
})

test.describe('extension pages', () => {
    test('popup, just installed: what to do first, and a button that opens the site', async ({ context, extensionId }) => {
        const page = await context.newPage()
        await page.goto(url(extensionId, 'popup'))
        await expect(page.getByText('GhostedWatch', { exact: true })).toBeVisible()
        await expect(page.getByRole('heading', { name: 'Log in to start' })).toBeVisible()
        await expect(page.getByText('Nothing is checked yet.')).toBeVisible()
        await expect(page.getByText(/all clear|disconnected|reconnect|resume/i)).toHaveCount(0)
        // the row of icons
        for (const name of ['History', 'Insights', 'Watching', 'Options']) {
            await expect(page.locator('.gw-nav').getByRole('button', { name })).toBeVisible()
        }

        // the button opens the site in front, or brings a tab of it that's open there
        const SITE = 'https://patriots.win/'
        const open = async () => (await tabs(context)).filter(t => t.url === SITE)
        await expect.poll(async () => (await open()).map(t => t.front)).toEqual([false])
        await page.getByRole('button', { name: 'Open patriots.win to log in' }).click()
        await expect.poll(async () => (await open()).some(t => t.front)).toBe(true)
    })

    test('history page renders', async ({ context, extensionId }) => {
        const page = await context.newPage()
        await page.goto(url(extensionId, 'history'))
        await expect(page.getByText('GhostedWatch')).toBeVisible()
        await expect(page.getByText('Detected removals')).toBeVisible()
    })
})

test.describe('options', () => {
    test('opens in a tab of its own', async ({ context, extensionId }) => {
        const popup = await context.newPage()
        await popup.goto(url(extensionId, 'popup'))
        await popup.locator('.gw-nav').getByRole('button', { name: 'Options' }).click()
        const options = await tabAt(context, url(extensionId, 'options'))
        await expect(options.getByText('Changes save as you make them.')).toBeVisible()
    })

    test('every control has a name, and saves as it’s changed', async ({ context, extensionId }) => {
        const page = await context.newPage()
        await page.goto(url(extensionId, 'options'))
        await expect(page.getByText('Changes save as you make them.')).toBeVisible()
        await expect(page.getByRole('button', { name: /save/i })).toHaveCount(0)
        const minutes = page.getByRole('spinbutton', { name: 'Minutes between checks' })
        const alerts = page.getByRole('combobox', { name: 'Alerts' })
        const watch = page.getByRole('switch', { name: 'Watch buttons on posts and comments' })
        await expect(minutes).toHaveValue('1')
        await expect(page.getByRole('switch', { name: 'Keep a private copy of comments you read' })).toBeVisible()
        await expect(page.getByRole('combobox', { name: 'Keep each copy for' })).toHaveValue('30')

        // leaving the box saves the number
        await minutes.fill('5')
        await minutes.press('Tab')
        await expect(page.locator('.opt-row', { has: minutes }).getByRole('status')).toHaveText('✓ Saved')
        expect((await options(page)).interval).toBe(5)

        await watch.click()
        await expect(watch).toHaveAttribute('aria-checked', 'false')
        await alerts.selectOption({ label: 'One alert for each check' })
        await expect.poll(() => options(page)).toEqual({ interval: 5, watchButtons: false, notifyMode: 'summary' })
        await alerts.selectOption({ label: 'Off' })
        await expect.poll(() => options(page)).toEqual({ interval: 5, watchButtons: false, notifyMode: 'off' })

        // and all of it is there the next time
        await page.reload()
        await expect(minutes).toHaveValue('5')
        await expect(alerts).toHaveValue('off')
        await expect(watch).toHaveAttribute('aria-checked', 'false')
    })

    test('a wrong number is said to be wrong, and isn’t saved with something else', async ({ context, extensionId }) => {
        const page = await context.newPage()
        await page.goto(url(extensionId, 'options'))
        const minutes = page.getByRole('spinbutton', { name: 'Minutes between checks' })
        const wrong = page.getByText('Not saved: enter a whole number of minutes, 1 to 60.')
        await expect(wrong).toHaveCount(0)
        for (const typed of ['0', '61', '2.5', '']) {
            await minutes.fill(typed)
            await minutes.press('Enter')
            await minutes.blur()
            await expect(wrong, `after typing "${typed}"`).toBeVisible()
        }
        await page.getByRole('switch', { name: 'Watch buttons on posts and comments' }).click()
        await expect.poll(() => options(page)).toEqual({ interval: 1, watchButtons: false, notifyMode: 'each' })
        await expect(wrong).toBeVisible()
        await minutes.fill('7')
        await expect(wrong).toHaveCount(0)
        await minutes.press('Enter')
        await expect.poll(async () => (await options(page)).interval).toBe(7)
    })

    test('a number typed right before the tab closes is saved', async ({ context, extensionId }) => {
        const page = await context.newPage()
        await page.goto(url(extensionId, 'options'))
        await page.getByRole('spinbutton', { name: 'Minutes between checks' }).fill('9')
        await page.close({ runBeforeUnload: true })
        const other = await context.newPage()
        await other.goto(url(extensionId, 'history'))
        await expect.poll(async () => (await options(other))?.interval).toBe(9)
    })
})

// Authenticated end-to-end. Automated form login is captcha-gated (Cloudflare
// Turnstile), so the supported flow is: `yarn e2e:login` once (log in by hand in
// the window — the session is saved to a persistent profile), then run with
// WIN_E2E_LIVE=1 so the fixture reuses that logged-in profile. Opt-in, so the page
// smoke tests above stay green by default.
test.describe('logged-in monitoring', () => {
    test.skip(!process.env.WIN_E2E_LIVE, 'run `yarn e2e:login` then WIN_E2E_LIVE=1 yarn test:e2e')

    test('highlights a known-removed comment in-thread', async ({ context }) => {
        // a thread path containing one of YOUR removed comments, e.g. /p/<uuid>/<slug>/c/
        // kept out of the repo (it identifies your account) — set it in the gitignored .env
        const threadPath = process.env.WIN_E2E_THREAD
        test.skip(!threadPath, 'set WIN_E2E_THREAD to a /p/<uuid>/<slug>/c/ path with one of your removed comments')
        const page = await context.newPage()
        await page.goto(`${credentials.origin}${threadPath}`)
        await expect(page.locator('.ghostedwatch-banner').first()).toBeVisible({ timeout: 20000 })
    })
})
