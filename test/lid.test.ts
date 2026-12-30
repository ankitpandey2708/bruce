// The lid shut on a Windows laptop while keep-awake is on (src/platform/lid.ts), with a stand-in for powercfg:
// nothing here changes this computer's real power settings.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LID_FILE, lidFor, lidNow, type Run } from '../src/platform/lid.ts'
import { AWAKE_HOURS, KEEP_AWAKE_FILE, KeepAwake, awakeEndingWin, awakeHours, awakeOn, awakeOnWin, awakeWords, clockWords, readSwitch } from '../src/lib/mac.ts'

/** A stand-in powercfg: the lid and the three idle timers, on the charger (ac) and on battery (dc), every call noted.
 *  `lid: false` = powercfg says nothing of any of them; `timers` = the timers' seconds (300 unless said). */
function fakePowercfg(start: number, o: { lid?: boolean; failSet?: boolean; dc?: number; timers?: number; locked?: number } = {}) {
  const t = o.timers ?? 300, vals: Record<string, { ac: number; dc: number }> = {
    LIDACTION: { ac: start, dc: o.dc ?? start }, VIDEOIDLE: { ac: t, dc: t }, STANDBYIDLE: { ac: t, dc: t }, VIDEOCONLOCK: { ac: o.locked ?? 30, dc: o.locked ?? 30 },
  }
  const hex = (n: number) => '0x' + n.toString(16).padStart(8, '0')
  const calls: string[][] = []
  const run: Run = args => {
    calls.push(args)
    const v = vals[args[3]]
    if (args[0] === '/qh') {
      if (o.lid === false || !v) return { status: 0, stdout: 'Power Scheme GUID: 381b  (Balanced)\n  Subgroup GUID: 4f97  (Power buttons and lid)\n' }
      if (args[3] === 'LIDACTION') return { status: 0, stdout: `    Power Setting GUID: 5ca8  (Lid close action)\n      Possible Setting Index: 000\n      Possible Setting Index: 001\n    Current AC Power Setting Index: ${hex(v.ac)}\n    Current DC Power Setting Index: ${hex(v.dc)}\n` }
      return { status: 0, stdout: `    Power Setting GUID: 29f6  (Sleep after)\n      Minimum Possible Setting: 0x00000000\n      Maximum Possible Setting: 0xffffffff\n      Possible Settings increment: 0x00000001\n      Possible Settings units: Seconds\n    Current AC Power Setting Index: ${hex(v.ac)}\n    Current DC Power Setting Index: ${hex(v.dc)}\n` }
    }
    if (args[0] === '/setacvalueindex') { if (o.failSet) return { status: 1, stdout: '' }; v.ac = Number(args[4]); return { status: 0, stdout: '' } }
    if (args[0] === '/setdcvalueindex') { if (o.failSet) return { status: 1, stdout: '' }; v.dc = Number(args[4]); return { status: 0, stdout: '' } }
    return { status: 0, stdout: '' }
  }
  return { run, calls, ac: () => vals.LIDACTION.ac, dc: () => vals.LIDACTION.dc, val: (k: string) => vals[k] }
}
const dir = () => mkdtempSync(join(tmpdir(), 'lid-'))
const win = (run: Run) => ({ platform: 'win32' as const, run })

