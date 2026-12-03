// What the archive makes of one comment in the site's thread data (verdictOf):
// shapes measured on scored.co on 2026-12-02, logged out.
import { describe, it, expect } from 'vitest'
import { verdictOf, SHOWN_SOURCES } from '../archive-messages'

const live = { id: 1, is_removed: false, is_deleted: false, removal_source: '', raw_content: 'Words', content: '<p>Words</p>' }
const removed = (removal_source: string) => ({
    id: 1,
    is_removed: true,
    is_deleted: false,
    removal_source,
    raw_content: '',
    content: '',
})

describe('verdictOf', () => {
    it('keeps a live comment with words', () => {
        expect(verdictOf(live)).toBe('keep')
        expect(verdictOf({ ...live, is_removed: undefined })).toBe('keep')
    })

    it('shows a copy for every listed removal and its pending form', () => {
        for (const source of [
            'moderator',
            'nuke',
            'communityFilter',
            'spamFilter',
            'politicsFilter',
            'riskFilter',
            'contentPolicy',
            'admin',
        ]) {
            expect(verdictOf(removed(source))).toBe('show')
            expect(verdictOf(removed(`${source}Pending`))).toBe('show')
        }
        expect(SHOWN_SOURCES).not.toContain('deleted')
    })

    it('holds back a removal by a source not on the list', () => {
        expect(verdictOf(removed('somethingNew'))).toBe('held')
        expect(verdictOf(removed(''))).toBe('held')
        expect(verdictOf({ ...removed('x'), removal_source: undefined })).toBe('held')
        expect(verdictOf(removed('constructor'))).toBe('held')
    })

    it('reads an author’s deletion first, in both shapes the site gives it', () => {
        expect(verdictOf({ ...removed('deleted'), is_removed: false, is_deleted: true })).toBe('deleted')
        // 2 of 35 deletions measured carried is_removed too
        expect(verdictOf({ ...removed('deleted'), is_deleted: true })).toBe('deleted')
        expect(verdictOf({ ...removed('moderator'), is_deleted: true })).toBe('deleted')
        expect(verdictOf({ ...live, removal_source: 'deleted' })).toBe('deleted')
        expect(verdictOf({ ...live, is_deleted: true })).toBe('deleted')
    })

    it('drops a live comment with no words, as an edit that empties it', () => {
        expect(verdictOf({ ...live, raw_content: '' })).toBe('drop')
        expect(verdictOf({ ...live, raw_content: '   ' })).toBe('drop')
        expect(verdictOf({ ...live, raw_content: null })).toBe('drop')
    })

    it('skips a removal whose words are still in the data, and a strange shape', () => {
        expect(verdictOf({ ...removed('moderator'), raw_content: 'Still here' })).toBe('skip')
        expect(verdictOf({ ...removed('moderator'), content: '<p>Still here</p>' })).toBe('skip')
        expect(verdictOf({ ...live, is_removed: 'yes' })).toBe('skip')
        expect(verdictOf({ ...live, is_removed: 1 })).toBe('skip')
    })
})
