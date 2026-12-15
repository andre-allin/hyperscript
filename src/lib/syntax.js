// Line classification for the comic script syntax.
// Rules (and regexes) come from Superscript: https://github.com/machindo/superscript

export const RE = {
  page: /^PAGES?\s*$|^PAGES?\s*\d+\s*(?:-\s*\d+)?\s*\.?\s*$|^\d+\s*PAGES?\s*$/i,
  panel: /^Panels?\s*$|^Panels?\s*\d+\s*(?:-\s*\d+)?\s*\.?\s*$|^\d+\s*Panels?\s*$/i,
  // The note after the colon may still be open ("HERO: (whis"), so the heading holds while typing.
  character: /^(?:[^\s:][^\n:]*)?:+\s*(?:\(.*\)|\[.*\]|\([^)]*|\[[^\]]*)?\s*$/,
  dialog: /^(?: {2}|\t)\s*\S/,
  special: /^(?:Characters|Notes|Outline|Summary)\s*$/i,
  heading: /^(#{1,6})\s+\S/,
  hr: /^(?:-{3,}|\*{3,}|_{3,})\s*$/
}

// Lines that end the frontmatter (same as Superscript's firstHeadingRegex).
const isContentStart = (l) => RE.page.test(l) || RE.special.test(l) || /^#\s+\S/.test(l) || RE.hr.test(l)

// Character heading → { name, colons, extra }: "HERO: (OS)" → "HERO", ":", " (OS)".
export function splitSpeaker (line) {
  const [, name, colons, extra] = line.match(/^([^:]*)(:*)(.*)$/)
  return { name, colons, extra }
}

// How many pages/panels a heading covers: "PAGES 3-4" → 2, "4 panels" → 4, "PAGE" → 1.
export function headingWidth (line) {
  let m = line.match(/(\d+)\s*-\s*(\d+)/)
  if (m) return Math.max(1, +m[2] - +m[1] + 1)
  m = line.match(/^\s*(\d+)\s*\D/)
  if (m) return Math.max(1, +m[1])
  return 1
}

// Number written in the heading itself ("PAGE 3" → 3), or null for bare / "N pages" forms.
export function writtenNumber (line) {
  const m = line.match(/^\s*[a-z]+\s*(\d+)/i)
  return m ? +m[1] : null
}

// Frontmatter line "Key: value" → [key, value], or null.
export function frontEntry (line) {
  const m = line.match(/^\s*([^:\s][^:]*?)\s*:\s*(.*)$/)
  return m ? [m[1], m[2].trim()] : null
}

export const isCharactersKey = (k) => /^(?:characters|postavy)$/i.test(k)

// Names listed in the frontmatter ("Characters: John, Carl"), then names used in
// character headings — for autocomplete. Case-insensitive dedupe, first spelling wins.
export function characterNames (text) {
  const src = text.split('\n')
  const { lines, contentStart } = parse(text)
  const names = []
  const add = (n) => {
    n = n.trim()
    if (n && !names.some(x => x.toLowerCase() === n.toLowerCase())) names.push(n)
  }
  for (let i = 1; i < contentStart; i++) {
    const e = frontEntry(src[i])
    if (e && isCharactersKey(e[0])) e[1].split(',').forEach(add)
  }
  for (let i = contentStart; i < src.length; i++) {
    if (lines[i].type === 'character') add(src[i].replace(/:+.*$/, '').replace(/^\[.*\]$/, ''))
  }
  return names
}

// Words for autocomplete in running text: every comma-separated value from any
// frontmatter line ("Places: Misto, Centrala", "Characters: …") plus used character
// names. Values must start with a letter (skips "Issue: 1", dates, …).
export function vocabulary (text) {
  const src = text.split('\n')
  const { contentStart } = parse(text)
  const words = characterNames(text)
  for (let i = 1; i < contentStart; i++) {
    const e = frontEntry(src[i])
    if (!e) continue
    for (let v of e[1].split(',')) {
      v = v.trim()
      if (/^\p{L}/u.test(v) && !words.some(x => x.toLowerCase() === v.toLowerCase())) words.push(v)
    }
  }
  return words
}

// Rename a character in the speaker headings only ("HARRY: (OS)" → "SALLY: (OS)"),
// never in descriptions or dialog. Keeps the style of each heading (HARRY → SALLY,
// Harry → Sally, harry → sally). Returns { text, count }.
export function renameSpeaker (text, from, to) {
  const src = text.split('\n')
  const { lines } = parse(text)
  const want = from.trim().toLowerCase()
  let count = 0
  for (let i = 0; i < src.length; i++) {
    if (lines[i].type !== 'character') continue
    const m = src[i].match(/^(\s*)([^:]*?)(\s*:.*)$/)
    if (!m || m[2].toLowerCase() !== want) continue
    const n = m[2]
    const styled = n === n.toUpperCase() && n !== n.toLowerCase() ? to.toUpperCase()
      : n === n.toLowerCase() ? to.toLowerCase()
        : n[0] !== n[0].toLowerCase() ? to[0].toUpperCase() + to.slice(1) : to
    src[i] = m[1] + styled + m[3]
    count++
  }
  return { text: count ? src.join('\n') : text, count }
}

const fmtRange = (start, end) => (end > start ? `${start}-${end}` : `${start}`)

/**
 * Parse the whole script.
 * Returns:
 *   lines: [{ type, start?, end? }] one per text line (0-based),
 *          type ∈ title | front | page | panel | character | dialog | special | heading | hr | text | empty
 *          (text lines of the scene description right under a page/panel have desc: true)
 *   pages: [{ line, start, end, label, desc, panels: [{ line, start, end, label, desc }] }]
 *   contentStart: index of the first content line (end of frontmatter)
 *   title: first line of the script
 */
export function parse (text) {
  const src = text.split('\n')
  const lines = new Array(src.length)
  const pages = []

  let contentStart = src.findIndex(isContentStart)
  if (contentStart === -1) contentStart = src.length

  let pageNo = 0
  let panelNo = 0
  let page = null
  let panel = null
  let inDialog = false
  let descState = 'done' // 'wait' (after a heading) → 'in' (inside the description) → 'done'

  for (let i = 0; i < src.length; i++) {
    const l = src[i]
    let info

    if (i === 0 && l.trim()) info = { type: 'title' }
    else if (!l.trim()) info = { type: 'empty' }
    else if (i < contentStart) info = { type: 'front' }
    else if (RE.page.test(l)) {
      const start = pageNo + 1
      pageNo += headingWidth(l)
      panelNo = 0
      info = { type: 'page', start, end: pageNo }
      page = { line: i, start, end: pageNo, label: `PAGE${pageNo > start ? 'S' : ''} ${fmtRange(start, pageNo)}`, desc: '', panels: [] }
      panel = null
      pages.push(page)
    } else if (RE.panel.test(l)) {
      const start = panelNo + 1
      panelNo += headingWidth(l)
      info = { type: 'panel', start, end: panelNo }
      panel = { line: i, start, end: panelNo, label: `Panel${panelNo > start ? 's' : ''} ${fmtRange(start, panelNo)}`, desc: '' }
      if (page) page.panels.push(panel)
    } else if (RE.special.test(l)) info = { type: 'special' }
    else if (RE.heading.test(l)) info = { type: 'heading', level: l.match(RE.heading)[1].length }
    else if (RE.hr.test(l)) info = { type: 'hr' }
    else if (RE.character.test(l)) info = { type: 'character' }
    // Indented lines are dialog; so is any text right below a character heading
    // (typing two spaces / tab on iPhone is a pain).
    else if (RE.dialog.test(l) || inDialog) info = { type: 'dialog' }
    else info = { type: 'text' }

    if (info.type === 'text') {
      if (panel && !panel.desc) panel.desc = l.trim()
      else if (page && !panel && !page.desc) page.desc = l.trim()
    }

    // Scene description: the first paragraph of text right under a page / panel heading
    // (blank lines before it are fine; it ends at a blank line or anything that isn't text).
    if (info.type === 'page' || info.type === 'panel') descState = 'wait'
    else if (info.type === 'text' && descState !== 'done') { info.desc = true; descState = 'in' }
    else if (info.type !== 'empty' || descState === 'in') descState = 'done'

    inDialog = info.type === 'character' || info.type === 'dialog'
    lines[i] = info
  }

  return { lines, pages, contentStart, title: src[0].trim() }
}
