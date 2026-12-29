// The real thing: a job in this system's own scheduler (Task Scheduler on Windows, launchd on macOS), started, restarted
// and taken out again. Skipped where there is no scheduler to use (another system, or a Mac with no login session).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureLoaded, ensureUnloaded, isLoaded, kickstart, serviceFiles, stop } from '../src/platform/services.ts'
import { isAlive } from '../src/platform/processes.ts'

const KIT = fileURLToPath(new URL('..', import.meta.url))
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

function usable(): string | false {
  if (process.platform === 'win32') return false
  if (process.platform !== 'darwin') return 'no scheduler of ours on this system'
  try { execFileSync('/bin/launchctl', ['print', `gui/${userInfo().uid}`], { stdio: 'ignore' }); return false } catch { return 'no login session for launchd' }
}

async function until<T>(what: string, f: () => T | undefined, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = f()
    if (v !== undefined) return v
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(200)
  }
}

test('a job is registered, started, restarted, paused and taken out again', { skip: usable(), timeout: 120_000 }, async () => {
  const label = `local.brucetest.${process.pid}`
  const dir = mkdtempSync(join(tmpdir(), 'services-'))
  const beat = join(dir, 'beat')
  const script = join(dir, 'beat.js')
  writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(beat)}, String(process.pid)); setInterval(() => {}, 1000)`)
  for (const [f, body] of serviceFiles({ label, program: [process.execPath, script], cwd: dir, log: join(dir, 'job.log'), atLoad: true, keepAlive: true, throttle: 1 },
    { node: process.execPath, kitDir: KIT, dir })) writeFileSync(f, body)
  const pid = () => { try { const p = Number(readFileSync(beat, 'utf8')); return p > 0 && isAlive(p) ? p : undefined } catch { return undefined } }
  try {
    assert.equal(await isLoaded(label), false)
    assert.equal(await ensureLoaded(label, dir), 'loaded')
    const first = await until('the job to start', pid)
    assert.equal(await isLoaded(label), true)
    assert.equal(await ensureLoaded(label, dir), 'already')

    rmSync(beat)
    assert.equal(await kickstart(label, { kill: true }), true)
    const second = await until('the job to start again', pid)
    assert.notEqual(second, first)
    assert.equal(isAlive(first), false)

    assert.equal(await stop(label), true) // paused: not running, not loaded, its file kept for later
    await until('the job to end', () => isAlive(second) ? undefined : true)
    assert.equal(await isLoaded(label), false)
    rmSync(beat)
    assert.equal(await ensureLoaded(label, dir), 'loaded') // and back
    const third = await until('the job to start after the pause', pid)

    assert.equal(await ensureUnloaded(label), 'unloaded')
    await until('the job to end', () => isAlive(third) ? undefined : true)
    assert.equal(await isLoaded(label), false)
    assert.equal(await ensureUnloaded(label), 'already')
  } finally {
    await ensureUnloaded(label).catch(() => {})
    rmSync(dir, { recursive: true, force: true })
  }
})

test('on Windows a job with a stop address is asked to stop, and stops cleanly, before anything is ended', { skip: process.platform !== 'win32' && 'launchd asks with SIGTERM', timeout: 120_000 }, async () => {
  const label = `local.brucetest.stop${process.pid}`
  const dir = mkdtempSync(join(tmpdir(), 'services-'))
  const port = 48000 + (process.pid % 1000)
  const clean = join(dir, 'clean'), tokenFile = join(dir, 'token'), up = join(dir, 'up')
  writeFileSync(tokenFile, 'secret-token\n')
  const script = join(dir, 'server.js')
  writeFileSync(script, `const fs = require('fs')
require('http').createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/stop' && req.headers.authorization === 'Bearer secret-token') { res.end('{}'); fs.writeFileSync(${JSON.stringify(clean)}, 'yes'); setTimeout(() => process.exit(0), 300) }
  else { res.statusCode = 401; res.end() }
}).listen(${port}, '127.0.0.1', () => fs.writeFileSync(${JSON.stringify(up)}, String(process.pid)))`)
  for (const [f, body] of serviceFiles({ label, program: [process.execPath, script], cwd: dir, log: join(dir, 'job.log'), atLoad: true, keepAlive: true, throttle: 1,
    stop: { url: `http://127.0.0.1:${port}/stop`, tokenFile } }, { node: process.execPath, kitDir: KIT, dir })) writeFileSync(f, body)
  try {
    assert.equal(await ensureLoaded(label, dir), 'loaded')
    const pid = await until('the job to start', () => { try { return Number(readFileSync(up, 'utf8')) || undefined } catch { return undefined } })
    assert.equal(await stop(label), true)
    assert.equal(readFileSync(clean, 'utf8'), 'yes') // it stopped itself, on request
    await until('the job to end', () => isAlive(pid) ? undefined : true)
    await sleep(2500)
    assert.equal(existsSync(join(dir, `${label}.stop`)), false)
    rmSync(up, { force: true })
    await sleep(1500)
    assert.equal(existsSync(up), false, 'not started again')
  } finally {
    await ensureUnloaded(label).catch(() => {})
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
})

test('loading a job with no file says so', { skip: usable() }, async () => {
  assert.equal(await ensureLoaded(`local.brucetest.nofile${process.pid}`, tmpdir()), 'no file')
})

test('a label that is not plain letters, digits, dots, dashes and underscores is refused', async () => {
  assert.equal(await ensureLoaded('a b', tmpdir()), 'failed')
  assert.equal(await ensureUnloaded('a;b'), 'failed')
  assert.equal(await kickstart('a"b'), false)
  assert.equal(await stop('a/b'), false)
  assert.equal(await isLoaded('a\\b'), false)
})
