// Thin wrapper around public/api.php. Encrypts / decrypts script texts once a key is set.
import { isEncrypted, encryptText, decryptText } from './vault.js'

const url = (action, name) => `api.php?action=${action}` + (name ? `&name=${encodeURIComponent(name)}` : '')

async function call (action, name, body) {
  const res = await fetch(url(action, name), body === undefined
    ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hyperscript': '1' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, data })
  return data
}

let session = null // { user, key }; null = local development without encryption
export const setSession = (user, key) => { session = key ? { user, key } : null }

export const list = () => call('list') // { files, user, admin, enc: off|setup|recover|on, keyId, plain }
export async function getFile (name) {
  const f = await call('get', name)
  const encrypted = isEncrypted(f.text)
  if (encrypted) {
    if (!session) throw new Error('Scénář je zašifrovaný a chybí klíč. Přihlas se znovu.')
    try { f.text = await decryptText(session.key, session.user, f.text) } catch { throw new Error(`„${name}“ se nepodařilo dešifrovat.`) }
  }
  return { ...f, encrypted }
}
export async function saveFile (name, text, rev, force = false) {
  const s = session
  const body = s ? await encryptText(s.key, s.user, text) : text
  return (await call('save', name, { text: body, rev, force, user: s?.user })).rev
}
export const renameFile = (name, to) => call('rename', name, { to })
export const deleteFile = (name) => call('delete', name, {})
export const getKeys = () => call('keys').then(d => d.keys)
export const backup = () => call('backup').then(d => d.files) // unencrypted originals incl. deleted ones
export const purge = () => call('purge', null, {}) // remove unencrypted leftovers
export const changePassword = (old, nw, keys) => call('password', null, { old, new: nw, keys })
export const addUser = (name) => call('adduser', null, { name }) // { name, password, reset }
export const usesKey = (user) => call(`prelogin&user=${encodeURIComponent(user)}`).then(d => d.kdf)
export const login = (user, password) => call('login', null, { user, password })
export const logout = () => call('logout', null, {})
