// A kept copy shown in place of the site's removal notice (archive-page.ts), or of a
// comment its author deleted after it showed there. It
// renders inside a closed shadow root on an element of its own, so the page's
// scripts can't read its words through the page, and the root carries its own
// styles. Its first line names the extension and this browser, and nothing in it
// links anywhere: the copy is the reader's own. The words are plain text, set as
// text, never as HTML.
import api from './api'
import { APP_NAME, NS } from './constants'
import type { ShownCopy } from './archive-messages'
import { removalSourceTooltip } from './removal-sources'
import { fullTimestamp, prettyAgo } from './time'
import { DARK_ATTR } from './page-theme'

export const COPY_CLASS = `${NS}-copy`
export const COPY_ATTR = `data-${NS}-copy`
// The build that made a host: a store install and a dev build on one page each keep
// to their own hosts
export const COPY_BY_ATTR = `data-${NS}-copy-by`

const STYLES = `
:host { all: initial; display: block; margin: 2px 0 8px; }
.copy {
    box-sizing: border-box;
    border-left: 3px solid #d93a00;
    background: rgba(217, 58, 0, 0.07);
    border-radius: 5px;
    padding: 7px 11px;
    font: 400 14px/1.45 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    color: #1a1a1b;
    overflow-wrap: anywhere;
}
.head { margin: 0 0 4px; font-size: 12px; }
.from { font-weight: 700; }
.from a { color: #d93a00; text-decoration: none; cursor: pointer; }
.from a:hover { text-decoration: underline; }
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
}
.detail, .points, .when { color: #6b6f73; }
.author { margin: 0 0 4px; font-size: 12px; }
.name { font-weight: 600; }
.when { cursor: help; }
.words { white-space: pre-wrap; word-break: break-word; }
/* the site's Dark Mode (page-theme.ts): its own light text */
:host([${DARK_ATTR}]) .copy { color: rgba(255, 255, 255, 0.87); }
:host([${DARK_ATTR}]) .from a { color: #ff7a45; }
:host([${DARK_ATTR}]) .detail,
:host([${DARK_ATTR}]) .points,
:host([${DARK_ATTR}]) .when { color: rgba(255, 255, 255, 0.6); }
`

// The pill by who removed it, as the site's data names it. The tooltip is the site's
// own wording (removal-sources.ts), which the risk filter reads as moderators'.
const PILLS: Record<string, string> = {
    moderator: 'Removed by moderators',
    riskFilter: 'Removed by moderators',
    nuke: 'Removed: author banned',
    contentPolicy: 'Removed by admins',
    admin: 'Removed by admins',
    communityFilter: 'Removed by filter',
    spamFilter: 'Removed by filter',
    politicsFilter: 'Removed by filter',
}
export function pillLabel(source: string): string {
    const pending = source.endsWith('Pending')
    const base = PILLS[pending ? source.slice(0, -'Pending'.length) : source] || 'Removed'
    return pending ? `${base} (pending)` : base
}

// A time ahead of this browser's clock counts as now
const ago = (ms: number) => prettyAgo(Math.min(ms, Date.now()))
export const copyDetail = (readAt: number) => `Your copy, kept in this browser when you opened this thread ${ago(readAt)}.`

const el = (tag: string, cls: string, ...children: Array<Node | string>) => {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    node.append(...children)
    return node
}

// Who wrote it, its score and how long ago, as GhostedWatch shows them elsewhere.
// The time says its date when hovered.
const authorLine = (copy: ShownCopy) => {
    const when = el('span', 'when', ago(copy.created))
    when.title = fullTimestamp(copy.created)
    return el(
        'p',
        'author',
        el('span', 'name', copy.author),
        ' · ',
        el('span', 'points', `${copy.score.toLocaleString('en-US')} ${Math.abs(copy.score) === 1 ? 'point' : 'points'}`),
        ' · ',
        when,
    )
}

// The copy on an element of its own, its contents in a closed shadow root. `deleted`:
// its author deleted the comment after the removal it shows for.
export function copyHost(copy: ShownCopy, source: string, deleted = false): HTMLElement {
    const host = el('div', COPY_CLASS)
    host.setAttribute(COPY_ATTR, String(copy.id))
    host.setAttribute(COPY_BY_ATTR, api.runtime.id)
    const root = host.attachShadow({ mode: 'closed' })
    const style = document.createElement('style')
    style.textContent = STYLES
    const name = el('a', '', APP_NAME) as HTMLAnchorElement
    name.href = '#'
    name.title = `Shown by the ${APP_NAME} extension. Click for options.`
    name.addEventListener('click', event => {
        event.preventDefault()
        api.runtime.sendMessage({ action: 'open-options' }).catch(() => {})
    })
    const pill = el('span', 'pill', pillLabel(source))
    pill.title = removalSourceTooltip(source, 'comment', deleted)
    const head = el('p', 'head', el('span', 'from', name, ' note'), ' ', pill, ' ', el('span', 'detail', copyDetail(copy.readAt)))
    const words = el('div', 'words')
    words.textContent = copy.text
    root.append(style, el('div', 'copy', head, authorLine(copy), words))
    return host
}
