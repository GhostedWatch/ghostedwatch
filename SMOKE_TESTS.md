# Smoke tests

Live checks to run by hand before publishing, on the real sites, in Chrome and in
Firefox. The unit tests (`yarn test`) and the offline end-to-end tests
(`yarn test:e2e`) cover the code paths. These cover what only the live sites and
real browsers can show.

Load the dev build: `yarn build-chrome-dev`, then Load unpacked `dist-chrome-dev`
in `chrome://extensions`. For Firefox, `yarn build-firefox-dev`, then Load
Temporary Add-on in `about:debugging`, picking `dist-firefox-dev/manifest.json`.
A store install and a dev build are separate extensions with the same name and
icon, so turn the store one off while testing.

## The first run, the popup, a lost login and Options (0.0.11)

### Installing

1. Logged in at https://patriots.win/, close every .win tab, then load the build. The
   welcome page opens in front, and patriots.win loads in a tab behind it. Without a
   click, its first step turns into "Logged in as u/" and your name, then "First check
   running…", then what that check found. The check takes up to half a minute on a long
   history.
2. Remove the build, open https://patriots.win/ and load the build again. Only the
   welcome page opens, and it connects through the tab that was open.
3. Log out of the site, close its tabs, remove the build and load it again. The welcome
   page says "Waiting for your login…". The popup says "Log in to start" and "Nothing is
   checked yet." Its button brings patriots.win to the front. Log in there: within a few
   seconds both say who you are.
4. In that same state, **Use scored.co instead** on the welcome page opens
   https://scored.co/, and logging in there connects that account.

### The first check and the popup

5. If the first check found removals, one alert says "First check done" and calls them
   older. (If **Alerts** was already set to one for each check, it's that check's usual
   one.) In the popup each shows the day it was posted, like "posted Mar 26", and
   History says "posted Mar 26 · found on the first check".
6. In Options set **Minutes between checks** to 5, wait two and a half minutes (a check
   runs one minute after the change), and open the popup. It says how many of your recent
   posts and comments are removed, or that none are, then "Last check 1 min ago." With more
   than 25 of them it says instead that your newest were checked 1 min ago, and when the
   older ones were. Leave it open for two minutes: the time keeps up. Set the minutes back
   to 1, where it always says "just now".
7. With removals of someone you watch, they're under "Others you watch", with their name
   and who removed each. The line at the top counts only yours.
8. With five or more removals, open the popup over a community's page. It shows four, or
   fewer where four don't fit, then "See all" with the number, and History and Options show
   without scrolling.
9. Turn the network off for three minutes. The popup says "No answer from patriots.win
   since" and the time. The icon shows no "!", and no alert comes. Turn it on again: the
   next check puts the popup right.

### A lost login

A check asks the site about your login only once an hour, and the alert waits another 30
minutes. Whether logging out on the site ends the login GhostedWatch holds isn't known, so
steps 10 to 12 spoil that login instead, in the extension's own console (Chrome: its card
in chrome://extensions, "service worker". Firefox: **Inspect** in about:debugging). Stay
logged in on the site, but close its tabs first: an open one sends the login again.

10. In that console, run
    `chrome.storage.local.get('auth', ({ auth }) => chrome.storage.local.set({ auth: { ...auth, apiKey: 'x' }, session_checks: {} }))`.
    Within a minute the icon shows "!", and the popup says "You're logged out of
    patriots.win." and when yours were last checked. No alert yet.
11. To skip the 30 minutes, run
    `chrome.storage.local.get('login_lost', ({ login_lost }) => chrome.storage.local.set({ login_lost: { ...login_lost, at: Date.now() - 31 * 60000 } }))`.
    Within a minute one alert says the same. Click it: patriots.win opens, and since
    you're logged in there, the "!" goes within a few seconds.
12. Close that tab and do 10 and 11 again. The "!" is back, and no second alert comes.
    Open https://patriots.win/ to connect again.
13. Log out on the site itself, and look again an hour later. Either the icon shows "!",
    or the popup still says that yours were checked just now. Note which.

### Options and Insights

14. Options opens in a tab of its own, from the popup and from the browser's own
    extension page.
15. Change each setting: "✓ Saved" shows beside it, and a reload shows the new value.
    Type 0 as the minutes and leave the box: "Not saved: enter a whole number of minutes,
    1 to 60."
16. Set **Alerts** to Off. The next removal changes the number on the icon and sends no
    alert.
17. Insights: under "Top communities" and "By removal source", each name has its bar.

Run 1 to 17 in Firefox too.

## The note at the top of a thread (0.0.10)

A thread with removals GhostedWatch knows of (your own, ones you watch, and
comments you have a private copy of) gets a note right before its first comment,
and a click on an alert about them opens the page scrolled there. To have some to
look at, watch a few busy threads under an hour old with **Watch post + all
comments**: bans usually take some of their comments down within a few hours, and
each removal alerts. Your own show only if GhostedWatch has recorded a removal of
yours (the popup lists them).

### The note

1. Open a thread with removals. Right before its first comment, below the comment
   box, a box reads "GhostedWatch note", then "Removed in this thread:" and what
   it holds, like "your comment, 3 comments you watch".
