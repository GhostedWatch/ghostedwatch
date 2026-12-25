# Privacy

GhostedWatch is built to keep everything on your own machine.

## What it accesses

- **Your own content.** It reads your posts/comments from the site's own
  `content/profile.json` (the same data the site shows on your profile) to detect
  removals, and the public view of a removed item to confirm what others see.
- **What you choose to watch.** When you watch a post, a comment, a person or a
  community, it reads that thread, that person's public profile or that community's
  newest posts, to see what gets removed. That needs no login and doesn't use yours.
- **Thread pages you open, only if you turn on the personal archive.** It keeps
  the comments those pages have already loaded, and asks the site for nothing
  more. See [Personal archive](#personal-archive-optional-off-by-default) below.
- **Your session, your requests.** All API calls are the same ones the site itself
  makes, from your own browser. Only those for your own content, and those that ask
  whose login it is, carry your login. The extension adds no third-party servers.

## What it stores — locally only

- Tracked posts/comments, detected removals (with the text you authored), recent
  changes, your username (also with each of your posts and comments, so that two
  accounts are kept apart), the keys of your session with the site (so checks run
  with no tab open), when it last checked and when your login was lost, and settings.
- What you choose to watch, and for each post and comment it follows there, the author,
  title and words, so that a removal can show what it said. If the author deletes it
  before any removal, the title and words are dropped.
- A log of its checks, about a week of it: the requests it made and how they failed,
  installs and changed options, and removals by item number. It holds no usernames, no
  keys and nobody's words.
- If you turn it on, the personal archive: copies of comments on thread pages you
  open (below).
- Stored via `chrome.storage` (local + sync), and the personal archive in the
  extension's own IndexedDB, which isn't synced. `sync` data is handled by your
  browser's own account sync; nothing is sent to the extension's authors.

## Personal archive (optional, off by default)

If you turn it on, in Options or on the welcome page, GhostedWatch keeps a private
copy of the comments on thread pages you open. When moderators later remove one of
them, your copy shows in its place, under the site's removal notice and labeled as
your copy.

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
- **How long:** 30 days after you last saw a comment, or 7 or 90 if you choose, and
  250 MB at most, the threads you opened longest ago going first. If you turned it on
  before version 0.0.11 and left it on, it stays at the 7 days it started with, unless
  you pick another.
- **Turning it off** stops new copies and stops showing the kept ones, which still
  age out. **Clear all copies** in Options deletes them at once.
- **The diagnostic log**, which Report a problem can include, says only when the
  archive was turned on, turned off or cleared, whether saving and the daily
  cleanup worked, roughly how many copies were shown that day (none, 1 to 9, or 10
  or more), and whether some were held back for a kind of removal it doesn't know.
  It never names a comment, an author, a thread or a community.

## What it does NOT do

- No analytics, no telemetry, no tracking, no ads.
- No external/third-party network requests. It talks only to the .win site you last
  logged in on, or to patriots.win before that. If no .win page is open when you
  install it, or the browser has put them all to sleep, it opens patriots.win in a tab.
- It never sends your content, credentials, or browsing anywhere off your machine.
- It performs no writes on the site (no posting, voting, editing on your behalf).

## Problem reports, only when you send them

- **Report a problem** opens the form at ghostedwatch.com with some details filled in:
  the version and browser, its settings, how many items it watches and has found, and
  the log above. They never include your username, your session, or what you posted.
- The details stay in your browser until you press Send. You can see all of them on the
  form first, or leave them out.
- A private report is stored by ghostedwatch.com (on Cloudflare) and filed in a private
  GitHub repository that only the developer can see. A public one is a GitHub issue you
  post yourself, with the item numbers left out.

## Permissions, and why

- `notifications`: to tell you when your content, or what you watch, is removed or
  re-approved, or that the site has logged you out and yours isn't being checked.
- `alarms`: to schedule periodic checks.
- `storage`: to remember what it's watching and what it found.
- `scripting`: to start in .win tabs that were already open when you installed or
  updated it.
- host access to the .win community sites (`*.scored.co`, `*.patriots.win`,
  `*.communities.win`, `*.kotakuinaction2.win`, `*.greatawakening.win`,
  `*.conspiracies.win`, `*.omegacanada.win`): to read your content and what you
  watch, and to highlight removals on those pages.

## Removing your data

Removing the extension deletes its local storage, the personal archive included.
You can also clear it from the browser's extension settings at any time, and
**Clear all copies** in Options deletes the personal archive at once.
