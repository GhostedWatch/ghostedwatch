// The note at the top of a thread's comments: the removals GhostedWatch knows of in
// this thread, where the comments start, as Reveddit Real-Time's note does on Reddit.
// They come from its own records, your posts and comments and the ones you watch
// (highlight.ts has them), and from the personal archive's copies (archive-page.ts).
// A line for one on the page scrolls to it. One that isn't on the page shows its words,
// and a link to its own page unless no one can see it there. The note shows at once from
// what's stored, and asks the site for nothing.
//
// A click on an alert opens the thread, or the one comment's page, and the page asks the
// background once what that alert was about (background.ts openFromAlert). One item on
// the page is scrolled to; otherwise the note is. Nothing in the address says so.
//
// Like a kept copy (archive-copy.ts), the note renders inside a closed shadow root, so
// the page's scripts can't read its words through the page.
import api, { extensionAlive } from './api'
import { APP_NAME, NS } from './constants'
import { childContaining, onPagePass, ownPermalink, removedRecords, type RemovedLite } from './highlight'
import { onCopiesChange, shownCopies, type CopyShown } from './archive-page'
import { pillLabel } from './archive-copy'
import { removalSourceTooltip } from './removal-sources'
import { postOfPath } from './thread-address'
import { idToUuid, uuidToId } from './win-api'
import { permalink } from './common'
import { fullTimestamp, prettyAgo } from './time'
import { DARK_ATTR, followTheme } from './page-theme'

export const NOTE_CLASS = `${NS}-note`
// The build that made a note: a store install and a dev build on one page each keep to
// their own
export const NOTE_BY_ATTR = `data-${NS}-note-by`
export const FLASH_CLASS = `${NS}-flash`
const STYLE_ID = `${NS}-note-style`
export const TAKE_FOCUS = 'take-focus'
// How long a page an alert opened waits for what it's about to show, to scroll there
export const FOCUS_WAIT_MS = 20000
// How long it waits for the first comment before the note alone will do
export const FOCUS_LIST_GRACE_MS = 4000
// The page can still move as what's above loads (the post's video, an ad): it's lined
// up again once after this long, unless the reader has moved
const SETTLE_MS = 1200
const FLASH_MS = 2600

// own: your post or comment; watched: one you watch; read: a comment the personal
// archive kept a copy of when you read it
export type NoteKind = 'own' | 'watched' | 'read'
export interface NoteEntry {
    id: number
    uuid: string
    postUuid: string
    type: 'post' | 'comment'
    kind: NoteKind
    author: string // '' for your own
    words: string // a comment's text, a post's title
    source: string // the site's removal_source
    hidden: boolean // others can't see it at all
    deleted: boolean // its author deleted it after the removal (its copy says so)
    at: number // when GhostedWatch saw the removal; 0 when it can't say
}

