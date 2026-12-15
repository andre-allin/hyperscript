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

// "|" marks the cursor.
const key = (fn, s) => {
  const r = fn(s.replace('|', ''), s.indexOf('|'))
  return r && r.text.slice(0, r.pos) + '|' + r.text.slice(r.pos)
}
const H = 'T\nCharacters: Hero, Eva\n\nPAGE 1\n\nPanel 1\nA street.\n\n'

test('speech: Enter', async () => {
  const { speechEnter, speakerAt } = await import('./speech.js')
  const enter = (a, b) => assert.equal(key(speechEnter, H + a), b === null ? null : H + b)
  enter('HERO:\nHi|', 'HERO:\nHi\n\n|') // end of a speech → next speech
  enter('HERO:\nHi|\n\nPanel 2', 'HERO:\nHi\n\n|\n\nPanel 2')
  enter('HERO:\nHi|\n\n\n\nPanel 2', 'HERO:\nHi\n\n|\n\nPanel 2') // reuses empty lines
  enter('HERO:\nH|i', null) // inside → plain line break
  enter('HERO:\nHi|\nthere', null)
  enter('HERO:\n|Hi', 'HERO:\n|Hi') // never cuts the dialog off
  enter('HERO:|\nHi', 'HERO:\n|Hi')
  enter('HE|RO:\n  Hi', 'HERO:\n  |Hi')
  enter('HERO:|', 'HERO:\n|')
  enter('HERO:\n|', 'HERO:\n|') // empty dialog → stays in it
  enter('HERO:|\n\nPanel 2', 'HERO:\n|\n\nPanel 2')
  enter('HERO:|\n\n\nPanel 2', 'HERO:\n|\n\n\nPanel 2') // empty lines below stay
  enter('HERO|\n\n\nPanel 2', 'HERO:\n|\n\n\nPanel 2')
  enter('HERO:\nHi|\n\n\nPanel 2', 'HERO:\nHi\n\n|\n\nPanel 2')
  enter('HERO: (OS|', 'HERO: (OS)\n|')
  enter('HERO|', 'HERO:\n|') // forgotten colon
  enter('hero (OS)|', 'hero: (OS)\n|')
  enter('HERO|\nHi', 'HERO:\n|Hi') // lost colon, dialog still there
  enter('Somebody|', null)
  enter('Hero runs.|', null)
  enter('Eva: Hi there|', 'Eva:\nHi there\n\n|') // all on one line
  enter('EVA: (OS) Hi|', 'EVA: (OS)\nHi\n\n|')
  enter('[SFX]: BANG|', '[SFX]:\nBANG\n\n|')
  enter("Hero's POV: a sign|", null)
  const r = speakerAt(H + 'he\nHi', 8, 'Hero')
  assert.equal(r.text, H + 'Hero:\nHi')
})

test('speech: Backspace and Delete keep the colon', async () => {
  const { speechBackspace, speechDelete } = await import('./speech.js')
  const back = (a, b) => assert.equal(key(speechBackspace, H + a), b === null ? null : H + b)
  back('HERO:\n|Hi', 'HERO|:\nHi')
  back('HERO:\n  |Hi', 'HERO|:\n  Hi')
  back('HERO:\n|', 'HERO|:')
  back('HERO:\n|\n\nPanel 2', 'HERO|:\n\nPanel 2')
  back('HERO: (OS)\n|Hi', 'HERO: (OS)|\nHi')
  back('HERO:| (OS)\nHi', 'HERO|: (OS)\nHi')
  back('HERO:|', null) // nothing below yet → colon can be deleted
  back('HERO|:\nHi', null) // edits the name
  back('|:\nHi', '|Hi') // name gone → heading gone
  back('HERO:\nHi\n\n|', null) // back to the same speech
  const del = (a, b) => assert.equal(key(speechDelete, H + a), b === null ? null : H + b)
  del('HERO|:\nHi', 'HERO:|\nHi')
  del('HERO:|\n  Hi', 'HERO:\n  |Hi')
  del('HERO:\n|Hi', null)
})

test('character heading holds while its note is being typed', () => {
  const types = (l) => parse('T\n\nPAGE 1\n' + l).lines[3].type
  assert.equal(types('HERO: (whis'), 'character')
  assert.equal(types('Note: (see) more'), 'text')
})
