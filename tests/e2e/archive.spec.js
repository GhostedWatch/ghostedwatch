// The personal archive, offline, in the built extension. A fake patriots.win thread
// loads its comments the way the site does (an XHR for post.json with comments=true)
// and draws them in the site's comment blocks. Read once while they're live, then
// again after a ban took one down and its author deleted another: the kept copy shows
// right under the site's notice, labeled, and the deleted comment's copy is dropped.
// A copy that showed for a ban stays, and shows, once its author deletes the comment,
// even one Watch's restored text showed in its place before.
// A page that asks for its comments while it's still loading, as a reload or a new
// tab can, is kept too. Off (the default), nothing is kept and no database is made.
// On a page in the site's Dark Mode, a copy reads light on dark.
// And a 3,000-comment thread costs the page about the same with the archive on as off.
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

const POST = 7_301_552
const POST_UUID = idToUuid(POST)
const THREAD = `https://patriots.win/p/${POST_UUID}/a-thread`
const BAN_NOTICE = 'Comment removed upon the user being banned.'
const SWITCH = 'Keep a private copy of comments you read'

const comment = (id, author, words, over = {}) => ({
    id,
    uuid: idToUuid(id),
    author,
    created: Date.now() - 3_600_000,
    score: 12,
    content: `<p>${words}</p>`,
    raw_content: words,
    is_removed: false,
    is_deleted: false,
    removal_source: '',
    is_edited: false,
    comment_parent_id: 0,
    in_reply_to_id: 0,
    parent_id: POST,
    parent_uuid: POST_UUID,
    community: 'TheDonald',
    child_ids: [],
    ...over,
})
const banned = c => ({ ...c, is_removed: true, removal_source: 'nuke', raw_content: '', content: '' })
// As the site gives a deletion: the author blank, the source "deleted"
const deleted = c => ({ ...c, is_deleted: true, removal_source: 'deleted', raw_content: '', content: '', author: '' })

// The thread page: its script loads the comments once the page has loaded, as the
// site's bundle does, and draws each in the site's block shape, a removed one with
// the site's notice in place of its words. A deleted one is drawn only when it has
// replies, with "deleted" in its author line, and no vote, words, notice or links.
// The early page asks for them from its head instead, while it's still loading, as
// the site's bundle can on a reload or in a new tab, before anything an extension
// adds to the page could have run (12-04: 15 to 30 ms before the page script, then).
// With `dark`, the page is in the site's Dark Mode: light text on dark.
const pageHtml = ({ early = false, dark = false } = {}) => `<!doctype html><html><head><meta charset="utf-8"><title>a thread</title>
<script>
function loadComments() {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', '/api/v2/post/post.json?id=${POST}&comments=true')
    xhr.onload = () => {
        const notices = { nuke: '${BAN_NOTICE}' }
        const html = JSON.parse(xhr.responseText).comments.map(c => {
            if (c.is_deleted && !c.child_ids.length) return ''
            const vote = c.is_deleted ? '' : '<div class="vote">&#9650;</div>'
            const who = c.is_deleted ? '<span class="gone">deleted</span>' : c.author
            const words = c.is_deleted ? '' : c.is_removed ? '<div>' + notices[c.removal_source] + '</div>' : '<div class="content">' + c.content + '</div>'
            const actions = c.is_deleted ? '' : '<div class="actions"><a href="/p/${POST_UUID}/a-thread/c/' + c.uuid + '">permalink</a> <span>reply</span></div>'
            return '<div id="comment-' + c.id + '" class="comment">' + vote + '<div class="body">' +
                '<a class="collapse">[-]</a><span class="author">' + who + ' ' + c.score + ' points 1 hour ago</span>' + words + actions +
                '</div><div class="child"></div></div>'
        }).join('')
        const draw = () => {
            document.getElementById('comments').innerHTML = html
            window.__rendered = true
        }
        if (document.readyState === 'loading') addEventListener('DOMContentLoaded', draw)
        else draw()
    }
    xhr.send()
}
${early ? 'loadComments()' : "addEventListener('load', () => setTimeout(loadComments, 50))"}
</script>
</head><body${dark ? ' style="background: rgb(22, 22, 22); color: rgba(255, 255, 255, 0.87)"' : ''}>
<div id="comments"></div>
</body></html>`
const PAGE = pageHtml()
const EARLY_PAGE = pageHtml({ early: true })
const DARK_PAGE = pageHtml({ dark: true })

