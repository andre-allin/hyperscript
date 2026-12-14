// Thin wrapper around public/api.php
const url = (action, name) => `api.php?action=${action}` + (name ? `&name=${encodeURIComponent(name)}` : '')

async function call (action, name, body) {
  const res = await fetch(url(action, name), body === undefined
    ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hyperscript': '1' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, data })
  return data
}

export const list = () => call('list') // { files, user, admin }
export const getFile = (name) => call('get', name)
export const saveFile = (name, text, rev, force = false) => call('save', name, { text, rev, force }).then(d => d.rev)
export const renameFile = (name, to) => call('rename', name, { to })
export const deleteFile = (name) => call('delete', name, {})
export const changePassword = (old, nw) => call('password', null, { old, new: nw })
export const addUser = (name) => call('adduser', null, { name }) // { name, password, reset }
export const login = (user, password) => call('login', null, { user, password })
export const logout = () => call('logout', null, {})
