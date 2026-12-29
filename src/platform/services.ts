// Background jobs, the same way on both systems: one description of a job (ServiceJob), written as a launchd file on
// macOS and as a Task Scheduler task on Windows, and loaded, restarted, paused and taken out with the same calls.
//
// macOS: <dir>/<label>.plist, copied to ~/Library/LaunchAgents and bootstrapped into the person's gui/<uid> domain.
// Windows: <dir>/<label>.xml (the task) and <dir>/<label>.job.json (the job). Task Scheduler has no keep-alive of
// launchd's kind, so the task runs scripts/supervise.ts, which runs the job and starts it again as launchd would
// (KeepAlive, SuccessfulExit, ThrottleInterval). The task starts at sign-in (or at its time each day), as the person,
// with no window (conhost --headless), on battery too, and with no time limit.
//
// "Loaded" means the scheduler is in charge of it: on macOS loaded into launchd, on Windows a task that is there and
// not switched off. A paused job (stop) is not loaded but keeps its file, so ensureLoaded brings it back.

import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join, win32 } from 'node:path'
import { isAlive, powershell, processList } from './processes.ts'
import { closeChrome } from './chrome.ts'

export type ServiceJob = {
  /** the job's name in the scheduler: letters, digits, dots, dashes and underscores */
  label: string
  /** a line saying what it is, written into the file */
  note?: string
  /** the program and its arguments */
  program: string[]
  cwd?: string
  env?: Record<string, string>
  /** where its output and errors go */
  log?: string
  /** where its errors alone go (a job whose output is not wanted) */
  errLog?: string
  /** started when loaded and at every sign-in */
  atLoad?: boolean
  /** started again when it ends: always, or only when it failed */
  keepAlive?: boolean | 'on-failure'
  /** at least this many seconds between two starts (launchd's own default: 10) */
  throttle?: number
  /** run once a day at this local time (and soon after, when the computer was off or asleep then) */
  daily?: { hour: number; minute: number }
  /** run every hour at this minute (and at sign-in when atLoad) */
  hourly?: { minute: number }
  /** a background job: lower priority */
  background?: boolean
  /** lower disk priority (macOS) */
  lowIO?: boolean
  /**
   * How to ask it to stop cleanly (Windows: there is no gentle signal there): POST to this loopback address with the
   * token in the file as a Bearer token; or, for a Chromium browser, DevTools' Browser.close on its port. Asked first,
   * then up to 10 s, then it is ended. macOS: launchd's SIGTERM does this.
   */
  stop?: { url: string; tokenFile: string } | { cdpPort: number }
}

const WIN = process.platform === 'win32'
const LABEL = /^[\w.-]+$/

