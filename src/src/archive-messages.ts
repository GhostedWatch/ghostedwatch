// The personal archive's messages and the rules both sides share. A .win tab's
// content script (archive-page.ts) sends the comments of the threads it shows and
// asks for copies of the ones the site shows removed, or deleted by their authors;
// the extension's own pages change the switch, read the usage line and clear. The
// background (archive-background.ts) answers each only after its guard. Ported from
// Reveddit Real-Time's personal archive and adapted to scored.co, whose thread data
// says for every comment whether moderators removed it or its author deleted it
// (ghostedwatch-archive-plan/ARCHIVE-PLAN.md).
import { isAuthorDeletion } from './removal-sources'

// From a .win tab
export const ARCHIVE_STATE = 'archive-state'
export const ARCHIVE_SAVE = 'archive-save'
export const ARCHIVE_SHOW = 'archive-show'
export const ARCHIVE_DROP = 'archive-drop'
export const ARCHIVE_PAGE_ACTIONS = [ARCHIVE_STATE, ARCHIVE_SAVE, ARCHIVE_SHOW, ARCHIVE_DROP]
// From the extension's own pages
export const ARCHIVE_USAGE = 'archive-usage'
export const ARCHIVE_SET = 'archive-set'
export const ARCHIVE_CLEAR = 'archive-clear'
export const ARCHIVE_EXTENSION_ACTIONS = [ARCHIVE_USAGE, ARCHIVE_SET, ARCHIVE_CLEAR]
export const ARCHIVE_ACTIONS = [...ARCHIVE_PAGE_ACTIONS, ...ARCHIVE_EXTENSION_ACTIONS]
// To .win tabs: when the switch changes or the copies are cleared, and when copies
// are dropped, so no page goes on showing one
export const ARCHIVE_CHANGED = 'archive-changed'
export const ARCHIVE_DROPPED = 'archive-dropped'

export const isArchiveAction = (action: unknown): boolean => ARCHIVE_ACTIONS.includes(action as string)

// What the invites on the popup and the welcome page say
export const ARCHIVE_INVITE_TEXT =
    'When moderators remove a comment on a thread you opened, your copy can show in its place. ' +
    'Copies are kept only in this browser, and you can clear them in options.'

// How long copies are kept after a comment was last seen, in days
export const ARCHIVE_DAYS = [7, 30, 90]
export const ARCHIVE_DEFAULT_DAYS = 7

// Most comments in one save, most ids in one question or drop, and how many ids a tab
// may ask about in a minute (the rest are asked the next minute)
export const MAX_SAVE_BATCH = 100
export const MAX_ASKED = 60
export const ASKED_PER_MINUTE = 60
// The most of one thread page's comments kept, and the biggest thread data read:
// about 3,000 comments at the 1.8 KB each measured
export const MAX_PER_PAGE = 3000
export const MAX_THREAD_BYTES = 5 * 1024 * 1024
// The longest words kept for one comment
export const MAX_KEPT_TEXT = 40000

// A comment as a thread page's data gives it. seen is when the page loaded it.
export interface PageComment {
    id: number
    uuid: string
    post: number
    postUuid: string
    // the comment it answers, 0 at the top
    parent: number
    community: string
    author: string
    created: number
    score: number
    edited: boolean
    text: string
    seen: number
}

// What a tab gets back for a copy it shows
export interface ShownCopy {
    id: number
    author: string
    text: string
    // when the copy was last read live: the time its note says
    readAt: number
    created: number
    score: number
    edited: boolean
    // the removal it showed for, once: the pill of a copy whose comment its author
    // deleted afterwards
    removedBy?: string
}

// The removals a copy may show for: moderators', admins', a ban's, and the site's
// filters', and their pending forms. Never "deleted", and nothing the site adds
// later until it's put here: one might be one an author starts.
export const SHOWN_SOURCES: readonly string[] = [
    'moderator',
    'nuke',
    'communityFilter',
    'spamFilter',
    'politicsFilter',
    'riskFilter',
    'contentPolicy',
    'admin',
].flatMap(source => [source, `${source}Pending`])

// What a page asks about a comment its author deleted. A copy that showed for a
// removal first stays that removal's, as the user counts it (12-02: "i would describe
// it as mod removed"), and shows on; any other copy goes.
export const DELETED_SOURCE = 'deleted'

// A comment's fields as the site's thread data has them
export interface ThreadComment {
    id?: unknown
    uuid?: unknown
    parent_id?: unknown
    parent_uuid?: unknown
    comment_parent_id?: unknown
    community?: unknown
    author?: unknown
    created?: unknown
    score?: unknown
    is_edited?: unknown
    is_removed?: unknown
    is_deleted?: unknown
    removal_source?: unknown
    raw_content?: unknown
    content?: unknown
}

const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '')

// What the data says of one comment, for the archive:
// - 'keep': live with words, so a copy may be kept;
// - 'show': removed by a source on the list, its words blank: a copy may show;
// - 'held': removed by a source not on the list: nothing shows, and it's counted;
// - 'deleted': its author deleted it: its copy goes, unless it showed as removed first;
// - 'drop': live with no words, as an edit that empties it leaves it: its copy goes;
// - 'skip': anything else (removed with words still in the data, a strange shape).
export type Verdict = 'keep' | 'show' | 'held' | 'deleted' | 'drop' | 'skip'
export function verdictOf(c: ThreadComment): Verdict {
    if (isAuthorDeletion(c)) return 'deleted'
    if (c.is_removed === true) {
        if (!blank(c.content) || !blank(c.raw_content)) return 'skip'
        return SHOWN_SOURCES.includes(String(c.removal_source)) ? 'show' : 'held'
    }
    if (c.is_removed !== false && c.is_removed !== undefined) return 'skip'
    return blank(c.raw_content) ? 'drop' : 'keep'
}
