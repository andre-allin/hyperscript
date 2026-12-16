<script setup>
import { ref, computed, shallowRef, onMounted, onBeforeUnmount } from 'vue'
import Editor from './components/Editor.vue'
import Outline from './components/Outline.vue'
import { parse } from './lib/syntax.js'
import { movePage, renumber } from './lib/pages.js'
import Vault from './components/Vault.vue'
import * as api from './lib/api.js'
import * as vault from './lib/vault.js'
import { loadKey, storeKey, clearKeys } from './lib/keystore.js'

const AUTOSAVE_MS = 1500
const isMobile = () => matchMedia('(max-width: 800px)').matches

const editor = ref(null)
const files = ref([])
const user = ref('')
const admin = ref(false)
const needLogin = ref(false)
const vaultMode = ref('') // setup | recover | change = the Vault form is shown
const encrypting = ref(false)
const encrypted = ref(false)
const login = ref({ user: '', password: '', error: '', busy: false })
const name = ref('')
const rev = ref(null)
const status = ref('') // saved | dirty | saving | error
const cursor = ref(0)
const visible = ref(null) // { top, bottom } lines (fractional) on screen in the editor
const outlineOpen = ref(!isMobile())
const lens = ref(localStorage.getItem('hs:lens') === '1') // smaller text towards the edges of the screen
// The top bar lies over the text: hidden while typing and scrolling down, back on scrolling up.
// shift = how far Safari moved the page up for the keyboard (the bar would go with it).
const bar = ref(null)
const barShift = ref(0)
const barWanted = ref(true)
const menuOpen = ref(false)
const barShown = computed(() => barWanted.value || menuOpen.value || status.value === 'error' || !name.value ||
  (outlineOpen.value && isMobile()))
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
  return d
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
  barWanted.value = true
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
  await flush()
  vaultMode.value = 'change'
}

// The Vault form set up, recovered or re-wrapped the key
async function vaultDone ({ id, raw }) {
  const mode = vaultMode.value
  await useKey(user.value, id, await vault.dataKey(raw))
  encrypting.value = mode === 'setup' // no flash of the editor before encryptAll
  vaultMode.value = ''
  if (mode === 'change') return alert('Heslo změněno. Na ostatních zařízeních se přihlas znovu.')
  try { await start(true) } finally { encrypting.value = false }
}

async function useKey (u, id, key) {
  api.setSession(u, key)
  // Private browsing may refuse storage: then the password is needed on every start
  await storeKey(u, id, key).catch(() => {})
}

// Encrypt scripts saved before encryption was turned on. Every file is read back and compared;
// unencrypted versions are removed from the server only after all of them match. Safe to interrupt.
async function encryptAll () {
  encrypting.value = true
  try {
    for (const f of files.value) {
      const before = await api.getFile(f.name)
      if (before.encrypted) continue
      await api.saveFile(f.name, before.text, before.rev)
      const after = await api.getFile(f.name)
      if (!after.encrypted || after.text !== before.text) throw new Error(`Kontrola „${f.name}“ nesouhlasí.`)
    }
    await api.purge()
  } catch (e) {
    alert('Šifrování se nedokončilo, při dalším spuštění bude pokračovat.\n' + e.message)
  } finally { encrypting.value = false }
}

function exportFile () {
  const a = document.createElement('a')
  const file = new File([text], name.value, { type: 'text/markdown' })
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    return navigator.share({ files: [file] }).catch(() => {})
  }
  a.href = URL.createObjectURL(file)
  a.download = name.value
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60000)
}

async function addUser () {
  const n = prompt('Jméno nového uživatele (malá písmena bez diakritiky).\nU existujícího se heslo resetuje (scénáře pak odemkne jen svým záchranným kódem nebo původním heslem):')
  if (!n) return
  let r
  try { r = await api.addUser(n) } catch (e) { return alert(e.message) }
  prompt(`${r.reset ? 'Heslo resetováno' : 'Uživatel vytvořen'}. Pošli mu:`,
    `${location.origin}${location.pathname}\njméno: ${r.name}\nheslo: ${r.password}\n(po přihlášení si zvolíš vlastní)`)
}

