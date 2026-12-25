// Behavioral tests against the REAL built extension, with state seeded into
// chrome.storage (no login, no network). Each test gets a fresh extension profile
// from the `context` fixture, so storage starts empty.
import { test, expect, tabAt } from './fixtures.js'

const DAY = 86400000
const HOUR = 3600000
const MIN = 60000
const auth = { user: 'gw_tester', origin: 'https://patriots.win', apiKey: 'k', apiSecret: 's' }

// a RemovedRecord with sensible defaults
const rr = o => ({
    id: 1, uuid: 'u1', type: 'comment', post_uuid: 'p1', community: 'TheDonald', title: '', text: 'a removed comment',
    text_loading: false, status: 'publicly_removed', removal_source: 'communityFilter', created: 0,
    observed_utc: Date.now(), unseen: true, source: 'own', ...o,
})
// an OtherItem with sensible defaults
const oi = o => ({
    post_id: 1, author: 'someone', community: 'TheDonald', created: Date.now(), title: '', text: '',
    watched_at: Date.now(), is_removed: false, removal_source: '', removal_count: 0, visible_count: 0,
    recorded: false, ...o,
})
const url = (id, p) => `chrome-extension://${id}/src/${p}`

// From here on a check gets no answer, and no failure either, so none can change what a test
// sets up. (Installing starts one if it finds a login, and the site's host doesn't resolve.)
const holdChecks = context =>
    context.serviceWorkers()[0].evaluate(() => {
        self.fetch = () => new Promise(() => {})
    })

// open an extension page (gives us chrome.storage), seed it, return the page
async function seed(context, extensionId, data) {
    await holdChecks(context)
    const page = await context.newPage()
    await page.goto(url(extensionId, 'options.html'))
    await page.evaluate(d => new Promise(r => chrome.storage.local.set(d, () => r(1))), data)
    return page
}

// connected, with `n` of your posts and comments followed, and last checked 2 minutes ago
const connected = (n = 23, over = {}) => ({
    auth,
    last_origin: auth.origin,
    backfilled_users: { [auth.user]: Date.now() - 20 * DAY },
    last_check: Date.now() - 2 * MIN - 5000,
    own_items: Object.fromEntries(Array.from({ length: n }, (_, i) => [900 + i, {}])),
    ...over,
})
const lost = (over = {}) =>
    connected(23, {
        auth: null,
        login_lost: { at: Date.now() - 3 * HOUR, origin: auth.origin, user: auth.user },
        last_check: Date.now() - 3 * HOUR - MIN,
        ...over,
    })
const byId = (...records) => Object.fromEntries(records.map(r => [r.id, r]))
const WATCHING_BOB = { 'user:bob': { key: 'user:bob', kind: 'user', name: 'Bob', added: Date.now(), items: {} } }

// the popup on this storage, opened over the tab at `over`
async function popup(context, extensionId, data, over = 'https://example.com/') {
    const page = await seed(context, extensionId, data)
    await page.addInitScript(u => {
        try {
            chrome.tabs.query = () => Promise.resolve([{ url: u, id: 1, active: true }])
        } catch (e) {}
    }, over)
    await page.setViewportSize({ width: 340, height: 100 })
    await page.goto(url(extensionId, 'popup.html'))
    await expect(page.locator('.gw-status')).toBeVisible()
    return page
}
const band = page => page.locator('.gw-status')
const title = page => page.locator('.gw-status-title')
const row = (page, words) => page.locator('.gw-rrow', { hasText: words })
const badge = page => page.evaluate(() => chrome.action.getBadgeText({}))

