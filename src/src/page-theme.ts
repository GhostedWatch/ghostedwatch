// The site's Dark Mode, which GhostedWatch's boxes on a page follow (the thread note,
// kept copies, restored text). The site keeps that setting itself, so a box takes it
// from the text color the page gives where the box sits: light text, a dark page.
// Checked on every page pass, which the site's own switch sets off as its menu closes.
import { NS } from './constants'

// On a box drawn on a dark page
export const DARK_ATTR = `data-${NS}-dark`

// Relative luminance (WCAG) of a computed rgb() or rgba() color, its alpha left out.
// Null for any other form.
export function luminance(color: string): number | null {
    if (!color.startsWith('rgb')) return null
    const v = (color.match(/[\d.]+/g) || []).map(Number)
    if (v.length < 3) return null
    const lin = (c: number) => {
        const s = c / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * lin(v[0]) + 0.7152 * lin(v[1]) + 0.0722 * lin(v[2])
}

export const isLightText = (color: string) => (luminance(color) ?? 0) > 0.4

// Marks `box`, already on the page, for a dark page, or unmarks it, when that changed
export function followTheme(box: Element): void {
    const at = box.parentElement
    const dark = !!at && isLightText(getComputedStyle(at).color)
    if (box.hasAttribute(DARK_ATTR) !== dark) box.toggleAttribute(DARK_ATTR, dark)
}
