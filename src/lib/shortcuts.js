// Enter-key shortcuts from Superscript, on a line of its own:
//   P   → new page    (also "page", "2 pages", …)
//   p   → new panel   (also "panel", "3 panels", …)
//   :   → most recent character name, "::" → the one before, …
// After a page/panel shortcut all headings are renumbered.
import { parse, RE } from './syntax.js'
import { renumber } from './pages.js'

// Character names in order of last use, before line `upto`.
function recentCharacters (src, lines, upto) {
  const names = []
  for (let i = 0; i < upto; i++) {
    if (lines[i].type !== 'character') continue
    const name = src[i].replace(/:+.*$/, '').trim()
    if (!name) continue
    const k = names.findIndex(n => n.toLowerCase() === name.toLowerCase())
    if (k !== -1) names.splice(k, 1)
    names.push(name)
  }
  return names
}

/**
 * Apply a shortcut for Enter pressed at the end of line `i` (0-based).
 * Returns the new text (with the line break already inserted) or null if no shortcut applies.
 */
export function enterShortcut (text, i) {
  const src = text.split('\n')
  const line = src[i]
  const { lines, contentStart } = parse(text)
  const inFront = i < contentStart && line !== 'P'

  let heading = null
  if (line === 'P') heading = 'PAGE'
  else if (line === 'p' && !inFront) heading = 'Panel'
  else if (!inFront && (RE.page.test(line) || RE.panel.test(line))) heading = line

  if (heading !== null) {
    src[i] = heading
    src.splice(i + 1, 0, '')
    return renumber(src.join('\n'))
  }

  const colons = line.match(/^(:+)\s*(\(.*\)|\[.*\])?\s*$/)
  if (colons && !inFront) {
    const names = recentCharacters(src, lines, i)
    const name = names[names.length - colons[1].length]
    if (!name) return null
    src[i] = `${name}:${colons[2] ? ' ' + colons[2] : ''}`
    src.splice(i + 1, 0, '')
    return src.join('\n')
  }

  return null
}
