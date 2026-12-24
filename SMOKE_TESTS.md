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

1. On a profile where it was never turned on, open the popup. The invite card
   shows: "Keep a private copy of comments you read?", its two sentences,
   **Turn on** and **Not now**.
2. Click **Not now**. The card goes, and stays gone when the popup opens again.
3. Open Options. Under **Personal archive**: the switch is off, **Keep for** says
   7 days, the usage line says "Nothing saved yet", and **Clear saved copies** is
   greyed out.
4. Turn the switch on. With Options still open, turning it off and on from another
   Options tab moves this one's switch too.
5. On another profile, or after removing and reloading the dev build, click
   **Turn on** in the popup's invite instead. The card turns green: "Your personal
   archive is on". The welcome page's **Turn on** does the same and then says
   "On. You can turn it off in Options." Nothing opens that page now (install opens
   patriots.win), so open src/welcome.html at the extension's own address.

### Keeping copies

6. Open a busy thread on patriots.win, then a comment's own page (its
   **permalink**), then a thread on scored.co. On a long thread, click a
   "view more" or "continue this thread" link. Open some threads by clicking
   through the site and others in a new tab, from the address bar or by reloading:
   each is kept either way (0.0.8 kept only the first kind).
7. Back in Options (switch tabs so it refreshes), the usage line counts comments
   and their size.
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
16. **Clear saved copies**, then **Clear all**. The usage line says "Nothing saved
    yet", and a removed comment you had a copy of shows none.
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