// ---------------------------------------------------------------------------------------------------- the files

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The launchd file for a job. */
export function launchdPlist(j: ServiceJob): string {
  const lines = [`  <key>Label</key><string>${xml(j.label)}</string>`,
    `  <key>ProgramArguments</key><array>${j.program.map(x => `<string>${xml(x)}</string>`).join('')}</array>`]
  if (j.cwd) lines.push(`  <key>WorkingDirectory</key><string>${xml(j.cwd)}</string>`)
  if (j.env) lines.push(`  <key>EnvironmentVariables</key><dict>${Object.entries(j.env).map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join('')}</dict>`)
  if (j.log) lines.push(`  <key>StandardOutPath</key><string>${xml(j.log)}</string>`, `  <key>StandardErrorPath</key><string>${xml(j.log)}</string>`)
  if (j.errLog) lines.push(`  <key>StandardErrorPath</key><string>${xml(j.errLog)}</string>`)
  const run = [j.atLoad ? '<key>RunAtLoad</key><true/>' : '',
    j.keepAlive === true ? '<key>KeepAlive</key><true/>' : j.keepAlive === 'on-failure' ? '<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>' : '',
    j.throttle != null ? `<key>ThrottleInterval</key><integer>${j.throttle}</integer>` : ''].join('')
  if (run) lines.push(`  ${run}`)
  if (j.daily) lines.push(`  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${j.daily.hour}</integer><key>Minute</key><integer>${j.daily.minute}</integer></dict>`)
  if (j.hourly) lines.push(`  <key>StartCalendarInterval</key><dict><key>Minute</key><integer>${j.hourly.minute}</integer></dict>`)
  if (j.background) lines.push('  <key>ProcessType</key><string>Background</string>')
  if (j.lowIO) lines.push('  <key>LowPriorityIO</key><true/>')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
${j.note ? `<!-- ${j.note} -->\n` : ''}<plist version="1.0"><dict>
${lines.join('\n')}
</dict></plist>
`
}

/** A Windows command-line argument, quoted the way programs built on the C runtime (node among them) read it back. */
export const winArg = (a: string) => `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`

/** This person, as Task Scheduler names them (DOMAIN\user). */
export const winUser = () => process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${userInfo().username}` : userInfo().username

const pad = (n: number) => String(n).padStart(2, '0')

/** The Task Scheduler task for a job: it runs the supervisor on the job's file. */
export function taskXml(j: ServiceJob, o: { node: string; kitDir: string; jobFile: string; user: string }): string {
  const logon = `<LogonTrigger><Enabled>true</Enabled><UserId>${xml(o.user)}</UserId></LogonTrigger>`
  const trigger = j.daily
    ? `<CalendarTrigger><StartBoundary>2026-01-01T${pad(j.daily.hour)}:${pad(j.daily.minute)}:00</StartBoundary><Enabled>true</Enabled><ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay></CalendarTrigger>`
    // every hour from a start at that minute, for good (no Duration); and at sign-in too when it starts on load
    : j.hourly
      ? `${j.atLoad ? logon : ''}<TimeTrigger><Repetition><Interval>PT1H</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition><StartBoundary>2026-01-01T00:${pad(j.hourly.minute)}:00</StartBoundary><Enabled>true</Enabled></TimeTrigger>`
      : logon
  const conhost = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'conhost.exe') // Windows paths, wherever this is made
  const args = ['--headless', winArg(o.node), winArg(win32.join(o.kitDir, 'scripts', 'supervise.ts')), winArg(o.jobFile)].join(' ')
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>${xml(j.note ?? j.label)}</Description></RegistrationInfo>
  <Triggers>${trigger}</Triggers>
  <Principals><Principal id="Author"><UserId>${xml(o.user)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>${j.background ? 7 : 5}</Priority>
${j.keepAlive ? '    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>\n' : ''}  </Settings>
  <Actions Context="Author"><Exec><Command>${xml(conhost)}</Command><Arguments>${xml(args)}</Arguments><WorkingDirectory>${xml(o.kitDir)}</WorkingDirectory></Exec></Actions>
</Task>
`
}

/** The files a job is on this system, each with what goes in it. */
export function serviceFiles(j: ServiceJob, o: { node: string; kitDir: string; dir: string; user?: string; platform?: NodeJS.Platform }): [string, string | Buffer][] {
  if ((o.platform ?? process.platform) !== 'win32') return [[join(o.dir, `${j.label}.plist`), launchdPlist(j)]]
  const jobFile = win32.join(o.dir, `${j.label}.job.json`)
  const task = Buffer.from(`\uFEFF${taskXml(j, { node: o.node, kitDir: o.kitDir, jobFile, user: o.user ?? winUser() })}`, 'utf16le')
  return [[win32.join(o.dir, `${j.label}.xml`), task], [jobFile, JSON.stringify(j, null, 2)]]
}

/** Every file a job may have, on any system (to take a switched-off job's files away). */
export const serviceFileNames = (label: string): string[] => [`${label}.plist`, `${label}.xml`, `${label}.job.json`]

// ---------------------------------------------------------------------------------------------------- the scheduler

const run = (cmd: string, args: string[], timeout = 15_000): Promise<boolean> =>
  new Promise(r => execFile(cmd, args, { timeout, windowsHide: true }, e => r(!e)))
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

// macOS
const domain = () => `gui/${userInfo().uid}`
const agentFile = (label: string) => join(homedir(), 'Library', 'LaunchAgents', `${label}.plist`)
const launchctl = (args: string[]) => run('/bin/launchctl', args)

// Windows
const schtasks = (args: string[]) => run('schtasks.exe', args, 30_000)
/** Ready, Running, Disabled, … or '' when there is no such task (Task Scheduler's own words, the same in every language). */
const taskState = (label: string) => (powershell(`(Get-ScheduledTask -TaskName '${label}' -ErrorAction SilentlyContinue).State`) ?? '').trim()
/** A task's running supervisors: each one's outermost process (its console host) and the job file it runs. */
function taskProcesses(label: string): { top: number; sup: number; jobFile: string }[] {
  const rows = processList() ?? []
  return rows.filter(r => /supervise\.ts/.test(r.command) && r.command.includes(`${label}.job.json`)).map(s => {
    const host = rows.find(r => r.pid === s.ppid && /conhost/i.test(r.command))
    return { top: host ? host.pid : s.pid, sup: s.pid, jobFile: s.command.match(/"([^"]*\.job\.json)"/)?.[1] ?? '' }
  })
}
/** Asks a job to stop cleanly over its stop address; true = it said yes. */
async function askStop(jobFile: string): Promise<boolean> {
  try {
    const j: ServiceJob = JSON.parse(readFileSync(jobFile, 'utf8'))
    if (!j.stop) return false
    if ('cdpPort' in j.stop) return closeChrome(j.stop.cdpPort)
    const token = readFileSync(j.stop.tokenFile, 'utf8').trim()
    const r = await fetch(j.stop.url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000) })
    return r.ok
  } catch { return false }
}
/**
 * Ends a task: a stop note beside the job file (the supervisor then does not start the job again), the job asked to stop
 * cleanly when it has a stop address, up to 10 s for it and its supervisor to end, then whatever is left is ended (taskkill /T).
 */
async function endTask(label: string): Promise<void> {
  const running = taskProcesses(label)
  for (const t of running) {
    if (!t.jobFile) continue
    const note = t.jobFile.replace(/\.job\.json$/, '') + '.stop'
    try { writeFileSync(note, '') } catch {}
    if (await askStop(t.jobFile)) for (let i = 0; i < 100 && isAlive(t.sup); i++) await sleep(100)
  }
  for (const t of running) if (isAlive(t.top)) await run('taskkill.exe', ['/PID', String(t.top), '/T', '/F'])
  for (const t of running) if (t.jobFile) try { rmSync(t.jobFile.replace(/\.job\.json$/, '') + '.stop', { force: true }) } catch {}
  await schtasks(['/End', '/TN', label])
}
function wantsStart(dir: string, label: string): boolean {
  try { return JSON.parse(readFileSync(join(dir, `${label}.job.json`), 'utf8')).atLoad === true } catch { return false }
}

/** Is the scheduler in charge of this job? */
export async function isLoaded(label: string): Promise<boolean> {
  if (!LABEL.test(label)) return false
  if (WIN) { const s = taskState(label); return s !== '' && s !== 'Disabled' }
  return launchctl(['print', `${domain()}/${label}`])
}

/** Puts a job in the scheduler's hands (starting it, if it starts at load) unless it already is. */
export async function ensureLoaded(label: string, dir: string): Promise<'loaded' | 'already' | 'no file' | 'failed'> {
  if (!LABEL.test(label)) return 'failed'
  if (WIN) {
    const file = join(dir, `${label}.xml`)
    if (!existsSync(file)) return 'no file'
    const state = taskState(label)
    if (state !== '' && state !== 'Disabled') return 'already'
    if (!(await schtasks(['/Create', '/XML', file, '/TN', label, '/F']))) return 'failed'
    if (wantsStart(dir, label) && !(await schtasks(['/Run', '/TN', label]))) return 'failed'
    return 'loaded'
  }
  const src = join(dir, `${label}.plist`)
  if (!existsSync(src)) return 'no file'
  if (await launchctl(['print', `${domain()}/${label}`])) return 'already'
  const dst = agentFile(label)
  try { mkdirSync(join(homedir(), 'Library', 'LaunchAgents'), { recursive: true }); copyFileSync(src, dst) } catch { return 'failed' }
  return (await launchctl(['bootstrap', domain(), dst])) ? 'loaded' : 'failed'
}

/** Ends a job and takes it out of the scheduler for good (a part switched off, an uninstall). */
export async function ensureUnloaded(label: string): Promise<'unloaded' | 'already' | 'failed'> {
  if (!LABEL.test(label)) return 'failed'
  if (WIN) {
    const there = taskState(label) !== ''
    await endTask(label) // also a supervisor left running without its task
    if (there && !(await schtasks(['/Delete', '/TN', label, '/F']))) return 'failed'
    return there ? 'unloaded' : 'already'
  }
  const was = await launchctl(['print', `${domain()}/${label}`])
  if (was && !(await launchctl(['bootout', `${domain()}/${label}`]))) return 'failed'
  try { rmSync(agentFile(label), { force: true }) } catch {}
  return was ? 'unloaded' : 'already'
}

/** Pauses a job: ended and out of the scheduler's hands, its file kept (ensureLoaded brings it back). True = it was loaded. */
export async function stop(label: string): Promise<boolean> {
  if (!LABEL.test(label)) return false
  if (WIN) {
    const state = taskState(label)
    if (state === '') return false
    await schtasks(['/Change', '/TN', label, '/DISABLE'])
    await endTask(label)
    return state !== 'Disabled'
  }
  const was = await launchctl(['print', `${domain()}/${label}`])
  if (was) await launchctl(['bootout', `${domain()}/${label}`])
  return was
}

/** Starts a loaded job if it is not running; with kill, ends it first if it is (launchctl kickstart [-k]). */
export async function kickstart(label: string, o: { kill?: boolean } = {}): Promise<boolean> {
  if (!LABEL.test(label)) return false
  if (WIN) {
    const state = taskState(label)
    if (state === '' || state === 'Disabled') return false
    if (taskProcesses(label).length) {
      if (!o.kill) return true
      await endTask(label)
      for (let i = 0; i < 50 && taskState(label) === 'Running'; i++) await sleep(100) // the task must have ended, or a start is ignored
    }
    return schtasks(['/Run', '/TN', label])
  }
  return launchctl(['kickstart', ...(o.kill ? ['-k'] : []), `${domain()}/${label}`])
}
