// The note at the top of a thread's comments, offline, in the built extension. A fake
// patriots.win thread in the site's shape (12-17: div.comments holds the "N comments"
// header, the comment form, then the comment blocks, drawn after the page loads) lists
// the removals GhostedWatch recorded for it: the ones on the page as lines that scroll
// to them, the others with their words. A click on an alert opens the thread, or the
// one item's page, and the page scrolls to the note, or to that item. Your own come
// first in the note, as "You" in red, and their banners on the page say they're yours,
// a watch's find of one included, by the signed-in account's name. A page opened any
// other way, by a re-approval's alert, or where the reader moves first, stays put.
// In the site's Dark Mode (its app root's class, light text on dark), the note and
// the restored text under a removal notice read light on dark, and follow the switch.
import { test, expect } from './fixtures.js'

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
// The site's id to uuid encoding (win-api.ts)
const idToUuid = id => {
    let n = 0n
    for (const ch of String(id)) n = n * 256n + BigInt(ch.charCodeAt(0))
    let out = ''
    while (n > 0n) {
        out = BASE62[Number(n % 62n)] + out
        n /= 62n
    }
    return out || '0'
}

const POST = 7_401_001
const P = idToUuid(POST)
const THREAD = `https://patriots.win/p/${P}/a-thread`
const NOTICE = 'Comment removed by community moderators.'
const A = 9_401_001 // alice's, watched, on the page
const O = 9_401_002 // your own, on the page
const B = 9_401_003 // bob's, watched, far down the page
const H = 9_401_004 // hank's, watched, hidden from everyone
const N = 9_401_005 // nina's, watched, not drawn on this page
const X = 9_401_006 // another thread's

const block = (id, author, words, notice) => ({ id, uuid: idToUuid(id), author, words, notice })
const fillers = from => Array.from({ length: 15 }, (_, i) => block(from + i, `filler${i}`, `filler words ${i}`))
const COMMENTS = [
    block(A, 'alice', '', NOTICE),
    ...fillers(9_401_100),
    block(O, 'me', 'my own words, still shown to me'),
    ...fillers(9_401_200),
    block(B, 'bob', '', NOTICE),
]

// The thread page: the post (as tall as the site's video post), then its comments,
// drawn a little after the page loads, as the site's bundle draws them. With `late`,
// the comment list with its header and form is drawn then too, as the real site's
// bundle draws the whole page. With `dark`, the page is in the site's Dark Mode.
const LIST = `<div class="comments"><div class="head">${COMMENTS.length} comments Sort by Top</div><form><textarea></textarea><button type="button">Save</button></form></div>`
const threadPage = ({ late = false, dark = false } = {}) => `<!doctype html><html><head><meta charset="utf-8"><title>a thread</title>
<style>body { margin: 0; font: 14px sans-serif } .post { height: 1800px; background: #eee }
.comment { display: flex } .body { flex: 1; min-height: 90px; padding: 4px 0 }
.theme-dark { background: rgb(22, 22, 22); color: rgba(255, 255, 255, 0.87) } .theme-dark .post { background: #222 }</style>
</head><body><div id="root" class="theme-${dark ? 'dark' : 'light'}"><main>
<div class="main-content"><div class="post"><a href="/p/${P}/a-thread">A thread</a> <span>share</span></div></div>
${late ? '' : LIST}
</main></div>
<script>
const comments = ${JSON.stringify(COMMENTS)}
addEventListener('load', () => setTimeout(() => {
    ${late ? `document.querySelector('main').insertAdjacentHTML('beforeend', ${JSON.stringify(LIST)})` : ''}
    const list = document.querySelector('.comments')
    for (const c of comments) {
        const el = document.createElement('div')
        el.id = 'comment-' + c.id
        el.className = 'comment'
        el.innerHTML = '<div class="vote">&#9650;</div><div class="body"><span class="author">' + c.author + ' 3 points 1 hour ago</span>' +
            (c.notice ? '<div>' + c.notice + '</div>' : '<div class="content"><p>' + c.words + '</p></div>') +
            '<div class="actions"><a href="/p/${P}/a-thread/c/' + c.uuid + '">permalink</a> <span>reply</span></div></div><div class="child"></div>'
        list.appendChild(el)
    }
}, 700))
</script></body></html>`
const PAGE = threadPage()

