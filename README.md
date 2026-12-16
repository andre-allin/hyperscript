# Hyperscript

Small web editor for comic scripts. Runs in the browser on iPhone and desktop, saves scripts end-to-end encrypted on your own PHP hosting.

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

**Writing speeches:** Enter after the name goes to its dialog, Enter at the end of the dialog goes to the next speech
(with an empty line between). Shift+Enter, or Enter and one Backspace, stays in the same speech. A known character works
without the colon (`HERO` + Enter) and on one line too (`HERO: Hello` + Enter). Backspace at the start of a dialog jumps
back to the name; the colon stays as long as the dialog is there. Deleting the whole name turns the dialog into plain text.

After a page/panel shortcut, all page and panel headings are renumbered (also via ⋯ → *Přečíslovat*).
Numbers in a grey pill are computed for headings without a number; a red pill means the written number doesn't match the order.

**Outline** (☰): tap a page/panel to jump there, drag a page by its ≡ handle to move it. Moving renumbers `PAGE n` headings; Cmd+Z undoes it.
The first line of text right under `PAGE` (before the first panel) is the scene title shown in the outline. The shaded box in the outline follows the part of the script that's on screen.

Saves automatically 1.5 s after you stop typing. Unsaved text is also kept in the browser, so nothing is lost when the connection drops.

## Development

Needs Node 20.19+ and PHP 8.1+.

```sh
npm install
npm run dev      # Vite + PHP API; open the printed Network URL on your iPhone (same Wi-Fi)
npm test         # parser / page-move tests
npm run preview  # production build served by PHP, like on the hosting
```

Scripts are stored in `./data/andre/` during development (git-ignored); the dev scripts log you in as `HS_USER=andre`.

## Deploy (PHP shared hosting)

1. `npm run build`
2. Upload the contents of `dist/` (including the hidden `.htaccess` files) to a folder on the hosting.
3. Create the password file **next to** the app folder (outside it), e.g. `htpasswd -cB .htpasswd-hyperscript andre`,
   and make it writable by PHP. Path: `HS_HTPASSWD` env or `../.htpasswd-hyperscript`.
4. Make sure `data/` is writable by PHP. Check that `https://…/data/` returns 403 and `api.php` returns 401 until you log in.
5. On iPhone: open it in Safari → Share → *Add to Home Screen*.

Deploy by git: `npm run deploy` (see `scripts/deploy.sh`).

## Users

Login is the app's own form: it sets a signed cookie for a year (`data/.secret` is the key, created automatically).
Changing a password logs out the other devices of that user. ⋯ → *Odhlásit* logs out.
Everyone in the password file can log in; each user has their own folder `data/<user>/` and sees only their scripts.
The admin (`ADMIN` in `api.php`) adds users or resets their password via ⋯ → *Přidat / resetovat uživatele*: the app generates a temporary password to send.
Anyone changes their own password via ⋯ → *Změnit heslo* (PHP needs write access to the password file).
A new user finds a welcome script (`Vítej`, from `public/vitej.md`) on first login: a tutorial to try the shortcuts in.
To remove a user, delete their line from the password file. Their folder stays; if the name is added again, it is set aside as `<user>.removed-<date>`.
Login allows 20 attempts per user name in 15 minutes.

Server-side files: `data/<user>/*.md`, one backup per file (`*.md.bak`, previous version), deleted files are renamed to `*.md.deleted`.

## Encryption

Only the author can read their scripts. They are encrypted in the browser (AES-256-GCM, `src/lib/vault.js`); the server stores
ciphertext (`HSENC1:…`) and never gets the key or the chosen password, only a value derived from it.

- **First login:** the user picks a new password (12+ characters), saves a recovery code and downloads a readable backup.
  Existing scripts are then encrypted, read back and compared; only when all match are unencrypted `.bak` / `.deleted` files removed.
- **Forgotten password:** the admin resets it, the user then needs their recovery code (or the previous password).
  **Without either, the scripts can't be recovered by anyone.** If the admin forgets their own: set a new hash by `htpasswd -B` and create an empty `data/<user>/.reset`.
- `data/<user>/.keys.json` holds the wrapped key. Never delete it, and include it in server backups.
- **Not hidden from the server:** user names, file names, sizes and times. Unsaved drafts are readable in the author's own browser.
- Whoever controls the hosting could still serve a modified app; encryption in a web page can't prevent that.
- ⋯ → *Stáhnout jako .md* saves a readable copy. Local development (`HS_USER`) is not encrypted.

## Editing aids

- **Scene descriptions:** the first paragraph right under a page or panel heading is shown in italics.
- **Compact dialog:** a character line and its first dialog line are shown side by side (name column on the left). Display only; the file keeps them on separate lines.
- **Rename:** change a name in `Characters:` (`Harry` → `Sally`) and leave the line; the app offers to rename the speaker headings (`HARRY:` → `SALLY:`). Descriptions and dialog are left alone. One Cmd+Z undoes it.
- **Lens** (⋯ → *Lupa: zmenšit okraje*, off by default, remembered on the device): the middle half of the screen keeps its size, text in the top and bottom quarter shrinks, gently at first and fast at the very edge (down to 40 %), so more of the script is visible. While typing, the line stays in the full-size part.
- **Top bar:** hides while you type or scroll down, so the text gets its place; scroll up to get it back (it slides over the text). It also shows itself when saving fails.
- **`?debug`** in the URL shows a tap inspector strip (which element is under the finger) for diagnosing touch problems.

## API (`api.php`)

| action | method | body | result |
|---|---|---|---|
| `login` | POST | `{ user, password }` | sets the login cookie; 401 on wrong password |
| `logout` | POST | | clears the cookie |
| `prelogin&user=x` | GET | | `{ kdf }`: whether `password` must be the derived key |
| `list` | GET | | `{ files: [{ name, mtime, size }], user, admin, enc, keyId, plain }` |
| `keys` | GET | | `{ keys }`, the wrapped data key |
| `backup` | GET | | `{ files: [{ name, text }] }`, unencrypted files only |
| `purge` | POST | | removes unencrypted leftovers; 409 if a script isn't encrypted yet |
| `get&name=x.md` | GET | | `{ name, text, rev }` |
| `save&name=x.md` | POST | `{ text, rev, force? }` | `{ rev }`, 409 if the file changed since `rev` |
| `rename&name=x.md` | POST | `{ to }` | `{ name }` |
| `delete&name=x.md` | POST | | `{ ok }` |
| `password` | POST | `{ old, new, keys }` | `{ ok }`, 403 if `old` is wrong |
| `adduser` | POST | `{ name }` (admin) | `{ name, password, reset }` |

POST requests need the header `X-Hyperscript: 1`.
