// Page blocks: splitting, reordering, renumbering. Pure functions over the script text.
import { parse } from './syntax.js'

const NUMBERED = /^(\s*)(pages?)(\s*)(\d+)(?:\s*-\s*\d+)?(\s*\.?\s*)$/i

// Rewrite numbered page headings ("PAGE 7", "PAGES 3-4") so they run 1..n in order.
// Bare "PAGE" and "3 pages" forms are left alone (they are numbered on display).
export function renumberPages (text) {
  const src = text.split('\n')
  const { lines } = parse(text)
  let changed = false

  lines.forEach((info, i) => {
    if (info.type !== 'page') return
    const m = src[i].match(NUMBERED)
    if (!m) return
    const [, lead, word, gap, , tail] = m
    const plural = info.end > info.start
    const upper = word[1] === word[1].toUpperCase()
    const w = word.slice(0, 4) + (plural ? (upper ? 'S' : 's') : '')
    const num = plural ? `${info.start}-${info.end}` : `${info.start}`
    const next = `${lead}${w}${gap || ' '}${num}${tail}`
    if (next !== src[i]) { src[i] = next; changed = true }
  })

  return changed ? src.join('\n') : text
}

// Split into [preamble, page1, page2, …] where each item is an array of lines.
export function splitPages (text) {
  const src = text.split('\n')
  const { pages } = parse(text)
  const cuts = pages.map(p => p.line)
  const blocks = [src.slice(0, cuts[0] ?? src.length)]
  cuts.forEach((c, i) => blocks.push(src.slice(c, cuts[i + 1] ?? src.length)))
  return blocks
}

const trailingEmpty = (block) => {
  let n = 0
  for (let i = block.length - 1; i >= 0 && !block[i].trim(); i--) n++
  return n
}

// Move page at index `from` to index `to` (0-based page indexes) and renumber.
export function movePage (text, from, to) {
  const [pre, ...pages] = splitPages(text)
  if (from === to || from < 0 || to < 0 || from >= pages.length || to >= pages.length) return text

  // Keep the author's spacing between pages (blank lines after the first page), at least one.
  const gap = Math.max(1, pages.length > 1 ? trailingEmpty(pages[0]) : 1)
  const endGap = trailingEmpty(pages[pages.length - 1])
  const trimmed = pages.map(b => b.slice(0, b.length - trailingEmpty(b)))

  const [moved] = trimmed.splice(from, 1)
  trimmed.splice(to, 0, moved)

  const out = [...pre]
  trimmed.forEach((b, i) => {
    out.push(...b)
    const blanks = i === trimmed.length - 1 ? endGap : gap
    for (let k = 0; k < blanks; k++) out.push('')
  })

  return renumberPages(out.join('\n'))
}
