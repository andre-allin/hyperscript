# Hyperscript

Small web editor for comic scripts. Runs in the browser on iPhone and desktop, saves plain `.md` files on your own PHP hosting.

Syntax is borrowed from [Superscript](https://github.com/machindo/superscript) (MIT, by Justin Paul Silva). The old Electron fork lives on the `electron-legacy` branch.

## Syntax

```
Title of the script          ← first line
Written by Me                ← everything up to the first PAGE is frontmatter
Issue: 1

PAGE                         ← page heading (numbered automatically), or PAGE 3, PAGES 2-3, 2 pages

Panel                        ← panel heading, numbering restarts on every page
Description of the panel.

HERO: (WHISPERING)           ← character heading
Dialog right below it…       ← lines below a character (or indented by 2 spaces / tab) are dialog

[SFX]:
  CRASH!
```

**Shortcuts** (type on an empty line and press Enter, like in Superscript):

| type | becomes |
|---|---|
| `P` | new page, `PAGE n` |
| `p` | new panel, `Panel n` |
| `:` / `::` | the last / second-to-last character name used |

After a page/panel shortcut, all page and panel headings are renumbered (also via ⋯ → *Přečíslovat*).
Numbers in a grey pill are computed for headings without a number; a red pill means the written number doesn't match the order.

**Outline** (☰): tap a page/panel to jump there, drag a page by its ≡ handle to move it. Moving renumbers `PAGE n` headings; Cmd+Z undoes it.

Saves automatically 1.5 s after you stop typing. Unsaved text is also kept in the browser, so nothing is lost when the connection drops.

## Development

Needs Node 20.19+ and PHP 8.1+.

```sh
npm install
npm run dev      # Vite + PHP API; open the printed Network URL on your iPhone (same Wi-Fi)
npm test         # parser / page-move tests
npm run preview  # production build served by PHP, like on the hosting
```

Scripts are stored in `./data/` during development (git-ignored).

## Deploy (PHP shared hosting)

1. `npm run build`
2. Upload the contents of `dist/` (including the hidden `.htaccess` files) to a folder on the hosting.
3. Create a password file **outside** the web root, e.g. `htpasswd -c /home/USER/.htpasswd-hyperscript andre`
   (or an online htpasswd generator), and set its absolute path in `.htaccess` → `AuthUserFile`.
4. Make sure `data/` is writable by PHP. Check that `https://…/data/` returns 403 and the site asks for a password.
5. On iPhone: open it in Safari → Share → *Add to Home Screen*.

Server-side files: `data/*.md`, one backup per file (`*.md.bak`, previous version), deleted files are renamed to `*.md.deleted`.

## API (`api.php`)

| action | method | body | result |
|---|---|---|---|
| `list` | GET | | `{ files: [{ name, mtime, size }] }` |
| `get&name=x.md` | GET | | `{ name, text, rev }` |
| `save&name=x.md` | POST | `{ text, rev, force? }` | `{ rev }`, 409 if the file changed since `rev` |
| `rename&name=x.md` | POST | `{ to }` | `{ name }` |
| `delete&name=x.md` | POST | | `{ ok }` |

POST requests need the header `X-Hyperscript: 1`.
