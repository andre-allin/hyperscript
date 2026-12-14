<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { EditorState, StateField, RangeSetBuilder, Prec } from '@codemirror/state'
import { EditorView, Decoration, WidgetType, keymap, drawSelection } from '@codemirror/view'
import { history, defaultKeymap, historyKeymap, indentWithTab } from '@codemirror/commands'
import { search, searchKeymap } from '@codemirror/search'
import { autocompletion, completionKeymap, acceptCompletion, completionStatus, selectedCompletion } from '@codemirror/autocomplete'
import { parse, writtenNumber, frontEntry, isCharactersKey, characterNames, vocabulary } from '../lib/syntax.js'
import { enterShortcut } from '../lib/shortcuts.js'

const emit = defineEmits(['change', 'cursor', 'save'])
const el = ref(null)
let view

// Page/panel number shown after the heading when it isn't written out (or is wrong).
class NumWidget extends WidgetType {
  constructor (text, warn) { super(); this.text = text; this.warn = warn }
  eq (o) { return o.text === this.text && o.warn === this.warn }
  toDOM () {
    const s = document.createElement('span')
    s.className = 'hs-num' + (this.warn ? ' hs-num-warn' : '')
    s.textContent = this.text
    if (this.warn) s.title = 'Číslo neodpovídá pořadí'
    return s
  }
}

