import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse } from './syntax.js'
import { movePage, renumberPages } from './pages.js'

const script = `My Comic
Written by Me
Issue: 1

PAGE 1

Panel 1
A city at night.

HERO:
  Have no need to fear!
[SFX]:
CRASH

panel

PAGES 2-3

Splash.

PAGE

Panel 1
Quiet.
`

test('parse: types, numbering, outline', () => {
  const { lines, pages, contentStart } = parse(script)
  assert.equal(lines[0].type, 'title')
  assert.equal(lines[2].type, 'front')
  assert.equal(contentStart, 4)
  assert.equal(lines[4].type, 'page')
  assert.equal(lines[9].type, 'character')
  assert.equal(lines[10].type, 'dialog')
  assert.equal(lines[12].type, 'dialog') // unindented line under a character
  assert.deepEqual(pages.map(p => p.label), ['PAGE 1', 'PAGES 2-3', 'PAGE 4'])
  assert.deepEqual(pages[0].panels.map(p => p.label), ['Panel 1', 'Panel 2'])
  assert.equal(pages[0].panels[0].desc, 'A city at night.')
  assert.equal(pages[1].desc, 'Splash.')
})

test('character vs. plain text with colon', () => {
  const { lines } = parse('T\n\nPAGE 1\nHERO: (SHOUTING)\n\nHero\'s POV: a sign.')
  assert.equal(lines[3].type, 'character')
  assert.equal(lines[5].type, 'text')
})

test('renumber keeps ranges and case', () => {
  assert.equal(renumberPages('T\n\nPage 5\n\nPAGES 9-10\n\nPAGE\n'), 'T\n\nPage 1\n\nPAGES 2-3\n\nPAGE\n')
})

test('movePage moves blocks, renumbers, keeps spacing', () => {
  const out = movePage(script, 2, 0)
  const { pages } = parse(out)
  assert.deepEqual(pages.map(p => p.desc || p.panels[0]?.desc), [undefined, 'A city at night.', 'Splash.'].map((d, i) => i === 0 ? 'Quiet.' : d))
  assert.ok(out.includes('PAGE\n\nPanel 1\nQuiet.\n\nPAGE 2\n'))
  assert.ok(out.includes('PAGES 3-4'))
  assert.ok(out.endsWith('Splash.\n'))
  assert.equal(movePage(out, 0, 2).length, script.length)
})
