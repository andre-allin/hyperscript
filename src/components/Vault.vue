<script setup>
// Full-screen form for everything that touches the encryption key:
// setup (first login: new password, recovery code, backup), recover (after a password reset), change password.
import { ref, computed } from 'vue'
import * as api from '../lib/api.js'
import * as vault from '../lib/vault.js'

const props = defineProps({ mode: String, user: String }) // mode: setup | recover | change
const emit = defineEmits(['done', 'cancel', 'logout'])

const old = ref('')
const secret = ref('')
const pw = ref('')
const pw2 = ref('')
const error = ref('')
const busy = ref(false)
const created = ref(null) // setup, step 2
const gotBackup = ref(false)
const gotCode = ref(false)
let backupFile = null

const title = computed(() => ({ setup: 'Zašifrování scénářů', recover: 'Obnovení přístupu', change: 'Změna hesla' })[props.mode])

async function attempt (fn) {
  busy.value = true
  error.value = ''
  try { await fn() } catch (e) { error.value = e.message } finally { busy.value = false }
}

const submit = () => attempt(async () => {
  if (pw.value.length < 12) throw new Error('Nové heslo musí mít aspoň 12 znaků.')
  if (pw.value !== pw2.value) throw new Error('Nová hesla se neshodují.')
  if (pw.value === old.value) throw new Error('Zvol jiné heslo, než je to současné.')
  await ({ setup: prepare, recover, change })[props.mode]()
})

async function prepare () {
  await api.login(props.user, old.value) // check the password before showing the code
  const files = await api.backup()
  const body = files.map(f => `===== ${f.name} =====\n\n${f.text}`).join('\n\n\n')
  backupFile = new File([body], `hyperscript-zaloha-${props.user}.txt`, { type: 'text/plain' })
  created.value = await vault.createVault(props.user, pw.value)
}

// iOS home-screen apps can't download, they share. Must run right in the tap.
async function saveBackup () {
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [backupFile] })) {
    try { await navigator.share({ files: [backupFile] }) } catch { return }
  } else {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(backupFile)
    a.download = backupFile.name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 60000)
  }
  gotBackup.value = true
}

const finish = () => attempt(async () => {
  const c = created.value
  await api.changePassword(old.value, c.auth, c.keys)
  emit('done', { id: c.keys.id, raw: c.raw })
})

async function recover () {
  const keys = await api.getKeys()
  let raw
  try { raw = await vault.unlockWithCode(props.user, keys, secret.value) } catch {
    try { raw = await vault.unlock(props.user, keys, (await vault.derive(props.user, secret.value)).kek) } catch {
      throw new Error('Záchranný kód ani původní heslo nesedí.')
    }
  }
  await store(old.value, keys, raw)
}

async function change () {
  const keys = await api.getKeys()
  const d = await vault.derive(props.user, old.value)
  let raw
  try { raw = await vault.unlock(props.user, keys, d.kek) } catch { throw new Error('Současné heslo nesedí.') }
  await store(d.auth, keys, raw)
}

async function store (oldAuth, keys, raw) {
  const next = await vault.rewrap(props.user, keys, raw, pw.value)
  await api.changePassword(oldAuth, next.auth, next.keys)
  emit('done', { id: keys.id, raw })
}
</script>

<template>
  <div class="login vault">
    <h1>{{ title }}</h1>

    <form v-if="!created" @submit.prevent="submit">
      <p v-if="mode === 'setup'">Tvoje scénáře se zašifrují tak, že je přečteš jen ty. Nejdřív si zvol nové heslo, které nikdo jiný nezná.</p>
      <p v-if="mode === 'recover'">Heslo bylo resetováno. Scénáře odemkne tvůj záchranný kód, nebo heslo, které platilo předtím.</p>
      <input name="username" autocomplete="username" :value="user" hidden>
      <input v-model="old" type="password" autocomplete="current-password" :placeholder="mode === 'recover' ? 'Heslo, které ti teď přišlo' : 'Současné heslo'" required>
      <input v-if="mode === 'recover'" v-model="secret" name="recovery" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Záchranný kód nebo původní heslo" required>
      <input v-model="pw" type="password" autocomplete="new-password" placeholder="Nové heslo (aspoň 12 znaků)" required>
      <input v-model="pw2" type="password" autocomplete="new-password" placeholder="Nové heslo ještě jednou" required>
      <button :disabled="busy">{{ busy ? 'Pracuji…' : mode === 'setup' ? 'Pokračovat' : 'Uložit' }}</button>
      <button v-if="mode === 'change'" type="button" class="plain" @click="emit('cancel')">Zrušit</button>
      <button v-else type="button" class="plain" @click="emit('logout')">Odhlásit</button>
    </form>

    <form v-else @submit.prevent="finish">
      <p><b>Záchranný kód.</b> Ulož si ho mimo tohle zařízení. Když zapomeneš heslo, bez kódu scénáře nikdo neobnoví.</p>
      <output class="code">{{ created.code }}</output>
      <label><input v-model="gotCode" type="checkbox"> Kód mám uložený</label>
      <p><b>Záloha.</b> Čitelná kopie všech scénářů, i smazaných. Smazané a předchozí verze se ze serveru po zašifrování odstraní.</p>
      <button type="button" class="plain" @click="saveBackup">{{ gotBackup ? 'Záloha uložena ✓' : 'Uložit zálohu' }}</button>
      <button :disabled="busy || !gotCode || !gotBackup">{{ busy ? 'Pracuji…' : 'Zašifrovat' }}</button>
    </form>

    <p v-if="error" class="login-error">{{ error }}</p>
  </div>
</template>
