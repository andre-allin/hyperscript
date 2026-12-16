// End-to-end encryption. Scripts are encrypted in the browser with a random data key.
// The server only keeps that key wrapped twice: by the password and by a recovery code.
//   password → PBKDF2 → HKDF ─┬→ auth: what is sent to the server instead of the password
//                             └→ kek:  unwraps the data key, never leaves the browser
// Needs a secure context (https or localhost). Pure, tested.

export const PREFIX = 'HSENC1:'
export const isEncrypted = (text) => text.startsWith(PREFIX)

const ITERATIONS = 600000
const enc = new TextEncoder()
const dec = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function b64 (bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(s)
}
const unb64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0))
const random = (n) => crypto.getRandomValues(new Uint8Array(n))
const aesKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])

async function hkdf (secret, info) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: enc.encode(info) }, key, 256))
}

// Everything is bound to its user and purpose (additional data), so the server can't swap pieces around.
async function seal (key, bytes, context) {
  const iv = random(12)
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(context) }, key, bytes))
  const all = new Uint8Array(12 + ct.length)
  all.set(iv)
  all.set(ct, 12)
  return b64(all)
}

async function unseal (key, sealed, context) {
  const all = unb64(sealed)
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: all.subarray(0, 12), additionalData: enc.encode(context) }, key, all.subarray(12)))
}

// --- password and recovery code ---
export async function derive (user, password) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits'])
  const master = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('hyperscript:v1:' + user), iterations: ITERATIONS }, base, 256))
  return { auth: b64(await hkdf(master, 'auth')), kek: await aesKey(await hkdf(master, 'kek')) }
}

// 130 random bits without look-alike letters: ABCDE-FGHJK-…
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const newCode = () => [...random(26)].map((b, i) => (i && i % 5 === 0 ? '-' : '') + ALPHABET[b & 31]).join('')
const cleanCode = (code) => code.toUpperCase().replace(/[OIL]/g, c => c === 'O' ? '0' : '1').replace(/[^0-9A-Z]/g, '')
const codeKey = async (code) => aesKey(await hkdf(enc.encode(cleanCode(code)), 'recovery'))

// --- data key --- `keys` = what the server stores; `raw` = the data key, only ever in memory
export async function createVault (user, password) {
  const raw = random(32)
  const code = newCode()
  const { auth, kek } = await derive(user, password)
  const keys = {
    v: 1,
    id: b64(random(12)),
    password: await seal(kek, raw, 'password:' + user),
    recovery: await seal(await codeKey(code), raw, 'recovery:' + user)
  }
  return { raw, code, auth, keys }
}

export const unlock = (user, keys, kek) => unseal(kek, keys.password, 'password:' + user)
export const unlockWithCode = async (user, keys, code) => unseal(await codeKey(code), keys.recovery, 'recovery:' + user)

// Same data key and recovery code under a new password
export async function rewrap (user, keys, raw, password) {
  const { auth, kek } = await derive(user, password)
  return { auth, keys: { ...keys, password: await seal(kek, raw, 'password:' + user) } }
}

export const dataKey = aesKey // not extractable, so it can be stored on the device but not read out

// --- scripts ---
export const encryptText = async (key, user, text) => PREFIX + await seal(key, enc.encode(text), 'text:' + user)
export const decryptText = async (key, user, text) => dec.decode(await unseal(key, text.slice(PREFIX.length), 'text:' + user))
