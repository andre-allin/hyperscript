<script setup>
import { ref, shallowRef, onMounted, onBeforeUnmount } from 'vue'
import Editor from './components/Editor.vue'
import Outline from './components/Outline.vue'
import { parse } from './lib/syntax.js'
import { movePage, renumber } from './lib/pages.js'
import * as api from './lib/api.js'

const AUTOSAVE_MS = 1500
const isMobile = () => matchMedia('(max-width: 800px)').matches

const editor = ref(null)
const files = ref([])
const user = ref('')
const admin = ref(false)
const needLogin = ref(false)
const login = ref({ user: '', password: '', error: '', busy: false })
const name = ref('')
const rev = ref(null)
const status = ref('') // saved | dirty | saving | error
const cursor = ref(0)
const visible = ref(null) // { top, bottom } lines (fractional) on screen in the editor
const outlineOpen = ref(!isMobile())
const doc = shallowRef(parse(''))

let text = ''
let saveTimer = 0
let outlineTimer = 0
let saving = null

// --- drafts: unsaved text survives a lost connection or a closed tab ---
const draftKey = (n) => `hs:draft:${user.value}:${n}`
const lastKey = () => `hs:last:${user.value}`
const saveDraft = () => name.value && localStorage.setItem(draftKey(name.value), text)
const clearDraft = (n = name.value) => localStorage.removeItem(draftKey(n))

function setText (t, { reparse = true } = {}) {
  text = t
  clearTimeout(outlineTimer)
  if (reparse) doc.value = parse(t)
  else outlineTimer = setTimeout(() => { doc.value = parse(text) }, 250)
}

async function refresh () {
  const d = await api.list()
  files.value = d.files
  user.value = d.user
  admin.value = d.admin
}

async function open (n, { askDraft = true } = {}) {
  await flush()
  const f = await api.getFile(n)
  let t = f.text
  const draft = localStorage.getItem(draftKey(n))
  let dirty = false
  if (askDraft && draft !== null && draft !== t &&
      confirm(`„${n}“ má neuložené změny z minula. Obnovit je?`)) {
    t = draft
    dirty = true
  } else clearDraft(n)

  name.value = n
  rev.value = f.rev
  localStorage.setItem(lastKey(), n)
  setText(t)
  editor.value.setDoc(t)
  status.value = dirty ? 'dirty' : 'saved'
  if (dirty) scheduleSave()
}

function onChange (t) {
  setText(t, { reparse: false })
  status.value = 'dirty'
  saveDraft()
  scheduleSave()
}

function scheduleSave (ms = AUTOSAVE_MS) {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(save, ms)
}

// force = overwrite the server version (only after the user confirms a conflict)
async function save (force = false) {
  clearTimeout(saveTimer)
  if (saving) { await saving; return status.value === 'dirty' ? save() : undefined }
  if (!name.value || status.value === 'saved' || status.value === '') return

  const t = text
  const n = name.value
  status.value = 'saving'
  saving = api.saveFile(n, t, rev.value, force).then(
    (r) => { rev.value = r; return null },
    (e) => e
  )
  const err = await saving
  saving = null

  if (!err) {
    if (text === t) { status.value = 'saved'; clearDraft(n) } else { status.value = 'dirty'; scheduleSave() }
    return
  }
  status.value = 'dirty'
  if (err.status === 409) {
    if (confirm('Soubor se mezitím změnil (jiné zařízení?).\n\nOK = přepsat mou verzí\nZrušit = načíst verzi ze serveru')) return save(true)
    clearDraft(n)
    return open(n, { askDraft: false })
  }
  if (err.status === 401) { needLogin.value = true; return } // logged out; the draft is safe
  status.value = 'error'
  scheduleSave(10000) // offline? retry later; the draft is safe in localStorage
}

const flush = () => save()

// --- files ---
const toFileName = (s) => {
  s = (s || '').trim()
  if (!s) return null
  return s.toLowerCase().endsWith('.md') ? s : s + '.md'
}

async function create () {
  const n = toFileName(prompt('Název nového scénáře:'))
  if (!n) return
  if (files.value.some(f => f.name === n)) return alert('Takový soubor už existuje.')
  await flush()
  const title = n.replace(/\.md$/i, '')
  try {
    await api.saveFile(n, `${title}\nWritten by \n\nPAGE\n\nPanel\n\n`, null)
  } catch (e) { return alert(e.message) }
  await refresh()
  await open(n)
  editor.value.focus()
}

async function rename () {
  const to = toFileName(prompt('Nový název souboru:', name.value))
  if (!to || to === name.value) return
  await flush()
  try { await api.renameFile(name.value, to) } catch (e) { return alert(e.message) }
  clearDraft()
  name.value = to
  localStorage.setItem(lastKey(), to)
  await refresh()
}

async function remove () {
  if (!confirm(`Smazat „${name.value}“?\n(Na serveru zůstane jako .deleted)`)) return
  await api.deleteFile(name.value)
  clearDraft()
  status.value = ''
  name.value = ''
  await refresh()
  if (files.value.length) await open(files.value[0].name)
  else { setText(''); editor.value.setDoc('') }
}

