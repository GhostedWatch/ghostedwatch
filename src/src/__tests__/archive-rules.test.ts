// Rules the personal archive keeps, checked in the source: what may write its
// settings, what may answer its messages, what may render its copies, and what the
// page script may know of it.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SRC = path.resolve(__dirname, '..', '..')
const read = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8')
// The code alone, without its comments
const code = (file: string) =>
    read(file)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
const sources = (dir: string): string[] =>
    fs
        .readdirSync(path.join(SRC, dir), { withFileTypes: true })
        .flatMap(entry =>
            entry.isDirectory()
                ? entry.name === '__tests__'
                    ? []
                    : sources(path.join(dir, entry.name))
                : /\.tsx?$/.test(entry.name)
                  ? [path.join(dir, entry.name)]
                  : [],
        )

describe('the personal archive’s rules', () => {
    it('has its settings written by the background alone, through storage.ts', () => {
        const writers = sources('.').filter(file => /setArchiveSettings\(|personal_archive['"]?\s*[:\]]/.test(read(file)))
        expect(writers.sort()).toEqual(['src/archive-background.ts', 'src/storage.ts'].map(f => path.join(f)).sort())
        // The pages ask by message
        for (const page of ['src/options.tsx', 'src/popup.tsx', 'src/welcome.tsx']) {
            if (!fs.existsSync(path.join(SRC, page))) continue
            expect(read(page)).not.toMatch(/storage\.local\.set\([^)]*personal_archive/)
        }
    })

    it('answers its messages only through the guard, never from the background’s switch', () => {
        const background = code('background.ts')
        const routed = background.indexOf('handleArchiveMessage(message, sender)')
        expect(background.indexOf('if (isArchiveAction(')).toBeGreaterThan(-1)
        expect(background.indexOf('if (isArchiveAction(')).toBeLessThan(routed)
        expect(routed).toBeLessThan(background.indexOf('switch (message.action)'))
        expect(background).not.toMatch(/case\s+['"]archive-/)
        // The guard runs before any action is looked at
        const handler = read('src/archive-background.ts')
        const start = handler.indexOf('export const handleArchiveMessage')
        const body = handler.slice(start, handler.indexOf('\n}\n', start))
        expect(body.indexOf('senderOf(rawSender)')).toBeGreaterThan(-1)
        expect(body.indexOf('senderOf(rawSender)')).toBeLessThan(body.indexOf('action ==='))
    })

    it('can’t be asked for from outside, where only the report form’s page can ask at all, and only for the report', () => {
        // Not an extension either: with matches and no ids, none can connect
        expect(JSON.parse(read('manifest.json')).externally_connectable).toEqual({
            matches: ['https://ghostedwatch.com/feedback'],
        })
        const listeners = sources('.').flatMap(file => code(file).split(/on(?:Message|Connect)External\b/).slice(1))
        expect(listeners).toHaveLength(1)
        const [listener] = listeners[0].split('\n    })\n')
        expect(listener).toMatch(/^\.addListener\(\(message, _sender, sendResponse\) => \{\s+if \(message\?\.action !== 'report-details'\) return false\s/)
        expect(listener).toContain('takeReport()')
        expect(listener).not.toMatch(/archive|switch|case/i)
    })

    it('renders copies as text, never as HTML', () => {
        for (const file of ['src/archive-copy.ts', 'src/archive-page.ts']) {
            const code = read(file)
            expect(code).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|DOMParser|document\.write/)
        }
        expect(read('src/archive-copy.ts')).toMatch(/attachShadow\(\{ mode: 'closed' \}\)/)
    })

    it('keeps the page script ignorant of the archive', () => {
        const inject = code('src/inject.ts')
        expect(inject).not.toMatch(/archive|chrome\.|browser\.|storage/)
    })

    it('never names an id, a name, a community, a thread or a count of what was kept in its log lines', () => {
        const code = read('src/archive-background.ts')
        const lines = [...code.matchAll(/logEvent\(([\s\S]*?)\)\.catch/g)].map(m => m[1])
        expect(lines.length).toBeGreaterThan(0)
        for (const line of lines) {
            expect(line).not.toMatch(/\.(id|author|community|post|text|comments|bytes)\b|usage|kept|ids/)
        }
    })
})
