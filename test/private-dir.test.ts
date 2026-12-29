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
      // the user and SYSTEM, and nobody else but Administrators (an elevated admin's own folders list them; they can
      // take any file anyway): never Users, Authenticated Users, Everyone or a sandbox group
      const allowed = new Set(['S-1-5-18', 'S-1-5-32-544', userSid()])
      for (const p of [dir, join(dir, 'token')]) {
        const a = accessList(p)
        assert.ok(a.sids.includes(userSid()) && a.sids.includes('S-1-5-18'), `${p}: ${a.sids}`)
        assert.deepEqual(a.sids.filter(s => !allowed.has(s)), [], `${p}: ${a.sids}`)
      }
      assert.equal(accessList(dir).inherited, false)
    } else {
      assert.equal(statSync(dir).mode & 0o777, 0o700)
    }
    makePrivate(dir) // again: no change, no error
  } finally { rmSync(top, { recursive: true, force: true }) }
})
