import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeLens } from './lens.js'

test('lens: calm middle, easing in to the edges, reversible', () => {
  const { top, bottom, scaleAt, project, unproject } = makeLens(800, 22.5, 5000)
  assert.deepEqual([top, bottom], [200, 600])
  for (const y of [200, 333, 600]) {
    assert.equal(scaleAt(y), 1)
    assert.equal(project(y), y)
  }
  assert.ok(scaleAt(622) > 0.98) // gentle start
  assert.ok(Math.abs(scaleAt(unproject(800)) - 0.4) < 1e-6) // smallest exactly at the edge
  assert.ok(unproject(800) > 849 && unproject(0) < -49) // more script fits in
  let last = -Infinity
  for (let y = -3000; y <= 3800; y += 7) {
    const p = project(y)
    assert.ok(p > last, 'order of lines is kept')
    assert.ok(Math.abs(unproject(p) - y) < 1e-5)
    last = p
  }
})

test('lens: start of the script and a small screen', () => {
  const start = makeLens(800, 22.5, 0)
  assert.equal(start.project(0), 0) // no gap above the title
  const small = makeLens(260, 20, 5000) // keyboard up: 8 lines stay full size
  assert.equal(small.bottom - small.top, 160)
})
