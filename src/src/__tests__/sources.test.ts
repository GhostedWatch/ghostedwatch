import { describe, it, expect } from 'vitest'

const local: Record<string, unknown> = {}
;(globalThis as any).chrome = {
    storage: {
        local: {
            get: (keys: string[]) => Promise.resolve(Object.fromEntries(keys.filter(k => k in local).map(k => [k, structuredClone(local[k])]))),
            set: (obj: Record<string, unknown>) => (Object.assign(local, structuredClone(obj)), Promise.resolve()),
        },
        sync: { get: () => Promise.resolve({}), set: () => Promise.resolve() },
    },
}
import { fillRemoved, getRemoved } from '../storage'

describe('fillRemoved', () => {
    it('fills a missing source and follows a pending one once it is settled', async () => {
        local.removed = {
            1: { id: 1, removal_source: '' },
            2: { id: 2, removal_source: 'communityFilterPending' },
            3: { id: 3, removal_source: 'moderator' },
        }
        const item = (id: number, removal_source: string, is_removed = true) => ({ id, is_removed, removal_source })
        await fillRemoved([item(1, 'spamFilter'), item(2, 'communityFilter'), item(3, 'moderator'), item(4, 'nuke')])
        const r = (await getRemoved()) as Record<string, { removal_source: string }>
        expect(r[1].removal_source).toBe('spamFilter')
        expect(r[2].removal_source).toBe('communityFilter')
        expect(r[3].removal_source).toBe('moderator')
        expect(r[4]).toBeUndefined() // no record is made up for an id it doesn't have
        // back on the page: whatever source it still names isn't of a removal
        await fillRemoved([item(3, 'nuke', false)])
        expect(((await getRemoved()) as Record<string, { removal_source: string }>)[3].removal_source).toBe('moderator')
    })
    it('notes whose removal it is, and leaves a watched one to its author’s name', async () => {
        local.removed = {
            1: { id: 1, removal_source: 'moderator', account: 'second' }, // a wrong guess (setAuth)
            2: { id: 2, removal_source: 'moderator', source: 'other', author: 'me' },
        }
        await fillRemoved([1, 2].map(id => ({ id, is_removed: true, removal_source: 'moderator', account: 'me' })))
        const r = (await getRemoved()) as Record<string, { account?: string }>
        expect([r[1].account, r[2].account]).toEqual(['me', undefined])
    })
})
