import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deleteSecret, readSecret, saveSecret, secretRef } from '../src/platform/secrets.ts'
import { keychainItem, readKeychain } from '../src/lib/reactpick.ts'

test('a secret is named "service/account", with plain characters only', () => {
  assert.deepEqual(secretRef('bruce/token'), { service: 'bruce', account: 'token' })
  assert.deepEqual(secretRef('a.b@c/d-e_f', '/k.keychain'), { service: 'a.b@c', account: 'd-e_f', file: '/k.keychain' })
  for (const bad of ['', 'nouser', 'a/b/c', 'a b/c', 'a/"b"', '/b', 'a/']) assert.equal(secretRef(bad), null, bad)
})

test('a secret is saved in the system store, read back, replaced and deleted', { timeout: 60_000 }, () => {
  const ref = { service: `bruce-test-${process.pid}`, account: 'token' }
  try {
    assert.equal(readSecret(ref), null)
    assert.equal(saveSecret(ref, 'first-value'), true)
    assert.equal(readSecret(ref), 'first-value')
    assert.equal(saveSecret(ref, 'second-value'), true)
    assert.equal(readSecret(ref), 'second-value')
    assert.equal(deleteSecret(ref), true)
    assert.equal(readSecret(ref), null)
    assert.equal(deleteSecret(ref), false)
  } finally { deleteSecret(ref) }
})

test('a value with quotes, backslashes or line breaks is refused, not saved half-way', () => {
  const ref = { service: `bruce-test-${process.pid}`, account: 'bad' }
  for (const v of ['a"b', 'a\\b', 'a\nb', '']) assert.equal(saveSecret(ref, v), false, JSON.stringify(v))
  assert.equal(readSecret(ref), null)
})

test('the Claude token kept in the system store is read through the same layer', { timeout: 60_000 }, () => {
  const ref = { service: `bruce-test-${process.pid}`, account: 'claude' }
  const token = `sk-ant-oat01-${'x'.repeat(40)}`
  try {
    assert.equal(saveSecret(ref, token), true)
    assert.equal(readKeychain(keychainItem(`${ref.service}/${ref.account}`)!), token)
  } finally { deleteSecret(ref) }
})
