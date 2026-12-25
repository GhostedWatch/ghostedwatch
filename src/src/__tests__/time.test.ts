import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
    agoInWords,
    clockTime,
    fullTimestamp,
    getPrettyTimeLength,
    postedOn,
    prettyAgo,
    prettyDuration,
    shortAgo,
} from '../time'

const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
const DAY = 24 * HOUR

describe('getPrettyTimeLength (seconds → compact two-unit, abbreviated)', () => {
    it('shows seconds under a minute', () => {
        expect(getPrettyTimeLength(5)).toBe('5s')
    })
    it('shows a single whole unit with no remainder', () => {
        expect(getPrettyTimeLength(3600)).toBe('1h')
    })
    it('shows the two most-significant units when there is a remainder', () => {
        expect(getPrettyTimeLength(2 * 3600 + 30 * 60)).toBe('2h 30m') // 2h30m
        expect(getPrettyTimeLength(6 * 3600 + 4 * 60)).toBe('6h 4m')
    })
    it('does not append sub-units below the hour (minutes show alone)', () => {
        expect(getPrettyTimeLength(45 * 60 + 30)).toBe('45m')
    })
    it('carries a rounded-up remainder instead of "1h 60m"', () => {
        expect(getPrettyTimeLength(3600 + 3599)).toBe('2h')
    })
    it('handles days', () => {
        expect(getPrettyTimeLength(2 * 86400)).toBe('2d')
    })
})

describe('prettyDuration (ms → length)', () => {
    it('converts a millisecond duration', () => {
        expect(prettyDuration(3 * HOUR)).toBe('3h')
        expect(prettyDuration(DAY + 6 * HOUR)).toBe('1d 6h')
    })
    it('never goes negative', () => {
        expect(prettyDuration(-5000)).toBe('0s')
    })
})

describe('prettyAgo (ms timestamp → "… ago")', () => {
    it('appends " ago" to a past timestamp', () => {
        expect(prettyAgo(Date.now() - 2 * HOUR)).toBe('2h ago')
    })
})

describe('fullTimestamp', () => {
    it('renders an absolute local string for the tooltip', () => {
        const s = fullTimestamp(Date.UTC(2026, 5, 14, 12, 0, 0))
        expect(typeof s).toBe('string')
        expect(s.length).toBeGreaterThan(0)
    })
})

describe('times in the popup’s status and rows', () => {
    const NOW = new Date(2026, 11, 22, 14, 30).getTime()
    // As an American reader sees them, whatever language this computer is in
    beforeEach(() => {
        for (const name of ['toLocaleTimeString', 'toLocaleDateString'] as const) {
            const real = Date.prototype[name]
            vi.spyOn(Date.prototype, name).mockImplementation(function (this: Date, _: any, o?: any) {
                return real.call(this, 'en-US', o)
            })
        }
    })
    afterEach(() => vi.restoreAllMocks())

    it('a row: the largest unit alone', () => {
        expect(shortAgo(NOW - 6 * HOUR - 50 * MIN, NOW)).toBe('6h ago')
        expect(shortAgo(NOW - 3 * DAY - 5 * HOUR, NOW)).toBe('3d ago')
        expect(shortAgo(NOW - 40 * SEC, NOW)).toBe('40s ago')
    })
    it('a sentence: in words, never ahead of now', () => {
        expect(agoInWords(NOW - 59 * SEC, NOW)).toBe('just now')
        expect(agoInWords(NOW + HOUR, NOW)).toBe('just now')
        expect(agoInWords(NOW - 2 * MIN, NOW)).toBe('2 min ago')
        expect(agoInWords(NOW - 90 * MIN, NOW)).toBe('1 hour ago')
        expect(agoInWords(NOW - 23 * HOUR, NOW)).toBe('23 hours ago')
        expect(agoInWords(NOW - 47 * HOUR, NOW)).toBe('1 day ago')
        expect(agoInWords(NOW - 9 * DAY, NOW)).toBe('9 days ago')
    })
    it('a time of day, with its date when that isn’t today', () => {
        expect(clockTime(NOW - 16 * MIN, NOW)).toBe('2:14 PM')
        expect(clockTime(NOW - DAY, NOW)).toBe('Dec 21, 2:30 PM')
    })
    it('the day it was posted, with the year when that isn’t this one', () => {
        expect(postedOn(new Date(2026, 2, 26).getTime(), NOW)).toBe('Mar 26')
        expect(postedOn(new Date(2025, 2, 26).getTime(), NOW)).toBe('Mar 26, 2025')
        expect(postedOn(new Date(2025, 2, 26).getTime(), NOW, true)).toBe('Mar 2025')
    })
})
