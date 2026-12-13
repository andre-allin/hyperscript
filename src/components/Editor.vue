<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { EditorState, StateField, RangeSetBuilder } from '@codemirror/state'
import { EditorView, Decoration, WidgetType, keymap, drawSelection } from '@codemirror/view'
import { history, defaultKeymap, historyKeymap, indentWithTab } from '@codemirror/commands'
import { search, searchKeymap } from '@codemirror/search'
import { parse, writtenNumber } from '../lib/syntax.js'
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

const lineDeco = {}
const lineClass = (cls) => (lineDeco[cls] ??= Decoration.line({ class: cls }))

function buildDecorations (state) {
  const { lines } = parse(state.doc.toString())
  const b = new RangeSetBuilder()
  for (let i = 0; i < lines.length; i++) {
    const info = lines[i]
    if (info.type === 'empty' || info.type === 'text') continue
    const line = state.doc.line(i + 1)
    b.add(line.from, line.from, lineClass(`hs-${info.type}${info.level ? ' hs-h' + info.level : ''}`))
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
