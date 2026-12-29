// The command line's shared actions: the background jobs, the bridge, the WhatsApp link, the background Claude check.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { CliExit, log, type Ctx, type Out } from './ctx.ts'
import { cleanEnv } from '../../scripts/run-session.ts'
import { findProgram } from '../platform/bins.ts'
import { isAlive, processList } from '../platform/processes.ts'
import { ensureLoaded, ensureUnloaded, isLoaded, stop } from '../platform/services.ts'

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
export const readf = (p: string): string | null => { try { return readFileSync(p, 'utf8') } catch { return null } }
export const label = (ctx: Ctx, job: string) => `${ctx.labelPrefix}.${job}`
export const serviceDir = (ctx: Ctx) => ctx.c.LAUNCHD_DIR || join(ctx.app, 'launchd')
/** The job's file setup made (a launchd plist, or a Task Scheduler task): there = the job is in use. */
export const serviceFile = (ctx: Ctx, job: string) => join(serviceDir(ctx), `${label(ctx, job)}.${ctx.win ? 'xml' : 'plist'}`)

/** Run one of the kit's scripts with this computer's settings; output shown (inherit) unless captured. */
export function kit(ctx: Ctx, script: string, args: string[], o: { capture?: boolean; log?: boolean } = {}): { status: number; stdout: string } {
  const r = spawnSync(ctx.node, [script, ...args], {
    env: { ...ctx.env, CLAUDE_WA_CONFIG: ctx.conf, CLAUDE_WA_APP_DIR: ctx.app },
    stdio: o.capture ? ['inherit', 'pipe', o.log ? 'pipe' : 'ignore'] : 'inherit', encoding: 'utf8', windowsHide: true,
  })
  if (o.log && r.stderr) try { appendFileSync(ctx.logFile, r.stderr) } catch {}
  return { status: r.status ?? 1, stdout: r.stdout ?? '' }
}
export const cur = (ctx: Ctx, ...p: string[]) => join(ctx.app, 'current', ...p)

