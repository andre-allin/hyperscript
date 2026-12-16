import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as v from './vault.js'

test('vault: password, recovery code, password change', async () => {
  const { raw, code, auth, keys } = await v.createVault('eva', 'dlouhé heslo evy')
  const key = await v.dataKey(raw)
  const text = '﻿Titul\n\nPAGE\nŽluťoučký kůň 🐎\r\n'
  const sealed = await v.encryptText(key, 'eva', text)
  assert.ok(v.isEncrypted(sealed))
  assert.notEqual(sealed, await v.encryptText(key, 'eva', text))
  assert.equal(await v.decryptText(key, 'eva', sealed), text)

  const d = await v.derive('eva', 'dlouhé heslo evy')
  assert.equal(d.auth, auth)
  assert.deepEqual(await v.unlock('eva', keys, d.kek), raw)
  assert.deepEqual(await v.unlockWithCode('eva', keys, code.toLowerCase().replace(/-/g, ' ')), raw)

  const next = await v.rewrap('eva', keys, raw, 'úplně jiné heslo')
  await assert.rejects(v.unlock('eva', next.keys, d.kek))
  assert.deepEqual(await v.unlock('eva', next.keys, (await v.derive('eva', 'úplně jiné heslo')).kek), raw)
  assert.deepEqual(await v.unlockWithCode('eva', next.keys, code), raw)
})

test('vault: wrong password, other user, damaged data are rejected', async () => {
  const { raw, keys } = await v.createVault('eva', 'dlouhé heslo evy')
  const key = await v.dataKey(raw)
  const sealed = await v.encryptText(key, 'eva', 'x'.repeat(300000))
  await assert.rejects(v.unlock('eva', keys, (await v.derive('eva', 'špatné heslo')).kek))
  await assert.rejects(v.unlockWithCode('eva', keys, 'AAAAA-AAAAA'))
  await assert.rejects(v.decryptText(key, 'bob', sealed))
  await assert.rejects(v.decryptText(key, 'eva', sealed.slice(0, -8) + 'AAAAAAA='))
  assert.equal((await v.decryptText(key, 'eva', sealed)).length, 300000)
})