// Serves the thread page and its data, which a test can change between reads
async function serveThread(context, comments, { page = PAGE } = {}) {
    const thread = { comments }
    await context.route(/^https:\/\/([a-z0-9-]+\.)*patriots\.win\//, route => {
        const req = route.request()
        if (req.resourceType() === 'document') return route.fulfill({ status: 200, contentType: 'text/html', body: page })
        if (req.url().includes('/api/v2/post/post.json')) {
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ posts: [], comments: thread.comments, status: true, error: false }),
            })
        }
        return route.fulfill({ status: 404, body: '' })
    })
    return thread
}

const optionsPage = async (context, extensionId) => {
    const page = await context.newPage()
    await page.goto(`chrome-extension://${extensionId}/src/options.html`)
    await expect(page.getByRole('switch', { name: SWITCH })).toBeEnabled()
    return page
}
const usage = page => page.evaluate(() => chrome.runtime.sendMessage({ action: 'archive-usage' }))
const keptCount = page => usage(page).then(u => u.comments)

// A copy's host and what its closed shadow root holds, read through the DevTools
// protocol, which sees into closed roots as the page's scripts can't
async function copyOf(page, id) {
    const cdp = await page.context().newCDPSession(page)
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
    await cdp.detach()
    const attr = (n, name) => {
        const a = n.attributes || []
        for (let i = 0; i < a.length; i += 2) if (a[i] === name) return a[i + 1]
        return undefined
    }
    const find = n => {
        if (attr(n, 'data-ghostedwatch-copy') === String(id)) return n
        for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) {
            const found = find(c)
            if (found) return found
        }
        return null
    }
    const host = find(root)
    if (!host) return null
    const texts = []
    const tags = []
    let pillTitle
    const walk = n => {
        if (n.nodeName === 'STYLE') return
        if (n.nodeType === 3) texts.push(n.nodeValue)
        if (n.nodeType === 1) tags.push(n.nodeName)
        if (attr(n, 'class') === 'pill') pillTitle = attr(n, 'title')
        for (const c of n.children || []) walk(c)
    }
    for (const shadow of host.shadowRoots || []) walk(shadow)
    return { mode: host.shadowRoots?.[0]?.shadowRootType, text: texts.join(''), tags, pillTitle }
}

// Colors in a copy's closed shadow root: its text, its time, and the name that opens the options
async function copyColors(page, id) {
    const cdp = await page.context().newCDPSession(page)
    try {
        const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
        const find = n => {
            const a = n.attributes || []
            for (let i = 0; i < a.length; i += 2) if (a[i] === 'data-ghostedwatch-copy' && a[i + 1] === String(id)) return n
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
            functionDeclaration: function () {
                const color = s => getComputedStyle(this.querySelector(s)).color
                return [color('.copy'), color('.when'), color('.from a')]
            }.toString(),
            returnByValue: true,
        })
        return result.value
    } finally {
        await cdp.detach()
    }
}

// Where each copy host sits: the text of the element right before it
const hostsOnPage = page =>
    page.evaluate(() =>
        [...document.querySelectorAll('[data-ghostedwatch-copy]')].map(host => ({
            id: Number(host.getAttribute('data-ghostedwatch-copy')),
            after: (host.previousElementSibling?.textContent || '').trim(),
            inBlock: host.closest('.comment')?.id,
        })),
    )

