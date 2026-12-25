# GhostedWatch

Reveddit-style browser extension for the .win sites
(patriots.win / scored.co / communities.win — same backend, different aliases).
It watches **your own** posts and comments and notifies you when one is removed or
**shadow-removed**, and lets you see whether your content is being hidden from
other users.

## Install

From the [Chrome Web Store](https://chromewebstore.google.com/detail/ghostedwatch/efdcoockmbaphgmdjpcgdajnanpaiobn) or
[Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/ghostedwatch/). When a store
doesn't offer it, or not its newest version yet, the
[latest release](https://github.com/GhostedWatch/ghostedwatch/releases/latest) has the same files
the stores got: [firefox.xpi](https://github.com/GhostedWatch/ghostedwatch/releases/latest/download/firefox.xpi) and
[chrome.zip](https://github.com/GhostedWatch/ghostedwatch/releases/latest/download/chrome.zip), links that always download the latest
release's files. [INSTALL.md](INSTALL.md) has the steps.

## How it works

Installing opens the extension's welcome page, with patriots.win in a tab behind it
when no .win tab is open or all of them are asleep (`login.ts`), so someone already
logged in there is connected without a click. The page follows the login and the first
check as they happen.

Detection runs in the **background service worker**, so it keeps working with no
.win tab open (like reveddit real-time). The content script's only jobs are to
capture your session and paint in-page highlights — all polling/detection is in the
background.

- **Session capture (content script).** The site keeps per-user API tokens in
  `localStorage`; sent as `X-Api-Key` / `X-Api-Secret` headers, they authenticate
  independently of cookies. The content script reads them, resolves your username
  (`user/about.json?user=me`), and hands `{user, origin, apiKey, apiSecret}` to the
  background. It re-captures on every page load so the session stays fresh.
- **Polling (background).** Using those tokens the background polls your own
  **`content/profile.json`** (authenticated) — one call returns your recent posts
  and comments with `is_removed` / `removal_source` flags. The service worker has
  host permissions, so it makes these cross-origin calls itself, with no tab open.
  On first run it pages through your whole history once (bounded to ~500 items,
  ~0.8s between pages) to find existing removals — recorded **without** per-item
  notifications, in a single "First check done" notice that calls them older (with "One
  alert for each check" set, they come in that check's usual one). When they
  were removed isn't known, so the popup and History show when each was posted. After that,
  ongoing checks fetch the first page each minute (~1 request; a page is 25 items,
  about a day for an active poster), and every 6 hours the next three pages too, so
  a removal or re-approval of something that has slid off page 1 is still caught.
  Those pages are read too rarely for the usual two sightings: one confirms there,
  and the record is marked like a history-scan find, so timings leave it out. A
  `chrome.alarms` timer (with a watchdog) drives the cycle.
- **Confirm + notify.** Each observation is folded into stored state; after two
  sightings in a row on page 1 (one on the pages read every 6 hours) a removal is
  recorded, a notification fires, and the badge updates (each id notifies at most
  once, ever).
- **A lost login.** About once an hour a check asks the site whose session it holds.
  When the site refuses it, the session is dropped and the time noted, and the icon shows
  a "!" until you're logged in again. An alert follows once the login has been gone for
  30 minutes: one for each loss, and never two within 24 hours, however often the login
  comes and goes (`takeLoginAlert` in `storage.ts`). None comes when alerts are off. A site
  that doesn't answer isn't a lost login, and someone who never logged in gets neither.
- **The popup's status** (`status.ts`) says only what was checked, with the time of the
  last check (past your newest 25, also of the last 6-hourly one): how many of your recent
  posts and comments are removed, that one looks removed until a second check has seen it
  too, that the first check is still running, or since when the site hasn't answered. It
  lists your removals apart from others', four rows at most, and fewer where they'd take it
  past the 600 px a browser shows of a popup. Each check notes whose profile it read, and
  only the account that's logged in counts as yours. Another account's removals are listed
  under its name, and are yours again when it's back.
- **Recovering your text.** A removed item's **list entry appears immediately** (its
  permalink is built from the uuid — no lookup needed). The **text** fills in right
  after:
  - posts/comments you made while installed already have their text, captured from
    the page's own `create_comment` / `create_post` traffic — shown instantly;
  - for backlog removals the background recovers your own copy via the ordinary
    `comment/thread?id=…` endpoint (authenticated with your tokens — the same call
    the site uses to render any permalink, verified to return a removed comment's
    content to its author). Until it arrives the popup shows a "loading…" indicator.

**Public-view audit**: for each removed comment or post, the background also fetches
the logged-out view (the same `comment/thread` / `post.json` endpoints, but
*without* tokens) and compares it to your authored view. This (a) corroborates the
removal independently of the `is_removed` flag, (b) corrects false positives — if
the public still shows your content, the record is dropped — and (c) classifies the
removal as a visible placeholder vs. *hidden from others entirely*.

**Posts too**: the profile feed carries the same removal fields for your posts, so
removed posts are detected, listed, notified and highlighted exactly like comments
(a removed post shows you its title; the public sees it blanked). Highlighting marks
the `post` block; comments mark the `comment` block.

**In-thread highlighting (content script)**: on .win pages (threads *and* your user
page, on both patriots.win and scored.co), the content script outlines any of your
own posts/comments it knows are removed and adds a small attributed banner — an
extension tag (click → options) and a removal-source pill ("community filter" /
"moderator" / …, with a tooltip), plus a "hidden from others" pill when the audit
found the public can't see it at all. A `MutationObserver` re-marks items loaded
later (SPA navigation, "load more").

**Problem reports**: the background keeps a diagnostic log of its checks
(`diaglog.ts`): which requests went out and how they failed, the session check,
removals and re-approvals by item id, installs, updates and option changes. A quiet
hour of checks is one line, so the log holds about a week. It never holds the
username, tokens, post text, or who and what is watched. "Report a problem", in the
popup and on the Options, Help and welcome pages, opens ghostedwatch.com/feedback with
the version, a status summary and the log filled in; nothing is sent until the person
presses Send (`report.ts`).

The details stay out of the form's address, which the browser's history keeps and
Chrome uploads when the history is synced. On Chrome and Edge the form's page asks the
extension for them, and gets them once, within five minutes of the click.
`externally_connectable` in the manifest lets that page ask and no other, and it gets
nothing else. A copy loaded from a folder has an id the page can't know, so its form
opens at `/feedback#from=<that id>`. Firefox lets no page ask an extension, so there the
details are in the link's `#fragment`, which never goes to the server. Firefox's history
keeps no address over 2,000 characters (`browser.history.maxUrlLength`), and `reportUrl`
makes every link longer than that.

On Firefox these details are Mozilla's "technical and interaction data", declared
optional in the manifest: on Firefox 140 and later the click asks Firefox for it first
(`permissions.request`), and a no opens the form without them. Firefox 109 to 139
have no such setting, so the details go. Answering that question can close the popup
before it opens the form, and on Windows the question comes up behind the popup
([Mozilla's bug 1798454](https://bugzilla.mozilla.org/show_bug.cgi?id=1798454)), so the
popup never asks. It only looks for a yes (`permissions.contains`), and without one opens
the Help page at `#report`, whose button asks. On the form the person can send the report
privately (stored by the site and filed as an issue in a private repo) or post it as
a public issue here, from `.github/ISSUE_TEMPLATE/problem.yml`, with the item ids
hidden.

**Personal archive (optional, off by default)**: turned on in Options or on the
welcome page, it keeps a copy of others' comments on thread pages you open, in the
extension's IndexedDB, and shows yours under the site's removal notice when one of
them is removed later. The page script
(`inject.ts`) passes on the thread data the page itself loads (`post/post.json` with
`comments=true`, and `comment/thread`), always and unparsed, so the page can't tell
whether the archive is on. The content script (`archive-page.ts`) reads it in idle
time and sends batches to the background (`archive-background.ts`), which keeps a
comment only for its own tab's thread, from a top-frame .win page in a normal window
(never a private window or a container tab), and never the reader's own. A comment
already removed when read isn't kept, and one its author deletes is dropped, unless
its copy already showed for a removal: that one stays, and shows after the deleted
comment's author line where the site still draws it (when it has replies). Copies
last 30 days from when they were last seen, or 7 or 90 if you choose, 250 MB at most,
pruned daily. (Before 0.0.11 they started with 7, which copies that are on already keep.)
A copy is drawn in a closed shadow root (`archive-copy.ts`). The rules for what a
thread's data keeps, shows and drops are in `archive-messages.ts`, the store in
`archive-store.ts`, and the live checks in `SMOKE_TESTS.md`.

The extension only ever reads the site's normal endpoints: your own content with your
session, and what you watch without it. It stores text you authored, the posts and
comments you watch as they read while they were up, and, with the personal archive on,
the comments thread pages you open already loaded. It uses **no undocumented
content-recovery endpoint**. Default poll interval is 1 minute (one bulk request per
check, plus those for what you watch).

See `src/background.ts` (service-worker orchestration), `src/src/poller.ts` (the
detection cycle), `monitoring.ts` (removal transition logic + recording),
`win-api.ts` (id↔uuid encoding, profile normalization, public-view classifier),
`content.ts` / `inject.ts` (session + post capture, highlighting), `login.ts` (the welcome
page, the icon and the lost-login alert), `status.ts` (what the popup says and lists),
`diaglog.ts` / `report.ts` (the log and problem reports), and `storage.ts`.

## Develop

This project uses **Yarn 4** (vendored at `.yarn/releases/`), matching the
reveddit website/extension. The supply-chain settings in `.yarnrc.yml` are
intentional: `npmMinimalAgeGate: 7d` (refuse packages younger than 7 days),
`enableScripts: false` (no dependency install scripts run), and
`checksumBehavior: throw`. Dependency versions are pinned to releases at least 30
days old.

```bash
yarn install         # respects the 7-day age gate, runs no install scripts
yarn typecheck
yarn test            # vitest: id<->uuid encoding, profile normalization, removal-detection
                     #   threshold, notify-once orchestration, url parsing, public-view classifier
yarn build-chrome    # PROD -> dist-chrome/ and chrome.zip
yarn build-firefox   # PROD -> dist-firefox/ and firefox.zip  (manifest rewritten to MV2)
yarn build-chrome-dev   # DEV -> dist-chrome-dev/   (debug breadcrumbs, inline maps)
yarn build-firefox-dev  # DEV -> dist-firefox-dev/  — dev and prod never share a dir,
                        #   so a dev build can't be shipped by mistake
yarn test:e2e        # Playwright: loads the real built extension in Chromium and
                     #   checks the popup/options/history pages. Runs headless (no
                     #   window); WIN_E2E_HEADED=1 shows the browser. Live-site runs
                     #   (WIN_E2E_LIVE / WIN_E2E_NET) stay headed. Other runs can't
                     #   reach the real sites: their hosts don't resolve, and pages
                     #   come from routed fakes.
                     #   First time: `yarn playwright install chromium`.
yarn e2e:login       # one-time: opens Chromium with the extension + a persistent
                     #   profile; log in by hand, press Enter to save the session.
                     #   Then: WIN_E2E_LIVE=1 yarn test:e2e   (runs logged-in tests)
yarn test:firefox    # headless-Firefox smoke test over Marionette: installs the
                     #   built dist-firefox as a temporary add-on and asserts the
                     #   whole pipeline (background, alarm, content script on the
                     #   live site, messaging, popup, auth). With WIN_USER/WIN_PASS
                     #   in .env it also does a REAL login and asserts live session
                     #   capture. Build with build-firefox-dev first (dev builds
                     #   carry the data-gw-* breadcrumbs the test reads).
yarn test:api        # live, no login: checks that the site's API still has the
                     #   fields the extension reads (6 GETs, 1 s apart). Exit 0 =
                     #   as expected, 1 = changed, 2 = no answer. For a daily
                     #   schedule and before each release.
```

Load unpacked (dev builds): Chrome → `chrome://extensions` → Developer mode → Load
unpacked → `dist-chrome-dev/`. Firefox → `about:debugging` → Load Temporary Add-on →
any file in `dist-firefox-dev/`.

## Release

One-time setup: fill the publishing block in `.env` (see `.env.example` — the
variable names match the reveddit real-time extension, so account-level values
copy over; only `CHROME_EXTENSION_ID` is per-extension). Credentials guides:
Chrome OAuth client —
https://github.com/fregante/chrome-webstore-upload/blob/main/How%20to%20generate%20Google%20API%20keys.md;
AMO keys — https://addons.mozilla.org/developers/addon/api/key/.

```bash
yarn publish:all           # checks (its logins too) → preflight → Chrome → Firefox
                           #   (only waits on AMO); a rerun publishes only to the
                           #   stores still missing this version. If Chrome is
                           #   still reviewing an older one, it asks whether to
                           #   cancel that review, or leaves Chrome out
                           #   (--cancel-review cancels it without asking)
yarn publish:dry           # rehearse that: all of it but the uploads and what
                           #   follows them. It says where a publish would stop.
yarn publish:login         # sign in, once, to the Chrome that fills in the dashboard
yarn publish:forms         # compare the dashboard's description and icon with the
                           #   files (--save puts them in)
yarn publish:chrome        # CWS: fresh prod build → upload zip → puts the
                           #   description and the icon in the dashboard (the CWS
                           #   API can't) with the Chrome `publish:login` signs in,
                           #   or waits while you do → publish. Expired refresh token? It
                           #   offers `yarn refresh:chrome` (localhost OAuth flow
                           #   that rewrites .env) before it builds.
yarn publish:firefox       # AMO: fresh prod build → source.zip (git archive of the
                           #   built commit) → web-ext sign (listed; returns once AMO
                           #   has the version, without waiting for approval) →
                           #   updates the store description and icon through the
                           #   AMO API.
yarn publish:firefox:text  # only push STORE_DESCRIPTION.txt and the icon to the
                           #   AMO listing
yarn publish:release       # the version's GitHub release, once every store has
                           #   it, pushing its commit first when GitHub lacks it
                           #   (publish:all runs it last; --dry-run shows it
                           #   without making it)
yarn publish:log           # what went to which store, when, and what failed
```

The stores keep the pictures on the extension's page apart from its packages, so
`shared.json` names the files for them (`listingPictures`: only the icon now). To
have a publish put in screenshots or promo tiles too, add them to the repo and name
them there: `smallTile` (440×280), `largeTile` (1400×560), and `screenshots`, a list
(1280×800 or 640×400), all PNG.

The GitHub release, which [INSTALL.md](INSTALL.md) points to, holds the
`chrome.zip` the Chrome Web Store took (kept in `release-files/`, gitignored)
and `firefox.xpi`, the package Mozilla signed, downloaded from AMO once it's
signed. It tags the commit the stores got on GitHub's main. When that commit
isn't there yet, it pushes it there first: that commit alone, never your main's
later commits and never forced, and only when your main has it and the push is
a fast-forward of GitHub's main. Otherwise it says why it didn't push: push,
then run `yarn publish:release`. It runs `gh`, signed in to an account that can
write to the repo, and `git push` to origin. The release is the latest at once,
while Chrome may still be reviewing the version. If a store refuses it, pull it back:
`gh release edit v<version> --prerelease` (GitHub never makes a pre-release the
latest), or delete the release.

`preflight` (run by every publish command) is typecheck + unit tests + Chromium
e2e against the dev build + the headless-Firefox live probe (`test:firefox`).
Once it passes, the same code skips it for 24 hours (the key hashes every
tracked or untracked-but-not-ignored file plus the test settings), so retrying
a publish that failed for another reason starts right away;
`PREFLIGHT_FORCE=1` runs it anyway.

A store that fails doesn't stop the other. Each store that takes the current
version is recorded in `.publish-status.json` (gitignored), so after fixing a
failure (an expired token, say), run `yarn publish:all` again: it publishes only
to the stores still missing this version. `publish:chrome` and `publish:firefox`
record their store the same way. Every publish refuses uncommitted or untracked
changes to the extension's files (everything but tests, scripts, docs and repo
config), so each store's version is a commit, and refuses to give a store
other code under a version another store already has: bump the version instead.
Each store's build first runs `yarn install --immutable`, so it uses the
dependencies `yarn.lock` names. It stops if Node isn't the version `.nvmrc` names
(reviewers rebuild with it) or if the extension's files change while it builds, so
Firefox's source zip (the commit) is what was built.
If a Firefox run stopped after AMO took the version, the rerun's "already exists"
counts as published when every earlier submission of that version was this code;
`PUBLISH_FIREFOX_ACCEPT_EXISTING=1` accepts it otherwise.
Every run is appended to `.publish-log.jsonl` (gitignored), which `yarn publish:log`
prints.

The publish scripts (`scripts/publishing/`, `scripts/lib/env.mjs`) are synced
copies, with this extension's settings in `shared.json`. A test fails if one is
edited here.

Dev builds go to `dist-*-dev/`, prod to `dist-*/` — and the publish scripts each
rebuild their production artifact right before uploading, so nothing stale (or
dev) can end up in a store submission.

Every publish refuses to run if `STORE_DESCRIPTION.txt` has no entry for the current
manifest version. AMO requires human-readable source for webpack-bundled
submissions — reviewers rebuild with the steps in **Develop** above (the Node
version in `.nvmrc`, `yarn install`, `yarn build-firefox`).

## Verified against live data (throwaway test account)

- `removal_source: communityFilter` / `communityFilterPending` = automatic filter
  removal; `moderator` / `nuke` = manual. The auto-filter targets certain slurs and
  terms; new accounts (`is_new_user: true`) also get held.
- A community-filtered comment is **present** in the anonymous thread with
  `is_removed: true` and empty content (shown to others as "removed by community
  filter") → classified `publicly_removed`.
- Author content recovery: `comment/profile.json` blanks the content even for the
  author, but **`comment/thread?id=…` (authenticated with your API tokens) returns
  the author's `raw_content`** — this is what backlog recovery uses.

## Known open items

- Backlog recovery + polling fetch `${origin}/api/v2/...` from the background with
  your `X-Api-Key` / `X-Api-Secret` tokens; verified against patriots.win — confirm
  scored.co / communities.win serve `/api/v2` on their own origin under header-token
  auth too (the service worker's host permissions cover all three).
- Removal detection trusts `content/profile.json`'s `is_removed` flag, and also
  treats a comment whose content the feed has blanked (once we'd seen its text) as
  removed, so it survives the site dropping/renaming that flag. The per-item
  public-view audit runs only on already-flagged removals (to confirm + classify),
  not as a primary detector — if the feed ever stopped exposing removal state at
  all, detection would need to fall back to auditing every tracked item.
- Page-size params are ignored by the API (fixed 25/page); pagination uses the
  verified `&post=N&comment=M` running-count cursor.