test.describe('popup states', () => {
    test('removed: how many of how many, when it was checked, and who removed each', async ({ context, extensionId }) => {
        const now = Date.now()
        const page = await popup(context, extensionId, {
            ...connected(),
            removed: byId(
                rr({ id: 1, uuid: 'a1', text: 'this comment got pulled', observed_utc: now - 6 * HOUR }),
                rr({ id: 2, uuid: 'a2', type: 'post', title: 'a removed post title', removal_source: 'moderator', observed_utc: now - 5 * DAY }),
            ),
        })
        await expect(title(page)).toHaveText('2 of your 23 recent posts and comments are removed.')
        await expect(band(page)).toHaveClass(/alarm/)
        await expect(band(page)).toContainText('Last check 2 min ago.')
        await expect(row(page, 'this comment got pulled')).toContainText('Removed by filter')
        await expect(row(page, 'this comment got pulled')).toContainText('6h ago')
        await expect(row(page, 'a removed post title')).toContainText('Post removed by moderators')
        await expect(page.getByText('u/gw_tester')).toBeVisible()
        await expect(page.getByRole('button', { name: /log in/i })).toHaveCount(0)
        // one group: no need to say whose
        await expect(page.locator('.gw-grp')).toHaveCount(0)
    })

    test('nothing removed: says of how many, and when', async ({ context, extensionId }) => {
        const page = await popup(context, extensionId, connected())
        await expect(title(page)).toHaveText('None of your 23 recent posts and comments are removed.')
        await expect(band(page)).toHaveClass(/ok/)
        await expect(band(page)).toContainText('Last check 2 min ago.')
    })

    test('before the first check is done, it doesn’t say that all is well', async ({ context, extensionId }) => {
        const page = await popup(context, extensionId, { auth, last_origin: auth.origin })
        await expect(title(page)).toHaveText('First check running…')
        await expect(band(page)).toHaveClass(/start/)
        // and it follows along once it is
        await page.evaluate(d => chrome.storage.local.set(d), connected(3, { last_check: Date.now() }))
        await expect(title(page)).toHaveText('None of your 3 recent posts and comments are removed.')
        await expect(band(page)).toContainText('Last check just now.')
    })

    test('while the site doesn’t answer, it says so and since when', async ({ context, extensionId }) => {
        const page = await popup(context, extensionId, connected(23, { no_answer_since: Date.now() - MIN }))
        await expect(title(page)).toHaveText(/^No answer from patriots\.win since .*\d:\d\d.*\.$/)
        await expect(band(page)).toHaveClass(/warn/)
        await expect(band(page)).toContainText('It keeps trying every minute. Last check that worked:')
    })

    test('only others’ removals: yours are fine, and theirs are under their own heading', async ({ context, extensionId }) => {
        const page = await popup(context, extensionId, {
            ...connected(),
            watch_sources: WATCHING_BOB,
            removed: byId(
                rr({ id: 1, uuid: 'a1', source: 'other', author: 'bob', text: 'bob’s words', removal_source: 'moderator' }),
                rr({ id: 2, uuid: 'a2', source: 'other', author: 'alice', text: 'alice’s words', unseen: false }),
            ),
        })
        await expect(title(page)).toHaveText('None of your 23 recent posts and comments are removed.')
        await expect(band(page)).toHaveClass(/ok/)
        await expect(page.locator('.gw-grp')).toHaveText('Others you watch 1 new')
        await expect(row(page, 'bob’s words')).toContainText('bob: bob’s words')
        await expect(row(page, 'bob’s words')).toContainText('Removed by moderators')
    })

    test('yours and others’ apart, and one of yours that a watch found is yours', async ({ context, extensionId }) => {
        const page = await popup(context, extensionId, {
            ...connected(),
            removed: byId(
                rr({ id: 1, uuid: 'a1', source: 'other', author: 'GW_Tester', text: 'mine, found by a watch', unseen: false }),
                rr({ id: 2, uuid: 'a2', source: 'other', author: 'bob', text: 'bob’s words', unseen: false }),
            ),
        })
        await expect(title(page)).toHaveText('1 of your 23 recent posts and comments is removed.')
        await expect(page.locator('.gw-grp')).toHaveText(['Yours', 'Others you watch'])
        expect(await page.locator('.gw-body').innerText()).toMatch(
            /YOURS[\s\S]*mine, found by a watch[\s\S]*OTHERS YOU WATCH[\s\S]*bob’s words/i,
        )
    })

    test('another account’s are under its name, and don’t say that their text is loading', async ({ context, extensionId }) => {
        const page = await popup(context, extensionId, {
            ...connected(),
            removed: byId(rr({ id: 1, account: 'my_other', text: '', text_loading: true, unseen: false })),
        })
        await expect(title(page)).toHaveText('None of your 23 recent posts and comments are removed.')
        await expect(row(page, 'my_other: (text unavailable)')).toBeVisible()
        await page.goto(url(extensionId, 'history.html'))
        await expect(page.locator('.hcard')).toContainText('comment by my_other')
        await expect(page.locator('.hcard')).toContainText('(text unavailable)')
    })

    test('found on the first check: older, with the day each was posted', async ({ context, extensionId }) => {
        const posted = new Date(new Date().getFullYear() - 1, 2, 26, 12).getTime()
        const old = o => rr({ backfill: true, first_check: true, created: posted, observed_utc: Date.now() - MIN, ...o })
        const page = await popup(context, extensionId, {
            ...connected(),
            removed: byId(
                old({ id: 1, uuid: 'a1', text: 'from last spring' }),
                old({ id: 2, uuid: 'a2', type: 'post', title: 'a list' }),
                old({ id: 3, uuid: 'a3', text: '', text_loading: true }),
            ),
        })
        await expect(title(page)).toHaveText('3 of your older posts and comments are removed.')
        await expect(page.getByText('loading the text you posted…')).toBeVisible()
        await expect(band(page)).toContainText('Found on the first check, so not new.')
        const day = await page.evaluate(
            t => new Date(t).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }),
            posted,
        )
        await expect(row(page, 'from last spring').locator('.gw-rrow-ago')).toHaveText(`posted ${day}`)
        // not new beside the heading either, which shows once something of others' is listed
        await page.evaluate(
            async r => {
                const { removed } = await chrome.storage.local.get('removed')
                await chrome.storage.local.set({ removed: { ...removed, 9: r } })
            },
            rr({ id: 9, uuid: 'a9', source: 'other', author: 'bob', text: 'bob’s words' }),
        )
        await expect(page.locator('.gw-grp')).toHaveText(['Yours', 'Others you watch 1 new'])

        await page.goto(url(extensionId, 'history.html'))
        const full = await page.evaluate(
            t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }),
            posted,
        )
        const card = page.locator('.hcard', { hasText: 'from last spring' })
        await expect(card).toContainText(`posted ${full} · found on the first check`)
        await expect(card).not.toContainText('observed')
    })

    test('logged out: "!" on the icon, what isn’t checked, and where to log in', async ({ context, extensionId }) => {
        const page = await popup(context, extensionId, lost({ removed: byId(rr({ id: 1, uuid: 'a1', text: 'pulled before that' })) }))
        await expect(title(page)).toHaveText("You're logged out of patriots.win.")
        await expect(band(page)).toHaveClass(/warn/)
        await expect(band(page)).toContainText("Your own posts and comments aren't being checked. Yours were last checked 3 hours ago.")
        // the "!" stays however many are new, and the popup says how many that is
        await expect.poll(() => badge(page)).toBe('!')
        await expect(page.locator('.gw-grp')).toHaveText('Yours 1 new')
        await expect(page.getByRole('button', { name: 'Log in on patriots.win' })).toBeVisible()

        // a .win page sends the session: all of it clears by itself
        await page.evaluate(a => chrome.runtime.sendMessage({ action: 'set-auth', auth: a }), auth)
        await expect.poll(() => badge(page)).toBe('')
        await expect(page.getByRole('button', { name: /log in/i })).toHaveCount(0)
    })

    test('never logged in, but watching: says that those are checked, and no "!"', async ({ context, extensionId }) => {
        const page = await popup(context, extensionId, { watch_sources: WATCHING_BOB }, 'https://patriots.win/u/Bob/')
        await expect(title(page)).toHaveText('Log in to check your own posts too')
        await expect(page.locator('.gw-ctx')).toContainText('Watching their posts and comments.')
        await page.evaluate(() => chrome.runtime.sendMessage({ action: 'mark-seen' }))
        expect(await badge(page)).toBe('')
    })

    test('a storage that can’t be read: says so, and where to report it', async ({ context, extensionId }) => {
        await holdChecks(context)
        await context.route('https://ghostedwatch.com/**', route =>
            route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>feedback</title>' }),
        )
        const page = await context.newPage()
        await page.addInitScript(() => {
            chrome.storage.local.get = () => Promise.reject(new Error('Internal error opening backing store'))
        })
        await page.goto(url(extensionId, 'popup.html'))
        await expect(title(page)).toHaveText("GhostedWatch can't read what it saved.")
        await expect(band(page)).toHaveClass(/warn/)
        await expect(page.getByRole('button', { name: 'Options' })).toBeVisible()
        await page.getByRole('button', { name: 'Report a problem' }).click()
        await tabAt(context, 'https://ghostedwatch.com/feedback.html') // without the details, which can't be read
    })

    test('over a person’s page: watch them, and stop', async ({ context, extensionId }) => {
        const page = await popup(context, extensionId, connected(), 'https://patriots.win/u/SomeUser/')
        const ctx = page.locator('.gw-ctx')
        await expect(ctx).toContainText('u/SomeUser')
        await expect(ctx).toContainText('Alerts you when a post or comment of theirs is removed.')
        await ctx.getByRole('button', { name: 'Watch' }).click()
        await expect(ctx).toContainText('Watching their posts and comments.')
        await ctx.getByRole('button', { name: 'Unwatch' }).click()
        await expect(ctx.getByRole('button', { name: 'Watch', exact: true })).toBeVisible()
    })
})

