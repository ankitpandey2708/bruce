// The history helper's own logic (src/lib/history-helper.ts, was scripts/history-helper.sh): which helper goes in
// place, when one already there stays (its Full Disk Access would be lost), and what status says. cc, codesign and
// launchctl are stand-ins here; the real build runs on GitHub's Mac.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build, compile, fromPrebuilt, helperConf, statusText, type HelperConf } from '../src/lib/history-helper.ts'

const sum = (s: string | Buffer) => createHash('sha256').update(s).digest('hex')
const mac = process.platform === 'darwin'

/** A kit with the C source and a prebuilt helper made from it, installed in the usual place (~/.bruce/state). */
function kit(o: { source?: string; prebuiltFrom?: string; prebuiltSum?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'helper-')), home = join(dir, 'home'), root = join(dir, 'kit')
  mkdirSync(join(root, 'src', 'native'), { recursive: true }); mkdirSync(join(root, 'prebuilt'), { recursive: true }); mkdirSync(home, { recursive: true })
  const src = o.source ?? 'int main(void) { return 0; }\n'
  writeFileSync(join(root, 'src', 'native', 'wa-history-copy.c'), src)
  const exe = 'the prebuilt helper'
  writeFileSync(join(root, 'prebuilt', 'wa-history-copy'), exe)
  writeFileSync(join(root, 'prebuilt', 'wa-history-copy.sha256'), `${o.prebuiltSum ?? sum(exe)}  wa-history-copy\n`)
  writeFileSync(join(root, 'prebuilt', 'wa-history-copy.source-sha256'), sum(o.prebuiltFrom ?? src) + '\n')
  const c: HelperConf = { root, home, name: 'bruce', node: process.execPath, state: join(home, '.bruce', 'state'), bin: join(home, '.bruce', 'bin', 'wa-history-copy'), labelPrefix: 'local.bruce', launchdDir: join(home, '.bruce', 'launchd') }
  return { c, exe }
}
/** codesign, xcode-select and cc as asked; what was run is kept. */
const runner = (o: { signs?: boolean; tools?: boolean; builds?: boolean } = {}) => {
  const ran: string[][] = []
  const run = (cmd: string, args: string[]) => {
    ran.push([cmd, ...args])
    if (cmd.endsWith('codesign') && args[0] === '--verify') return { status: o.signs === false ? 1 : 0 }
    if (cmd.endsWith('xcode-select')) return { status: o.tools === false ? 2 : 0 }
    if (cmd === 'cc') { if (o.builds !== false) writeFileSync(args[args.indexOf('-o') + 1], 'built here'); return { status: o.builds === false ? 1 : 0 } }
    return { status: 0 }
  }
  return { run, ran }
}

test('the prebuilt helper goes in place for the usual install, checksum and signature checked', () => {
  const { c, exe } = kit(), r = runner()
  const b = fromPrebuilt(c, r.run)
  assert.equal(b?.ok, true)
  assert.equal(b?.replaced, true)
  assert.equal(readFileSync(c.bin, 'utf8'), exe)
  assert.equal(readFileSync(c.bin + '.source-sha256', 'utf8').trim(), `prebuilt ${sum(exe)}`)
  assert.ok(r.ran.some(a => a[0] === '/usr/bin/codesign' && a[1] === '--verify'))
})

test('a prebuilt helper from other source, with a wrong checksum or a bad signature is never used', () => {
  for (const [o, why, signs] of [
    [{ prebuiltFrom: 'older source' }, 'not from this source', true],
    [{ prebuiltSum: sum('something else') }, 'does not match its checksum', true],
    [{}, 'signature does not verify', false],
  ] as const) {
    const { c } = kit(o)
    const b = fromPrebuilt(c, runner({ signs }).run)
    assert.equal(b?.ok, false)
    assert.match(b!.lines.join('\n'), new RegExp(why))
    assert.throws(() => readFileSync(c.bin), 'nothing put in place')
  }
})

