import { describe, expect, it } from 'vitest'
import { isLightText, luminance } from '../page-theme'

describe('the site’s Dark Mode, from the text color where a box sits', () => {
    it('reads light text as a dark page, and the light theme’s text as not', () => {
        // the site's Dark Mode text (12-17), and plain white
        expect(isLightText('rgba(255, 255, 255, 0.87)')).toBe(true)
        expect(isLightText('rgb(255, 255, 255)')).toBe(true)
        // its light theme's text, and GhostedWatch's own
        expect(isLightText('rgb(42, 47, 54)')).toBe(false)
        expect(isLightText('rgb(26, 26, 27)')).toBe(false)
        // a mid grey is still dark enough to be read on a light page
        expect(isLightText('rgb(128, 128, 128)')).toBe(false)
    })

    it('leaves a color it can’t read as a light page, as before', () => {
        expect(luminance('oklch(0.9 0.01 250)')).toBeNull()
        expect(luminance('')).toBeNull()
        expect(isLightText('color(srgb 1 1 1)')).toBe(false)
    })
})
