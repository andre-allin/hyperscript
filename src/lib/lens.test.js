import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeLens } from './lens.js'

test('lens: full size in the middle, shrinking to the edges, reversible', () => {
  const lh = 22.5
  const { band, scaleAt, project, unproject } = makeLens(15, lh)
  for (const d of [-band, -10, 0, 37, band]) {
    assert.equal(scaleAt(d), 1)
    assert.equal(project(d), d)
  }
  assert.ok(Math.abs(15 * scaleAt(band + lh) - 14.67) < 1e-9) // one line further = 0.33 px smaller
  assert.equal(scaleAt(5000), 0.6)
  let last = -Infinity
  for (let d = -3000; d <= 3000; d += 7) {
    const p = project(d)
    assert.ok(p > last, 'order of lines is kept')
    assert.ok(Math.abs(unproject(p) - d) < 1e-6)
    last = p
  }
})
