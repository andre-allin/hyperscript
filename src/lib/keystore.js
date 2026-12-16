// The unlocked data key stays on the device (IndexedDB, non-extractable CryptoKey) until logout,
// so opening the app doesn't ask for the password every time.
function run (mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('hyperscript', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('keys')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('keys', mode)
      const req = fn(tx.objectStore('keys'))
      tx.oncomplete = () => { db.close(); resolve(req.result) }
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error) }
    }
  })
}

export const loadKey = (user) => run('readonly', s => s.get(user)) // { id, key } or undefined
export const storeKey = (user, id, key) => run('readwrite', s => s.put({ id, key }, user))
export const clearKeys = () => run('readwrite', s => s.clear())
