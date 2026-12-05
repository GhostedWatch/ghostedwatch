# Privacy

GhostedWatch is built to keep everything on your own machine.

## What it accesses

- **Your own content.** It reads your posts/comments from the site's own
  `content/profile.json` (the same data the site shows on your profile) to detect
  removals, and the public view of a removed item to confirm what others see.
- **Thread pages you open, only if you turn on the personal archive.** It keeps
  the comments those pages have already loaded, and asks the site for nothing
  more. See [Personal archive](#personal-archive-optional-off-by-default) below.
- **Your session, your requests.** All API calls are the same ones the site itself
  makes, from your own logged-in browser. The extension adds no third-party servers.

## What it stores — locally only

- Tracked posts/comments, detected removals (with the text you authored), recent
  changes, your username, and settings.
- If you turn it on, the personal archive: copies of comments on thread pages you
  open (below).
- Stored via `chrome.storage` (local + sync), and the personal archive in the
  extension's own IndexedDB, which isn't synced. `sync` data is handled by your
  browser's own account sync; nothing is sent to the extension's authors.

## Personal archive (optional, off by default)

If you turn it on, in Options or from the invite in the popup or on the welcome
page, GhostedWatch keeps a private copy of the comments on thread pages you open.
When moderators later remove one of them, your copy shows in its place, under the
site's removal notice and labeled as your copy.

- **What's kept:** each comment's words, author, score, when it was posted, whether
  it was edited, and where it sits (its id, its thread, its community and the
  comment it replies to), with when you first and last saw it. For each thread:
  its community, when you last opened it, and how many copies it holds and their
  size.
- **What isn't:** your own comments (GhostedWatch keeps those already), anything
  in private windows or Firefox container tabs, and comments already removed or
  deleted when you open the thread. A comment its author deletes is dropped from
  the archive the next time you open its thread, unless your copy had already
  shown for a removal before the deletion. That copy stays, since moderators
  removed the comment first.
- **Where:** in this browser only, in the extension's own storage. It isn't
  synced, and the site's scripts can't read it. A copy shown on the page is drawn
  where the site's scripts can't read its words, though they can see that
  something was added there. A script in the page, the site's own or another
  extension's, can still find out whether you have a copy of a comment, by
  making it look removed and seeing whether a copy appears. That tells it you
  opened the comment's thread while the comment was up.
- **No requests of its own:** it keeps what the page has already loaded from the
  site, and sends nothing anywhere.
- **How long:** 7 days after you last saw a comment, or 30 or 90 if you choose, and
  250 MB at most, the threads you opened longest ago going first.
- **Turning it off** stops new copies and stops showing the kept ones, which still
  age out. **Clear saved copies** in Options deletes them at once.
- **The diagnostic log**, which Report a problem can include, says only when the
  archive was turned on, turned off or cleared, whether saving and the daily
  cleanup worked, roughly how many copies were shown that day (none, 1 to 9, or 10
  or more), and whether some were held back for a kind of removal it doesn't know.
  It never names a comment, an author, a thread or a community.

## What it does NOT do

- No analytics, no telemetry, no tracking, no ads.
- No external/third-party network requests. It talks only to the .win site you're
  already using.
- It never sends your content, credentials, or browsing anywhere off your machine.
- It performs no writes on the site (no posting, voting, editing on your behalf).

## Permissions, and why

- `notifications` — to tell you when your content is removed.
- `alarms` — to schedule periodic checks.
- `storage` — to remember what it's watching and what it found.
- host access to the .win community sites (`*.scored.co`, `*.patriots.win`,
  `*.communities.win`, `*.kotakuinaction2.win`, `*.greatawakening.win`,
  `*.conspiracies.win`, `*.omegacanada.win`) — to read your content and
  highlight removals on those pages.

## Removing your data

Removing the extension deletes its local storage, the personal archive included.
You can also clear it from the browser's extension settings at any time, and
**Clear saved copies** in Options deletes the personal archive at once.