// A browser shows 600 px of a popup and scrolls the rest, which hid History and Options
test.describe('the popup stays under 600 px', () => {
    const now = Date.now()
    const LONG = 'A comment long enough that its row needs all the room it can get, and then some more words after it.'
    const seven = [
        rr({ id: 1, uuid: 'a1', text: LONG, hidden: true }),
        rr({ id: 2, uuid: 'a2', type: 'post', title: LONG, removal_source: 'riskFilterPending', hidden: true }),
        rr({ id: 3, uuid: 'a3', text: LONG, reapproved_utc: now - HOUR }),
        rr({ id: 4, uuid: 'a4', text: LONG, backfill: true, first_check: true, created: now - 400 * DAY }),
        rr({ id: 5, uuid: 'a5', source: 'other', author: 'someone_with_a_long_name', text: LONG }),
        rr({ id: 6, uuid: 'a6', source: 'other', author: 'alice', text: LONG, removal_source: 'nuke' }),
        rr({ id: 7, uuid: 'a7', source: 'other', author: 'bob', type: 'post', title: LONG }),
    ]
    const full = { removed: byId(...seven), watch_sources: WATCHING_BOB }
    const states = {
        'most removals': [connected(23, full), 4],
        'not answering': [connected(23, { ...full, no_answer_since: now - 40 * HOUR, last_check: now - 41 * HOUR }), 4],
        'logged out': [lost(full), 3],
        'never logged in': [full, 3],
    }
    for (const [name, [data, rows]] of Object.entries(states)) {
        test(`${name}, over a community’s page`, async ({ context, extensionId }) => {
            const page = await popup(context, extensionId, data, 'https://patriots.win/c/AVeryLongCommunityNameIndeed')
            await expect(page.locator('.gw-ctx')).toBeVisible()
            await expect(page.locator('.gw-rrow')).toHaveCount(rows)
            expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(600)
            // nothing runs over the side either
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(340)
            await page.getByRole('button', { name: 'See all 7 in History' }).click()
            const history = await tabAt(context, url(extensionId, 'history.html'))
            await expect(history.locator('.hcard')).toHaveCount(7)
        })
    }
    test('and lists four at most, also where more would fit', async ({ context, extensionId }) => {
        const mine = seven.map(r => ({ ...r, source: 'own', unseen: false }))
        const page = await popup(context, extensionId, connected(23, { removed: byId(...mine) }))
        await expect(page.locator('.gw-rrow')).toHaveCount(4)
        await expect(page.getByRole('button', { name: 'See all 7 in History' })).toBeVisible()
    })
    // Windows and Linux draw the same sizes taller than a Mac does
    const withLines = async (context, extensionId, data, lineHeight) => {
        const page = await seed(context, extensionId, data)
        await page.addInitScript(h => {
            addEventListener('DOMContentLoaded', () => {
                const style = document.createElement('style')
                style.textContent = `.gw-pop * { line-height: ${h} !important }`
                document.head.append(style)
            })
        }, lineHeight)
        await page.setViewportSize({ width: 340, height: 100 })
        await page.goto(url(extensionId, 'popup.html'))
        await expect(page.locator('.gw-rrow').first()).toBeVisible()
        return page
    }
    test('where the letters are taller, by listing fewer', async ({ context, extensionId }) => {
        const page = await withLines(context, extensionId, connected(23, full), 1.7)
        const rows = await page.locator('.gw-rrow').count()
        expect(rows).toBeGreaterThan(0)
        expect(rows).toBeLessThan(4)
        const height = () => page.evaluate(() => document.documentElement.scrollHeight)
        expect(await height()).toBeLessThanOrEqual(600)
        expect((await height()) + (4 - rows) * 50).toBeGreaterThan(600) // no fewer than it has to
        await expect(page.getByRole('button', { name: 'See all 7 in History' })).toBeVisible()
    })
    test('and one stays listed however tall they are', async ({ context, extensionId }) => {
        const page = await withLines(context, extensionId, lost(full), 4)
        await expect(page.locator('.gw-rrow')).toHaveCount(1)
        await expect(page.getByRole('button', { name: 'See all 7 in History' })).toBeVisible()
    })
})

