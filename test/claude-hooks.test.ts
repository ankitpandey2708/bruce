import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addHooks, hasHooks, hookEntry, isOurs, removeHooks } from '../src/lib/claude-hooks.ts'

const APP = join(tmpdir(), 'app')

test('macOS keeps its shell-form hook; Windows gets exec form: node run directly on the TypeScript hook, no shell', () => {
  const mac = hookEntry(APP, 'Stop', { platform: 'darwin' })
  assert.match(String(mac.command), /exec \/bin\/sh "\$f" stop; exit 0$/)
  assert.equal(mac.args, undefined)
  const win = hookEntry(APP, 'UserPromptSubmit', { platform: 'win32', node: 'C:\\node.exe' })
  assert.deepEqual(win, { type: 'command', command: 'C:\\node.exe', args: [join(APP, 'current', 'scripts', 'terminal-hook.ts'), 'prompt'], timeout: 15 })
  assert.equal(isOurs(win, APP), true)
  assert.equal(isOurs(mac, APP), true)
  assert.equal(isOurs({ command: 'C:\\node.exe', args: ['other.ts'] }, APP), false)
})

test('the Windows hooks are added once, found, and taken out, leaving the rest of the file as it was', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hooks-'))
  try {
    const f = join(dir, 'settings.json')
    const before = JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo theirs' }] }] } }, null, 2) + '\n'
    writeFileSync(f, before)
    const o = { platform: 'win32' as const, node: 'C:\\node.exe' }
    assert.equal(addHooks(f, APP, o), 'added')
    assert.equal(addHooks(f, APP, o), 'already')
    assert.equal(hasHooks(f, APP), true)
    assert.equal(JSON.parse(readFileSync(f, 'utf8')).hooks.Stop.length, 2)
    assert.equal(removeHooks(f, APP), 'removed')
    assert.equal(readFileSync(f, 'utf8'), before)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