const MIN = 60_000
const rec = (id, over) => ({
    id,
    uuid: idToUuid(id),
    type: 'comment',
    post_uuid: P,
    community: 'TheDonald',
    title: '',
    text: `the words of ${id}`,
    text_loading: false,
    status: 'publicly_removed',
    removal_source: 'moderator',
    created: Date.now() - 600 * MIN,
    observed_utc: Date.now(),
    unseen: false,
    source: 'other',
    ...over,
})
const RECORDS = {
    [A]: rec(A, { author: 'alice', text: 'what alice said', observed_utc: Date.now() - 20 * MIN }),
    [O]: rec(O, { source: 'own', text: 'my own words, still shown to me', removal_source: 'communityFilter', observed_utc: Date.now() - 30 * MIN }),
    [B]: rec(B, { author: 'bob', text: 'what bob said', observed_utc: Date.now() - 10 * MIN }),
    // gone from the thread for everyone, so the site never named who removed it
    [H]: rec(H, { author: 'hank', text: 'what hank said', hidden: true, removal_source: '', observed_utc: Date.now() - 50 * MIN }),
    // found by the history scan a moment ago: when it was removed isn't known
    [N]: rec(N, { author: 'nina', text: 'what nina said', observed_utc: Date.now() - 2 * MIN, backfill: true }),
    [X]: rec(X, { author: 'xavier', text: 'another thread', post_uuid: idToUuid(POST + 1) }),
}
const target = id => ({ uuid: idToUuid(id), post_uuid: P, type: 'comment' })

async function setUp(context, extensionId, extra = {}, page = PAGE) {
    await context.route(/^https:\/\/([a-z0-9-]+\.)*patriots\.win\//, route =>
        route.request().resourceType() === 'document'
            ? route.fulfill({ status: 200, contentType: 'text/html', body: page })
            : route.fulfill({ status: 404, body: '' }),
    )
    const ext = await context.newPage()
    await ext.goto(`chrome-extension://${extensionId}/src/options.html`)
    await ext.evaluate(d => new Promise(r => chrome.storage.local.set(d, () => r(1))), { removed: RECORDS, ...extra })
    return ext
}

// The note's closed shadow root, reached through the DevTools protocol, as the page's
// own scripts can't: `fn` runs with it as `this`
async function inNote(page, fn, arg) {
    const cdp = await page.context().newCDPSession(page)
    try {
        const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
        const isNote = n => (n.attributes || []).some((v, i, a) => i % 2 === 1 && a[i - 1] === 'class' && v === 'ghostedwatch-note')
        const find = n => {
            if (isNote(n)) return n
            for (const c of n.children || []) {
                const found = find(c)
                if (found) return found
            }
            return null
        }
        const host = find(root)
        if (!host?.shadowRoots?.[0]) return null
        const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: host.shadowRoots[0].backendNodeId })
        const { result } = await cdp.send('Runtime.callFunctionOn', {
            objectId: object.objectId,
            functionDeclaration: fn.toString(),
            arguments: [{ value: arg ?? null }],
            returnByValue: true,
        })
        return { mode: host.shadowRoots[0].shadowRootType, value: result.value }
    } finally {
        await cdp.detach()
    }
}
const readNote = page =>
    inNote(page, function () {
        const all = s => [...this.querySelectorAll(s)]
        return {
            from: this.querySelector('.from')?.textContent,
            status: this.querySelector('.status')?.textContent,
            jumps: all('button.jump').map(b => b.textContent),
            you: all('.name.you').map(n => [n.textContent, getComputedStyle(n).color, getComputedStyle(n).fontWeight]),
            awayHead: this.querySelector('.away')?.textContent,
            away: all('li.off').map(li => ({
                text: li.textContent,
                tips: [...li.querySelectorAll('.pill')].map(p => p.title),
                links: [...li.querySelectorAll('a')].map(a => a.href),
            })),
        }
    })