test('the welcome page follows your login and the first check as they happen', async ({ context, extensionId }) => {
    await holdChecks(context)
    const page = await context.newPage()
    await page.goto(url(extensionId, 'welcome.html'))
    await expect(page.getByRole('heading', { name: 'Log in to patriots.win' })).toBeVisible()
    await expect(page.getByText('Waiting for your login…')).toBeVisible()
    const set = d => page.evaluate(v => chrome.storage.local.set(v), d)
    await set({ auth, last_origin: auth.origin })
    await expect(page.getByRole('heading', { name: 'Logged in as u/gw_tester' })).toBeVisible()
    await expect(page.getByText('First check running…')).toBeVisible()
    const old = o => rr({ backfill: true, first_check: true, created: Date.now() - 270 * DAY, ...o })
    await set(connected(23, { removed: byId(old({ id: 1, uuid: 'a1' }), old({ id: 2, uuid: 'a2' })) }))
    await expect(
        page.getByText('First check done: 2 of your older posts and comments are removed. Click the toolbar icon to see which.'),
    ).toBeVisible()
    await set({ removed: {} })
    await expect(page.getByText('First check done: none of your 23 recent posts and comments are removed.')).toBeVisible()
})

test.describe('insights page', () => {
    test('empty state when nothing is detected', async ({ context, extensionId }) => {
        const page = await context.newPage()
        await page.goto(url(extensionId, 'insights.html'))
        await expect(page.getByText('Insights')).toBeVisible()
        await expect(page.getByText(/No removals detected yet/i)).toBeVisible()
    })

    test('renders metrics, chart, distributions and export', async ({ context, extensionId }) => {
        const now = Date.now()
        const own = {}
        for (let i = 0; i < 12; i++) own[i] = {}
        const page = await seed(context, extensionId, {
            own_items: own,
            removed: {
                1: rr({ id: 1, uuid: 'a1', removal_source: 'communityFilter', observed_utc: now - 5 * DAY, created: now - 8 * DAY }),
                2: rr({ id: 2, uuid: 'a2', type: 'post', removal_source: 'nuke', source: 'other', author: 'bob', observed_utc: now - 1 * DAY, created: now - 2 * DAY }),
            },
        })
        await page.goto(url(extensionId, 'insights.html'))
        await expect(page.getByText('removals detected')).toBeVisible()
        await expect(page.getByText(/of your 12 monitored items removed/i)).toBeVisible()
        await expect(page.getByText('Removals — last 14 days')).toBeVisible()
        await expect(page.getByText('By removal source')).toBeVisible()
        await expect(page.getByRole('button', { name: 'Export JSON' })).toBeVisible()
        await expect(page.getByRole('button', { name: 'Export CSV' })).toBeVisible()
    })

    test('the bars of both lists are drawn, the longer the more removals', async ({ context, extensionId }) => {
        const page = await seed(context, extensionId, {
            removed: byId(
                rr({ id: 1, uuid: 'a1', community: 'Gardening', removal_source: 'moderator' }),
                rr({ id: 2, uuid: 'a2', community: 'Gardening', removal_source: 'moderator' }),
                rr({ id: 3, uuid: 'a3', community: 'Cooking', removal_source: 'nuke' }),
            ),
        })
        await page.goto(url(extensionId, 'insights.html'))
        await expect(page.locator('.ins-dist-fill')).toHaveCount(4)
        const bars = await page.locator('.ins-dist-fill').evaluateAll(all =>
            all.map(e => e.getBoundingClientRect()).map(r => [Math.round(r.width), Math.round(r.height)]),
        )
        for (const [width, height] of bars) {
            expect(width).toBeGreaterThan(10)
            expect(height).toBeGreaterThan(3)
        }
        expect(bars[0][0]).toBeGreaterThan(bars[1][0])
        expect(bars[2][0]).toBeGreaterThan(bars[3][0])
    })
})