/** GET from the bridge with its token (in a header, never on a command line); '' when it does not answer. */
export async function bridgeGet(ctx: Ctx, path: string): Promise<string> {
  const token = readf(join(ctx.state, 'token'))?.trim()
  try {
    const r = await fetch(`http://127.0.0.1:${ctx.port}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(5000) })
    return r.ok ? await r.text() : ''
  } catch { return '' }
}

export function istateGet(ctx: Ctx, k: string): string {
  try { const v = JSON.parse(readFileSync(ctx.istate, 'utf8'))[k]; return v == null ? '' : String(v) } catch { return '' }
}
export function istateSet(ctx: Ctx, kv: Record<string, string>): void {
  let j: Record<string, unknown> = {}
  try { j = JSON.parse(readFileSync(ctx.istate, 'utf8')) } catch {}
  Object.assign(j, kv)
  writeFileSync(`${ctx.istate}.tmp`, JSON.stringify(j, null, 1) + '\n')
  renameSync(`${ctx.istate}.tmp`, ctx.istate)
}
export const badList = (ctx: Ctx) => istateGet(ctx, 'bad_versions').split(',').filter(v => /^\d+\.\d+\.\d+$/.test(v)).join(',')

export const tmuxBin = (ctx: Ctx) => ctx.c.TMUX_BIN || findProgram('tmux') || 'tmux'
export const hasSession = (ctx: Ctx) => spawnSync(tmuxBin(ctx), ['has-session', '-t', `=${ctx.tmuxName}`], { stdio: 'ignore', windowsHide: true, timeout: 15_000 }).status === 0

export function findClaude(ctx: Ctx): string {
  if (ctx.win) return ctx.c.CLAUDE_BIN && existsSync(ctx.c.CLAUDE_BIN) ? ctx.c.CLAUDE_BIN : findProgram('claude', { home: ctx.home })
  for (const p of [join(ctx.home, '.local', 'bin', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude']) if (existsSync(p)) return p
  return findProgram('claude', { home: ctx.home })
}

// ---------------------------------------------------------------------------------------------- the jobs
/** A job in the scheduler's hands again, from the file setup made (an older one is taken out first). */
export async function loadService(ctx: Ctx, job: string): Promise<boolean> {
  const l = label(ctx, job)
  if (job === 'bridge') rmSync(join(ctx.state, 'bridge-stopped'), { force: true }) // it comes back: no longer stopped on purpose
  if (!existsSync(serviceFile(ctx, job))) return false
  await ensureUnloaded(l)
  for (let i = 0; i < 20 && await isLoaded(l); i++) await sleep(250)
  for (let i = 0; i < 3; i++) {
    const r = await ensureLoaded(l, serviceDir(ctx))
    if (r === 'loaded' || r === 'already') return true
    await sleep(1000)
  }
  return false
}

/** A job asked to stop is gone: before anything else opens its files. */
export async function gone(ctx: Ctx, job: string): Promise<boolean> {
  for (let i = 0; i < 40; i++) { if (!(await isLoaded(label(ctx, job)))) return true; await sleep(250) }
  return false
}

/** 0 = running; 1 = did not start; 2 = no terminal and no yes to permission prompts off (nothing starts). */
export async function startServices(ctx: Ctx): Promise<0 | 1 | 2> {
  const consent = join(ctx.state, 'permissions-off-accepted')
  if (!existsSync(consent)) {
    if (!ctx.fancy && !ctx.accept) return 2 // the person never saw how it runs
    writeFileSync(consent, `${new Date().toISOString().replace(/\.\d+Z$/, 'Z')} yes to permission prompts off (${ctx.fancy ? 'shown on the welcome screen' : `${ctx.acceptVar}=1, no terminal`})\n`)
  }
  if (!(await loadService(ctx, 'bridge')) || !(await loadService(ctx, 'session'))) return 1
  if (!(await loadService(ctx, 'people'))) log(ctx, 'the people notes job did not load') // nightly; does nothing while the part is off
  // the hourly update job (Windows: written with the rest; a Mac's comes from bin/cli)
  if (ctx.win && !(await loadService(ctx, 'update'))) log(ctx, 'the update job did not load')
  await browserService(ctx)
  for (let i = 0; i < 30 && !(await bridgeGet(ctx, '/ping')); i++) await sleep(1000)
  if (!(await bridgeGet(ctx, '/ping'))) return 1
  // the 9:00 morning brief, once, and only when it is really on
  if (/^ {2}on {3}headsUp/m.test(kit(ctx, cur(ctx, 'scripts', 'features.ts'), ['list'], { capture: true }).stdout)) kit(ctx, cur(ctx, 'scripts', 'heads-up.ts'), ['seed'], { capture: true, log: true })
  return 0
}

/** Bruce's own browser: running while it is in use (its job file is made), stopped and taken out while not. */
export async function browserService(ctx: Ctx): Promise<void> {
  if (existsSync(serviceFile(ctx, 'browser'))) { if (!(await loadService(ctx, 'browser'))) log(ctx, 'the browser did not load') }
  else await ensureUnloaded(label(ctx, 'browser'))
}

const killPids = (pids: number[], force: boolean) => {
  for (const pid of pids) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])], { stdio: 'ignore', windowsHide: true })
    else try { process.kill(pid, force ? 'SIGKILL' : 'SIGTERM') } catch {}
  }
}
const matching = (re: RegExp) => (processList() ?? []).filter(p => re.test(p.command ?? '')).map(p => p.pid)
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\\|\//g, '[\\\\/]')

/** Bruce's browser stopped, all of it: a sign-in window's helper first (killed: its tidy-up would start the browser
 *  again), then the job, then any Chrome on its profile, waited for: Chrome writes its cookies as it ends. */
export async function browserHalt(ctx: Ctx): Promise<void> {
  killPids(matching(new RegExp(`${esc(ctx.app)}.*scripts[\\\\/]browser\\.ts login`)), true)
  await stop(label(ctx, 'browser'))
  const profile = new RegExp(`--user-data-dir=${esc(join(ctx.state, 'browser'))}( |"|$)`)
  killPids(matching(profile), false)
  for (let i = 0; i < 40; i++) { if (!matching(profile).length) return; await sleep(250) }
  killPids(matching(profile), true)
  await sleep(500)
}

export async function stopServices(ctx: Ctx): Promise<void> {
  for (const j of ['session', 'bridge', 'people']) await stop(label(ctx, j))
  await browserHalt(ctx)
  spawnSync(tmuxBin(ctx), ['kill-session', '-t', `=${ctx.tmuxName}`], { stdio: 'ignore', windowsHide: true, timeout: 15_000 })
}

// ---------------------------------------------------------------------------------------------- WhatsApp
/** The saved login holds a linked account (read as the bridge reads it), and WhatsApp has not logged it out since. */
export function waLinked(ctx: Ctx): boolean {
  let me = false
  for (const f of ['creds.json', 'creds.json.bak']) {
    let j: any
    try { j = JSON.parse(readFileSync(join(ctx.state, 'session', f), 'utf8')) } catch { continue }
    if (!j || typeof j !== 'object' || Array.isArray(j)) continue
    me = !!j.me?.id
    break
  }
  if (!me) return false
  let out = ''
  try { out = String((new DatabaseSync(join(ctx.state, 'bridge.sqlite3'), { readOnly: true }).prepare('SELECT v FROM meta WHERE k=?').get('logged_out_at') as any)?.v ?? '') } catch {}
  if (!out) return true
  const at = Date.parse(readf(join(ctx.state, 'linked-at'))?.trim() ?? '')
  return at > Date.parse(out)
}

export const NO_CODE_CHECK = (ctx: Ctx) => `Check this ${ctx.device}'s internet: a VPN or an office network can block WhatsApp.`

/** Link WhatsApp: the code in this terminal, or a self-refreshing page. why: no_code | refused | '' when not linked. */
export async function linkWhatsapp(ctx: Ctx, o: Out): Promise<{ linked: boolean; why: '' | 'no_code' | 'refused' }> {
  o.clear()
  const bridge = cur(ctx, 'src', 'bridge.ts')
  const env = { ...ctx.env, CLAUDE_WA_CONFIG: ctx.conf }
  const logFd = () => openSync(ctx.logFile, 'a')
  if (ctx.fancy) {
    const rc = await new Promise<number>(r => {
      const p = spawn(ctx.node, [bridge, '--pair', '--terminal'], { stdio: ['inherit', 'inherit', logFd()], env })
      const ignore = () => {} // Ctrl-C at the code = skip this step, not end the whole setup
      process.on('SIGINT', ignore)
      p.on('exit', c => { process.off('SIGINT', ignore); r(c ?? 1) })
    })
    process.stdout.write('\x1b[0m'); o.clear(); o.header()
    if (rc === 0) return { linked: true, why: '' }
    if (rc !== 3) return { linked: false, why: rc === 4 ? 'no_code' : rc === 2 ? 'refused' : '' }
    o.say(`  ${o.L.D}This window is too small for the code: showing it in your browser instead.${o.L.R}`)
  }
  const pairLog = join(ctx.state, 'pair.log')
  writeFileSync(pairLog, '')
  const p = spawn(ctx.node, [bridge, '--pair'], { stdio: ['ignore', openSync(pairLog, 'a'), logFd()], env, windowsHide: true })
  const has = (re: RegExp) => re.test(readf(pairLog) ?? '')
  const alive = () => p.exitCode == null && p.signalCode == null
  for (let i = 0; i < 30 && !has(/^PAIR_PAGE/m) && alive(); i++) await sleep(500)
  if (!ctx.standin) openFile(join(ctx.state, 'pair.html'))
  o.say('  Link WhatsApp: on your phone, open WhatsApp > Linked devices > Link a device.')
  o.say('  (iPhone: Linked devices is in Settings. Android: in the ⋮ menu.)')
  o.say(`  Point the phone at the code on the page that just opened (${join(ctx.state, 'pair.html')}).`)
  o.say("  If WhatsApp says it can't link more devices, log out an old one there, then scan.")
  const wait = ctx.fancy ? 300 : 600
  let told = false
  for (let i = 0; i < wait; i++) {
    if (has(/^LINKED/m) || !alive()) break
    if (!told && has(/^NO_CODE_YET/m)) { told = true; o.say('  No code from WhatsApp yet. Still trying.'); o.say(`  ${NO_CODE_CHECK(ctx)}`) }
    await sleep(1000)
  }
  let linked = has(/^LINKED/m)
  if (linked && alive()) o.say('  Linked. Finishing the first sync with WhatsApp (a few seconds)…')
  await endPair(p.pid!, linked, alive)
  if (has(/^PAIR_FAILED/m)) linked = false // logged out again before its first sync was done
  if (linked) return { linked, why: '' }
  return { linked, why: has(/^NO_CODE$/m) ? 'no_code' : has(/^PAIR_FAILED/m) ? 'refused' : '' }
}

/** The link step ends by itself once the new link's first sync is written; it is never cut off mid-write. */
async function endPair(pid: number, linked: boolean, alive: () => boolean): Promise<void> {
  if (linked) for (let i = 0; i < 45; i++) { if (!alive()) return; await sleep(1000) }
  try { process.kill(pid, 'SIGTERM') } catch {}
  for (let i = 0; i < 40; i++) { if (!alive() || !isAlive(pid)) return; await sleep(250) }
  try { process.kill(pid, 'SIGKILL') } catch {}
}

/** Open a file in its app (the pair page in the browser). */
export function openFile(file: string): void {
  if (process.platform === 'win32') spawn('explorer.exe', [file], { detached: true, stdio: 'ignore' }).unref()
  else spawn('open', [file], { detached: true, stdio: 'ignore' }).unref()
}

// ---------------------------------------------------------------------------------------------- Claude
/** One real call of the quick talker the way the background job will make it (a clean environment). */
export function tryBackgroundClaude(ctx: Ctx, claude: string): boolean {
  const user = ctx.env.USER || ctx.env.USERNAME || ''
  const base = ctx.win ? cleanEnv(ctx.env, 'win32') : { HOME: ctx.home, USER: user, LOGNAME: user, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
  const env = { ...base, CLAUDE_WA_STATE: ctx.state, CLAUDE_WA_PORT: ctx.port, CLAUDE_WA_CLAUDE_BIN: claude, CLAUDE_WA_CONFIG: ctx.conf }
  const fd = openSync(ctx.logFile, 'a')
  return spawnSync(ctx.node, [cur(ctx, 'scripts', 'try-talker.ts')], { env, stdio: ['ignore', fd, fd], windowsHide: true }).status === 0
}
export const claudeSaid = (ctx: Ctx) => (readf(ctx.logFile) ?? '').split('\n').filter(l => l.includes('Claude Code says:')).at(-1)?.replace(/^ *Claude Code says: /, '') ?? ''

export const exit = (code: number): never => { throw new CliExit(code) }
