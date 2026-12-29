import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accessList, makePrivate, userSid } from '../src/platform/privateDir.ts'

test('the state folder is private: only its owner (and on Windows SYSTEM) gets in, nothing inherited', () => {
  const top = mkdtempSync(join(tmpdir(), 'bruce-private-'))
  try {
    const dir = join(top, 'state')
    makePrivate(dir)
    writeFileSync(join(dir, 'token'), 'x')
    if (process.platform === 'win32') {
      assert.deepEqual(accessList(dir), { sids: ['S-1-5-18', userSid()].sort(), inherited: false })
      const file = accessList(join(dir, 'token')) // a file made inside gets the folder's two entries, nothing else
      assert.deepEqual(file.sids, ['S-1-5-18', userSid()].sort())
    } else {
      assert.equal(statSync(dir).mode & 0o777, 0o700)
    }
    makePrivate(dir) // again: no change, no error
  } finally { rmSync(top, { recursive: true, force: true }) }
})
