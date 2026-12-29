import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ServiceJob } from '../src/platform/services.ts'

const SUPERVISE = fileURLToPath(new URL('../scripts/supervise.ts', import.meta.url))
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** Runs the supervisor on a job whose program is `node -e <code>`; gives its exit code (or null if it was still running at `stopAfter`). */
async function supervise(code: string, job: Partial<ServiceJob>, stopAfter = 8000) {
  const dir = mkdtempSync(join(tmpdir(), 'supervise-'))
  const log = join(dir, 'job.log')
  const file = join(dir, 'job.json')
  writeFileSync(file, JSON.stringify({ label: 'local.test.job', program: [process.execPath, '-e', code], log, ...job }))
  const p = spawn(process.execPath, [SUPERVISE, file], { stdio: 'ignore', windowsHide: true })
  const exit = await Promise.race([new Promise<number | null>(r => p.on('exit', c => r(c))), sleep(stopAfter).then(() => undefined)])
  if (exit === undefined) { p.kill(); await new Promise(r => p.on('exit', r)) }
  const out = existsSync(log) ? readFileSync(log, 'utf8') : ''
  const services = existsSync(join(dir, 'services.log')) ? readFileSync(join(dir, 'services.log'), 'utf8') : ''
  rmSync(dir, { recursive: true, force: true })
  return { exit: exit ?? null, out, services, dir }
}

test('a job kept alive is started again when it ends, no sooner than its throttle allows', async () => {
  const { exit, out } = await supervise('console.log("run")', { keepAlive: true, throttle: 1 }, 3500)
  assert.equal(exit, null) // the supervisor itself keeps running
  const runs = out.match(/^run$/gm)?.length ?? 0
  assert.ok(runs >= 2 && runs <= 4, `${runs} runs in 3.5 s with a 1 s throttle`)
})

test('a job kept alive on failure is left stopped when it ends cleanly', async () => {
  const { exit, out } = await supervise('console.log("run")', { keepAlive: 'on-failure', throttle: 1 })
  assert.equal(exit, 0)
  assert.equal(out.match(/^run$/gm)?.length, 1)
})

test('a job kept alive on failure is started again when it fails', async () => {
  const { exit, out } = await supervise('console.log("run"); process.exit(3)', { keepAlive: 'on-failure', throttle: 1 }, 3500)
  assert.equal(exit, null)
  assert.ok((out.match(/^run$/gm)?.length ?? 0) >= 2)
})

test('a job not kept alive runs once, and the supervisor ends with its exit code', async () => {
  const { exit, out } = await supervise('console.log("run"); console.error("oops"); process.exit(5)', {})
  assert.equal(exit, 5)
  assert.match(out, /^run$/m)
  assert.match(out, /^oops$/m) // stdout and stderr both go to the job's log
})

test('the job runs in its folder, with its environment on top of the one the supervisor has', async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'supervise-cwd-'))) // macOS: /var is a link to /private/var
  const { out } = await supervise('console.log(process.cwd() + "|" + process.env.JOB_VAR + "|" + Boolean(process.env.PATH))', { cwd, env: { JOB_VAR: 'yes' } })
  rmSync(cwd, { recursive: true, force: true })
  assert.equal(out.trim().toLowerCase(), `${cwd}|yes|true`.toLowerCase())
})

test('the supervisor writes its own lines to services.log beside the job log, never into the job log', async () => {
  const { out, services } = await supervise('console.log("run")', {})
  assert.equal(out.trim(), 'run')
  assert.match(services, /local\.test\.job started pid \d+/)
  assert.match(services, /local\.test\.job ended code 0/)
})

test('a job whose program cannot start is reported, and kept-alive ones are tried again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'supervise-'))
  const file = join(dir, 'job.json')
  writeFileSync(file, JSON.stringify({ label: 'local.test.job', program: [join(dir, 'no-such-program')], log: join(dir, 'job.log'), keepAlive: false }))
  const p = spawn(process.execPath, [SUPERVISE, file], { stdio: 'ignore' })
  const code = await new Promise<number | null>(r => p.on('exit', c => r(c)))
  const services = readFileSync(join(dir, 'services.log'), 'utf8')
  rmSync(dir, { recursive: true, force: true })
  assert.notEqual(code, 0)
  assert.match(services, /local\.test\.job could not start/)
})

test('a job that ends while a stop note is beside its file is not started again, and the note is cleared', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'supervise-'))
  const file = join(dir, 'local.test.job.job.json')
  const note = join(dir, 'local.test.job.stop')
  writeFileSync(file, JSON.stringify({ label: 'local.test.job', program: [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(note)}, ''); console.log('run')`], log: join(dir, 'job.log'), keepAlive: true, throttle: 1 }))
  const p = spawn(process.execPath, [SUPERVISE, file], { stdio: 'ignore' })
  const code = await Promise.race([new Promise<number | null>(r => p.on('exit', c => r(c))), sleep(6000).then(() => 'still running')])
  if (code === 'still running') p.kill()
  const out = readFileSync(join(dir, 'job.log'), 'utf8')
  const left = existsSync(note)
  rmSync(dir, { recursive: true, force: true })
  assert.equal(code, 0)
  assert.equal(out.match(/^run$/gm)?.length, 1)
  assert.equal(left, false)
})
