import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

// Every module loads on this system with this node: a part that runs a Mac-only command as it loads, a missing package
// or a file that does not parse fails here (scripts/start-check.ts is also what an update runs before it switches).
test('all of the code loads on this system', () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/start-check.ts')], {
    cwd: ROOT, encoding: 'utf8', timeout: 90_000, env: { ...process.env, CLAUDE_WA_NO_CONFIG: '1' },
  })
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`)
  assert.match(r.stdout, /^ok: \d+ files load$/m)
})