test('a sandbox or a kit run from its own folder compiles (the prebuilt one is for ~/.bruce/state only)', () => {
  const { c } = kit()
  assert.equal(fromPrebuilt({ ...c, state: join(c.home, 'elsewhere') }, runner().run), null)
})

test('compiling: the state folder is compiled in unless it is the default; signed with the hardened runtime; never cc without the command line tools', () => {
  const { c } = kit(), r = runner()
  assert.equal(compile(c, join(c.home, 'out'), r.run), true)
  const cc = r.ran.find(a => a[0] === 'cc')!
  assert.ok(cc.includes(`-DWA_STATE_DIR="${c.state}"`))
  assert.ok(r.ran.some(a => a[0] === 'codesign' && a.includes('runtime')))
  const d = runner()
  compile({ ...c, state: join(c.home, '.claude', 'channels', 'whatsapp') }, join(c.home, 'out2'), d.run)
  assert.ok(!d.ran.find(a => a[0] === 'cc')!.some(x => x.startsWith('-DWA_STATE_DIR')))
  const none = runner({ tools: false })
  assert.equal(compile(c, join(c.home, 'out3'), none.run), false)
  assert.ok(!none.ran.some(a => a[0] === 'cc'))
})

test('no compiler and no usable prebuilt one: says so, builds nothing', () => {
  const { c } = kit({ prebuiltFrom: 'older source' })
  const r = runner({ tools: false })
  const b = build(c, r.run)
  assert.equal(b.ok, false)
  assert.match(b.lines.join('\n'), /command line tools/)
  assert.ok(!r.ran.some(a => a[0] === 'cc'))
})

test('one built here from the same source and state folder stays (its Full Disk Access would be lost)', { skip: !mac && 'needs the execute bit (macOS)' }, () => {
  const { c } = kit({ prebuiltFrom: 'older source' })
  const first = build(c, runner().run)
  assert.equal(first.replaced, true)
  chmodSync(c.bin, 0o755)
  const r = runner(), again = build(c, r.run)
  assert.equal(again.replaced, false)
  assert.match(again.lines[0]!, /built already/)
  assert.ok(!r.ran.some(a => a[0] === 'cc'))
})

test('status in his words, and its code', () => {
  const c = { bin: '/Users/sam/.bruce/bin/wa-history-copy', name: 'bruce' }
  assert.equal(statusText(null, true, c).code, 1)
  assert.match(statusText({ ok: true, fda: true, pid: 7 }, true, c).text, /Full Disk Access: ON/)
  assert.equal(statusText({ ok: true, fda: true, pid: 7 }, true, c).code, 0)
  const off = statusText({ ok: true, fda: false, pid: 7 }, true, c)
  assert.match(off.text, /no-pop-up mode/); assert.equal(off.code, 3)
  assert.equal(statusText({ ok: true, fda: false, pid: 7 }, false, c).code, 0)
  assert.match(statusText({ ok: false, timedOut: true }, false, c).text, /bruce history-helper restart/)
  assert.match(statusText({ ok: true, fda: true, pid: 7, busyWith: 'copy', busyMs: 4000 }, true, c).text, /Busy now: copy \(4 s/)
})

test("config.env's values win over the defaults", () => {
  const h = helperConf({ root: '/k', c: { CLAUDE_WA_STATE: '/s', HELPER_BIN: '/b', LABEL_PREFIX: 'local.x', LAUNCHD_DIR: '/l' }, app: '/a', state: '/as', labelPrefix: 'local.bruce', name: 'bruce', home: '/h', node: 'node' })
  assert.deepEqual([h.state, h.bin, h.labelPrefix, h.launchdDir], ['/s', '/b', 'local.x', '/l'])
  const d = helperConf({ root: '/k', c: {}, app: '/a', state: '/as', labelPrefix: 'local.bruce', name: 'bruce', home: '/h', node: 'node' })
  assert.equal(d.state, '/as'); assert.equal(d.labelPrefix, 'local.bruce')
})
