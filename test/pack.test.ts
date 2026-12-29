// A release, built and installed the way a person gets it: scripts/pack.ts builds it, a stand-in releases site on this
// machine serves it, and the one-line installer for this system (install.ps1 on Windows, install.sh on a Mac) fetches,
// checks and unpacks it, stopping before setup. A release whose file does not match its published integrity is refused.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, existsSync, writeFileSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const WIN = process.platform === 'win32'
const V = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version

/** A child run without blocking: the stand-in site lives in this same process and must keep answering. */
function runAsync(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    const c = spawn(cmd, args, { env, windowsHide: true })
    let stdout = '', stderr = ''
    c.stdout.on('data', d => { stdout += d }); c.stderr.on('data', d => { stderr += d })
    c.on('close', status => resolve({ status, stdout, stderr }))
  })
}

test('a built release installs with the one-line installer, and a tampered one is refused', { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-')), out = join(dir, 'dist')
  // the stand-in site: /download/v<V>/<file> and /latest/download/<file>, from dist/
  let tamper = false
  const srv = createServer((req, res) => {
    const name = (req.url ?? '').split('/').pop() ?? ''
    const f = join(out, name)
    if (!existsSync(f)) { res.writeHead(404); res.end(); return }
    let body = readFileSync(f)
    if (tamper && name.endsWith('.tgz')) body = Buffer.concat([body, Buffer.from('x')])
    res.writeHead(200); res.end(body)
  })
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()))
  const port = (srv.address() as { port: number }).port
  try {
    const p = spawnSync(process.execPath, [join(ROOT, 'scripts', 'pack.ts')], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PACK_DIRTY: '1', PACK_OUT: out, PACK_RELEASES: `http://127.0.0.1:${port}` } })
    assert.equal(p.status, 0, p.stderr)
    const latest = JSON.parse(readFileSync(join(out, 'latest.json'), 'utf8'))
    assert.equal(latest.version, V)
    assert.match(latest.integrity, /^sha512-/)
    const run = (home: string) => WIN
      ? runAsync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `irm http://127.0.0.1:${port}/latest/download/install.ps1 | iex`], { ...process.env, PSModulePath: '', BRUCE_HOME: home, BRUCE_NO_SETUP: '1', BRUCE_SANDBOX: dir })
      : runAsync('/bin/bash', ['-c', `curl -fsSL http://127.0.0.1:${port}/latest/download/install.sh | bash`], { ...process.env, BRUCE_HOME: home, BRUCE_NO_SETUP: '1', BRUCE_SANDBOX: dir })
    const home = join(dir, 'app')
    const r = await run(home)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(r.stdout, new RegExp(`unpacked bruce ${V.replace(/\./g, '\\.')}`))
    const v = join(home, 'versions', V)
    assert.ok(existsSync(join(v, 'bin', 'cli.ts')) && existsSync(join(v, '.release-sha256')))
    // the program only: no tests or repo files in the release
    assert.ok(!existsSync(join(v, 'test')) && !existsSync(join(v, 'checklist.md')))
    tamper = true
    const home2 = join(dir, 'app2')
    const bad = await run(home2)
    assert.notEqual(bad.status, 0)
    assert.match(bad.stdout + bad.stderr, /does not match its published checksum/)
    assert.ok(!existsSync(join(home2, 'versions', V)))
  } finally {
    srv.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a release takes the ready-made Mac helper only when it is this source's, whole", async () => {
  const { helperProblem, helperTag } = await import('../scripts/pack.ts')
  const { createHash } = await import('node:crypto')
  const exe = Buffer.from('the helper'), sum = createHash('sha256').update(exe).digest('hex'), src = 'a'.repeat(64)
  const files = { 'wa-history-copy': exe, 'wa-history-copy.sha256': Buffer.from(`${sum}  wa-history-copy\n`), 'wa-history-copy.source-sha256': Buffer.from(src + '\n') }
  assert.equal(helperProblem(files, src), null)
  assert.equal(helperProblem(files, 'b'.repeat(64)), 'built from other source')
  assert.equal(helperProblem({ ...files, 'wa-history-copy': Buffer.from('swapped') }, src), 'does not match its checksum')
  assert.equal(helperProblem({ 'wa-history-copy': exe }, src), 'a file is missing')
  assert.equal(helperTag(src), 'helper-aaaaaaaaaaaa')
})
