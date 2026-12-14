import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parse } from './syntax.js'
import { movePage, renumber } from './pages.js'
import { enterShortcut } from './shortcuts.js'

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

test('renumber writes out all page and panel numbers', () => {
  assert.equal(
    renumber('T\n\nPage 5\npanel\n3 panels\n\nPAGES 9-10\nPanel 4\n\n2 pages\n'),
    'T\n\nPAGE 1\nPanel 1\nPanels 2-4\n\nPAGES 2-3\nPanel 1\n\nPAGES 4-5\n'
  )
})

test('Enter shortcuts: P, p, :', () => {
  const t = 'T\n\nPAGE 1\nPanel 1\nHERO:\nHi\nVILLAIN:\nNo\n\nP\n\nPAGE 2\n'
  // P on line 9 → new page 2, old PAGE 2 becomes 3, blank line inserted after
  assert.equal(enterShortcut(t, 9), 'T\n\nPAGE 1\nPanel 1\nHERO:\nHi\nVILLAIN:\nNo\n\nPAGE 2\n\n\nPAGE 3\n')
  // p → panel 2
  assert.equal(enterShortcut('T\n\nPAGE 1\nPanel 1\nx\np', 5), 'T\n\nPAGE 1\nPanel 1\nx\nPanel 2\n')
  // P in a fresh script (still frontmatter) → first page
  assert.equal(enterShortcut('T\nby Me\nP', 2), 'T\nby Me\nPAGE 1\n')
  // : → last character, :: → the one before
  const c = 'T\n\nPAGE 1\nHERO:\nHi\nVILLAIN:\nNo\n:'
  assert.equal(enterShortcut(c, 7), c.replace(/:$/, 'VILLAIN:\n'))
  assert.equal(enterShortcut(c + ':', 7), c.replace(/:$/, 'HERO:\n'))
  // plain text → no shortcut
  assert.equal(enterShortcut('T\n\nPAGE 1\nHello', 3), null)
})

test('movePage moves blocks, renumbers, keeps spacing', () => {
  const out = movePage(script, 2, 0)
  const { pages } = parse(out)
  assert.deepEqual(pages.map(p => p.desc || p.panels[0]?.desc), [undefined, 'A city at night.', 'Splash.'].map((d, i) => i === 0 ? 'Quiet.' : d))
  assert.ok(out.includes('PAGE 1\n\nPanel 1\nQuiet.\n\nPAGE 2\n'))
  assert.ok(out.includes('PAGES 3-4'))
  assert.ok(out.endsWith('Splash.\n'))
  assert.equal(movePage(out, 0, 2), renumber(script))
})

test('frontmatter entries', async () => {
  const { frontEntry } = await import('./syntax.js')
  assert.deepEqual(frontEntry('Characters: John, Carl'), ['Characters', 'John, Carl'])
  assert.deepEqual(frontEntry('Issue:1'), ['Issue', '1'])
  assert.equal(frontEntry('Written by Me'), null)
})

test('character names: frontmatter first, then used, deduped', async () => {
  const { characterNames } = await import('./syntax.js')
  const text = `T
Characters: John, Carl ,
Postavy: Eva

PAGE

Panel
JOHN:
  Hi.

Mike: (OS)
  Yo.
[SFX]:
  BANG`
  assert.deepEqual(characterNames(text), ['John', 'Carl', 'Eva', 'Mike'])
})

test('vocabulary: all frontmatter values + characters', async () => {
  const { vocabulary } = await import('./syntax.js')
  const text = `T
Issue: 1
Characters: John
Places: misto, Centrala
Deadline: 14. 1.

PAGE

Panel
Carl:
  Hi.`
  assert.deepEqual(vocabulary(text), ['John', 'Carl', 'misto', 'Centrala'])
})

test('renameSpeaker: only speaker headings, keeps case style', async () => {
  const { renameSpeaker } = await import('./syntax.js')
  const text = `T
Characters: Harry, Ron

PAGE

Panel
Harry stojí.

HARRY: (OS)
  Ahoj, Harry!

harry:
Ahoj.`
  const r = renameSpeaker(text, 'Harry', 'Sally')
  assert.equal(r.count, 2)
  assert.equal(r.text, `T
Characters: Harry, Ron

PAGE

Panel
Harry stojí.

SALLY: (OS)
  Ahoj, Harry!

sally:
Ahoj.`)
  assert.equal(renameSpeaker(text, 'Hermiona', 'X').count, 0)
})

test('scene description: first paragraph under a page / panel', () => {
  const { lines, pages } = parse('T\n\nPAGE 1\n\nA street.\nRain.\n\nMore text.\nPanel 1\nHero runs.\nHERO:\nHi\nAfter.')
  const desc = lines.map((l, i) => l.desc ? i : null).filter(i => i !== null)
  assert.deepEqual(desc, [4, 5, 9])
  assert.equal(pages[0].desc, 'A street.')
})
