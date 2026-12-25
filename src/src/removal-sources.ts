// Every removal_source the .win sites report, in one place: the short label the
// extension shows for it (in-page pill, History, Insights, CSV export, share card),
// and the placeholder the site itself shows others in the item's place. The site's
// wording is ported from its main JS bundle (patriots.win, 2026-09-24): the page
// renders "Comment " / "Post " followed by it.
import type { ItemType } from './win-api'

interface SourceEntry {
    label: string
    // the site's text after "Comment "/"Post ", minus the final period. Absent for
    // keys the site doesn't know, which it shows as plain "removed".
    site?: string
    // leads the tooltip when the site's wording hides the real source
    note?: string
}

// A site source and its `<key>Pending` variant, which the site shows as the same
// text + ", pending further review."
function withPending(key: string, e: SourceEntry & { site: string }): Array<[string, SourceEntry]> {
    return [
        [key, e],
        [`${key}Pending`, { ...e, label: `${e.label} (pending)`, site: `${e.site}, pending further review` }],
    ]
}

// A Map rather than an object literal, so a removal_source such as "constructor"
// can't resolve to an Object.prototype member.
const SOURCES = new Map<string, SourceEntry>([
    ['deleted', { label: 'deleted', site: 'deleted by the user' }],
    ...withPending('politicsFilter', {
        label: 'politics filter',
        site: 'removed by politics filter in non-political community',
    }),
    ...withPending('spamFilter', { label: 'spam filter', site: 'removed by spam filter' }),
    ...withPending('communityFilter', { label: 'community filter', site: 'removed by community filter' }),
    ...withPending('contentPolicy', { label: 'content policy', site: 'removed for violating our Content Policy' }),
    // in the words of the thread note and kept copies ("Removed: author banned"), not
    // the key the site's data uses (the user, 12-18)
    ...withPending('nuke', { label: 'author banned', site: 'removed upon the user being banned' }),
    ...withPending('moderator', { label: 'moderator', site: 'removed by community moderators' }),
    // the site shows its automatic risk filter to others as a moderator removal
    ...withPending('riskFilter', {
        label: 'risk filter',
        site: 'removed by community moderators',
        note: "Removed by the site's automatic risk filter.",
    }),
    // kept from the extension's earlier label map; the site's own mapping doesn't
    // include them, so it shows them as plain "removed"
    ['admin', { label: 'admin' }],
    ['legacy', { label: 'legacy' }],
])

export const REMOVAL_SOURCES: readonly string[] = [...SOURCES.keys()]

const lookup = (source: string | undefined) => SOURCES.get(source || '')

export function isKnownRemovalSource(source: string | undefined): boolean {
    return lookup(source) !== undefined
}

// Did the item's author delete it? The site says so in two ways, and a deletion can
// carry is_removed too (2 of 35 measured on 2026-12-02), so this is asked first,
// before any "removed". What an author deleted is never shown, and isn't a removal.
export function isAuthorDeletion(item: { is_deleted?: unknown; removal_source?: unknown } | null | undefined): boolean {
    return item?.is_deleted === true || item?.removal_source === 'deleted'
}

// Short label for a removal source. An unrecognized source keeps its raw key, so one
// the site adds later still shows up on its own (Insights, CSV) instead of being
// lumped in with "unknown".
export function removalSourceLabel(source: string | undefined): string {
    return lookup(source)?.label || source || 'unknown'
}

// Who removed it, in a few words: the pill of a kept copy and of the note on a thread, and
// the popup's rows. The risk filter reads as moderators', as on the site.
const PILLS = new Map<string, string>([
    ['moderator', 'Removed by moderators'],
    ['riskFilter', 'Removed by moderators'],
    ['nuke', 'Removed: author banned'],
    ['contentPolicy', 'Removed by admins'],
    ['admin', 'Removed by admins'],
    ['communityFilter', 'Removed by filter'],
    ['spamFilter', 'Removed by filter'],
    ['politicsFilter', 'Removed by filter'],
])
export function pillLabel(source: string): string {
    const pending = source.endsWith('Pending')
    const base = PILLS.get(pending ? source.slice(0, -'Pending'.length) : source) || 'Removed'
    return pending ? `${base} (pending)` : base
}

// The placeholder the site shows others in the item's place, worded exactly as the
// site's own mapping renders it; a missing or unrecognized source is plain "removed".
export function siteRemovalText(source: string | undefined, type: ItemType): string {
    return `${type === 'post' ? 'Post' : 'Comment'} ${lookup(source)?.site || 'removed'}.`
}

// Tooltip for a source label: what others see, after a note when that wording hides
// the real source (riskFilter reads as a moderator removal). Of an item its author
// deleted after the removal: what others saw, until then.
export function removalSourceTooltip(source: string | undefined, type: ItemType, deletedAfter = false): string {
    const note = lookup(source)?.note
    const shown = `“${siteRemovalText(source, type)}”`
    const seen = deletedAfter ? `The site showed it to others as ${shown} until its author deleted it` : `The site shows it to others as ${shown}`
    return `${note ? `${note} ` : ''}${seen}`
}

// Is this the site's placeholder for a removed item? The element carries no class or
// attribute to key off, and the wording varies (siteRemovalText above), but it always
// starts with "Comment removed" / "Post removed", so match that stable prefix. A
// user's own deletion ("… deleted by the user.") isn't a removal.
const PLACEHOLDER_RE = /^\s*(comment|post) removed\b/i
export function isRemovalPlaceholder(text: string): boolean {
    return PLACEHOLDER_RE.test(text)
}
