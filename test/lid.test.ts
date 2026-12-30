// The lid shut on a Windows laptop while keep-awake is on (src/platform/lid.ts), with a stand-in for powercfg:
// nothing here changes this computer's real power settings.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LID_FILE, lidFor, lidNow, type Run } from '../src/platform/lid.ts'
import { awakeWords } from '../src/lib/mac.ts'

/** A stand-in powercfg: one lid value, every call noted. `lid: false` = this PC has no lid at all. */
function fakePowercfg(start: number, o: { lid?: boolean; failSet?: boolean } = {}) {
  let ac = start
  const calls: string[][] = []
  const run: Run = args => {
    calls.push(args)
    if (args[0] === '/qh') {
      if (o.lid === false) return { status: 0, stdout: 'Power Scheme GUID: 381b  (Balanced)\n  Subgroup GUID: 4f97  (Power buttons and lid)\n' }
      return { status: 0, stdout: `    Power Setting GUID: 5ca8  (Lid close action)\n      Possible Setting Index: 000\n      Possible Setting Index: 001\n    Current AC Power Setting Index: 0x0000000${ac}\n    Current DC Power Setting Index: 0x00000001\n` }
    }
    if (args[0] === '/setacvalueindex') { if (o.failSet) return { status: 1, stdout: '' }; ac = Number(args[4]); return { status: 0, stdout: '' } }
    return { status: 0, stdout: '' }
  }
  return { run, calls, ac: () => ac }
}
const dir = () => mkdtempSync(join(tmpdir(), 'lid-'))
const win = (run: Run) => ({ platform: 'win32' as const, run })

test('keep-awake on: closing the lid does nothing while plugged in, and what it did is kept; off puts it back', () => {
  const d = dir(), p = fakePowercfg(1)
  try {
    assert.equal(lidFor(true, d, win(p.run)), 'set')
    assert.equal(p.ac(), 0)
    assert.equal(JSON.parse(readFileSync(join(d, LID_FILE), 'utf8')).ac, 1)
    assert.ok(p.calls.some(c => c[0] === '/setactive'), 'the change applies now, not at the next plan switch')
    assert.equal(lidFor(false, d, win(p.run)), 'restored')
    assert.equal(p.ac(), 1)
    assert.equal(existsSync(join(d, LID_FILE)), false)
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('every minute: nothing runs once it is set, and a restart does not overwrite what the lid did before', () => {
  const d = dir(), p = fakePowercfg(2)
  try {
    lidFor(true, d, win(p.run))
    const n = p.calls.length
    assert.equal(lidFor(true, d, win(p.run)), 'kept')
    assert.equal(p.calls.length, n, 'no powercfg run while it stays on')
    assert.equal(lidFor(false, d, win(p.run)), 'restored')
    assert.equal(p.ac(), 2, 'hibernate comes back, not sleep')
    assert.equal(lidFor(false, d, win(p.run)), 'none', 'off again changes nothing')
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('the lid already doing nothing stays so, and off leaves it as the person had it', () => {
  const d = dir(), p = fakePowercfg(0)
  try {
    assert.equal(lidFor(true, d, win(p.run)), 'set')
    assert.equal(p.calls.filter(c => c[0] === '/setacvalueindex').length, 0)
    assert.equal(lidFor(false, d, win(p.run)), 'restored')
    assert.equal(p.ac(), 0)
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('no lid, a Mac, or powercfg refusing: nothing is changed or kept', () => {
  const d = dir()
  try {
    const none = fakePowercfg(1, { lid: false })
    assert.equal(lidNow(none.run), null)
    assert.equal(lidFor(true, d, win(none.run)), 'none')
    const mac = fakePowercfg(1)
    assert.equal(lidFor(true, d, { platform: 'darwin', run: mac.run }), 'none')
    assert.equal(mac.calls.length, 0)
    const refuses = fakePowercfg(1, { failSet: true })
    assert.equal(lidFor(true, d, win(refuses.run)), 'none')
    assert.equal(existsSync(join(d, LID_FILE)), false, 'not kept, so a later try reads the lid afresh')
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('"keep my PC awake" and "let my PC sleep" are the keep-awake words too', () => {
  assert.equal(awakeWords('keep my PC awake'), 'on')
  assert.equal(awakeWords('Let my PC sleep.'), 'off')
  assert.equal(awakeWords('stop keeping my pc awake'), 'off')
  assert.equal(awakeWords('keep my Mac awake'), 'on')
})