const top = (page, selector) => page.evaluate(s => document.querySelector(s)?.getBoundingClientRect().top ?? null, selector)
// Wholly in the window, give or take a pixel: where lines aren't whole pixels tall
// (Linux's fonts), the page's last comment, scrolled to as far as the page goes, ends
// a fraction of one past the window's bottom
const inView = (page, selector) =>
    page.evaluate(s => {
        const r = document.querySelector(s)?.getBoundingClientRect()
        return !!r && r.top >= -1 && r.bottom <= innerHeight + 1
    }, selector)
// The page an extension call opened, by its address
async function opened(context, url) {
    await expect.poll(() => context.pages().some(p => p.url() === url), { timeout: 10_000 }).toBe(true)
    return context.pages().find(p => p.url() === url)
}

test.describe('the note at the top of a thread (offline)', () => {
    test('lists the thread’s removals before its first comment, and a line scrolls to its comment', async ({
        context,
        extensionId,
    }) => {
        await setUp(context, extensionId)
        const page = await context.newPage()
        await page.goto(THREAD)
        await expect(page.locator('.ghostedwatch-note')).toHaveCount(1)
        await expect(page.locator(`#comment-${B}`)).toHaveCount(1)
        // right before the first comment, below the header and the comment form
        await expect
            .poll(() =>
                page.evaluate(() => {
                    const note = document.querySelector('.ghostedwatch-note')
                    return [note.parentElement.className, note.previousElementSibling?.tagName, note.nextElementSibling?.id]
                }),
            )
            .toEqual(['comments', 'FORM', `comment-${A}`])
        await expect.poll(async () => (await readNote(page))?.value.jumps.length).toBe(3)
        const { mode, value: note } = await readNote(page)
        expect(mode).toBe('closed')
        expect(note.from).toBe('GhostedWatch note')
        expect(note.status).toBe('Removed in this thread: your comment, 4 comments you watch')
        // yours first, then the newest removal first; another thread's isn't listed
        expect(note.jumps).toEqual([
            'You Removed by filter 30m ago “my own words, still shown to me”',
            'bob Removed by moderators 10m ago “what bob said”',
            'alice Removed by moderators 20m ago “what alice said”',
        ])
        // "You" in GhostedWatch's red, and bold
        expect(note.you).toEqual([['You', 'rgb(196, 52, 0)', '700']])
        // on the page, your own comment's banner says it's yours; a watched one's doesn't
        await expect
            .poll(() =>
                page.evaluate(
                    ids => ids.map(id => document.querySelector(`#comment-${id} .ghostedwatch-word`)?.textContent),
                    [O, A, B],
                ),
            )
            .toEqual(['your comment removed', 'removed', 'removed'])
        // the ones this page doesn't show
        expect(note.awayHead).toBe('Elsewhere in the thread:')
        expect(note.away).toEqual([
            // no one can see it on its page, so no link, and no notice of the site's is
            // claimed for it
            {
                text: 'hank Removed hidden from others 50m agowhat hank said',
                tips: ['The site didn’t say who removed it.', 'Other users cannot see this at all.'],
                links: [],
            },
            // no time, and after the ones seen as they happened
            {
                text: `nina Removed by moderatorswhat nina saidView comment`,
                tips: ['The site shows it to others as “Comment removed by community moderators.”'],
                links: [`https://patriots.win/p/${P}/x/c/${idToUuid(N)}`],
            },
        ])
        expect(JSON.stringify(note)).not.toContain('xavier')

        // the page doesn't move by itself
        await page.waitForTimeout(1500)
        expect(await page.evaluate(() => scrollY)).toBe(0)

        // bob's line scrolls to bob's comment, which flashes
        const body = `#comment-${B} > .body`
        expect(await inView(page, body)).toBe(false)
        await inNote(page, function () {
            this.querySelectorAll('button.jump')[1].click()
        })
        await expect.poll(() => page.evaluate(s => document.querySelector(s).classList.contains('ghostedwatch-flash'), body)).toBe(true)
        await expect.poll(() => inView(page, body)).toBe(true)

        // and the page's own changes don't make the note go and come back
        const churn = await page.evaluate(
            () =>
                new Promise(resolve => {
                    let n = 0
                    const isNote = node => node.nodeType === 1 && node.classList.contains('ghostedwatch-note')
                    const mo = new MutationObserver(records => {
                        for (const r of records) n += [...r.addedNodes, ...r.removedNodes].filter(isNote).length
                    })
                    mo.observe(document.body, { childList: true, subtree: true })
                    document.body.appendChild(document.createElement('div'))
                    setTimeout(() => (mo.disconnect(), resolve(n)), 1500)
                }),
        )
        expect(churn).toBe(0)
    })

    test('a watch’s find of your own comment shows as yours, by the signed-in account', async ({ context, extensionId }) => {
        // watching the whole thread takes in your comments too: a removal the watch sees
        // before your own check does is saved as watched, with your name (case aside)
        const now = Date.now()
        const ext = await setUp(context, extensionId, {
            auth: { user: 'Me', origin: 'https://patriots.win', apiKey: 'k', apiSecret: 's' },
            removed: {
                [A]: rec(A, { author: 'alice', text: 'what alice said', observed_utc: now - 20 * MIN }),
                [O]: rec(O, { author: 'me', text: 'my own words, still shown to me', observed_utc: now - 30 * MIN }),
                [B]: rec(B, { author: 'bob', text: 'what bob said', observed_utc: now - 10 * MIN }),
            },
        })
        const page = await context.newPage()
        await page.goto(THREAD)
        const words = () =>
            page.evaluate(ids => ids.map(id => document.querySelector(`#comment-${id} .ghostedwatch-word`)?.textContent), [O, A, B])
        await expect.poll(async () => (await readNote(page))?.value.jumps.length).toBe(3)
        let note = (await readNote(page)).value
        expect(note.status).toBe('Removed in this thread: your comment, 2 comments you watch')
        expect(note.jumps).toEqual([
            'You Removed by moderators 30m ago “my own words, still shown to me”',
            'bob Removed by moderators 10m ago “what bob said”',
            'alice Removed by moderators 20m ago “what alice said”',
        ])
        expect(note.you.map(([name]) => name)).toEqual(['You'])
        await expect.poll(words).toEqual(['your comment removed', 'removed', 'removed'])

        // signed out, it can't be told: a watched comment, by the name it was saved with
        await ext.evaluate(() => new Promise(r => chrome.storage.local.remove('auth', () => r(1))))
        await page.reload()
        // once the comments are drawn again
        await expect
            .poll(async () => {
                const n = (await readNote(page))?.value
                return n && [n.status, n.jumps.length]
            })
            .toEqual(['Removed in this thread: 3 comments you watch', 3])
        note = (await readNote(page)).value
        expect(note.jumps).toEqual([
            'bob Removed by moderators 10m ago “what bob said”',
            'alice Removed by moderators 20m ago “what alice said”',
            'me Removed by moderators 30m ago “my own words, still shown to me”',
        ])
        expect(note.you).toEqual([])
        await expect.poll(words).toEqual(['removed', 'removed', 'removed'])
    })

    test('an alert about several of the thread’s comments opens the thread at the note', async ({ context, extensionId }) => {
        const ext = await setUp(context, extensionId, { notif_targets: { 'watched-removed|1': [target(A), target(B)] } })
        const [worker] = context.serviceWorkers()
        await worker.evaluate(id => globalThis.__gwOpenAlert(id), 'watched-removed|1')
        // the thread, with nothing added to its address
        const page = await opened(context, `https://patriots.win/p/${P}/`)
        await expect(page.locator(`#comment-${B}`)).toHaveCount(1)
        await expect.poll(() => top(page, '.ghostedwatch-note'), { timeout: 10_000 }).toBeLessThan(40)
        expect(await top(page, '.ghostedwatch-note')).toBeGreaterThanOrEqual(0)
        // the tab took what the alert was about
        expect(await ext.evaluate(() => new Promise(r => chrome.storage.local.get(['tab_focus'], v => r(v.tab_focus))))).toEqual({})
    })

    test('an alert about one comment opens its page at that comment', async ({ context, extensionId }) => {
        await setUp(context, extensionId, { notif_targets: { 'watched-removed|2': [target(B)] } })
        const [worker] = context.serviceWorkers()
        await worker.evaluate(id => globalThis.__gwOpenAlert(id), 'watched-removed|2')
        const page = await opened(context, `https://patriots.win/p/${P}/x/c/${idToUuid(B)}`)
        await expect(page.locator(`#comment-${B}`)).toHaveCount(1)
        await expect.poll(() => inView(page, `#comment-${B} > .body`), { timeout: 10_000 }).toBe(true)
    })

    test('an alert about a post taller than the window opens with its top in view', async ({ context, extensionId }) => {
        const post = rec(POST, { uuid: P, type: 'post', title: 'A thread', text: '', source: 'own', observed_utc: Date.now() - 5 * MIN })
        const ext = await setUp(context, extensionId, {
            removed: { ...RECORDS, [POST]: post },
            notif_targets: { 'removed|5': [{ uuid: P, post_uuid: P, type: 'post' }] },
        })
        const [worker] = context.serviceWorkers()
        await worker.evaluate(id => globalThis.__gwOpenAlert(id), 'removed|5')
        const page = await opened(context, `https://patriots.win/p/${P}/`)
        // the post flashes, so the page went to it
        await expect
            .poll(
                () =>
                    page.evaluate(() => {
                        const f = document.querySelector('.ghostedwatch-flash')
                        return !!f && (f.matches('.post') || !!f.closest('.post') || !!f.querySelector('.post'))
                    }),
                { timeout: 10_000 },
            )
            .toBe(true)
        expect(await ext.evaluate(() => new Promise(r => chrome.storage.local.get(['tab_focus'], v => r(v.tab_focus))))).toEqual({})
        // your post's banner says it's yours
        await expect(page.locator('.post .ghostedwatch-word')).toHaveText('your post removed')
        // and, once lined up again, its top is where it was: not centered past the title
        await page.waitForTimeout(1500)
        expect(await top(page, '.post')).toBeGreaterThanOrEqual(0)
    })

    test('a re-approval’s alert opens its page as before, not scrolled anywhere', async ({ context, extensionId }) => {
        const back = { reapproved_utc: Date.now() }
        const ext = await setUp(context, extensionId, {
            removed: { ...RECORDS, [A]: { ...RECORDS[A], ...back }, [B]: { ...RECORDS[B], ...back } },
            notif_targets: { 'reapproved|3': [target(A), target(B)], 'reapproved|4': [target(A)] },
        })
        const focusLeft = () => ext.evaluate(() => new Promise(r => chrome.storage.local.get(['tab_focus'], v => r(v.tab_focus))))
        const [worker] = context.serviceWorkers()
        // two in the thread: the note lists the thread's other removals, not these
        await worker.evaluate(id => globalThis.__gwOpenAlert(id), 'reapproved|3')
        const thread = await opened(context, `https://patriots.win/p/${P}/`)
        await expect(thread.locator('.ghostedwatch-note')).toHaveCount(1)
        await expect.poll(focusLeft, { timeout: 10_000 }).toEqual({})
        await thread.waitForTimeout(1500)
        expect(await thread.evaluate(() => scrollY)).toBe(0)
        // one: its page, and no removal's flash on it
        await worker.evaluate(id => globalThis.__gwOpenAlert(id), 'reapproved|4')
        const one = await opened(context, `https://patriots.win/p/${P}/x/c/${idToUuid(A)}`)
        await expect(one.locator(`#comment-${A}`)).toHaveCount(1)
        await expect.poll(focusLeft, { timeout: 10_000 }).toEqual({})
        await one.waitForTimeout(1500)
        expect(await one.evaluate(() => [scrollY, document.querySelectorAll('.ghostedwatch-flash').length])).toEqual([0, 0])
    })

    test('a reader who scrolls while the thread draws keeps the page', async ({ context, extensionId }) => {
        // the whole comment list drawn late, as on the site, so the page can't ask before
        const ext = await setUp(context, extensionId, { notif_targets: { 'watched-removed|6': [target(A), target(B)] } }, threadPage({ late: true }))
        const [worker] = context.serviceWorkers()
        await worker.evaluate(id => globalThis.__gwOpenAlert(id), 'watched-removed|6')
        const page = await opened(context, `https://patriots.win/p/${P}/`)
        await page.waitForLoadState('domcontentloaded')
        // before the comments show (700 ms after load), so before the page asks
        await page.mouse.wheel(0, 300)
        await expect(page.locator(`#comment-${B}`)).toHaveCount(1)
        await expect
            .poll(() => ext.evaluate(() => new Promise(r => chrome.storage.local.get(['tab_focus'], v => r(v.tab_focus)))), {
                timeout: 10_000,
            })
            .toEqual({})
        await page.waitForTimeout(1500)
        // where the reader left it, far above the note
        expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0)
        expect(await top(page, '.ghostedwatch-note')).toBeGreaterThan(400)
    })

    test('in the site’s Dark Mode the note and restored text read light on dark, and follow the switch back', async ({
        context,
        extensionId,
    }) => {
        await setUp(context, extensionId, {}, threadPage({ dark: true }))
        const page = await context.newPage()
        await page.goto(THREAD)
        await expect(page.locator(`#comment-${A} .ghostedwatch-recovered`)).toHaveCount(1)
        await expect.poll(async () => (await readNote(page))?.value.jumps.length).toBe(3)
        // the note's text, a time, a line's words, the extension's name and "You"; the restored
        // text and its label
        const colors = async () => [
            (
                await inNote(page, function () {
                    const color = s => getComputedStyle(this.querySelector(s)).color
                    return [color('.note'), color('.when'), color('.jump .words'), color('.from a'), color('.name.you')]
                })
            )?.value,
            await page.evaluate(id => {
                const box = document.querySelector(`#comment-${id} .ghostedwatch-recovered`)
                return [getComputedStyle(box).color, getComputedStyle(box.firstElementChild).color]
            }, A),
        ]
        expect(await colors()).toEqual([
            ['rgba(255, 255, 255, 0.87)', 'rgba(255, 255, 255, 0.6)', 'rgb(108, 182, 255)', 'rgb(255, 122, 69)', 'rgb(255, 122, 69)'],
            ['rgba(255, 255, 255, 0.87)', 'rgb(255, 122, 69)'],
        ])
        // Switched back to light, as the site's menu does: the theme changes as the menu closes
        await page.evaluate(() => {
            document.getElementById('root').className = 'theme-light'
            document.body.append(document.createElement('div'))
        })
        await expect
            .poll(colors)
            .toEqual([
                ['rgb(26, 26, 27)', 'rgb(107, 111, 115)', 'rgb(0, 121, 211)', 'rgb(217, 58, 0)', 'rgb(196, 52, 0)'],
                ['rgb(26, 26, 27)', 'rgb(217, 58, 0)'],
            ])
    })
})
