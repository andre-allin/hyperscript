<script setup>
import { onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { EditorState, Compartment, StateField, RangeSetBuilder, Prec } from '@codemirror/state'
import { EditorView, Decoration, WidgetType, keymap, drawSelection, tooltips, runScopeHandlers } from '@codemirror/view'
import { history, defaultKeymap, historyKeymap, indentWithTab, insertNewlineAndIndent } from '@codemirror/commands'
import { search, searchKeymap } from '@codemirror/search'
import { autocompletion, completionKeymap, acceptCompletion, completionStatus } from '@codemirror/autocomplete'
import { RE, parse, writtenNumber, frontEntry, isCharactersKey, characterNames, vocabulary, renameSpeaker, splitSpeaker } from '../lib/syntax.js'
import { enterShortcut } from '../lib/shortcuts.js'
import { speakerAt, speechEnter, speechBackspace, speechDelete } from '../lib/speech.js'
import { createLens } from '../lib/lensView.js'

const props = defineProps({ lens: Boolean, bar: Number }) // bar = px of text covered by the top bar, 0 = hidden
const emit = defineEmits(['change', 'cursor', 'save', 'visible', 'bar'])
const el = ref(null)
let view
let lens = null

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

// One press = one Enter. On iOS CodeMirror runs the key handlers within 50 ms, but Safari also
// inserts its own line break, sometimes later than that. Such an echo of a handled press is
// cancelled here, otherwise the cursor lands two lines lower. Also swallows an accidental double tap.
let lastEnter = 0 // when the handlers last ran
let handled = false // the current press already went through the handlers
let picking = false // pressed with the suggestions open, not handled yet
function enterGuard () {
  const now = Date.now()
  handled = true
  picking = false
  if (now - lastEnter < 120) return true
  lastEnter = now
  return false
}
const iosEnter = [
  EditorView.domEventObservers({
    keydown (e, view) {
      if (e.synthetic) return // CodeMirror's own replay of the press
      handled = false
      picking = e.key === 'Enter' && completionStatus(view.state) === 'active'
    }
  }),
  EditorView.domEventHandlers({
    beforeinput (e) {
      const echo = /^insert(?:Paragraph|LineBreak)$/.test(e.inputType) && handled && Date.now() - lastEnter < 1000
      // Autocorrect fired by Enter would close the suggestions before one is accepted.
      const range = e.getTargetRanges?.()[0]
      const correction = picking && (e.inputType === 'insertReplacementText' || (e.inputType === 'insertText' && range && !range.collapsed))
      if (!echo && !correction) return false
      if (echo) handled = false
      e.preventDefault()
      return true
    }
  }),
  // A line break that came without any key event.
  EditorView.inputHandler.of((view, from, to, text) =>
    /^\n+$/.test(text) && from === to && runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'Enter' }), 'editor'))
]

// Apply a { text, pos } result from lib/speech.js (null = leave it to the default key handling).
function applySpeech (view, r, userEvent) {
  if (!r) return false
  const old = view.state.doc.toString()
  view.dispatch({ ...(r.text !== old && { changes: diff(old, r.text), userEvent }), selection: { anchor: r.pos }, scrollIntoView: true })
  return true
}
const speechKey = (fn, userEvent) => (view) => {
  const sel = view.state.selection.main
  return sel.empty && applySpeech(view, fn(view.state.doc.toString(), sel.head), userEvent)
}
const onBackspace = speechKey(speechBackspace, 'delete.backward')
const onDelete = speechKey(speechDelete, 'delete.forward')

// Autocomplete from the frontmatter.
// • Where a character heading can start (line start, below an empty line or Page/Panel):
//   character names; accepting inserts "Name:" + line break, so you go straight on with dialog.
// • Anywhere in the text: every frontmatter value ("Places: Misto, Centrala") and character
//   name, completing the word being typed.
// Accept with Enter, Tab or a tap.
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
  // A fully typed name is offered too (first), so Enter takes it and not a longer one.
  const full = (n) => n.toLowerCase() === t
  const chars = headingSpot ? characterNames(text).filter(n => match(n) || full(n)).sort((a, b) => full(b) - full(a)) : []
  const options = [
    ...chars.map(n => ({ label: n, apply: (view) => applySpeech(view, speakerAt(view.state.doc.toString(), i, n), 'input.complete'), type: 'character' })),
    ...vocabulary(text).filter(n => match(n) && !chars.includes(n))
      .map(n => ({ label: n, apply: cased(n), type: 'word' }))
  ]
  return options.length ? { from, options, filter: false } : null
}

