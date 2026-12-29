// Runs one background job and keeps it running the way launchd does on macOS. Windows' Task Scheduler starts this
// (src/platform/services.ts writes the task); it reads the job from <dir>/<label>.job.json:
//
//   node scripts/supervise.ts <job.json>
//
// keepAlive true: started again whenever it ends. 'on-failure': started again only when it fails (an exit code other
// than 0). Not kept alive: run once, and this ends with the job's exit code. Never two starts within the job's
// throttle (launchd's ThrottleInterval, 10 s unless the job says otherwise). The job's output and errors go to its log;
// this program's own lines go to services.log in the same folder.
//
// A stop note (<dir>/<label>.stop, left by src/platform/services.ts before it asks the job to stop) means the job's
// ending was asked for: this then ends too instead of starting it again, and clears the note.

import { spawn } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ServiceJob } from '../src/platform/services.ts'

const file = process.argv[2]
if (!file) { console.error('usage: node scripts/supervise.ts <job.json>'); process.exit(2) }
const job: ServiceJob = JSON.parse(readFileSync(file, 'utf8'))
const logDir = dirname(job.log ?? job.errLog ?? file)
try { mkdirSync(logDir, { recursive: true }) } catch {}
const note = (msg: string) => { try { appendFileSync(join(logDir, 'services.log'), `${new Date().toISOString()} ${job.label} ${msg}\n`) } catch {} }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const stopNote = file.replace(/\.job\.json$/, '') + '.stop'
try { rmSync(stopNote, { force: true }) } catch {} // one left from before this start counts for nothing

let child: ReturnType<typeof spawn> | undefined
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { note(`stopping (${sig})`); child?.kill(); process.exit(0) })

/** One run of the job: its exit code (127: it could not start). */
function once(): Promise<number> {
  return new Promise(resolve => {
    const out = job.log ? openSync(job.log, 'a') : 'ignore'
    const err = job.log ? out : job.errLog ? openSync(job.errLog, 'a') : 'ignore'
    const close = () => { for (const fd of new Set([out, err])) if (typeof fd === 'number') try { closeSync(fd) } catch {} }
    let done = false
    const end = (code: number, msg: string) => { if (done) return; done = true; child = undefined; close(); note(msg); resolve(code) }
    const [cmd, ...args] = job.program
    try {
      child = spawn(cmd!, args, { cwd: job.cwd, env: { ...process.env, ...job.env }, stdio: ['ignore', out, err], windowsHide: true })
    } catch (e) { return end(127, `could not start: ${(e as Error).message}`) }
    child.once('spawn', () => note(`started pid ${child?.pid}`))
    child.once('error', e => end(127, `could not start: ${e.message}`))
    child.once('exit', (code, signal) => end(code ?? 1, `ended code ${code ?? signal}`))
  })
}

const throttle = (job.throttle ?? 10) * 1000
for (;;) {
  const started = Date.now()
  const code = await once()
  if (existsSync(stopNote)) { try { rmSync(stopNote, { force: true }) } catch {}; note('stopped on request'); process.exit(0) }
  const again = job.keepAlive === true || (job.keepAlive === 'on-failure' && code !== 0)
  if (!again) process.exit(code)
  await sleep(Math.max(0, throttle - (Date.now() - started)))
}