test('watching page: groups by type and shows the in-row All-comments toggle', async ({ context, extensionId }) => {
    const page = await seed(context, extensionId, {
        last_origin: 'https://patriots.win',
        watch_sources: { 'user:bob': { key: 'user:bob', kind: 'user', name: 'Bob', added: Date.now(), items: {} } },
        other_items: {
            10: oi({ id: 10, uuid: 'a10', type: 'post', post_uuid: 'a10', title: 'A watched post', watch_comments: true }),
            11: oi({ id: 11, uuid: 'a11', type: 'comment', post_uuid: 'a11', text: 'a watched comment' }),
        },
    })
    await page.goto(url(extensionId, 'manage.html'))
    await expect(page.getByText('People & communities')).toBeVisible()
    await expect(page.getByText('u/Bob')).toBeVisible()
    await expect(page.getByText('A watched post')).toBeVisible()
    await expect(page.getByText('All comments')).toBeVisible()
    await expect(page.getByRole('switch')).toBeVisible() // the All-comments toggle (on)
})

test('watching page: lists your own account when connected', async ({ context, extensionId }) => {
    const page = await seed(context, extensionId, {
        auth,
        last_origin: 'https://patriots.win',
        own_items: { 1: {}, 2: {}, 3: {} },
        last_check: Date.now() - 2 * 60000,
    })
    await page.goto(url(extensionId, 'manage.html'))
    await expect(page.getByText('Your account')).toBeVisible()
    await expect(page.getByRole('link', { name: 'u/gw_tester' })).toHaveAttribute('href', 'https://patriots.win/u/gw_tester')
    await expect(page.getByText(/3 tracked · checked 2m ago/)).toBeVisible()
    await expect(page.getByText(/To also watch someone else/)).toBeVisible()
    await expect(page.getByText('Not connected')).toHaveCount(0)
})

