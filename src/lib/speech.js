// Enter / Backspace / Delete around speeches ("HERO:" + dialog), so the hidden line break
// and the colon can't be broken by accident. Pure: (text, pos) → { text, pos } or null
// when the editor's default behaviour is fine.
import { parse, characterNames, splitSpeaker } from './syntax.js'

function locate (text, pos) {
  const src = text.split('\n')
  let i = 0
  let from = 0
  while (from + src[i].length < pos) from += src[i++].length + 1
  return { src, i, col: pos - from, ...parse(text) }
}

// Result with the cursor on line `i`, column `col`.
const at = (src, i, col) => ({ text: src.join('\n'), pos: src.slice(0, i).reduce((n, l) => n + l.length + 1, 0) + col })

const indent = (l) => l.match(/^[ \t]*/)[0].length
// Cursor goes to the dialog of the heading on line `i`: the existing one or a new line.
// (Never an empty line already there: it's shown next to the name, so the text below would jump up.)
function toDialog (src, i) {
  const next = src[i + 1]
  const hasDialog = next?.trim() && parse(src.join('\n')).lines[i + 1].type === 'dialog'
  if (hasDialog) return at(src, i + 1, indent(next))
  src.splice(i + 1, 0, '')
  return at(src, i + 1, 0)
}

// Cursor goes below the speech ending on line `i`, with one empty line between
// and one left before whatever follows; empty lines already there are used first.
function toNextSpeech (src, i) {
  let empty = 0
  while (i + 1 + empty < src.length && !src[i + 1 + empty].trim()) empty++
  const atEnd = i + 1 + empty === src.length
  const need = atEnd || !empty ? 2 : 3
  for (let k = empty; k < need; k++) src.splice(i + 1, 0, '')
  return at(src, i + 2, src[i + 2].length)
}

function isKnown (name, text, src, lines) {
  const same = (n) => n.trim().toLowerCase() === name.toLowerCase()
  return characterNames(text).some(same) || src.some((l, k) => lines[k].type === 'character' && same(splitSpeaker(l).name))
}

/** Turn line `i` into the heading "name:" and go to its dialog (accepted autocomplete). */
export function speakerAt (text, i, name) {
  const src = text.split('\n')
  src[i] = name + ':'
  return toDialog(src, i)
}

export function speechEnter (text, pos) {
  const { src, i, col, lines } = locate(text, pos)
  const line = src[i]
  const type = lines[i].type

  // In or after the name → to the dialog (never splits the name); closes "(OS".
  if (type === 'character') {
    if (col === 0) return null
    const extra = splitSpeaker(line).extra.trim()
    if (/^\([^)]*$/.test(extra)) src[i] = line.trimEnd() + ')'
    else if (/^\[[^\]]*$/.test(extra)) src[i] = line.trimEnd() + ']'
    return toDialog(src, i)
  }
  // Still empty dialog: stay, another break would leave the speech.
  if (type === 'empty' && lines[i - 1]?.type === 'character') return { text, pos }
  if (type !== 'text' && type !== 'dialog') return null

  // Right after the name, before the first dialog line: a break here would cut the dialog off.
  if (type === 'dialog' && lines[i - 1].type === 'character' && col <= indent(line)) return { text, pos }
  if (col !== line.length) return null

  // "HERO: Hello" on one line → heading + dialog.
  const inline = line.match(/^([^\s:][^:]*?)\s*:\s*(\([^)]*\)|\[[^\]]*\])?\s*(\S.*)$/)
  if (inline && (/^\[.+\]$/.test(inline[1]) || isKnown(inline[1], text, src, lines))) {
    src.splice(i, 1, `${inline[1]}:${inline[2] ? ' ' + inline[2] : ''}`, inline[3])
    return toNextSpeech(src, i + 1)
  }

  // Known name without the colon, where a speech can start.
  if (type === 'text' && ['empty', 'panel'].includes(lines[i - 1]?.type)) {
    const m = line.trim().match(/^(.+?)\s*(\([^)]*\))?$/)
    if (isKnown(m[1], text, src, lines)) {
      src[i] = `${m[1]}:${m[2] ? ' ' + m[2] : ''}`
      return toDialog(src, i)
    }
  }

  // End of a speech → straight to the next one. (A following dialog line = still inside it.)
  if (type === 'dialog' && lines[i + 1]?.type !== 'dialog') return toNextSpeech(src, i)
  return null
}

export function speechBackspace (text, pos) {
  const { src, i, col, lines } = locate(text, pos)

  // Start of the dialog → back to the name; the line break and colon stay.
  if (i > 0 && lines[i - 1].type === 'character' && ['dialog', 'empty'].includes(lines[i].type) && col <= indent(src[i])) {
    if (lines[i].type === 'empty' && col > 0) return null
    const { name, extra } = splitSpeaker(src[i - 1])
    if (name && lines[i].type === 'empty') src.splice(i, 1) // Enter makes it again
    if (name) return at(src, i - 1, extra.trim() ? src[i - 1].length : name.length)
    if (lines[i].type === 'empty') return null
  }

  if (lines[i].type !== 'character') return null
  const { name, colons } = splitSpeaker(src[i])
  // Whole name deleted → the heading goes too, its dialog becomes plain text.
  if (!name && col === 0) {
    if (src.length > i + 1) src.splice(i, 1)
    else src[i] = ''
    return at(src, i, 0)
  }
  // The colon holds the dialog: step over it.
  if (name && col > name.length && col <= name.length + colons.length && lines[i + 1]?.type === 'dialog') return at(src, i, name.length)
  return null
}

export function speechDelete (text, pos) {
  const { src, i, col, lines } = locate(text, pos)
  if (lines[i].type !== 'character' || lines[i + 1]?.type !== 'dialog') return null
  const { name, colons } = splitSpeaker(src[i])
  if (col === src[i].length) return at(src, i + 1, indent(src[i + 1]))
  if (name && col >= name.length && col < name.length + colons.length) return at(src, i, name.length + colons.length)
  return null
}