async function doLogin () {
  const l = login.value
  l.busy = true
  l.error = ''
  try {
    const u = l.user.trim().toLowerCase()
    if (await api.usesKey(u)) {
      const { auth, kek } = await vault.derive(u, l.password)
      await api.login(u, auth)
      const keys = await api.getKeys()
      await useKey(u, keys.id, await vault.dataKey(await vault.unlock(u, keys, kek)))
    } else await api.login(u, l.password)
    // Someone else's script must not stay open (unsaved text is kept in their drafts)
    if (u !== user.value) closeFile()
  } catch (e) {
    l.error = e.message
    return
  } finally { l.busy = false }
  l.password = ''
  needLogin.value = false
  await start(true)
}

async function logout () {
  await flush()
  await api.logout()
  await clearKeys().catch(() => {})
  api.setSession(null)
  files.value = []
  closeFile()
  vaultMode.value = ''
  needLogin.value = true
}

function closeFile () {
  clearTimeout(saveTimer)
  name.value = ''
  status.value = ''
  setText('')
  editor.value.setDoc('')
}

function toggleLens () {
  lens.value = !lens.value
  localStorage.setItem('hs:lens', lens.value ? '1' : '0')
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
const onViewport = () => { barShift.value = Math.max(0, visualViewport.offsetTop) }
const onOnline = () => { if (status.value === 'error') save() }

async function start (justUnlocked = false) {
  try {
    const d = await refresh()
    encrypted.value = d.enc !== 'off'
    if (d.enc === 'setup' || d.enc === 'recover') { vaultMode.value = d.enc; return }
    if (d.enc === 'on') {
      const saved = await loadKey(d.user).catch(() => undefined)
      if (saved?.id === d.keyId) api.setSession(d.user, saved.key)
      else if (!justUnlocked) { login.value.user = d.user; needLogin.value = true; return }
      if (d.plain) await encryptAll()
    }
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
  window.visualViewport?.addEventListener('resize', onViewport)
  window.visualViewport?.addEventListener('scroll', onViewport)
  start()
})

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onHide)
  removeEventListener('online', onOnline)
  window.visualViewport?.removeEventListener('resize', onViewport)
  window.visualViewport?.removeEventListener('scroll', onViewport)
})

const statusText = { saved: 'Uloženo', dirty: 'Neuloženo', saving: 'Ukládám…', error: 'Offline – uloženo v zařízení' }
</script>

<template>
  <header ref="bar" class="bar" :style="{ transform: barShown ? `translateY(${barShift}px)` : 'translateY(-100%)' }" @focusin="barWanted = true">
    <button class="icon" title="Osnova" @click="outlineOpen = !outlineOpen">☰</button>

    <select class="file" :value="name" @change="open($event.target.value)">
      <option v-if="!files.length" value="" disabled>Žádné scénáře</option>
      <option v-for="f in files" :key="f.name" :value="f.name">{{ f.name.replace(/\.md$/i, '') }}</option>
    </select>

    <button class="icon" title="Nový scénář" @click="create">＋</button>

    <details class="menu" @toggle="menuOpen = $event.target.open">
      <summary class="icon" title="Další">⋯</summary>
      <div class="menu-items" @click="$event.target.closest('details').open = false">
        <button :disabled="!name" @click="renumberAll">Přečíslovat stránky a panely</button>
        <button :disabled="!name" @click="rename">Přejmenovat</button>
        <button :disabled="!name" @click="remove">Smazat</button>
        <button :disabled="!name" @click="save()">Uložit hned</button>
        <button :disabled="!name" @click="exportFile">Stáhnout jako .md</button>
        <button @click="toggleLens">{{ lens ? '✓ ' : '' }}Lupa: zmenšit okraje</button>
        <hr>
        <button v-if="encrypted" @click="changePassword">Změnit heslo</button>
        <button v-if="admin" @click="addUser">Přidat / resetovat uživatele</button>
        <button v-if="encrypted" @click="logout">Odhlásit</button> <!-- local dev is always logged in -->
        <span v-if="user" class="menu-user">Přihlášen: {{ user }}</span>
      </div>
    </details>

    <span class="status" :class="status" :title="statusText[status]">
      <i />{{ statusText[status] }}
    </span>
  </header>

  <div class="main" :class="{ 'outline-open': outlineOpen, 'bar-shown': barShown }">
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
      @bar="barWanted = $event"
      :lens="lens"
      :bar="barShown ? bar?.offsetHeight ?? 0 : 0"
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

  <Vault v-if="vaultMode && !needLogin" :key="vaultMode" :mode="vaultMode" :user="user" @done="vaultDone" @cancel="vaultMode = ''" @logout="logout" />
  <div v-if="encrypting" class="login"><h1>Šifruji scénáře…</h1><p>Nech appku chvilku otevřenou.</p></div>
</template>
