// An open page's Watch buttons follow what's watched without a reload: the background
// tells .win tabs when the watched ids, the room or the Options switch change
// (watch-tabs.ts), since the content script keeps no storage listener. A write that
// changes nothing the buttons show, as each check's, tells the tabs nothing.
// Offline: the .win thread is a fake served via route.
import { test, expect } from './fixtures.js'

// id <-> uuid pairs in the site's encoding (see win-api.test.ts)
const POST = 'tqd3A' // id 1000
const COMMENT = { id: 12345, uuid: '3idarWH' }
const THREAD = `https://patriots.win/p/${POST}/a-thread`
const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="thread">
  <div class="comment" style="display:flex">
    <div class="body">
      <div class="content">a comment</div>
      <div class="actions"><a href="/p/${POST}/a-thread/c/${COMMENT.uuid}">permalink</a></div>
    </div>
  </div></div></body></html>`

async function openThread(context) {
    await context.route(/^https:\/\/([a-z0-9-]+\.)*patriots\.win\//, route =>
        route.request().resourceType() === 'document'
            ? route.fulfill({ status: 200, contentType: 'text/html', body: PAGE })
            : route.fulfill({ status: 404, body: '' }),
    )
    const page = await context.newPage()
    await page.goto(THREAD)
    await expect(page.locator('.ghostedwatch-watch')).toHaveText('Watch')
    return page
}

// What the background tells the thread's tabs about their Watch buttons, one entry
// per tab told. (The tab the extension opens on install is a .win tab too, offline an
// error page, so only the thread's tabs count.)
const recordTold = sw =>
    sw.evaluate(() => {
        self.__told = []
        const send = chrome.tabs.sendMessage.bind(chrome.tabs)
        chrome.tabs.sendMessage = (tabId, message, ...rest) => {
            if (message && message.action === 'watch-state') self.__told.push({ tabId, message })
            return send(tabId, message, ...rest)
        }
    })
const told = sw =>
    sw.evaluate(async url => {
        const thread = new Set((await chrome.tabs.query({ url })).map(t => t.id))
        return self.__told.filter(t => thread.has(t.tabId)).map(t => t.message)
    }, THREAD)

test('an open page’s Watch button follows a watch made in another tab and an unwatch on the Watching page', async ({
    context,
    extensionId,
}) => {
    const page = await openThread(context)
    const sw = context.serviceWorkers()[0]
    await recordTold(sw)

    // a Watch click in another tab
    const other = await context.newPage()
    await other.goto(THREAD)
    await other.locator('.ghostedwatch-watch').click()
    await expect(other.locator('.ghostedwatch-watch')).toHaveText('Watching ✓')
    await expect(page.locator('.ghostedwatch-watch')).toHaveText('Watching ✓')
    const watched = { action: 'watch-state', ids: [COMMENT.id] }
    await expect.poll(() => told(sw)).toEqual([watched, watched])

    // a write that changes only an item's counts, as a check's does
    const manage = await context.newPage()
    await manage.goto(`chrome-extension://${extensionId}/src/manage.html`)
    await manage.evaluate(
        () =>
            new Promise(resolve =>
                chrome.storage.local.get(['other_items'], ({ other_items }) => {
                    for (const w of Object.values(other_items)) w.visible_count += 1
                    chrome.storage.local.set({ other_items }, resolve)
                }),
            ),
    )

    // the Watching page's Remove
    await manage.locator('.wrow', { hasText: '(comment)' }).getByTitle('Remove').click()
    await expect(page.locator('.ghostedwatch-watch')).toHaveText('Watch')
    await expect(other.locator('.ghostedwatch-watch')).toHaveText('Watch')
    // the counts' write told no tab: only the watch and the unwatch went out, in order
    const unwatched = { action: 'watch-state', ids: [] }
    await expect.poll(() => told(sw)).toEqual([watched, watched, unwatched, unwatched])
})

test('turning Watch buttons off in Options takes them off an open page, and on puts them back', async ({
    context,
    extensionId,
}) => {
    const page = await openThread(context)
    const options = await context.newPage()
    await options.goto(`chrome-extension://${extensionId}/src/options.html`)
    const toggle = options.getByRole('switch', { name: 'Watch buttons on posts and comments' })
    await expect(toggle).toHaveAttribute('aria-checked', 'true')

    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect(page.locator('.ghostedwatch-watch')).toHaveCount(0)

    await toggle.click()
    await expect(page.locator('.ghostedwatch-watch')).toHaveText('Watch')
})