// Change only the differing middle part, so the cursor and undo stay sane.
function diff (old, text) {
  let a = 0
  while (a < old.length && a < text.length && old[a] === text[a]) a++
  let b = 0
  while (b < old.length - a && b < text.length - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b++
  return { from: a, to: old.length - b, insert: text.slice(a, text.length - b) }
}

// Superscript shortcuts on Enter: P → page, p → panel, : → last character (see lib/shortcuts.js)
function onEnter (view) {
  const sel = view.state.selection.main
  if (!sel.empty) return false
  const line = view.state.doc.lineAt(sel.head)
  if (sel.head !== line.to) return false
  const out = enterShortcut(view.state.doc.toString(), line.number - 1)
  if (out === null) return false
  const cursor = out.split('\n').slice(0, line.number).join('\n').length + 1
  view.dispatch({ changes: diff(view.state.doc.toString(), out), selection: { anchor: cursor }, scrollIntoView: true, userEvent: 'input.shortcut' })
  return true
}

// Autocomplete from the frontmatter.
// • Where a character heading can start (line start, below an empty line or Page/Panel):
//   character names; accepting inserts "Name:" + line break, so you go straight on with dialog.
// • Anywhere in the text: every frontmatter value ("Places: Misto, Centrala") and character
//   name, completing the word being typed. Enter does NOT accept these (it would eat line
//   breaks mid-sentence) — tap the suggestion or press Tab.
function completions (ctx) {
  const line = ctx.state.doc.lineAt(ctx.pos)
  const before = line.text.slice(0, ctx.pos - line.from)
  const word = before.match(/[\p{L}\p{N}]{2,}$/u)
  if (!word) return null
  const text = ctx.state.doc.toString()
  const { lines, contentStart } = parse(text)
  const i = line.number - 1
  if (i < contentStart) return null

  const from = ctx.pos - word[0].length
  const t = word[0].toLowerCase()
  const match = (n) => n.toLowerCase().startsWith(t) && n.toLowerCase() !== t
  // Keep the capital letter if the word was typed with one (start of a sentence).
  const cased = (n) => (word[0][0] !== word[0][0].toLowerCase() ? n[0].toUpperCase() + n.slice(1) : n)

  const prev = i > 0 ? lines[i - 1].type : 'empty'
  const headingSpot = from === line.from && line.text.length === before.length &&
    ['empty', 'page', 'panel'].includes(prev)
  const chars = headingSpot ? characterNames(text).filter(match) : []
  const options = [
    ...chars.map(n => ({ label: n, apply: n + ':\n', type: 'character' })),
    ...vocabulary(text).filter(n => match(n) && !chars.includes(n))
      .map(n => ({ label: n, apply: cased(n), type: 'word' }))
  ]
  return options.length ? { from, options, filter: false } : null
}

// Enter accepts only a character heading; for plain words it stays a line break.
const acceptHeading = (view) =>
  completionStatus(view.state) === 'active' && selectedCompletion(view.state)?.type === 'character' && acceptCompletion(view)

const lineDeco = {}
const lineClass = (cls) => (lineDeco[cls] ??= Decoration.line({ class: cls }))

const keyMark = Decoration.mark({ class: 'hs-fkey' })
const nameMark = Decoration.mark({ class: 'hs-fname' })

// "Key: value" in the frontmatter: dim the key, highlight each name in "Characters:".
function addFrontMarks (b, line) {
  const e = frontEntry(line.text)
  if (!e) return
  const colon = line.text.indexOf(':')
  b.add(line.from, line.from + colon + 1, keyMark)
  if (!isCharactersKey(e[0])) return
  const re = /[^,]+/g
  let m
  while ((m = re.exec(line.text.slice(colon + 1)))) {
    const lead = m[0].length - m[0].trimStart().length
    const name = m[0].trim()
    if (!name) continue
    const from = line.from + colon + 1 + m.index + lead
    b.add(from, from + name.length, nameMark)
  }
}

function buildDecorations (state) {
  const { lines } = parse(state.doc.toString())
  const b = new RangeSetBuilder()
  for (let i = 0; i < lines.length; i++) {
    const info = lines[i]
    if (info.type === 'empty' || info.type === 'text') continue
    const line = state.doc.line(i + 1)
    b.add(line.from, line.from, lineClass(`hs-${info.type}${info.level ? ' hs-h' + info.level : ''}`))
    if (info.type === 'front') addFrontMarks(b, line)
    if (info.start) {
      const written = writtenNumber(line.text)
      const range = info.end > info.start ? `${info.start}–${info.end}` : `${info.start}`
      if (written === null || written !== info.start) {
        b.add(line.to, line.to, Decoration.widget({ widget: new NumWidget(range, written !== null), side: 1 }))
      }
    }
  }
  return b.finish()
}

const highlight = StateField.define({
  create: buildDecorations,
  update: (deco, tr) => (tr.docChanged ? buildDecorations(tr.state) : deco),
  provide: (f) => EditorView.decorations.from(f)
})

const extensions = () => [
  history(),
  drawSelection(),
  search({ top: true }),
  highlight,
  autocompletion({ override: [completions], icons: false, defaultKeymap: false }),
  Prec.highest(keymap.of([
    { key: 'Enter', run: acceptHeading },
    { key: 'Tab', run: acceptCompletion },
    ...completionKeymap.filter(b => b.key !== 'Enter')
  ])),
  EditorView.lineWrapping,
  EditorView.contentAttributes.of({ spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences' }),
  keymap.of([
    { key: 'Mod-s', preventDefault: true, run: () => { emit('save'); return true } },
    { key: 'Enter', run: onEnter },
    indentWithTab,
    ...defaultKeymap, ...historyKeymap, ...searchKeymap
  ]),
  EditorView.updateListener.of((u) => {
    if (u.docChanged) emit('change', u.state.doc.toString())
    if (u.docChanged || u.selectionSet) emit('cursor', u.state.doc.lineAt(u.state.selection.main.head).number - 1)
  })
]

onMounted(() => { view = new EditorView({ parent: el.value, state: EditorState.create({ doc: '', extensions: extensions() }) }) })
onBeforeUnmount(() => view?.destroy())

defineExpose({
  // Load a new document (fresh undo history).
  setDoc (text) {
    view.setState(EditorState.create({ doc: text, extensions: extensions() }))
  },
  // Replace contents as one undoable step; only the changed middle part is touched so the cursor stays put.
  replaceAll (text) {
    const old = view.state.doc.toString()
    if (old !== text) view.dispatch({ changes: diff(old, text), userEvent: 'input.replace' })
  },
  scrollToLine (n, focus = false) {
    const pos = view.state.doc.line(Math.min(n + 1, view.state.doc.lines)).from
    view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 8 }) })
    if (focus) view.focus()
  },
  focus: () => view.focus()
})
</script>

<template>
  <div ref="el" class="editor" />
</template>