// This thread's removals: the post first, then yours, then the newest removal first, so
// your own stand out (the user, 12-17). A comment with
// both a record and a copy is listed once, from its record, as Watch's restored text
// stands in for the copy (archive-page.ts watchShows). The copy still fills in what the
// record can't say: words a blank record lacks, and that its author has deleted it since.
export function noteEntries(records: RemovedLite[], copies: CopyShown[], post: number): NoteEntry[] {
    const postUuid = idToUuid(post)
    const byId = new Map<number, NoteEntry>()
    for (const r of records) {
        const type = r.type === 'post' ? 'post' : 'comment'
        if (r.post_uuid !== postUuid || (type === 'post' && r.uuid !== postUuid)) continue
        const watched = r.source === 'other'
        byId.set(r.id, {
            id: r.id,
            uuid: r.uuid,
            postUuid,
            type,
            kind: watched ? 'watched' : 'own',
            author: watched ? r.author || '' : '',
            words: (type === 'post' ? r.title : r.text) || '',
            source: r.removal_source || '',
            hidden: r.hidden === true,
            deleted: false,
            // one the history scan or a read of older pages found was seen then, not
            // when it was removed: no time, as History's timings leave it out
            at: r.backfill ? 0 : r.observed_utc || 0,
        })
    }
    for (const c of copies) {
        const known = byId.get(c.id)
        if (known) {
            if (!known.words) known.words = c.text
            if (c.deleted) known.deleted = true
            continue
        }
        byId.set(c.id, {
            id: c.id,
            uuid: idToUuid(c.id),
            postUuid,
            type: 'comment',
            kind: 'read',
            author: c.author,
            words: c.text,
            source: c.source,
            hidden: false,
            deleted: c.deleted,
            at: 0,
        })
    }
    return [...byId.values()].sort(
        (a, b) =>
            Number(b.type === 'post') - Number(a.type === 'post') ||
            Number(b.kind === 'own') - Number(a.kind === 'own') ||
            b.at - a.at,
    )
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// The note's status line: what was removed here, by whose it is
export function noteStatus(entries: NoteEntry[]): string {
    const post = entries.find(e => e.type === 'post')
    const of = (kind: NoteKind) => entries.filter(e => e.type === 'comment' && e.kind === kind).length
    const own = of('own')
    const watched = of('watched')
    const read = of('read')
    const parts = [
        post && (post.kind === 'own' ? 'your post' : 'the post'),
        own && (own === 1 ? 'your comment' : `${own} of your comments`),
        watched && `${count(watched, 'comment', 'comments')} you watch`,
        read && `${count(read, 'comment', 'comments')} you read`,
    ].filter(Boolean)
    return parts.length ? `Removed in this thread: ${parts.join(', ')}` : ''
}

// Its first words, for a line that scrolls to it: whitespace flattened, cut between
// whole characters, at a word where one ends near the cut
export function firstWords(text: string, max = 90): string {
    const flat = text.replace(/\s+/g, ' ').trim()
    const chars = Array.from(flat)
    if (chars.length <= max) return flat
    const cut = chars.slice(0, max).join('')
    const space = cut.lastIndexOf(' ')
    return `${(space > cut.length * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`
}

// The ids of what an alert was about, in this thread: its post, or comments. Anything
// else in the answer is passed over.
export function focusIds(targets: unknown, post: number): number[] {
    if (!Array.isArray(targets)) return []
    const postUuid = idToUuid(post)
    const ids: number[] = []
    for (const t of targets as Array<Record<string, unknown> | null>) {
        if (!t || typeof t !== 'object' || t.post_uuid !== postUuid) continue
        const uuid = t.type === 'post' ? postUuid : t.uuid
        if (typeof uuid !== 'string') continue
        try {
            const id = uuidToId(uuid)
            if (Number.isSafeInteger(id) && id > 0 && idToUuid(id) === uuid && !ids.includes(id)) ids.push(id)
        } catch {
            /* not one of the site's ids */
        }
    }
    return ids
}

// --- On the page ---

const isCommentBlock = (el: Element | null): el is HTMLElement => !!el && /(^|\s)comment(\s|$)/.test(el.className)
const firstComment = () => document.querySelector<HTMLElement>('[id^="comment-"].comment')

// Where a comment is on the page: its own body column, not its replies (highlight.ts
// marks the same), or the block itself. Null when the page doesn't show it.
function commentPlace(id: number): HTMLElement | null {
    const block = document.getElementById(`comment-${id}`)
    if (!isCommentBlock(block)) return null
    const own = ownPermalink(block)
    return (own && childContaining(block, own)) || block.querySelector<HTMLElement>(':scope > .body') || block
}
// The thread's post: the block Watch marked as removed, else the page's post block
function postPlace(uuid: string): HTMLElement | null {
    return document.querySelector<HTMLElement>(`[data-${NS}="${uuid}"]`) || document.querySelector<HTMLElement>('.post')
}
const placeOf = (e: NoteEntry) => (e.type === 'post' ? postPlace(e.uuid) : commentPlace(e.id))

// Where the note goes: right before the thread's first comment, below the site's
// "N comments" header and comment box (12-17: div.comments holds the header, the form,
// then the comment blocks). Before a comment shows, the end of that list; on a page
// without one, right after the post.
function noteSpot(): { parent: Element; before: Element | null } | null {
    const first = firstComment()
    if (first?.parentElement) return { parent: first.parentElement, before: first }
    const list = document.querySelector('.comments')
    if (list) return { parent: list, before: null }
    const post = document.querySelector('.post')
    if (post?.parentElement) return { parent: post.parentElement, before: post.nextElementSibling }
    return null
}

// The element after `el`, past other builds' notes
function nextPastOthers(el: Element, build: string): Element | null {
    let next = el.nextElementSibling
    while (next && next.classList.contains(NOTE_CLASS) && next.getAttribute(NOTE_BY_ATTR) !== build) {
        next = next.nextElementSibling
    }
    return next
}
function placedRight(host: Element, spot: { parent: Element; before: Element | null }, build: string): boolean {
    if (host.parentElement !== spot.parent) return false
    return spot.before === null || spot.before === host || nextPastOthers(host, build) === spot.before
}

const STYLES = `
:host { all: initial; display: block; margin: 8px 0 12px; scroll-margin-top: 12px; }
.note {
    box-sizing: border-box;
    border-left: 3px solid #d93a00;
    background: rgba(217, 58, 0, 0.07);
    border-radius: 5px;
    padding: 8px 12px;
    font: 400 14px/1.45 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    color: #1a1a1b;
    overflow-wrap: anywhere;
}
.note.${FLASH_CLASS} { animation: flash ${FLASH_MS}ms ease-out 1; }
/* held while the page scrolls there, then faded */
@keyframes flash {
    0%, 45% { box-shadow: 0 0 0 3px rgba(217, 58, 0, 0.55); }
    100% { box-shadow: 0 0 0 3px rgba(217, 58, 0, 0); }
}
p { margin: 0; }
.from { font-size: 12px; font-weight: 700; }
.from a { color: #d93a00; text-decoration: none; cursor: pointer; }
.from a:hover { text-decoration: underline; }
.status { font-size: 14px; font-weight: 700; margin: 2px 0 4px; }
.list { margin: 2px 0 4px; padding-left: 18px; }
.list li { margin: 3px 0; }
/* A bullet lines up with its item's first line, where a button sits by its own last
   line: set at the top of that line, a line that wraps starts beside its bullet */
.jump {
    all: unset;
    display: inline-block;
    vertical-align: top;
    text-align: left;
    cursor: pointer;
    color: inherit;
    font: inherit;
}
.jump .words { color: #0079d3; }
.jump:hover .words { text-decoration: underline; }
.jump:focus-visible { outline: 2px solid #0079d3; outline-offset: 2px; border-radius: 3px; }
.name { font-weight: 600; }
/* "You" and "Your post": GhostedWatch's red, a shade darker to read at this size */
.name.you { color: #c43400; font-weight: 700; }
.pill {
    display: inline-block;
    margin: 0 2px;
    padding: 0 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    line-height: 16px;
    color: #fff;
    background: #b3122e;
    cursor: help;
    vertical-align: 1px;
}
.pill.hidden { background: #2a0a0a; }
.when { color: #6b6f73; font-size: 12px; cursor: help; }
.away { margin-top: 6px; font-weight: 600; }
.off .full { white-space: pre-wrap; word-break: break-word; margin: 2px 0; }
.off a { color: #0079d3; text-decoration: none; font-size: 13px; }
.off a:hover { text-decoration: underline; }
/* the site's Dark Mode (page-theme.ts): its own light text, and lighter links */
:host([${DARK_ATTR}]) .note { color: rgba(255, 255, 255, 0.87); }
:host([${DARK_ATTR}]) .from a { color: #ff7a45; }
:host([${DARK_ATTR}]) .jump .words,
:host([${DARK_ATTR}]) .off a { color: #6cb6ff; }
:host([${DARK_ATTR}]) .jump:focus-visible { outline-color: #6cb6ff; }
:host([${DARK_ATTR}]) .when { color: rgba(255, 255, 255, 0.6); }
:host([${DARK_ATTR}]) .name.you { color: #ff7a45; }
:host([${DARK_ATTR}]) .pill.hidden { box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.35); }
`
// The flash on what a line or an alert scrolled to, in the page: a tint, as a removed
// comment's red outline (highlight.ts) would hide a ring. Held while the page scrolls
// there, then faded.
const PAGE_STYLES = `
@keyframes ${FLASH_CLASS} {
    0%, 45% { background-color: rgba(217, 58, 0, 0.18); }
    100% { background-color: rgba(217, 58, 0, 0); }
}
.${FLASH_CLASS} { animation: ${FLASH_CLASS} ${FLASH_MS}ms ease-out 1; }
`

const el = (tag: string, cls: string, ...children: Array<Node | string>) => {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    node.append(...children)
    return node
}

function flash(target: Element) {
    target.classList.remove(FLASH_CLASS)
    void (target as HTMLElement).offsetWidth // starts the animation again on a repeat
    target.classList.add(FLASH_CLASS)
    setTimeout(() => target.classList.remove(FLASH_CLASS), FLASH_MS + 200)
}
// Centered where it fits in the window; else its top at the window's top, where its
// first words and Watch's banner are
function blockFor(target: Element): ScrollLogicalPosition {
    return target.getBoundingClientRect().height > window.innerHeight * 0.8 ? 'start' : 'center'
}
function jumpTo(target: Element) {
    target.scrollIntoView({ block: blockFor(target), behavior: 'smooth' })
    flash(target)
}

// Who, the removal's pill, and when it was seen
function head(e: NoteEntry): Array<Node | string> {
    const name =
        e.type === 'post'
            ? e.kind === 'own'
                ? 'Your post'
                : e.author
                  ? `Post by ${e.author}`
                  : 'The post'
            : e.kind === 'own'
              ? 'You'
              : e.author || 'Someone'
    const pill = el('span', 'pill', pillLabel(e.source))
    // what the site shows others in its place, only where the site named a source (one
    // missing from the thread, seen hidden, came with none)
    pill.title = e.source ? removalSourceTooltip(e.source, e.type, e.deleted) : 'The site didn’t say who removed it.'
    const parts: Array<Node | string> = [el('span', e.kind === 'own' ? 'name you' : 'name', name), ' ', pill]
    if (e.hidden) {
        const hidden = el('span', 'pill hidden', 'hidden from others')
        hidden.title = 'Other users cannot see this at all.'
        parts.push(' ', hidden)
    }
    if (e.at) {
        const when = el('span', 'when', prettyAgo(Math.min(e.at, Date.now())))
        when.title = `${APP_NAME} saw the removal ${fullTimestamp(e.at)}`
        parts.push(' ', when)
    }
    return parts
}

// A line for one on the page, which scrolls to it
function jumpLine(e: NoteEntry): HTMLElement {
    const line = el('button', 'jump', ...head(e))
    ;(line as HTMLButtonElement).type = 'button'
    const words = firstWords(e.words)
    if (words) line.append(' ', el('span', 'words', `“${words}”`))
    line.addEventListener('click', () => {
        const at = placeOf(e)
        if (at) jumpTo(at)
    })
    return line
}

// One that isn't on the page: its words, and a link to its own page, where it may be.
// Not for a comment no one but its author can see, unless it's yours.
function awayLine(e: NoteEntry): HTMLElement {
    const line = el('li', 'off', el('p', '', ...head(e)))
    if (e.words) line.append(el('div', 'full', e.words))
    if (e.type === 'comment' && !(e.hidden && e.kind !== 'own')) {
        const open = el('a', '', 'View comment') as HTMLAnchorElement
        open.href = permalink(e.postUuid, e.uuid, 'comment', location.origin)
        line.append(el('p', '', open))
    }
    return line
}

let host: HTMLElement | null = null
let root: ShadowRoot | null = null
let noteEl: HTMLElement | null = null
// What the note shows: it's drawn again only when this changes
let drawn = ''
// The ids it lists, all of this thread's removals that stand, on the page or not
let listed = new Set<number>()

function draw(entries: NoteEntry[], onPage: boolean[]) {
    const style = document.createElement('style')
    style.textContent = STYLES
    const name = el('a', '', APP_NAME) as HTMLAnchorElement
    name.href = '#'
    name.title = `Shown by the ${APP_NAME} extension. Click for options.`
    name.addEventListener('click', event => {
        event.preventDefault()
        api.runtime.sendMessage({ action: 'open-options' }).catch(() => {})
    })
    const here = entries.filter((_, i) => onPage[i])
    const away = entries.filter((_, i) => !onPage[i])
    noteEl = el(
        'div',
        'note',
        ...([
            el('p', 'from', name, ' note'),
            el('p', 'status', noteStatus(entries)),
            here.length && el('ul', 'list', ...here.map(e => el('li', '', jumpLine(e)))),
            // ones the page doesn't show: under "load more", or past a comment's own page
            away.length && el('p', 'away', 'Elsewhere in the thread:'),
            away.length && el('ul', 'list', ...away.map(awayLine)),
        ].filter(Boolean) as HTMLElement[]),
    )
    root!.replaceChildren(style, noteEl)
}

// Puts the note where it goes, as it should read now. Run after each pass of the page
// observer (highlight.ts), when the records come, and when the archive's copies change.
// A pass with nothing to change touches nothing on the page.
export function renderNote(): void {
    if (!extensionAlive()) return
    const post = postOfPath(window.location.pathname)
    const entries = post ? noteEntries(removedRecords(), shownCopies(), post) : []
    listed = new Set(entries.map(e => e.id))
    const spot = entries.length ? noteSpot() : null
    if (!spot) host?.remove()
    else {
        const build = api.runtime.id
        if (!host) {
            host = el('div', NOTE_CLASS)
            host.setAttribute(NOTE_BY_ATTR, build)
            root = host.attachShadow({ mode: 'closed' })
        }
        if (!placedRight(host, spot, build)) spot.parent.insertBefore(host, spot.before)
        followTheme(host)
        const onPage = entries.map(e => !!placeOf(e))
        const shows = JSON.stringify([
            post,
            entries.map((e, i) => [e.id, e.type, e.kind, e.author, e.source, e.hidden, e.deleted, e.at, e.words, onPage[i]]),
        ])
        if (shows !== drawn) {
            draw(entries, onPage)
            drawn = shows
        }
    }
    if (post) askFocus(post)
    tryFocus()
}

// --- Where an alert's click lands ---

let asked = false
let focus: { ids: number[]; post: number; askedAt: number } | null = null
let moved = false
let settle: ReturnType<typeof setTimeout> | undefined
const timers: Array<ReturnType<typeof setTimeout>> = []
const INPUT = ['wheel', 'touchmove', 'keydown', 'mousedown']
// The reader scrolling, clicking or typing first has the page: no scroll, and no
// lining up again after one. Heard from the page's start (startThreadNote), as the
// reader may move while the thread still draws, before the answer comes.
const onInput = () => {
    moved = true
    clearTimeout(settle)
    settle = undefined
    endFocus()
}
function listen(on: boolean) {
    for (const type of INPUT) {
        if (on) window.addEventListener(type, onInput, { capture: true, passive: true })
        else window.removeEventListener(type, onInput, { capture: true })
    }
}
function stopWaiting() {
    focus = null
    timers.splice(0).forEach(clearTimeout)
}
function endFocus() {
    stopWaiting()
    listen(false)
}

// Asked once a page, once its comments start to show: by then the background has noted
// what the click was about
function askFocus(post: number) {
    if (asked || !document.querySelector('[id^="comment-"].comment, .comments')) return
    asked = true
    const askedAt = Date.now()
    api.runtime.sendMessage({ action: TAKE_FOCUS }).then(
        (answer: { targets?: unknown } | undefined) => {
            const ids = focusIds(answer?.targets, post)
            if (!ids.length || !extensionAlive() || moved) return listen(false)
            focus = { ids, post, askedAt }
            // nothing may change on the page meanwhile: look again when the waits end
            timers.push(setTimeout(tryFocus, FOCUS_LIST_GRACE_MS + 50), setTimeout(tryFocus, FOCUS_WAIT_MS + 50))
            tryFocus()
        },
        () => listen(false),
    )
}

// Still listening for the reader meanwhile (onInput). The note goes to the top; an
// item, as blockFor places it, then and when lined up again.
function scrollThere(target: Element, flashing: Element, block?: ScrollLogicalPosition) {
    stopWaiting()
    target.scrollIntoView({ block: block ?? blockFor(target), behavior: 'smooth' })
    flash(flashing)
    settle = setTimeout(() => {
        settle = undefined
        if (target.isConnected) target.scrollIntoView({ block: block ?? blockFor(target) })
        listen(false)
    }, SETTLE_MS)
}

// One item the alert was about, on the page: scrolled to. Otherwise the note, once the
// comments show, or a while after asking where none do. Only for what the note lists,
// removals that stand: a re-approval's alert, or one about a record since re-approved or
// let go, opens its page as before, and the page stays where it opens.
function tryFocus() {
    if (!focus) return
    const now = Date.now()
    if (now - focus.askedAt > FOCUS_WAIT_MS || postOfPath(window.location.pathname) !== focus.post) return endFocus()
    // the records may not have come yet: looked at again as they do
    if (!focus.ids.some(id => listed.has(id))) return
    if (focus.ids.length === 1) {
        const [id] = focus.ids
        const at = id === focus.post ? postPlace(idToUuid(id)) : commentPlace(id)
        if (at) return scrollThere(at, at)
    }
    if (host?.isConnected && noteEl && (firstComment() || now - focus.askedAt > FOCUS_LIST_GRACE_MS)) {
        scrollThere(host, noteEl, 'start')
    }
}

let started = false
export function startThreadNote(): void {
    if (started) return
    started = true
    listen(true)
    // Notes this build left on the page were left by a copy an update orphaned: their
    // lines go nowhere
    const build = api.runtime.id
    document.querySelectorAll(`.${NOTE_CLASS}`).forEach(note => {
        if (note.getAttribute(NOTE_BY_ATTR) === build) note.remove()
    })
    if (!document.getElementById(STYLE_ID)) {
        const style = document.createElement('style')
        style.id = STYLE_ID
        style.textContent = PAGE_STYLES
        ;(document.head || document.documentElement).appendChild(style)
    }
    onPagePass(renderNote)
    onCopiesChange(renderNote)
}