test.describe('personal archive (offline)', () => {
    test('is off until turned on: a thread read keeps nothing and makes no database', async ({
        context,
        extensionId,
    }) => {
        await serveThread(context, [comment(9_100_001, 'alice', 'first words'), comment(9_100_002, 'bob', 'second')])
        const thread = await context.newPage()
        await thread.goto(THREAD)
        await thread.waitForFunction(() => window.__rendered === true)
        await thread.waitForTimeout(3000) // past a send

        const options = await optionsPage(context, extensionId)
        await expect(options.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'false')
        await expect(options.locator('.opt-archive-usage')).toHaveText('No copies kept yet')
        await expect(options.getByRole('button', { name: 'Clear all copies' })).toBeDisabled()
        expect(await keptCount(options)).toBe(0)
        const databases = await options.evaluate(() => indexedDB.databases().then(list => list.map(d => d.name)))
        expect(databases).not.toContain('personal-archive')
    })

    test('the welcome page turns it on, for 30 days, and Options can change them', async ({ context, extensionId }) => {
        const options = await optionsPage(context, extensionId)
        const days = options.getByRole('combobox', { name: 'Keep each copy for' })
        await expect(days).toHaveValue('30')
        const welcome = await context.newPage()
        await welcome.goto(`chrome-extension://${extensionId}/src/welcome.html`)
        const step = welcome.locator('.wel-step', { hasText: 'Keep copies of comments you read?' })
        await step.getByRole('button', { name: 'Turn on' }).click()
        await expect(step).toContainText('On. Each copy is kept for 30 days after you last see the comment.')
        // The open Options page follows, and the welcome page follows it
        await expect(options.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true')
        await days.selectOption('90')
        await expect(step).toContainText('Each copy is kept for 90 days')
        expect((await usage(options)).settings).toMatchObject({ on: true, days: 90 })
    })

    test('keeps a thread whose page asks for its comments while it’s still loading, and again on a reload', async ({
        context,
        extensionId,
    }) => {
        const alice = comment(9_150_001, 'alice', 'asked for at once')
        const bob = comment(9_150_002, 'bob', 'before the page had loaded')
        const served = await serveThread(context, [alice, bob], { page: EARLY_PAGE })

        const options = await optionsPage(context, extensionId)
        await options.getByRole('switch', { name: SWITCH }).click()
        await expect(options.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true')

        const thread = await context.newPage()
        await thread.goto(THREAD)
        await thread.waitForFunction(() => window.__rendered === true)
        await expect.poll(() => keptCount(options), { timeout: 15000 }).toBe(2)

        // A reload asks as early: a comment new since is kept too
        served.comments = [alice, bob, comment(9_150_003, 'carol', 'new since the first read')]
        await thread.reload()
        await thread.waitForFunction(() => window.__rendered === true)
        await expect.poll(() => keptCount(options), { timeout: 15000 }).toBe(3)
    })

    test('keeps a thread’s comments, shows a copy under the ban notice, and drops one its author deleted', async ({
        context,
        extensionId,
    }) => {
        const alice = comment(9_200_001, 'alice', 'still here later')
        const bob = comment(9_200_002, 'bob', 'what **bob** said, <b>not html</b>\nsecond line')
        const carol = comment(9_200_003, 'carol', 'carol thought better of it')
        const served = await serveThread(context, [alice, bob, carol])

        const options = await optionsPage(context, extensionId)
        await options.getByRole('switch', { name: SWITCH }).click()
        await expect(options.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true')

        // Read while they're live
        const thread = await context.newPage()
        await thread.goto(THREAD)
        await thread.waitForFunction(() => window.__rendered === true)
        await expect.poll(() => keptCount(options), { timeout: 15000 }).toBe(3)
        expect(await hostsOnPage(thread)).toEqual([])

        // Later: bob's account was banned, and carol deleted hers
        served.comments = [alice, banned(bob), deleted(carol)]
        await thread.reload()
        await thread.waitForFunction(() => window.__rendered === true)
        await expect.poll(() => hostsOnPage(thread), { timeout: 15000 }).toEqual([
            { id: bob.id, after: BAN_NOTICE, inBlock: `comment-${bob.id}` },
        ])
        const copy = await copyOf(thread, bob.id)
        expect(copy.mode).toBe('closed')
        expect(copy.text).toContain('GhostedWatch note')
        expect(copy.text).toContain('Removed: author banned')
        expect(copy.text).toMatch(/Your copy, kept in this browser when you opened this thread \d+[sm] ago\./)
        expect(copy.text).toMatch(/bob · 12 points · 1h( \d+m)? ago/)
        // The words as written, as text: no markup drawn
        expect(copy.text).toContain('what **bob** said, <b>not html</b>\nsecond line')
        expect(copy.tags).not.toContain('B')
        // The deleted comment's copy is gone; the others stay
        await expect.poll(() => keptCount(options), { timeout: 15000 }).toBe(2)

        // The site moves the comments, then draws them again from the page's markup,
        // which brings the host back without its copy: the copy is put back, once
        const moved = await thread.evaluate(() => {
            const list = document.getElementById('comments')
            // a comment, not the note at the top of the thread, which is first by now
            list.append(list.querySelector(':scope > .comment'))
            return list.lastElementChild.id
        })
        expect(moved).toBe(`comment-${alice.id}`)
        await thread.waitForTimeout(1000)
        expect(await hostsOnPage(thread)).toEqual([{ id: bob.id, after: BAN_NOTICE, inBlock: `comment-${bob.id}` }])
        await thread.evaluate(() => {
            const list = document.getElementById('comments')
            list.innerHTML = list.innerHTML
        })
        await expect
            .poll(() => copyOf(thread, bob.id).then(c => c && c.text.includes('what **bob** said')), { timeout: 5000 })
            .toBe(true)
        expect(await hostsOnPage(thread)).toEqual([{ id: bob.id, after: BAN_NOTICE, inBlock: `comment-${bob.id}` }])

        // Another build on the page (a store install beside a dev build) puts its own
        // copy under the notice: each leaves the other's alone, and nothing moves
        await thread.evaluate(id => {
            const ours = document.querySelector(`[data-ghostedwatch-copy="${id}"]`)
            const theirs = document.createElement('div')
            theirs.className = 'ghostedwatch-copy'
            theirs.setAttribute('data-ghostedwatch-copy', String(id))
            theirs.setAttribute('data-ghostedwatch-copy-by', 'another-build')
            ours.previousElementSibling.after(theirs)
            window.__copyMoves = 0
            new MutationObserver(records => {
                for (const r of records)
                    for (const n of [...r.addedNodes, ...r.removedNodes])
                        if (n.classList?.contains('ghostedwatch-copy')) window.__copyMoves++
            }).observe(document.getElementById('comments'), { childList: true, subtree: true })
        }, bob.id)
        await thread.waitForTimeout(1500)
        expect(await thread.evaluate(() => window.__copyMoves)).toBe(0)
        expect(await hostsOnPage(thread)).toEqual([
            { id: bob.id, after: BAN_NOTICE, inBlock: `comment-${bob.id}` },
            { id: bob.id, after: '', inBlock: `comment-${bob.id}` },
        ])
        await thread.evaluate(() => document.querySelector('[data-ghostedwatch-copy-by="another-build"]').remove())

        // Turned off, the copy leaves the open page at once
        await options.getByRole('switch', { name: SWITCH }).click()
        await expect(options.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'false')
        await expect.poll(() => hostsOnPage(thread), { timeout: 5000 }).toEqual([])
        // Kept, though, until cleared
        await expect(options.locator('.opt-archive-usage')).toHaveText(/^2 comments kept, about \d+ KB$/)
        await options.getByRole('button', { name: 'Clear all copies' }).click()
        // It asks first, and Cancel clears nothing
        await options.getByRole('button', { name: 'Cancel' }).click()
        expect(await keptCount(options)).toBe(2)
        // Nor does a double click, or Enter pressed twice or held
        const ask = options.getByRole('button', { name: 'Clear all copies' })
        await ask.dblclick()
        await expect(ask).toBeVisible()
        await ask.press('Enter')
        await expect(options.getByRole('button', { name: 'Cancel' })).toBeFocused()
        await options.keyboard.press('Enter')
        await expect(ask).toBeFocused()
        await options.keyboard.down('Enter')
        for (let i = 0; i < 5; i++) await options.keyboard.down('Enter')
        await options.keyboard.up('Enter')
        await options.waitForTimeout(300)
        expect(await keptCount(options)).toBe(2)
        if (await ask.isVisible()) await ask.click()
        await options.getByRole('button', { name: 'Clear', exact: true }).click()
        await expect(options.locator('.opt-archive-usage')).toHaveText('No copies kept yet')
        expect(await keptCount(options)).toBe(0)
    })

    test('a copy reads light on dark on a page in the site’s Dark Mode', async ({ context, extensionId }) => {
        const dan = comment(9_250_001, 'dan', 'said on a dark page')
        const served = await serveThread(context, [dan], { page: DARK_PAGE })
        const options = await optionsPage(context, extensionId)
        await options.getByRole('switch', { name: SWITCH }).click()
        await expect(options.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true')
        const thread = await context.newPage()
        await thread.goto(THREAD)
        await thread.waitForFunction(() => window.__rendered === true)
        await expect.poll(() => keptCount(options), { timeout: 15000 }).toBe(1)

        served.comments = [banned(dan)]
        await thread.reload()
        await thread.waitForFunction(() => window.__rendered === true)
        await expect.poll(() => hostsOnPage(thread), { timeout: 15000 }).toEqual([{ id: dan.id, after: BAN_NOTICE, inBlock: `comment-${dan.id}` }])
        expect(await copyColors(thread, dan.id)).toEqual(['rgba(255, 255, 255, 0.87)', 'rgba(255, 255, 255, 0.6)', 'rgb(255, 122, 69)'])
    })

    test('shows on a copy that showed for a ban once its author deletes the comment, after its author line', async ({
        context,
        extensionId,
    }) => {
        const bob = comment(9_300_001, 'bob', 'bob said this before the ban')
        // dave's reply keeps bob's comment drawn once deleted
        const dave = comment(9_300_002, 'dave', 'a reply to bob', { comment_parent_id: bob.id, in_reply_to_id: bob.id })
        const erin = comment(9_300_003, 'erin', 'erin deleted hers after the ban too, with no copy shown')
        const served = await serveThread(context, [{ ...bob, child_ids: [dave.id] }, dave, { ...erin, child_ids: [dave.id] }])
        const options = await optionsPage(context, extensionId)
        await options.getByRole('switch', { name: SWITCH }).click()
        await expect(options.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true')

        const thread = await context.newPage()
        await thread.goto(THREAD)
        await thread.waitForFunction(() => window.__rendered === true)
        await expect.poll(() => keptCount(options), { timeout: 15000 }).toBe(3)

        // bob's account is banned: his copy shows under the notice
        served.comments = [banned({ ...bob, child_ids: [dave.id] }), dave, { ...erin, child_ids: [dave.id] }]
        await thread.reload()
        await thread.waitForFunction(() => window.__rendered === true)
        await expect.poll(() => hostsOnPage(thread), { timeout: 15000 }).toEqual([{ id: bob.id, after: BAN_NOTICE, inBlock: `comment-${bob.id}` }])

        // Then bob deletes it, and erin deletes hers, whose copy never showed: bob's copy
        // stays the ban's, right after his deleted comment's author line, and erin's goes
        served.comments = [deleted(banned({ ...bob, child_ids: [dave.id] })), dave, deleted({ ...erin, child_ids: [dave.id] })]
        await thread.reload()
        await thread.waitForFunction(() => window.__rendered === true)
        await expect.poll(() => hostsOnPage(thread), { timeout: 15000 }).toEqual([
            { id: bob.id, after: 'deleted 12 points 1 hour ago', inBlock: `comment-${bob.id}` },
        ])
        const copy = await copyOf(thread, bob.id)
        expect(copy.text).toContain('Removed: author banned')
        expect(copy.text).toContain('bob said this before the ban')
        expect(copy.pillTitle).toBe(`The site showed it to others as “${BAN_NOTICE}” until its author deleted it`)
        await expect.poll(() => keptCount(options), { timeout: 15000 }).toBe(2)
        // and again on the next visit
        await thread.reload()
        await thread.waitForFunction(() => window.__rendered === true)
        await expect.poll(() => hostsOnPage(thread), { timeout: 15000 }).toEqual([
            { id: bob.id, after: 'deleted 12 points 1 hour ago', inBlock: `comment-${bob.id}` },
        ])
        expect(await keptCount(options)).toBe(2)
    })

    test('leaves a watched removal to Watch’s restored text, and shows its copy once its author deletes it', async ({
        context,
        extensionId,
    }) => {
        const bob = comment(9_400_001, 'bob', 'bob said this before the ban')
        const dave = comment(9_400_002, 'dave', 'a reply to bob', { comment_parent_id: bob.id, in_reply_to_id: bob.id })
        const served = await serveThread(context, [{ ...bob, child_ids: [dave.id] }, dave])
        const options = await optionsPage(context, extensionId)
        await options.getByRole('switch', { name: SWITCH }).click()
        await expect(options.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true')

        const thread = await context.newPage()
        await thread.goto(THREAD)
        await thread.waitForFunction(() => window.__rendered === true)
        await expect.poll(() => keptCount(options), { timeout: 15000 }).toBe(2)

        // bob is banned, and Watch, watching him, recorded the removal with his words
        await options.evaluate(
            rec => chrome.storage.local.set({ removed: { [rec.id]: rec } }),
            {
                id: bob.id,
                uuid: bob.uuid,
                type: 'comment',
                post_uuid: POST_UUID,
                community: 'TheDonald',
                title: '',
                text: 'bob said this before the ban',
                text_loading: false,
                status: 'publicly_removed',
                removal_source: 'nuke',
                created: bob.created,
                observed_utc: Date.now(),
                unseen: false,
                source: 'other',
                author: 'bob',
            },
        )
        served.comments = [banned({ ...bob, child_ids: [dave.id] }), dave]
        await thread.reload()
        await thread.waitForFunction(() => window.__rendered === true)
        // Watch's restored text shows it, and no copy beside it
        await expect(thread.locator(`#comment-${bob.id} .ghostedwatch-recovered`)).toBeVisible({ timeout: 15000 })
        await thread.waitForTimeout(3000)
        expect(await hostsOnPage(thread)).toEqual([])

        // bob deletes it: Watch has no link to find in the deleted block, so the copy shows
        served.comments = [deleted(banned({ ...bob, child_ids: [dave.id] })), dave]
        await thread.reload()
        await thread.waitForFunction(() => window.__rendered === true)
        await expect.poll(() => hostsOnPage(thread), { timeout: 15000 }).toEqual([
            { id: bob.id, after: 'deleted 12 points 1 hour ago', inBlock: `comment-${bob.id}` },
        ])
        expect((await copyOf(thread, bob.id)).text).toContain('bob said this before the ban')
        expect(await keptCount(options)).toBe(2)
    })

    test('costs a 3,000-comment thread about the same on as off, at 4x CPU throttling', async ({
        context,
        extensionId,
    }) => {
        test.setTimeout(150_000)
        const many = Array.from({ length: 3000 }, (_, i) =>
            comment(
                10_000_000 + i,
                `user${i % 400}`,
                `comment ${i}: ${'a fairly ordinary sentence about the thread, '.repeat(3)}the end`,
            ),
        )
        await serveThread(context, many)
        const options = await optionsPage(context, extensionId)

        // Long tasks from the page's start until 6 seconds after it drew the comments
        const measure = async () => {
            const page = await context.newPage()
            await page.addInitScript(() => {
                window.__longtasks = []
                new PerformanceObserver(list => {
                    for (const entry of list.getEntries()) window.__longtasks.push(entry.duration)
                }).observe({ type: 'longtask', buffered: true })
            })
            const cdp = await context.newCDPSession(page)
            await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
            await page.goto(THREAD)
            await page.waitForFunction(() => window.__rendered === true, null, { timeout: 60000 })
            await page.waitForTimeout(6000)
            const tasks = await page.evaluate(() => window.__longtasks)
            await cdp.detach()
            await page.close()
            const blocking = tasks.reduce((sum, d) => sum + Math.max(0, d - 50), 0)
            return { count: tasks.length, longest: Math.round(Math.max(0, ...tasks)), blocking: Math.round(blocking) }
        }

        // On first, so the off run gets any warm caches
        await options.getByRole('switch', { name: SWITCH }).click()
        await expect(options.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true')
        const on = await measure()
        await expect.poll(() => keptCount(options), { timeout: 30000 }).toBe(3000)
        await options.getByRole('switch', { name: SWITCH }).click()
        await expect(options.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'false')
        const off = await measure()

        console.log(`3,000-comment thread at 4x CPU: on ${JSON.stringify(on)}, off ${JSON.stringify(off)}`)
        // The archive reads in idle time and in slices: no long task of its own worth
        // the name, and little blocking time added to the page's own
        expect(on.longest).toBeLessThanOrEqual(off.longest + 100)
        expect(on.blocking).toBeLessThanOrEqual(off.blocking + 250)
    })
})
