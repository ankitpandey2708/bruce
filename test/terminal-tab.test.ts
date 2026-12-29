// Agents found by their process (Gemini CLI, Cursor's CLI, Antigravity) and typing into their terminal: the parts
// that differ on Windows, where there is no ps, lsof or Terminal.app scripting.

import test from 'node:test'
import assert from 'node:assert/strict'
import { cliOf, procsFromRows, typeIntoTab, type ProcInfo } from '../src/lib/terminal-tab.ts'

const p = (comm: string, args: string): ProcInfo => ({ pid: 1, pgid: 1, tpgid: 1, tty: 'ttys001', comm, args })

test('Gemini CLI and Cursor\'s CLI are known on Windows too (node.exe, backslash paths)', () => {
  assert.equal(cliOf(p('C:\\Program Files\\nodejs\\node.exe', '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\Sam\\AppData\\Roaming\\npm\\node_modules\\@google\\gemini-cli\\dist\\index.js')), 'gemini')
  assert.equal(cliOf(p('C:\\Users\\Sam\\AppData\\Local\\cursor-agent\\cursor-agent.exe', 'cursor-agent.exe')), 'cursor')
  assert.equal(cliOf(p('/opt/homebrew/bin/node', '/opt/homebrew/bin/node /opt/homebrew/lib/node_modules/@google/gemini-cli/dist/index.js')), 'gemini')
  assert.equal(cliOf(p('C:\\Program Files\\nodejs\\node.exe', 'node.exe C:\\code\\gemini.js')), null)
})

test('Windows\'s process rows become the same process list: each counts as in front of its own console', () => {
  const procs = procsFromRows([{ pid: 42, ppid: 7, command: '"C:\\Program Files\\nodejs\\node.exe" C:\\x\\index.js --yolo' }])
  assert.equal(procs.length, 1)
  assert.equal(procs[0]!.pid, 42)
  assert.equal(procs[0]!.comm, 'C:\\Program Files\\nodejs\\node.exe')
  assert.match(procs[0]!.args, /index\.js --yolo$/)
  assert.ok(procs[0]!.tty !== '??' && procs[0]!.pgid === procs[0]!.tpgid)
})

test('typing into a terminal tab on Windows says plainly that it can\'t, and types nothing', { skip: process.platform !== 'win32' && 'Windows words' }, async () => {
  let typed = false
  const r = await typeIntoTab(42, 'hello', 'Gemini CLI code', () => ({ status: 0, stdout: '', stderr: '' }), async () => { typed = true; return { status: 0, stdout: 'typed', stderr: '' } })
  assert.equal(r.ok, false)
  assert.match((r as { why: string }).why, /Windows/)
  assert.equal(typed, false)
})
