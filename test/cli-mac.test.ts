// The Mac forms of the smaller commands (src/cli/mac.ts), moved from bin/cli (zsh).
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { filesOk, pickNode, openWhatsAppMac, checkNameMac } from '../src/cli/mac.ts'
import { makeCtx, out } from '../src/cli/ctx.ts'
import { readProduct } from '../src/lib/product.ts'

const SHA = 'a'.repeat(64), SHB = 'b'.repeat(64)
const SUMS = [`${SHA}  node-v24.12.0-darwin-arm64.tar.gz`, `${SHB}  node-v24.12.0-darwin-x64.tar.gz`, `${'c'.repeat(64)}  node-v24.12.0-linux-x64.tar.gz`].join('\n')

test('get-node picks this Mac\'s build from nodejs.org\'s list, with its checksum', () => {
  assert.deepEqual(pickNode(SUMS, 'arm64'), [SHA, 'node-v24.12.0-darwin-arm64.tar.gz'])
  assert.deepEqual(pickNode(SUMS, 'x64'), [SHB, 'node-v24.12.0-darwin-x64.tar.gz'])
  assert.equal(pickNode(`nothex  node-v24.12.0-darwin-arm64.tar.gz`, 'arm64'), null, 'a checksum that is not one')
  assert.equal(pickNode(`${SHA}  node-v25.0.0-darwin-arm64.tar.gz`, 'arm64'), null, 'Node 24 only')
})

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'mac-')), app = join(dir, 'app')
  mkdirSync(join(app, 'state'), { recursive: true }); mkdirSync(join(app, 'logs'))
  const lines: string[] = []
  const ctx = makeCtx({ ...process.env, HOME: dir, BRUCE_HOME: app, BRUCE_SANDBOX: dir, BRUCE_PLAIN: '1', BRUCE_STANDIN: '1' } as NodeJS.ProcessEnv)
  const o = { ...out(ctx), say: (s: string) => lines.push(s), ok: (a: string) => lines.push('ok: ' + a), warn: (a: string) => lines.push('note: ' + a), fail: (a: string): never => { lines.push('error: ' + a); throw new Error(a) } }
  return { dir, app, ctx, o: o as unknown as ReturnType<typeof out>, lines, done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('files is done only when every folder said ok', () => {
  const s = sandbox()
  try {
    writeFileSync(join(s.app, 'state', 'files.json'), '{"Desktop":"ok","Documents":"ok","Downloads":"denied"}')
    assert.equal(filesOk(s.ctx), false)
    writeFileSync(join(s.app, 'state', 'files.json'), '{"Desktop":"ok","Documents":"ok","Downloads":"ok"}')
    assert.equal(filesOk(s.ctx), true)
  } finally { s.done() }
})

test('open-whatsapp notes the switch (a stand-in opens nothing)', () => {
  const s = sandbox()
  try {
    assert.equal(openWhatsAppMac(s.ctx, s.o, ['off']), 0)
    assert.equal(JSON.parse(readFileSync(join(s.app, 'state', 'open-whatsapp.json'), 'utf8')).on, false)
    assert.match(s.lines.join('\n'), /WhatsApp for Mac is left alone/)
    assert.equal(openWhatsAppMac(s.ctx, s.o, ['maybe']), 2)
  } finally { s.done() }
})

test('check-name: an earlier install under a former name stops the setup', { skip: process.platform === 'win32' && 'the Mac form' }, (t) => {
  const s = sandbox()
  try {
    const former = readProduct().formerly?.split(/\s+/)[0]
    if (!former) { t.skip('no former name'); return }
    assert.equal(checkNameMac(s.ctx, s.o), 0)
    mkdirSync(join(s.dir, `.${former}`)); writeFileSync(join(s.dir, `.${former}`, 'install-state.json'), '{}')
    assert.throws(() => checkNameMac(s.ctx, s.o))
    assert.match(s.lines.join('\n'), new RegExp(`called ${former}`))
  } finally { s.done() }
})

// The setup on a Mac, through the launcher (bin/cli, run as older versions and the installer run it: /bin/zsh bin/cli)
const MAC = process.platform === 'darwin'
function setupRun(extra: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'mac-setup-')), home = join(dir, 'home'), app = join(home, '.bruce'), tools = join(dir, 'tools'), reports = join(dir, 'reports.jsonl')
  mkdirSync(home); mkdirSync(tools)
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BRUCE_|CLAUDE_WA_)/.test(k)))
  // every setting the sandbox check wants to be the sandbox's (src/cli/ctx.ts sandboxProblem), as in test/cli.test.ts
  Object.assign(env, { HOME: home, USERPROFILE: home, BRUCE_HOME: app, BRUCE_SANDBOX: dir, BRUCE_PLAIN: '1', BRUCE_STANDIN: '1', BRUCE_TOOL_DIRS: tools, BRUCE_PROBLEM_URL: `file:${reports}`,
    BRUCE_LABEL_PREFIX: `local.bruce.sbx${process.pid}`, BRUCE_PORT: '47613', BRUCE_TMUX: `sbx${process.pid}`, CLAUDE_CONFIG_DIR: join(dir, '.claude'), ...extra })
  const kit = new URL('..', import.meta.url).pathname
  const r = spawnSync('/bin/zsh', [join(kit, 'bin', 'cli'), 'install'], { env, encoding: 'utf8', timeout: 120_000 })
  let rep = ''; try { rep = readFileSync(reports, 'utf8') } catch {}
  rmSync(dir, { recursive: true, force: true })
  return { out: r.stdout + r.stderr, code: r.status, rep }
}

test('setup on too old a Mac says so first and installs nothing', { skip: !MAC && 'macOS only' }, () => {
  const r = setupRun({ BRUCE_MACOS: '12.7.6' })
  assert.equal(r.code, 1)
  assert.match(r.out, /This Mac has macOS 12\.7\.6\. Bruce needs macOS 13\.5 or newer\./)
  assert.doesNotMatch(r.out, /Welcome|Checking your Mac/)
})

test('setup by someone who is not an administrator, on a Mac without tmux: one clear stop, reported as ADMIN', { skip: !MAC && 'macOS only' }, () => {
  const r = setupRun({ BRUCE_ADMIN: '0' })
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /Setting it up on this Mac\./)
  assert.match(r.out, /ok: macOS \d+/)
  assert.match(r.out, /isn't an administrator, and Bruce needs one tool \(tmux\)/)
  assert.equal(JSON.parse(r.rep.trim().split('\n').at(-1)!).code, 'ADMIN', 'the step, and nothing of the person\'s')
})
