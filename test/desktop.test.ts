import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { keepAwakeCommand } from '../src/platform/keepAwake.ts'
import { bootTime, parseWinPresence, winPresence } from '../src/platform/presence.ts'
import { notifyCommand } from '../src/platform/notify.ts'
import { isAlive } from '../src/platform/processes.ts'

const WIN = process.platform === 'win32'
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

test('keep-awake is caffeinate on macOS and a sleep request on Windows, both tied to one process', () => {
  assert.deepEqual(keepAwakeCommand(42, 'darwin'), ['/usr/bin/caffeinate', ['-s', '-w', '42']])
  const [cmd, args] = keepAwakeCommand(42, 'win32')
  assert.equal(cmd, 'powershell.exe')
  assert.match(args.at(-1)!, /SetThreadExecutionState\(0x80000003\)/)
  assert.match(args.at(-1)!, /Wait-Process -Id 42\b/)
})

test('the keep-awake holder ends by itself when the process it holds for ends', { skip: !WIN && 'the Windows holder', timeout: 60_000 }, async () => {
  const owner = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'ignore' })
  const [cmd, args] = keepAwakeCommand(owner.pid!)
  const holder = spawn(cmd, args, { stdio: 'ignore', windowsHide: true })
  await sleep(2500)
  assert.equal(isAlive(holder.pid!), true, 'held while its owner lives')
  await new Promise(r => owner.on('exit', r))
  const end = Date.now() + 15_000
  while (isAlive(holder.pid!) && Date.now() < end) await sleep(200)
  assert.equal(isAlive(holder.pid!), false, 'gone once its owner ended')
})

test('the Windows presence answer is read, and anything else is no answer', () => {
  assert.deepEqual(parseWinPresence('{"console":true,"locked":false,"idle":12.7}'), { onConsole: true, locked: false, idleS: 12 })
  assert.deepEqual(parseWinPresence('{"console":false,"locked":true,"idle":null}'), { onConsole: false, locked: true, idleS: null })
  assert.equal(parseWinPresence('oops'), null)
  assert.equal(parseWinPresence('{"console":"yes"}'), null)
})

test('Windows presence reads this session', { skip: !WIN && 'Windows only', timeout: 60_000 }, async () => {
  const p = await winPresence()
  assert.ok(p, 'an answer')
  assert.equal(typeof p.onConsole, 'boolean')
  assert.equal(typeof p.locked, 'boolean')
  assert.ok(p.idleS == null || p.idleS >= 0)
})

test('the start time is in the past and the same twice', { timeout: 60_000 }, async () => {
  const a = await bootTime(), b = await bootTime()
  assert.ok(a && a > 1_600_000_000 && a <= Date.now() / 1000, String(a))
  assert.equal(a, b)
})

test('a notification never puts its words inside the script it runs', () => {
  const w = notifyCommand('Bruce"; Remove-Item x', 'a $(evil) `b`', 'win32')
  assert.ok(!w.args.join(' ').includes('Remove-Item x'))
  assert.ok(!w.args.join(' ').includes('$(evil)'))
  assert.equal(w.env!.BRUCE_NOTE_TITLE, 'Bruce"; Remove-Item x')
  const m = notifyCommand('T', 'x', 'darwin')
  assert.deepEqual(m.args.slice(-2), ['T', 'x']) // osascript reads them as arguments, never as script
})
