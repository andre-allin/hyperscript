// Draws the lens (lens.js) over a CodeMirror view. Only `transform`s are used: the text never
// re-wraps and scrolling stays put. They live in a stylesheet of :nth-child rules, because
// CodeMirror treats style attributes on its lines as edits.
import { makeLens } from './lens.js'

const PAD = 6 // CodeMirror's line padding; text shrinks towards its left edge

// range(view) → { top, bottom } of the part of the editor that is really visible (client px)
export function createLens (view, range) {
  const style = document.head.appendChild(document.createElement('style'))
  let on = false
  let flat = 0 // > 0 = transforms are off, CodeMirror sees the normal layout
  let rows = [] // { top, height, y, s }: layout and drawn position, relative to the content
  let geo = null

  // CodeMirror has to measure the unscaled layout.
  function flatly (fn) {
    if (!on) return fn()
    if (!flat++) style.sheet.disabled = true
    try { return fn() } finally { if (!--flat) style.sheet.disabled = false }
  }

  function current () {
    const { top, bottom } = range(view)
    return { top, lens: makeLens(bottom - top, view.defaultLineHeight, view.scrollDOM.scrollTop) }
  }

  function draw () {
    const { top: screen, lens } = current()
    const base = view.contentDOM.getBoundingClientRect()
    const o = screen - base.top // top of the screen, relative to the content
    const drawn = (y) => o + lens.project(y - o)
    geo = { lens, o, left: parseFloat(getComputedStyle(view.contentDOM).paddingLeft) + PAD }
    rows = [...view.contentDOM.children].map((el) => {
      const r = el.getBoundingClientRect()
      const top = r.top - base.top
      const y = drawn(top)
      return { top, height: r.height, y, s: r.height ? (drawn(top + r.height) - y) / r.height : 1 }
    })
    const { cssRules } = style.sheet
    while (cssRules.length < rows.length) {
      style.sheet.insertRule(`.editor .cm-content > :nth-child(${cssRules.length + 1}) { transform-origin: ${PAD}px 0 }`, cssRules.length)
    }
    for (let i = 0; i < cssRules.length; i++) {
      const r = rows[i]
      cssRules[i].style.transform = !r || (r.s > 0.9999 && Math.abs(r.y - r.top) < 0.01) ? 'none'
        : `translateY(${(r.y - r.top).toFixed(2)}px) scale(${r.s.toFixed(4)})`
    }
  }

  // Point on the screen → the same point in the normal layout
  function layoutPoint ({ x, y }) {
    if (!on || flat || !geo) return { x, y }
    const base = view.contentDOM.getBoundingClientRect()
    const p = y - base.top
    const r = rows.find(r => p >= r.y && p < r.y + r.height * r.s)
    if (!r) return { x, y: base.top + geo.o + geo.lens.unproject(p - geo.o) }
    const left = base.left + geo.left
    return { x: left + (x - left) / r.s, y: base.top + r.top + (p - r.y) / r.s }
  }

  // CodeMirror measures on every scroll and after every change: the right moment to redraw.
  const { measure, posAtCoords, posAndSideAtCoords, moveVertically } = view
  view.measure = (flush) => flatly(() => {
    measure.call(view, flush)
    if (on) draw()
  })
  view.posAtCoords = (p, precise) => { const q = layoutPoint(p); return flatly(() => posAtCoords.call(view, q, precise)) }
  view.posAndSideAtCoords = (p, precise) => { const q = layoutPoint(p); return flatly(() => posAndSideAtCoords.call(view, q, precise)) }
  view.moveVertically = (...args) => flatly(() => moveVertically.apply(view, args))

  return {
    set (value) {
      on = value
      style.sheet.disabled = !on
      geo = null
      view.requestMeasure()
    },
    redraw: () => { if (on) view.requestMeasure() },
    layoutY: (y) => layoutPoint({ x: 0, y }).y,
    // Keeps the line being written in the full-size middle
    margins () {
      if (!on) return null
      const r = view.scrollDOM.getBoundingClientRect()
      const { top, lens } = current()
      return { top: Math.max(0, top + lens.top - r.top), bottom: Math.max(0, r.bottom - top - lens.bottom) }
    },
    destroy: () => style.remove()
  }
}
