import { test } from 'node:test'
import assert from 'node:assert/strict'
import { closeChrome } from '../src/platform/chrome.ts'

// The test that started the machine's own Chrome or Edge and closed it is gone: it hung or passed with whatever browser
// version the machine had, so its result said more about the machine than about Bruce.
test('closing a browser that is not there says no', async () => {
  assert.equal(await closeChrome(1), false)
})