2. Each line has the author, a red pill naming who removed it (hovering it shows
   the site's own wording), how long ago, and the first words in blue. A line for
   a private copy shows no time, as GhostedWatch doesn't know when it was removed.
   Yours come first, as "You" in red. Clicking a line scrolls to that comment,
   which flashes.
3. Open one comment's own page (its **permalink**). The others are listed under
   "Elsewhere in the thread:" with their words and a **View comment** link to
   each one's page.
4. Sort the thread another way and load more comments. The note stays before the
   first comment, once, and the page doesn't jump.
5. The removed comments on the page have the red outline, and their banner reads
   "GhostedWatch", then "REMOVED" on one you watch or "YOUR COMMENT REMOVED" on
   your own ("YOUR POST REMOVED" on a post of yours), then who removed it. A ban
   reads "author banned", as in the note, and History says "removed: author
   banned".
6. The same on scored.co.

### Alerts

7. Click an alert about several comments in one thread. The thread opens with the
   note at the top of the window.
8. An alert about one comment opens that comment's page, scrolled to it. One about
   a post opens with the post's top in view. One about removals in different
   threads opens the history page, as before.
9. Click an alert and scroll or click before the thread finishes loading. The page
   stays where you put it.
10. A thread opened any other way (address bar, a link, a reload) doesn't scroll by
    itself, and neither does a page opened by an alert that something was approved
    again.

### Dark Mode

11. Logged in, turn on the site's Dark Mode. The note, the private copies and the
    restored words under a removal notice read light on dark. Turn it off while on
    the thread: they switch back without a reload.

Run 1 to 11 in Firefox too.

## Personal archive (0.0.8)

Copies are kept only of comments live when a thread page loads, and a copy shows
only when the thread is opened again after a removal. Bans take down a banned
account's recent comments 0.2 to 7.2 hours after they were posted, so the quickest
live test is to read busy threads while they're fresh (under an hour old) and open
them again a few hours later.

### Turning it on

1. On a profile where it was never turned on, open Options. Under **Copies of what
   you read**: the switch is off, **Keep each copy for** says 30 days, the usage line
   says "No copies kept yet", and **Clear all copies** is greyed out.
2. Turn the switch on. It says "✓ Saved", and the days stay at 30.
3. With Options still open, turning it off and on from another Options tab moves this
   one's switch too.
4. On another profile, or after removing and reloading the dev build, click
   **Turn on** on the welcome page, which installing opens. It says "On. Each copy is
   kept for 30 days after you last see the comment."
5. Where 0.0.10 had it on and is then updated, **Keep each copy for** still says what it
   said before: 7 days, unless you had picked another.

### Keeping copies

6. Open a busy thread on patriots.win, then a comment's own page (its
   **permalink**), then a thread on scored.co. On a long thread, click a
   "view more" or "continue this thread" link. Open some threads by clicking
   through the site and others in a new tab, from the address bar or by reloading:
   each is kept either way (0.0.8 kept only the first kind).
7. Back in Options (switch tabs so it refreshes), the usage line counts the comments
   kept and their size.
8. Chrome only: leave the browser idle for two minutes so the extension's worker
   stops, open another thread, and check the count grows.
9. Logged in, comment on a thread. Your own comment isn't counted (GhostedWatch
   keeps your own already).

### Seeing a copy

10. Open the threads from step 6 again a few hours later. Under each comment the
    site now shows as removed ("Comment removed upon the user being banned.",
    "Comment removed by community moderators.", a filter's notice), check:
    - a box sits right under the site's notice, and nowhere else;
    - its first line reads "GhostedWatch note", a red pill naming who removed it
      (hovering it shows the site's own wording), and "Your copy, kept in this
      browser when you opened this thread 3h 12m ago." with the real time;
    - the second line has the author, the score and the posted time, which shows
      its date on hover;
    - the words are the comment as written, as plain text: markdown and links
      aren't drawn;
    - clicking "GhostedWatch" opens Options.
11. Sort the thread another way, collapse and expand the removed comment, and
    load more comments. The copy stays under its notice, once.
12. A comment its author deleted shows no copy, and the usage count drops by it.
    One whose copy showed in step 10 and that its author deleted since keeps it:
    where the site still draws the comment (it has replies), the copy sits right
    after its "deleted" author line with the same pill, whose hover says the site
    showed the removal notice until its author deleted it.

### Where it doesn't keep anything

13. Chrome: allow the extension in Incognito (its Details page), open a thread
    in an Incognito window, and check the usage count doesn't change. A removed
    comment there shows no copy.
14. Firefox: the same in a private window, and in a container tab if
    Multi-Account Containers is installed.

### Off, clear and the browser's own clearing

15. Turn the switch off. Copies on open thread pages go at once and stay gone on
    reload, and the usage line still counts them. Turn it on again and reload:
    they show again.
16. **Clear all copies**, then **Clear**. The usage line says "No copies kept yet",
    and a removed comment you had a copy of shows none.
17. Keep a few copies again, then clear the browser's own data and note what
    happens to the usage line after each, so Options and PRIVACY.md can say it.
    Options says nothing about this until it's checked.
    - Chrome: Settings, Privacy and security, Delete browsing data, All time:
      first **Browsing history** alone, then **Cookies and other site data**.
    - Firefox: Settings, Privacy & Security: **Clear History** with
      **Browsing history** alone, then **Cookies and site data**.

### Log and report

18. Popup, **Report a problem**: the log shows "personal archive: turned on" (and
    off, and cleared, from the steps above), with no thread, comment, author or
    community named.
19. A day after turning it on, the log has a line like "personal archive: saving
    worked, copies shown: 1 to 9".
20. Firefox only, as `tests/e2e/report.spec.js` checks this in Chromium: press
    **Report a problem** right after installing, when the log is short, and again
    when it's long. The form shows the log both times. Then search the browser's
    history for ghostedwatch.com: no address in it has `#r=`.
21. Firefox 140 or later, on Windows if you can: in `about:addons`, turn off
    GhostedWatch's "technical and interaction data" and press **Report a problem** in
    the popup. The Help page opens with a card at the top. Its button brings Firefox's
    question, and the form opens after **Deny**, without the log. Do it again with
    **Allow**: the form shows the log. After that, the popup opens the form at once.