const lineDeco = {}
const lineClass = (cls) => (lineDeco[cls] ??= Decoration.line({ class: cls }))

const keyMark = Decoration.mark({ class: 'hs-fkey' })
const nameMark = Decoration.mark({ class: 'hs-fname' })
const wordMark = Decoration.mark({ class: 'hs-fword' })

// "Key: value" in the frontmatter: dim the key, highlight each value that autocomplete
// offers (names in "Characters:", words like "Places: Misto, Centrala").
function addFrontMarks (b, line) {
  const e = frontEntry(line.text)
  if (!e) return
  const colon = line.text.indexOf(':')
  b.add(line.from, line.from + colon + 1, keyMark)
  const mark = isCharactersKey(e[0]) ? nameMark : wordMark
  const re = /[^,]+/g
  let m
  while ((m = re.exec(line.text.slice(colon + 1)))) {
    const lead = m[0].length - m[0].trimStart().length
    const name = m[0].trim()
    if (!/^\p{L}/u.test(name)) continue
    const from = line.from + colon + 1 + m.index + lead
    b.add(from, from + name.length, mark)
  }
}

const speakerMark = Decoration.mark({ class: 'hs-cname' })
const colonMark = Decoration.mark({ class: 'hs-ccolon' })
const extraMark = Decoration.mark({ class: 'hs-cextra' })
const joinDeco = Decoration.replace({})

// Compact dialog: "HERO:" + its first dialog line are shown as one visual line —
// the line break and the dialog's indentation are hidden (and atomic for the cursor).
// The file text stays exactly the same. An empty dialog is joined too while the cursor is in it,
// so after the name you type right next to it.
function addSpeech (b, atoms, charLine, dlgLine) {
  b.add(charLine.from, charLine.from, lineClass('hs-speech'))
  const speaker = splitSpeaker(charLine.text)
  const colon = speaker.name.length
  const colons = speaker.colons.length
  b.add(charLine.from, charLine.from + colon + colons, speakerMark) // name + colon = the name column
  b.add(charLine.from + colon, charLine.from + colon + colons, colonMark)
  if (charLine.from + colon + colons < charLine.to) b.add(charLine.from + colon + colons, charLine.to, extraMark)
  const to = dlgLine.from + dlgLine.text.match(/^[ \t]*/)[0].length
  b.add(charLine.to, to, joinDeco)
  atoms.add(charLine.to, to, joinDeco)
}

// Number of the empty line right below a "HERO:" the cursor is on, or 0.
function openDialog (state) {
  const line = state.doc.lineAt(state.selection.main.head)
  return line.number > 1 && !line.text.trim() && RE.character.test(state.doc.line(line.number - 1).text) ? line.number : 0
}

