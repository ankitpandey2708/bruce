import { test } from 'node:test'
import assert from 'node:assert/strict'
import { claudeCommand } from '../scripts/signals.ts'

const FLAG = '--dangerously-load-development-channels server:whatsapp'

test('claudeCommand skips the Mac shells that carry the same arguments', () => {
  const rows = [
    { pid: 10, ppid: 1, command: `/bin/zsh /kit/scripts/run-session.ts` },
    { pid: 11, ppid: 10, command: `/opt/homebrew/bin/claude ${FLAG}` },
    { pid: 12, ppid: 11, command: `/bin/sh -c claude ${FLAG}` },
  ]
  assert.equal(claudeCommand(rows, 1), `/opt/homebrew/bin/claude ${FLAG}`)
})

test('claudeCommand skips the Windows wrappers (cmd from claude.cmd, PowerShell, conhost)', () => {
  const rows = [
    { pid: 20, ppid: 1, command: `"C:\\Program Files\\nodejs\\node.exe" C:\\kit\\scripts\\run-session.ts` },
    { pid: 21, ppid: 20, command: `C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd ${FLAG}` },
    { pid: 22, ppid: 21, command: `C:\\WINDOWS\\system32\\cmd.exe /d /s /c "claude ${FLAG}"` },
    { pid: 23, ppid: 22, command: `"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js ${FLAG}` },
    { pid: 24, ppid: 23, command: `"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "echo ${FLAG}"` },
    { pid: 25, ppid: 23, command: `\\??\\C:\\WINDOWS\\system32\\conhost.exe 0x4 ${FLAG}` },
  ]
  assert.match(claudeCommand(rows, 1) ?? '', /claude-code\\cli\.js/)
})

test('Windows network reachability reads True/False, and anything else is unknown', async () => {
  const { parseWinReachable } = await import('../scripts/signals.ts')
  assert.equal(parseWinReachable('True\r\n'), true)
  assert.equal(parseWinReachable('False'), false)
  assert.equal(parseWinReachable(null), null)
  assert.equal(parseWinReachable('Error'), null)
})

test('the network check answers on this computer', { timeout: 60_000 }, async () => {
  const { networkReachable } = await import('../scripts/signals.ts')
  assert.notEqual(networkReachable(), null)
})
