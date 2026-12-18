import { describe, it, expect } from 'vitest'
import { trimOwnItems, MAX_OWN, isFreshOwnReport, OWN_REPORT_WINDOW_MS, isOwnRecord, type OwnItem } from '../storage'
import { permalink } from '../common'

const tracked = (id: number, created: number): OwnItem => ({
    id,
    uuid: `u${id}`,
    type: 'comment',
    title: '',
    post_id: 1,
    post_uuid: 'p',
    community: 'TheDonald',
    created,
    text: '',
    is_removed: false,
    removal_source: '',
    removal_count: 0,
    visible_count: 0,
    recorded: false,
})

describe('isOwnRecord', () => {
    it('takes your own check’s records as yours, and a watch’s find by your account too, case aside', () => {
        expect(isOwnRecord({}, undefined)).toBe(true)
        expect(isOwnRecord({ source: 'own' }, null)).toBe(true)
        expect(isOwnRecord({ source: 'other', author: 'Me_Myself' }, 'me_myself')).toBe(true)
        expect(isOwnRecord({ source: 'other', author: 'me_myself' }, 'Me_Myself')).toBe(true)
    })

    it('keeps a watched one watched: by someone else, by no one known, or while signed out', () => {
        expect(isOwnRecord({ source: 'other', author: 'alice' }, 'me_myself')).toBe(false)
        expect(isOwnRecord({ source: 'other', author: 'me_myself2' }, 'me_myself')).toBe(false)
        expect(isOwnRecord({ source: 'other', author: '' }, 'me_myself')).toBe(false)
        expect(isOwnRecord({ source: 'other' }, 'me_myself')).toBe(false)
        expect(isOwnRecord({ source: 'other', author: 'me_myself' }, undefined)).toBe(false)
        expect(isOwnRecord({ source: 'other', author: 'me_myself' }, null)).toBe(false)
        // neither an account nor an author isn't a match
        expect(isOwnRecord({ source: 'other' }, undefined)).toBe(false)
        expect(isOwnRecord({ source: 'other', author: '' }, '')).toBe(false)
    })
})

describe('trimOwnItems', () => {
    it('keeps everything when under the cap', () => {
        const map = { '1': tracked(1, 10), '2': tracked(2, 20) }
        expect(Object.keys(trimOwnItems(map))).toHaveLength(2)
    })

    it('caps at MAX_OWN, keeping the most recently created', () => {
        const map: Record<string, OwnItem> = {}
        for (let i = 0; i < MAX_OWN + 50; i++) map[String(i)] = tracked(i, i) // created === i
        const out = trimOwnItems(map)
        expect(Object.keys(out)).toHaveLength(MAX_OWN)
        // the oldest (small `created`) are dropped; the newest survive
        expect(out[String(MAX_OWN + 49)]).toBeDefined()
        expect(out['0']).toBeUndefined()
    })
})

describe('permalink', () => {
    it('links a comment within its post (default origin)', () => {
        expect(permalink('examplePost1', 'exampleCmnt1', 'comment')).toBe(
            'https://patriots.win/p/examplePost1/x/c/exampleCmnt1',
        )
    })
    it('links a post to itself (uuid ignored)', () => {
        expect(permalink('examplePost2', 'examplePost2', 'post')).toBe('https://patriots.win/p/examplePost2/')
    })
    it('honors the active origin (e.g. scored.co)', () => {
        expect(permalink('examplePost1', 'exampleCmnt1', 'comment', 'https://scored.co')).toBe(
            'https://scored.co/p/examplePost1/x/c/exampleCmnt1',
        )
        expect(permalink('examplePost2', 'examplePost2', 'post', 'https://scored.co')).toBe(
            'https://scored.co/p/examplePost2/',
        )
    })
})

describe('isFreshOwnReport', () => {
    const now = 1_800_000_000_000
    const report = { id: 501, uuid: 'c501', type: 'comment' as const, created: now - 2000, title: '', text: 'what I typed' }

    it('takes a post or comment reported as it is made', () => {
        expect(isFreshOwnReport(report, now)).toBe(true)
        expect(isFreshOwnReport({ ...report, type: 'post', title: 'A title' }, now)).toBe(true)
    })

    it('drops items dated ahead or long past, which a page script could use to push real ones out', () => {
        expect(isFreshOwnReport({ ...report, created: now + OWN_REPORT_WINDOW_MS + 1 }, now)).toBe(false)
        expect(isFreshOwnReport({ ...report, created: now - OWN_REPORT_WINDOW_MS - 1 }, now)).toBe(false)
        expect(isFreshOwnReport({ ...report, created: 4_000_000_000_000 }, now)).toBe(false)
    })

    it('drops malformed reports', () => {
        const bad: Record<string, unknown>[] = [
            { id: 0 },
            { id: -5 },
            { id: 1.5 },
            { id: '501' },
            { uuid: '' },
            { uuid: 'has space' },
            { uuid: 'x'.repeat(41) },
            { type: 'user' },
            { created: '1800000000000' },
            { title: 7 },
            { text: 'x'.repeat(100_001) },
        ]
        for (const over of bad) expect(isFreshOwnReport({ ...report, ...over } as any, now)).toBe(false)
    })
})
