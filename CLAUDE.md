# Hyperscript – notes for Claude

Web editor for comic scripts (Superscript syntax), used mainly on **iPad (landscape, keyboard up) and iPhone**,
also desktop. Owner writes in Czech; **app UI is Czech**, code/comments English. KISS: Vue 3 `<script setup>` +
Vite + CodeMirror 6 + SortableJS, no router/store/TS/React, minimal deps. Backend = one PHP file on shared hosting.
README.md = user-facing docs (syntax, deploy, API) – keep it in sync when behaviour changes.

## Map

| file | what |
|---|---|
| `src/lib/syntax.js` | **the core**: `parse(text)` → `{ lines, pages, contentStart, title }`. Per-line `type` (title/front/page/panel/character/dialog/special/heading/hr/text/empty), page/panel numbering (`start`/`end`), `desc: true` on scene-description lines. `pages[]` with `label`, `desc`, `panels[]` drives the outline. Also frontmatter helpers (`frontEntry`, `characterNames`, `vocabulary`) and `renameSpeaker`. Pure, tested. |
| `src/lib/pages.js` | `renumber`, `splitPages`, `movePage` (drag in outline) – pure text→text. |
| `src/lib/shortcuts.js` | Enter shortcuts: `P`→PAGE, `p`→Panel, `:`/`::`→recent character. Returns new text or null. |
| `src/lib/speech.js` | Enter / Backspace / Delete around speeches: Enter flow name → dialog → next speech, adds a missing colon for known names, protects the colon and the hidden line break. Pure `(text, pos)` → `{ text, pos }` or null (= editor default). |
| `src/lib/lib.test.js` | `npm test` (node:test). Add a test for every parser rule. |
| `src/components/Editor.vue` | CodeMirror setup. One `StateField` re-parses the whole doc on every change and builds line classes `hs-<type>` + marks. Compact dialog (`CHARACTER:` + first dialog line shown on one row via a replace deco, atomic for the cursor; file text unchanged). Number pills (`NumWidget`, red = wrong written number). Autocomplete from frontmatter. Rename watch for `Characters:`. Emits `change`, `cursor` (line), `visible` ({top,bottom} fractional lines on screen, clipped by visualViewport = iPad keyboard), `save`, `bar` (true = scrolled up by hand, false = typing / scrolled down). The top bar is an overlay: App `barShown`, shifted by `visualViewport.offsetTop`; editor and outline keep `--bar-h` of padding at their start. Exposes `setDoc`, `replaceAll` (minimal diff → keeps cursor/undo), `scrollToLine`, `focus`. |
| `src/components/Outline.vue` | Sidebar: title, pages (≡ drag handle via Sortable, `forceFallback` for iOS), panels. Page with a description → description is the bold uppercase headline, `PAGE n` a small grey label. `.o-view` = animated box showing the editor's visible range: rows with `data-line` are anchors, y interpolated between them. Outline auto-scrolls to follow it. Cursor page = tinted handle (`li.active`). |
| `src/App.vue` | Files, autosave (1.5 s, `rev` sha1 → 409 conflict prompt), localStorage drafts `hs:draft:<user>:<file>`, login form, ⋯ menu, outline jump/move. Outline re-parse is debounced 250 ms while typing. |
| `src/style.css` | All styles, CSS vars (light/dark). Editor font = `--fs`/`--lh` (15px; 14px on coarse-pointer landscape ≥900px = iPad). Editor line classes `.hs-*`, outline `.o-*`. |
| `src/lib/api.js` / `public/api.php` | JSON API, files in `data/<user>/*.md` (+ `.bak`, `.deleted`). Cookie login signed with `data/.secret`, users in `../.htpasswd-hyperscript`. POSTs need header `X-Hyperscript: 1`. `HS_USER`/`HS_DATA` env for local dev. Admin = `andre`. |
| `src/lib/vault.js` / `keystore.js` / `src/components/Vault.vue` | End-to-end encryption: key derivation, wrapped data key, recovery code (tested) / unlocked key in IndexedDB / form for setup, recovery, password change. `api.js` encrypts and decrypts; `App.vue` `encryptAll` migrates old plaintext. Never overwrite `data/<user>/.keys.json` with another key: scripts would be lost. Off when `HS_USER` is set (dev), as iPad over http has no WebCrypto. |
| `src/lib/lens.js` / `lensView.js` | Optional lens (fisheye): pure geometry (tested) / drawing over CodeMirror. Only transforms in a `:nth-child` stylesheet, switched off while CodeMirror measures (`view.measure` etc. are wrapped; re-check after a CodeMirror upgrade). With the lens on, the native cursor and selection replace `drawSelection`. |
| `src/lib/debug.js` | `?debug` tap inspector (temporary, for an old-iPad touch bug). |
| `scripts/deploy.sh` | `npm run deploy`: needs clean tree; tests, builds, replaces only `hyperscript/` in hosting repo branch `production`, pushes. |
| `examples/ukazka.md` | sample script. |
| `public/vitej.md` | Czech welcome tutorial; `api.php` copies it as `Vítej.md` into a new user's folder on first login. |

## Syntax rules worth remembering
- Line 0 = title; lines until the first PAGE / special (`Characters`, `Notes`…) / `# ` / hr = frontmatter (`Key: value`).
- PAGE/Panel headings: `PAGE`, `PAGE 3`, `PAGES 2-3`, `2 pages` (case-insensitive); panel numbering restarts per page.
- `NAME:` (optionally `(OS)` / `[..]`) = character; lines below it (until blank) are dialog, indentation optional.
- **Scene description** = first text paragraph right under a PAGE/Panel heading (blank lines before it ok; ends at blank line or non-text) → italic in editor; first such line under PAGE (before Panel 1) = page title in outline.

## Working with the owner
- They test live on `npm run dev` (Vite :5173 + PHP :8001, already running usually) and iterate on look; commit only when asked; deploy only when asked (`npm run deploy`).
- After changes: `npm test` + `npx vite build` as a sanity check. No browser verification available from here – say so.
- iOS gotchas: `maximum-scale=1` in viewport stops focus-zoom for <16px text; Safari does not resize the layout viewport for the keyboard → use `visualViewport`. `keyboardAware` in Editor.vue feeds it to CodeMirror (suggestion popup flips above the line, cursor scrolls clear of the keyboard). Enter: Safari inserts its own line break besides CodeMirror's key handling, sometimes late → `iosEnter` cancels that echo. Chrome can't reproduce it; Playwright's WebKit with an iPad user agent + `maxTouchPoints` can.