test('keep-awake on: closing the lid does nothing, plugged in or on battery, and what it did is kept; off puts it back', () => {
  const d = dir(), p = fakePowercfg(1, { dc: 2 })
  try {
    assert.equal(lidFor(true, d, win(p.run)), 'set')
    assert.equal(p.ac(), 0)
    assert.equal(p.dc(), 0, 'on battery too, as lfg (pmset -a)')
    const kept = JSON.parse(readFileSync(join(d, LID_FILE), 'utf8'))
    assert.deepEqual(kept.lid, { ac: 1, dc: 2 })
    assert.ok(p.calls.some(c => c[0] === '/setactive'), 'the change applies now, not at the next plan switch')
    assert.equal(lidFor(false, d, win(p.run)), 'restored')
    assert.equal(p.ac(), 1)
    assert.equal(p.dc(), 2)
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
    assert.equal(p.calls.filter(c => c[0] === '/setacvalueindex' && c[3] === 'LIDACTION').length, 0)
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

test('the idle timers too: screen off, sleep and the lock screen go to never, on the charger and on battery, and come back as they were', () => {
  const d = dir(), p = fakePowercfg(1, { timers: 300, locked: 30 })
  try {
    assert.equal(lidFor(true, d, win(p.run)), 'set')
    for (const k of ['VIDEOIDLE', 'STANDBYIDLE', 'VIDEOCONLOCK']) assert.deepEqual(p.val(k), { ac: 0, dc: 0 }, k + ' never')
    const kept = JSON.parse(readFileSync(join(d, LID_FILE), 'utf8'))
    assert.deepEqual([kept.screen, kept.sleep, kept.locked], [{ ac: 300, dc: 300 }, { ac: 300, dc: 300 }, { ac: 30, dc: 30 }], 'the range values are not read as the current ones')
    assert.equal(lidFor(false, d, win(p.run)), 'restored')
    assert.deepEqual([p.val('VIDEOIDLE'), p.val('STANDBYIDLE'), p.val('VIDEOCONLOCK')], [{ ac: 300, dc: 300 }, { ac: 300, dc: 300 }, { ac: 30, dc: 30 }])
    assert.equal(p.ac(), 1)
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('a keep-awake 0.1.16 to 0.1.19 started (the lid only kept): the next minute adds the timers, and off puts back both', () => {
  const d = dir(), p = fakePowercfg(0, { dc: 0 })
  try {
    writeFileSync(join(d, LID_FILE), JSON.stringify({ ac: 1, dc: 1, at: '2026-12-30T11:18:14Z' }))
    assert.equal(lidFor(true, d, win(p.run)), 'set', 'the run that is on gets the timers too')
    assert.deepEqual(p.val('STANDBYIDLE'), { ac: 0, dc: 0 })
    assert.deepEqual(JSON.parse(readFileSync(join(d, LID_FILE), 'utf8')).lid, { ac: 1, dc: 1 }, 'what the lid did before is still kept, not today\'s nothing')
    const n = p.calls.length
    assert.equal(lidFor(true, d, win(p.run)), 'kept')
    assert.equal(p.calls.length, n)
    assert.equal(lidFor(false, d, win(p.run)), 'restored')
    assert.deepEqual([p.ac(), p.dc()], [1, 1])
    assert.deepEqual(p.val('STANDBYIDLE'), { ac: 300, dc: 300 })
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('"keep my PC awake" and "let my PC sleep" are the keep-awake words too', () => {
  assert.equal(awakeWords('keep my PC awake'), 'on')
  assert.equal(awakeWords('Let my PC sleep.'), 'off')
  assert.equal(awakeWords('stop keeping my pc awake'), 'off')
  assert.equal(awakeWords('keep my Mac awake'), 'on')
})

test('what 0.1.16 kept (the charger only) is put back as it was, and battery is left alone', () => {
  const d = dir(), p = fakePowercfg(0, { dc: 1 })
  try {
    writeFileSync(join(d, LID_FILE), JSON.stringify({ ac: 1, at: '2026-12-30T10:00:00Z' }))
    assert.equal(lidFor(false, d, win(p.run)), 'restored')
    assert.deepEqual([p.ac(), p.dc()], [1, 1])
    assert.equal(p.calls.filter(c => c[0] === '/setdcvalueindex').length, 0)
  } finally { rmSync(d, { recursive: true, force: true }) }
})

const H = 3_600_000, T0 = Date.parse('2026-12-30T12:00:00Z')

test('Windows keep-awake is on for 3 hours, or the hours given; saying it again never cuts a longer run short', () => {
  const d = dir()
  try {
    assert.equal(Date.parse(awakeOn(d, AWAKE_HOURS, T0, 'win32')!), T0 + 3 * H)
    assert.equal(Date.parse(awakeOn(d, 6, T0, 'win32')!), T0 + 6 * H, 'longer: taken')
    assert.equal(Date.parse(awakeOn(d, 1, T0 + H, 'win32')!), T0 + 6 * H, 'shorter: the longer end stays')
    assert.equal(Date.parse(awakeOn(d, 500, T0, 'win32')!), T0 + 72 * H, 'at most 72 hours')
    assert.equal(awakeOn(d, 3, T0, 'darwin'), undefined, 'a Mac: no end (lfg is for its lid)')
    assert.equal(readSwitch(d, KEEP_AWAKE_FILE).until, undefined)
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('once its time has passed, keep-awake ends by itself: the switch off, the lid back, the hold let go, her told once', () => {
  const d = dir()
  let now = T0, ended = 0
  const lids: boolean[] = [], killed: string[] = []
  const fakeChild = () => { const c: any = { exitCode: null, on: () => c, kill: (s: string) => { killed.push(s); c.exitCode = 0 } }; return c }
  const ka = new KeepAwake({ stateDir: d, platform: 'win32', now: () => now, lid: on => { lids.push(on) }, spawnFn: (() => fakeChild()) as any })
  ka.onEnded = () => { ended++ }
  try {
    awakeOn(d, 3, T0, 'win32')
    assert.equal(ka.sync(), true); assert.equal(ka.holding, true)
    now = T0 + 3 * H - 60_000
    assert.equal(ka.sync(), true, 'a minute before the end: still on')
    now = T0 + 3 * H
    assert.equal(ka.sync(), false)
    assert.equal(readSwitch(d, KEEP_AWAKE_FILE).on, false)
    assert.deepEqual(lids, [true, true, false], 'the lid is put back at the end')
    assert.deepEqual(killed, ['SIGTERM'], 'the hold is let go')
    assert.equal(ended, 1)
    ka.sync()
    assert.equal(ended, 1, 'told once')
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('a keep-awake switched on before it had an end (0.1.16) gets 3 hours from now', () => {
  const d = dir()
  try {
    writeFileSync(join(d, KEEP_AWAKE_FILE), JSON.stringify({ on: true, at: '2026-12-30T09:00:00Z' }))
    const ka = new KeepAwake({ stateDir: d, platform: 'win32', now: () => T0, lid: () => {}, spawnFn: (() => ({ exitCode: null, on() { return this }, kill() {} })) as any })
    assert.equal(ka.sync(), true)
    assert.equal(Date.parse(readSwitch(d, KEEP_AWAKE_FILE).until!), T0 + 3 * H)
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('her words: how long, and the reply says until when', () => {
  assert.equal(awakeWords('keep my PC awake for 6 hours'), 'on')
  assert.equal(awakeHours('keep my PC awake for 6 hours'), 6)
  assert.equal(awakeHours('Keep my pc awake for 2h please.'), 2)
  assert.equal(awakeHours('keep my PC awake'), undefined)
  const local = new Date(2026, 11, 30, 15, 0), until = new Date(2026, 11, 30, 18, 0).toISOString()
  assert.equal(clockWords(until, local.getTime()), '18:00')
  assert.equal(clockWords(new Date(2026, 11, 31, 1, 30).toISOString(), local.getTime()), '01:30 tomorrow')
  assert.match(awakeOnWin(until, local.getTime()), /until 18:00, with the lid shut too, plugged in or on battery/)
})

test('10 minutes before the end, one heads-up (not again after a restart), and none for a run shorter than that', () => {
  const d = dir()
  let now = T0
  const said: string[] = []
  const make = () => { const k = new KeepAwake({ stateDir: d, platform: 'win32', now: () => now, lid: () => {}, spawnFn: (() => ({ exitCode: null, on() { return this }, kill() {} })) as any }); k.onEnding = u => { said.push(u) }; return k }
  try {
    writeFileSync(join(d, KEEP_AWAKE_FILE), JSON.stringify({ on: true, at: new Date(T0).toISOString(), until: new Date(T0 + 3 * H).toISOString() }))
    const ka = make()
    now = T0 + 3 * H - 11 * 60_000; ka.sync()
    assert.equal(said.length, 0, '11 minutes before: nothing yet')
    now = T0 + 3 * H - 10 * 60_000; ka.sync()
    assert.deepEqual(said, [new Date(T0 + 3 * H).toISOString()])
    now += 60_000; make().sync()
    assert.equal(said.length, 1, 'a restarted bridge does not say it again')
    // a later end (she kept it going): a new heads-up for that one
    writeFileSync(join(d, KEEP_AWAKE_FILE), JSON.stringify({ ...readSwitch(d, KEEP_AWAKE_FILE), until: new Date(T0 + 6 * H).toISOString() }))
    now = T0 + 6 * H - 5 * 60_000; make().sync()
    assert.equal(said.length, 2)
    // a 5-minute run: no 10-minute warning
    writeFileSync(join(d, KEEP_AWAKE_FILE), JSON.stringify({ on: true, at: new Date(now).toISOString(), until: new Date(now + 5 * 60_000).toISOString() }))
    make().sync()
    assert.equal(said.length, 2)
    assert.match(awakeEndingWin(new Date(2026, 11, 30, 18, 40).toISOString(), new Date(2026, 11, 30, 18, 30).getTime()), /at 18:40.*keep my PC awake for 3 hours/)
  } finally { rmSync(d, { recursive: true, force: true }) }
})