// --- account ---
async function changePassword () {
  const old = prompt('Současné heslo:')
  if (!old) return
  const nw = prompt('Nové heslo (aspoň 8 znaků):')
  if (!nw) return
  if (prompt('Nové heslo ještě jednou:') !== nw) return alert('Hesla se neshodují.')
  await flush()
  try { await api.changePassword(old, nw) } catch (e) { return alert(e.message) }
  alert('Heslo změněno. Na ostatních zařízeních se přihlas znovu.')
}

async function addUser () {
  const n = prompt('Jméno nového uživatele (malá písmena bez diakritiky).\nU existujícího se heslo resetuje:')
  if (!n) return
  let r
  try { r = await api.addUser(n) } catch (e) { return alert(e.message) }
  prompt(`${r.reset ? 'Heslo resetováno' : 'Uživatel vytvořen'}. Pošli mu:`,
    `${location.origin}${location.pathname}\njméno: ${r.name}\nheslo: ${r.password}\n(heslo si změníš v menu ⋯ → Změnit heslo)`)
}

async function doLogin () {
  const l = login.value
  l.busy = true
  l.error = ''
  try {
    await api.login(l.user, l.password)
  } catch (e) {
    l.error = e.message
    return
  } finally { l.busy = false }
  l.password = ''
  needLogin.value = false
  await start()
}

async function logout () {
  await flush()
  await api.logout()
  name.value = ''
  files.value = []
  status.value = ''
  setText('')
  editor.value.setDoc('')
  needLogin.value = true
}

// --- outline ---
function jump (line) {
  editor.value.scrollToLine(line, !isMobile())
  if (isMobile()) outlineOpen.value = false
}

function renumberAll () {
  editor.value.replaceAll(renumber(text))
  doc.value = parse(text)
}

function move (from, to) {
  editor.value.replaceAll(movePage(text, from, to))
  doc.value = parse(text)
}

// --- lifecycle ---
const onHide = () => { if (document.visibilityState === 'hidden') flush() }
const onOnline = () => { if (status.value === 'error') save() }

async function start () {
  try {
    await refresh()
  } catch (e) {
    if (e.status === 401) { needLogin.value = true; return }
    status.value = 'error'
    return alert('Nepodařilo se spojit se serverem: ' + e.message)
  }
  const last = localStorage.getItem(lastKey()) ?? localStorage.getItem('hs:last')
  const pick = files.value.find(f => f.name === last) ?? files.value[0]
  if (pick) await open(pick.name)
}

onMounted(() => {
  document.addEventListener('visibilitychange', onHide)
  addEventListener('online', onOnline)
  start()
})

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onHide)
  removeEventListener('online', onOnline)
})

const statusText = { saved: 'Uloženo', dirty: 'Neuloženo', saving: 'Ukládám…', error: 'Offline – uloženo v zařízení' }
</script>

<template>
  <header class="bar">
    <button class="icon" title="Osnova" @click="outlineOpen = !outlineOpen">☰</button>

    <select class="file" :value="name" @change="open($event.target.value)">
      <option v-if="!files.length" value="" disabled>Žádné scénáře</option>
      <option v-for="f in files" :key="f.name" :value="f.name">{{ f.name.replace(/\.md$/i, '') }}</option>
    </select>

    <button class="icon" title="Nový scénář" @click="create">＋</button>

    <details class="menu">
      <summary class="icon" title="Další">⋯</summary>
      <div class="menu-items" @click="$event.target.closest('details').open = false">
        <button :disabled="!name" @click="renumberAll">Přečíslovat stránky a panely</button>
        <button :disabled="!name" @click="rename">Přejmenovat</button>
        <button :disabled="!name" @click="remove">Smazat</button>
        <button :disabled="!name" @click="save()">Uložit hned</button>
        <hr>
        <button @click="changePassword">Změnit heslo</button>
        <button v-if="admin" @click="addUser">Přidat / resetovat uživatele</button>
        <button @click="logout">Odhlásit</button>
        <span v-if="user" class="menu-user">Přihlášen: {{ user }}</span>
      </div>
    </details>

    <span class="status" :class="status" :title="statusText[status]">
      <i />{{ statusText[status] }}
    </span>
  </header>

  <div class="main" :class="{ 'outline-open': outlineOpen }">
    <aside class="side">
      <Outline :doc="doc" :cursor-line="cursor" :visible="visible" @jump="jump" @move="move" />
    </aside>
    <div class="scrim" @click="outlineOpen = false" />
    <Editor
      ref="editor"
      :class="{ hidden: !name }"
      @change="onChange"
      @cursor="cursor = $event"
      @visible="visible = $event"
      @save="save()"
    />
    <div v-if="!name && !files.length && !needLogin" class="empty">
      <button @click="create">Založit první scénář</button>
    </div>
  </div>

  <form v-if="needLogin" class="login" @submit.prevent="doLogin">
    <h1>Hyperscript</h1>
    <input v-model="login.user" name="username" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Jméno" required>
    <input v-model="login.password" name="password" type="password" autocomplete="current-password" placeholder="Heslo" required>
    <button :disabled="login.busy">{{ login.busy ? 'Přihlašuji…' : 'Přihlásit' }}</button>
    <p v-if="login.error" class="login-error">{{ login.error }}</p>
  </form>
</template>