function buildDecorations (state) {
  const open = openDialog(state)
  const { lines } = parse(state.doc.toString())
  const b = new RangeSetBuilder()
  const atoms = new RangeSetBuilder()
  for (let i = 0; i < lines.length; i++) {
    const info = lines[i]
    if (info.type === 'empty') continue
    if (info.type === 'text') {
      if (info.desc) { const line = state.doc.line(i + 1); b.add(line.from, line.from, lineClass('hs-desc')) }
      continue
    }
    const line = state.doc.line(i + 1)
    if (info.type === 'character' && (lines[i + 1]?.type === 'dialog' || open === i + 2)) {
      addSpeech(b, atoms, line, state.doc.line(i + 2))
      i++ // the first dialog line is merged into this one
      continue
    }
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
  return { deco: b.finish(), atoms: atoms.finish(), open }
}

const highlight = StateField.define({
  create: buildDecorations,
  update: (v, tr) => (tr.docChanged || (tr.selection && openDialog(tr.state) !== v.open) ? buildDecorations(tr.state) : v),
  provide: (f) => [
    EditorView.decorations.from(f, (v) => v.deco),
    EditorView.atomicRanges.of((view) => view.state.field(f).atoms)
  ]
})

// The browser may put the first typed letter before the hidden line break ("HERO:A");
// it belongs where the cursor is, in the dialog.
const typeInDialog = EditorView.inputHandler.of((view, from, to, text) => {
  const { state } = view
  const sel = state.selection.main
  if (!sel.empty || from !== to || from >= sel.head) return false
  let hidden = false
  state.field(highlight).atoms.between(from, from, (a, b) => { if (a === from && b === sel.head) hidden = true })
  if (!hidden) return false
  view.dispatch(state.replaceSelection(text), { userEvent: 'input.type', scrollIntoView: true })
  return true
})

// --- rename: change "Harry" to "Sally" in "Characters:" and, when the cursor leaves
// that line, offer to rename the speaker headings (HARRY:) too. Text and dialog stay as they are.
let frontSnap = null // { pos, key, values } of the frontmatter line the cursor is on

function frontLineAt (state, pos) {
  const line = state.doc.lineAt(pos)
  if (line.number === 1 || line.number - 1 >= parse(state.doc.toString()).contentStart) return null
  const e = frontEntry(line.text)
  return e ? { pos: line.from, key: e[0], values: e[1].split(',').map(v => v.trim()) } : null
}

function checkRename (view, snap) {
  const now = frontLineAt(view.state, Math.min(snap.pos, view.state.doc.length))
  if (!now || !isCharactersKey(now.key) || now.key !== snap.key || now.values.length !== snap.values.length) return
  let text = view.state.doc.toString()
  snap.values.forEach((from, k) => {
    const to = now.values[k]
    if (!from || !to || from.toLowerCase() === to.toLowerCase() || !/^\p{L}/u.test(to)) return
    const r = renameSpeaker(text, from, to)
    if (r.count && confirm(`Přejmenovat postavu „${from}“ na „${to}“ i u replik (${r.count}×)?`)) text = r.text
  })
  const old = view.state.doc.toString()
  if (text !== old) view.dispatch({ changes: diff(old, text), userEvent: 'input.rename' })
}

const renameWatch = EditorView.updateListener.of((u) => {
  if (!u.docChanged && !u.selectionSet && !u.focusChanged) return
  if (frontSnap && u.docChanged) frontSnap.pos = u.changes.mapPos(frontSnap.pos)
  const here = u.view.hasFocus ? frontLineAt(u.state, u.state.selection.main.head) : null
  if (frontSnap && here?.pos !== frontSnap.pos) {
    const snap = frontSnap
    frontSnap = null
    setTimeout(() => checkRename(u.view, snap)) // can't dispatch inside an update
  }
  if (!frontSnap && here) frontSnap = here
})

// Bottom of the editor that can really be seen: the iPad keyboard covers the page without
// resizing it, only visualViewport knows.
function visibleBottom (view) {
  const bottom = view.scrollDOM.getBoundingClientRect().bottom
  const vv = window.visualViewport
  return vv ? Math.min(bottom, vv.offsetTop + vv.height) : bottom
}
// Same for the top: to show the cursor above the keyboard, Safari moves the whole page up.
const screenTop = (view) => Math.max(view.scrollDOM.getBoundingClientRect().top, window.visualViewport?.offsetTop ?? 0)
const visibleTop = (view) => Math.max(screenTop(view), (window.visualViewport?.offsetTop ?? 0) + props.bar)

// Suggestions open above the line when there's no room below; the cursor scrolls clear of the keyboard.
const keyboardAware = [
  tooltips({
    tooltipSpace: (view) => ({
      top: visibleTop(view), bottom: visibleBottom(view),
      left: 0, right: document.documentElement.clientWidth
    })
  }),
  EditorView.scrollMargins.of((view) => {
    const r = view.scrollDOM.getBoundingClientRect()
    return lens?.margins() ?? { top: visibleTop(view) - r.top, bottom: Math.max(0, r.bottom - visibleBottom(view)) }
  })
]

// Which lines are on screen (fractional, 0-based), for the outline's scroll box.
// Clipped to the visual viewport, so the iPad keyboard counts as covering the text.
function lineAtY (view, y) {
  y = lens.layoutY(y)
  const b = view.lineBlockAtHeight(y - view.documentTop)
  const n = view.state.doc.lineAt(b.from).number - 1
  return n + Math.min(1, Math.max(0, (y - view.documentTop - b.top) / (b.height || 1)))
}
let visFrame = 0
function reportVisible () {
  if (visFrame) return
  visFrame = requestAnimationFrame(() => {
    visFrame = 0
    if (!view) return
    const top = visibleTop(view)
    const bottom = visibleBottom(view)
    if (bottom <= top) return
    emit('visible', { top: lineAtY(view, top), bottom: lineAtY(view, bottom) })
  })
}

// --- top bar: lies over the text. Typing or scrolling down hides it, scrolling up by hand
// (or reaching the start) brings it back.
let byHand = false
let lastTop = 0
let turn = 0 // where the current scroll direction started
let touchY = 0
const onTouchStart = (e) => { touchY = e.touches[0].clientY }
// A pull down at the start counts too: a short script doesn't scroll at all.
const atStart = () => view.scrollDOM.scrollTop <= 4
function onTouchMove (e) {
  byHand = true
  if (atStart() && e.touches[0].clientY - touchY > 24) emit('bar', true)
}
function onWheel (e) {
  byHand = true
  if (atStart() && e.deltaY < 0) emit('bar', true)
}
function onScroll () {
  reportVisible()
  const top = view.scrollDOM.scrollTop
  if ((top - lastTop) * (lastTop - turn) < 0) turn = lastTop
  lastTop = top
  if (!byHand) { turn = top; return }
  if (top <= 4) {
    emit('bar', true)
    if (window.visualViewport?.offsetTop) window.scrollTo(0, 0) // the first lines would stay above the screen
  } else if (turn - top > 24) emit('bar', true)
  else if (top - turn > 8) emit('bar', false)
}
function onViewport () {
  reportVisible()
  lens.redraw()
}

// The drawn cursor and selection don't follow the lens, the browser's own do.
const selectionStyle = new Compartment()
const selectionFor = (on) => (on ? [] : drawSelection())

const extensions = () => [
  history(),
  selectionStyle.of(selectionFor(props.lens)),
  search({ top: true }),
  highlight,
  iosEnter,
  typeInDialog,
  renameWatch,
  keyboardAware,
  autocompletion({ override: [completions], icons: false, defaultKeymap: false, interactionDelay: 0, optionClass: (c) => (c.type === 'word' ? 'hs-ac-word' : '') }),
  Prec.highest(keymap.of([
    { key: 'Enter', run: enterGuard, shift: enterGuard },
    { key: 'Tab', run: acceptCompletion },
    ...completionKeymap
  ])),
  EditorView.lineWrapping,
  EditorView.contentAttributes.of({ spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences' }),
  keymap.of([
    { key: 'Mod-s', preventDefault: true, run: () => { emit('save'); return true } },
    { key: 'Enter', run: onEnter, shift: insertNewlineAndIndent }, // Shift-Enter = next line of the same speech
    { key: 'Enter', run: speechKey(speechEnter, 'input.speech') },
    ...['Backspace', 'Alt-Backspace', 'Mod-Backspace'].map(key => ({ key, run: onBackspace })),
    { key: 'Delete', run: onDelete },
    indentWithTab,
    ...defaultKeymap, ...historyKeymap, ...searchKeymap
  ]),
  EditorView.updateListener.of((u) => {
    if (u.docChanged) {
      emit('change', u.state.doc.toString())
      byHand = false
      emit('bar', false)
    }
    if (u.docChanged || u.selectionSet) emit('cursor', u.state.doc.lineAt(u.state.selection.main.head).number - 1)
    if (u.docChanged || u.viewportChanged || u.geometryChanged) reportVisible()
  })
]

onMounted(() => {
  view = new EditorView({ parent: el.value, state: EditorState.create({ doc: '', extensions: extensions() }) })
  lens = createLens(view, (view) => ({ top: screenTop(view), bottom: visibleBottom(view) }))
  lens.set(props.lens)
  view.scrollDOM.addEventListener('scroll', onScroll, { passive: true })
  view.scrollDOM.addEventListener('touchstart', onTouchStart, { passive: true })
  view.scrollDOM.addEventListener('touchmove', onTouchMove, { passive: true })
  view.scrollDOM.addEventListener('wheel', onWheel, { passive: true })
  window.visualViewport?.addEventListener('resize', onViewport)
  window.visualViewport?.addEventListener('scroll', onViewport)
})
watch(() => props.bar, reportVisible)
watch(() => props.lens, (on) => {
  view.dispatch({ effects: selectionStyle.reconfigure(selectionFor(on)) })
  lens.set(on)
  reportVisible()
})
onBeforeUnmount(() => {
  window.visualViewport?.removeEventListener('resize', onViewport)
  window.visualViewport?.removeEventListener('scroll', onViewport)
  lens?.destroy()
  view?.destroy()
})

defineExpose({
  // Load a new document (fresh undo history).
  setDoc (text) {
    frontSnap = null
    view.setState(EditorState.create({ doc: text, extensions: extensions() }))
    reportVisible()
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