test('watching page: not connected → points to the site to log in', async ({ context, extensionId }) => {
    const page = await context.newPage()
    await page.goto(url(extensionId, 'manage.html'))
    await expect(page.getByText('Not connected')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Open patriots.win to log in' })).toHaveAttribute('href', 'https://patriots.win/')
    await expect(page.getByText(/No login needed to watch other people/)).toBeVisible()

    // logging in (the content script storing the session) flips the page live
    await page.evaluate(a => new Promise(r => chrome.storage.local.set({ auth: a }, () => r(1))), auth)
    await expect(page.getByRole('link', { name: 'u/gw_tester' })).toBeVisible()
    await expect(page.getByText('Not connected')).toHaveCount(0)
})

test('help page renders the guide + the Hidden caveat', async ({ context, extensionId }) => {
    const page = await context.newPage()
    await page.goto(url(extensionId, 'help.html'))
    await expect(page.getByText('How it works')).toBeVisible()
    await expect(page.getByRole('heading', { name: /Other people's content/i })).toBeVisible()
    await expect(page.getByText(/is a precaution/i)).toBeVisible()
})

test('history filter narrows to your / others content', async ({ context, extensionId }) => {
    const now = Date.now()
    const page = await seed(context, extensionId, {
        auth,
        last_origin: 'https://patriots.win',
        removed: {
            1: rr({ id: 1, uuid: 'a1', text: 'my own removed comment', source: 'own', observed_utc: now - 1 * DAY }),
            2: rr({ id: 2, uuid: 'a2', text: 'someone elses removed comment', source: 'other', author: 'bob', observed_utc: now - 2 * DAY }),
            // yours, though a watch on someone's thread is what found it
            3: rr({ id: 3, uuid: 'a3', text: 'mine, found by a watch', source: 'other', author: 'GW_Tester', observed_utc: now - 3 * DAY }),
        },
    })
    await page.goto(url(extensionId, 'history.html'))
    await expect(page.getByText('my own removed comment')).toBeVisible()
    await expect(page.getByText('someone elses removed comment')).toBeVisible()

    await page.selectOption('select', 'others')
    await expect(page.getByText('someone elses removed comment')).toBeVisible()
    await expect(page.getByText('my own removed comment')).toHaveCount(0)
    await expect(page.getByText('mine, found by a watch')).toHaveCount(0)

    await page.selectOption('select', 'yours')
    await expect(page.getByText('my own removed comment')).toBeVisible()
    await expect(page.getByText('mine, found by a watch')).toBeVisible()
    await expect(page.getByText('someone elses removed comment')).toHaveCount(0)
})
