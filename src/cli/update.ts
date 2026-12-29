// update, rollback: the same as bin/cli's (zsh), in TypeScript, for both systems.
//
// Releases come from the public releases repo (product.ts releasesUrl), laid out like a GitHub repo's releases:
// latest/download/latest.json says the newest version, its file and the file's integrity (sha512; scripts/pack.ts
// writes it); download/v<v>/ holds the files of one version. <NAME>_RELEASES = web:URL [URL...] (a stand-in on this
// machine), or dir:PATH = releases from a folder (tests): releases.json [{"version": "0.1.1"}] next to <name>-<v>.tgz
// and its .sha256.
//
// An update: the newest release, fetched and checked against its published integrity; unpacked into versions/<v>; its
// packages; its start check (all its code loads, and its own updater answers); then, once Bruce is free, the switch
// (current -> versions/<v>, the settings files written again, the jobs restarted), checked (the bridge answers and
// stays up, the settings read). A failure before the switch changes nothing; after it, it goes back by itself. A
// version that failed here is skipped from then on. The words of `update --check` are a contract with every older
// updater (and src/lib/upkeep.ts): offline | newest V | newer V | skipped V.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync, cpSync, copyFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { type Ctx, log, loadConf, type Out } from './ctx.ts'
import { badList, bridgeGet, browserService, cur, istateGet, istateSet, kit, label, loadService, readf } from './core.ts'
import { prepareVersion, writeConfig } from './install.ts'
import { linkTarget, setLink } from '../platform/links.ts'
import { isAlive } from '../platform/processes.ts'
import { isLoaded, kickstart } from '../platform/services.ts'
import { releasesUrl } from '../lib/product.ts'
import { vcmp } from '../lib/your-changes.ts'

const TAR = () => process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
const VERSION = /^\d+\.\d+\.\d+$/
const newer = (a: string, b: string) => vcmp(a, b) > 0

export type Release = { v: string; where: string; check: string }

export const releasesSource = (ctx: Ctx) => ctx.env[`${ctx.up}_RELEASES`] || `web:${releasesUrl()}`

/** What latest.json says, checked; null when it does not look right. */
export function parseLatest(text: string, base: string, want = ''): Release | null {
  let j: Record<string, unknown> = {}
  try { j = JSON.parse(text) } catch { return null }
  const v = String(j.version ?? ''), f = String(j.file ?? ''), i = String(j.integrity ?? '')
  if (!VERSION.test(v) || (want && v !== want) || !/^[a-z0-9][a-z0-9.-]*\.tgz$/.test(f) || !/^sha512-[A-Za-z0-9+/]+=*$/.test(i)) return null
  return { v, where: `${base}/download/v${v}/${f}`, check: i }
}

async function webGet(url: string, seconds: number): Promise<Buffer | null> {
  if (!/^https:\/\//.test(url) && !/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) return null // https only (or a stand-in here)
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(seconds * 1000), redirect: 'follow' })
    return r.ok ? Buffer.from(await r.arrayBuffer()) : null
  } catch { return null }
}

/** The newest release (or that version): null when none can be read. */
export async function latestRelease(ctx: Ctx, want = ''): Promise<Release | null> {
  const src = releasesSource(ctx)
  if (src.startsWith('dir:')) {
    if (want) return { v: want, where: `v${want}`, check: '-' }
    try {
      const vs = (JSON.parse(readFileSync(join(src.slice(4), 'releases.json'), 'utf8')) as { version: string }[]).map(x => x.version).filter(v => VERSION.test(v)).sort((a, b) => vcmp(b, a))
      return vs[0] ? { v: vs[0], where: `v${vs[0]}`, check: '-' } : null
    } catch { return null }
  }
  for (const base of src.slice(4).split(/\s+/).filter(Boolean)) {
    const b = await webGet(`${base}/${want ? `download/v${want}` : 'latest/download'}/latest.json`, 15)
    const r = b && parseLatest(b.toString('utf8'), base, want)
    if (r) return r
  }
  return null
}

/** The release's file in DEST, checked: the published integrity (web) or its .sha256 (a folder). Its path, or null. */
export async function fetchRelease(ctx: Ctx, r: Release, dest: string): Promise<string | null> {
  mkdirSync(dest, { recursive: true })
  const src = releasesSource(ctx)
  if (src.startsWith('dir:')) {
    const f = `${ctx.name}-${r.v}.tgz`, from = join(src.slice(4), f), to = join(dest, f)
    try { copyFileSync(from, to) } catch { log(ctx, `could not copy release ${r.v}`); return null }
    const want = (readf(`${from}.sha256`) ?? '').split(/\s/)[0]
    const got = createHash('sha256').update(readFileSync(to)).digest('hex')
    if (!want || want !== got) { log(ctx, `release ${r.v} does not match its checksum; refusing it`); rmSync(to, { force: true }); return null }
    return to
  }
  const file = basename(r.where), to = join(dest, file)
  // where latest.json was read first, then the other places
  const urls = [r.where, ...src.slice(4).split(/\s+/).filter(b => b && !r.where.startsWith(`${b}/`)).map(b => `${b}/download/v${r.v}/${file}`)]
  for (const u of urls) {
    const b = await webGet(u, 900)
    if (!b) continue
    const got = 'sha512-' + createHash('sha512').update(b).digest('base64')
    if (got !== r.check) { log(ctx, `release ${r.v} does not match the integrity published for it; refusing it`); return null }
    writeFileSync(to, b)
    return to
  }
  log(ctx, `could not download ${r.v}`)
  return null
}

/** The release unpacked into versions/<v>, checked (its folder, its version, this product). */
export function unpackRelease(ctx: Ctx, tgz: string, v: string): boolean {
  const stage = join(ctx.app, 'versions', `.stage-${v}`)
  rmSync(stage, { recursive: true, force: true }); mkdirSync(stage, { recursive: true })
  const list = spawnSync(TAR(), ['-tzf', tgz], { encoding: 'utf8', windowsHide: true })
  if (list.status !== 0 || list.stdout.split(/\r?\n/).some(p => /(^\/|^[A-Za-z]:|(^|\/)\.\.(\/|$))/.test(p))) { log(ctx, `unsafe path in ${tgz}`); return false }
  if (spawnSync(TAR(), ['-xzf', tgz, '-C', stage], { windowsHide: true }).status !== 0) return false
  const top = [`${ctx.name}-${v}`, 'package'].map(t => join(stage, t)).find(t => existsSync(t))
  if (!top) { log(ctx, `no ${ctx.name}-${v}/ or package/ in the release`); return false }
  // a package that names no dependencies itself: what it runs with is in runtime/, put in place for npm ci
  for (const f of ['package.json', 'package-lock.json']) if (existsSync(join(top, 'runtime', f))) cpSync(join(top, 'runtime', f), join(top, f))
  let pv = ''
  try { pv = JSON.parse(readFileSync(join(top, 'package.json'), 'utf8')).version } catch {}
  if (pv !== v) { log(ctx, 'release says another version'); return false }
  if (!existsSync(join(top, 'bin', 'cli.ts'))) { log(ctx, `the release is not ${ctx.name}`); return false }
  const dest = join(ctx.app, 'versions', v)
  rmSync(dest, { recursive: true, force: true })
  renameSync(top, dest)
  rmSync(stage, { recursive: true, force: true })
  writeFileSync(join(dest, '.release-sha256'), createHash('sha256').update(readFileSync(tgz)).digest('hex') + '\n')
  return true
}

/** A child run with a time limit, without blocking (its output kept). */
function runFor(cmd: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; seconds: number }): Promise<{ code: number | null; out: string; timedOut: boolean }> {
  return new Promise(resolve => {
    const c = spawn(cmd, args, { cwd: o.cwd, env: o.env, windowsHide: true })
    let out = '', timedOut = false
    c.stdout.on('data', d => { out += d }); c.stderr.on('data', d => { out += d })
    const t = setTimeout(() => { timedOut = true; c.kill() }, o.seconds * 1000)
    c.on('close', code => { clearTimeout(t); resolve({ code, out, timedOut }) })
  })
}

/**
 * Does the version start here? 0 = yes; 1 = it doesn't start; 3 = its own updater doesn't work here. All its code loads
 * with this computer's node (scripts/start-check.ts); then its own `update --check` must name its own version, or say
 * offline: a release whose updater breaks here would be switched to and could then never update again.
 */
export async function startCheck(ctx: Ctx, dir: string): Promise<0 | 1 | 3> {
  const out = join(ctx.app, 'logs', `start-check-${basename(dir)}.log`)
  const test = ctx.env[`${ctx.up}_SELFTEST_CMD`]
  if (test) { const r = spawnSync(test, { cwd: dir, shell: true, encoding: 'utf8' }); writeFileSync(out, (r.stdout ?? '') + (r.stderr ?? '')); return r.status === 0 ? 0 : 1 }
  const env = { ...ctx.env, CLAUDE_WA_NO_CONFIG: '1' }
  const a = await runFor(ctx.node, [join(dir, 'scripts', 'start-check.ts')], { cwd: dir, env, seconds: 90 })
  writeFileSync(out, a.out)
  if (a.code !== 0) return 1
  const v = basename(dir)
  const b = await runFor(ctx.node, [join(dir, 'bin', 'cli.ts'), 'update', '--check'], { cwd: dir, env: ctx.env, seconds: 40 })
  const said = b.timedOut ? 'offline' : b.out.trim().split(/\r?\n/).at(-1) ?? ''
  writeFileSync(out, `${a.out}update --check: ${said}\n`, { flag: 'w' })
  if (!b.timedOut && b.code !== 0) return 3
  const m = /^(newer|skipped) (\S+)$/.exec(said)
  return said === 'offline' || said === `newest ${v}` || (m && m[2] !== v) ? 0 : 3
}

const markBad = (ctx: Ctx, v: string) => { const b = badList(ctx); istateSet(ctx, { bad_versions: b ? `${b},${v}` : v }) }
/** What the last update did, and when ("update yourself" on WhatsApp reads it: src/lib/upkeep.ts). */
const result = (ctx: Ctx, s: string) => istateSet(ctx, { last_result: s, last_result_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z') })

/**
 * Is Bruce in the middle of his work? The bridge says (GET /busy?waited=SECONDS). Why, while busy; null when free. No
 * bridge (nothing listening) or one from before /busy (404) = free; anything else unclear = busy, until two days.
 */
export async function busyNow(ctx: Ctx, waited = 0): Promise<string | null> {
  const token = readf(join(ctx.state, 'token'))?.trim()
  let r: Response
  try { r = await fetch(`http://127.0.0.1:${ctx.port}/busy?waited=${waited}`, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(20_000) }) } catch (e) {
    if (/ECONNREFUSED/.test(String((e as { cause?: unknown }).cause ?? e))) return null
    return waited >= 172_800 ? null : 'the bridge did not say whether it is free (no answer)'
  }
  if (r.status === 404) return null
  if (r.status === 200) {
    try { const j = await r.json() as { busy?: unknown }; return j.busy ? String(j.busy).replace(/[^\w ,.:()-]/g, '').slice(0, 80) : null } catch { return 'an answer it could not read' }
  }
  return waited >= 172_800 ? null : `the bridge did not say whether it is free (HTTP ${r.status})`
}

const waitedFor = (ctx: Ctx, v: string) => { try { return Math.round((Date.now() - statSync(join(ctx.app, 'versions', v, '.tested')).mtimeMs) / 1000) } catch { return 0 } }

/** Waits until Bruce is free: at most 45 minutes, looking every 30 s (tests: <NAME>_UPDATE_WAIT="MAX EVERY"). */
async function waitFree(ctx: Ctx, v: string): Promise<boolean> {
  const [max, every] = (ctx.env[`${ctx.up}_UPDATE_WAIT`] || '2700 30').split(/\s+/).map(Number)
  let waited = 0, why: string | null
  while ((why = await busyNow(ctx, waitedFor(ctx, v)))) {
    if (waited === 0) log(ctx, `update: waiting for ${ctx.title} to finish what it is doing (${why})`)
    if (waited >= max) return false
    await sleep(every * 1000); waited += every
    try { const n = new Date(); utimesSync(lockDir(ctx), n, n) } catch {} // a long wait is not a lock left behind
  }
  return true
}

const lockDir = (ctx: Ctx) => join(ctx.app, '.update-lock')
/** An update holds the lock: its process is alive and the lock was touched within the hour. */
export function updateRunning(ctx: Ctx): boolean {
  const d = lockDir(ctx)
  if (!existsSync(d)) return false
  const pid = Number(readf(join(d, 'pid')) ?? 0)
  let age = Infinity
  try { age = Date.now() - statSync(d).mtimeMs } catch {}
  return pid > 0 && isAlive(pid) && age < 3_600_000
}

/** The switch: current -> versions/<v>, settings written again, jobs restarted when they ran; then checked. */
async function activate(ctx: Ctx, v: string, force: boolean, step: { at: string }): Promise<boolean> {
  const current = join(ctx.app, 'current'), was = linkTarget(current)
  if (was && basename(was) !== v) setLink(join(ctx.app, 'previous'), join('versions', basename(was)))
  if (!ctx.win) setLink(join(ctx.app, 'versions', v, 'config.env'), ctx.conf) // a Mac's versions read the one settings file through it
  setLink(current, join('versions', v))
  step.at = 'services'
  if (!writeConfig(ctx, ctx.c.TMUX_BIN || 'tmux')) return false
  if (force || await isLoaded(label(ctx, 'bridge'))) {
    if (!(await loadService(ctx, 'bridge')) || !(await loadService(ctx, 'session'))) return false
    if (!(await loadService(ctx, 'people'))) log(ctx, 'the people notes job did not load')
    await browserService(ctx)
    step.at = 'bridge'
    for (let i = 0; i < 40 && !(await bridgeGet(ctx, '/ping')); i++) await sleep(1000)
    if (!(await bridgeGet(ctx, '/ping'))) { log(ctx, `after switching to ${v} the bridge does not answer`); return false }
    step.at = 'stayed'
    await sleep(5000)
    if (!(await bridgeGet(ctx, '/ping'))) { log(ctx, `after switching to ${v} the bridge stopped answering`); return false }
  }
  step.at = 'settings'
  const f = kit(ctx, cur(ctx, 'scripts', 'features.ts'), ['list'], { capture: true })
  if (f.status !== 0) { log(ctx, `after switching to ${v} its settings do not read`); return false }
  step.at = ''
  return true
}

/** One line on WhatsApp about what is new in version V (the bridge sends it once, when it is connected). */
async function tellWhatsNew(ctx: Ctx, v: string): Promise<void> {
  const text = readf(join(ctx.app, 'versions', v, 'WHATSNEW.md'))
  const sec = text?.split(/\n(?=## )/).find(s => s.startsWith(`## ${v}`))
  const news = sec?.split('\n').slice(1).filter(l => l.trim()).map(l => l.replace(/^[-*] /, '• ')).slice(0, 4).join('\n')
  if (!news) return
  writeFileSync(join(ctx.state, 'whats-new.json'), JSON.stringify({ version: v, text: `Updated to ${v}. What's new:\n${news}` }))
  if (await bridgeGet(ctx, '/ping') && await isLoaded(label(ctx, 'bridge'))) await kickstart(label(ctx, 'bridge'), { kill: true })
}

/** `<name> update [--check | --auto]`. */
export async function update(ctx: Ctx, o: Out, args: string[]): Promise<number> {
  loadConf(ctx)
  const auto = args[0] === '--auto', say = (s: string) => { if (!auto) o.say(s) }
  if (!existsSync(join(ctx.app, 'current'))) { o.say(`${ctx.title} is not installed yet.`); return 1 }
  if (args[0] === '--check') { // "update yourself" on WhatsApp asks this first: one word and a version, nothing changes
    const r = await latestRelease(ctx)
    o.say(!r ? 'offline' : !newer(r.v, ctx.version) ? `newest ${ctx.version}` : `,${badList(ctx)},`.includes(`,${r.v},`) ? `skipped ${r.v}` : `newer ${r.v}`)
    return 0
  }
  // one at a time: a lock left by an update that was killed (sign-out, shutdown) must not stop updates for good
  const lock = lockDir(ctx)
  if (existsSync(lock)) {
    if (updateRunning(ctx)) { say('An update is already running.'); return 0 }
    rmSync(lock, { recursive: true, force: true })
  }
  mkdirSync(lock); writeFileSync(join(lock, 'pid'), String(process.pid))
  let handedOver = false
  try {
    const now = ctx.version, to = ctx.env[`${ctx.up}_UPDATE_TO`] || ''
    const r = await latestRelease(ctx, to)
    if (!r) { log(ctx, `update check: no release found (offline, or nothing at ${releasesSource(ctx)})`); result(ctx, 'could not check for updates (offline?)'); say('Could not reach the releases; nothing changed.'); return 0 }
    istateSet(ctx, { last_check: new Date().toISOString().replace(/\.\d+Z$/, 'Z') })
    const v = r.v
    if (!newer(v, now)) { say(`${ctx.title} ${now} is the latest.`); result(ctx, `up to date (${now})`); return 0 }
    if (`,${badList(ctx)},`.includes(`,${v},`)) { log(ctx, `update: ${v} failed before; skipping it`); say(`${v} failed its checks before; staying on ${now}.`); return 0 }
    say(`Updating ${ctx.title} ${now} -> ${v}…`)
    const vdir = join(ctx.app, 'versions', v)
    // a release an earlier run fetched and tested, then left waiting for a free moment: not fetched or tested again
    const tested = existsSync(join(vdir, '.tested')) && readf(join(vdir, '.tested')) === readf(join(vdir, '.release-sha256'))
    if (!tested) {
      log(ctx, `update: ${now} -> ${v}`)
      const tgz = await fetchRelease(ctx, r, join(ctx.app, 'downloads'))
      if (!tgz || !unpackRelease(ctx, tgz, v)) { result(ctx, `could not get ${v}; still on ${now}`); log(ctx, `update: could not get ${v}; still on ${now}`); say(`Could not get ${v}; still on ${now} (see ${ctx.logFile}).`); return 1 }
      let why = ''
      if (!prepareVersion(ctx, vdir)) why = 'parts'
      else { const rc = await startCheck(ctx, vdir); if (rc) why = rc === 3 ? 'updater' : 'start' }
      if (why) {
        log(ctx, `update: ${v} failed its checks here (${why}); not switched, still on ${now}`)
        markBad(ctx, v); rmSync(vdir, { recursive: true, force: true })
        result(ctx, `${v} failed its checks and was not installed; still on ${now}`)
        say(`${v} failed its checks, so nothing changed: still on ${now}.`)
        return 1
      }
      copyFileSync(join(vdir, '.release-sha256'), join(vdir, '.tested'))
    }
    // never in the middle of his work: typed in a chat, the update job waits for the free moment, not this command
    if (!auto && await busyNow(ctx, waitedFor(ctx, v))) {
      if (to) { o.say(`${ctx.title} is in the middle of something. Run this again when it's done; nothing changed.`); return 1 }
      result(ctx, `${v} is ready; it switches when ${ctx.title} is free`)
      o.say(`${v} is ready. ${ctx.title} is in the middle of something, so it switches by itself as soon as that's done.`)
      rmSync(lock, { recursive: true, force: true }); handedOver = true // the job takes the lock itself
      if (!(await kickstart(label(ctx, 'update')))) log(ctx, 'update: the update job did not start; the next hourly check switches')
      return 0
    }
    if (!(await waitFree(ctx, v))) { result(ctx, `${v} is ready; it switches when ${ctx.title} is free`); log(ctx, `update: ${v} is ready, but ${ctx.title} was busy all along; the next check switches`); return 0 }
    const prevBefore = linkTarget(join(ctx.app, 'previous'))
    const had = await isLoaded(label(ctx, 'bridge'))
    const step = { at: '' }
    if (!(await activate(ctx, v, had, step))) {
      log(ctx, `update: ${v} did not run after switching (${step.at || 'services'}); going back to ${now}`)
      markBad(ctx, v)
      if (!(await activate(ctx, now, had, { at: '' }))) log(ctx, `update: going back to ${now} failed too`)
      if (prevBefore) setLink(join(ctx.app, 'previous'), prevBefore); else rmSync(join(ctx.app, 'previous'), { force: true })
      rmSync(join(vdir, '.tested'), { force: true })
      result(ctx, `${v} failed after switching and was rolled back to ${now}`)
      say(`${v} did not run here, so it went back to ${now} by itself.`)
      return 1
    }
    rmSync(join(vdir, '.tested'), { force: true })
    istateSet(ctx, { installed: v, previous: now }); result(ctx, `updated ${now} -> ${v}`)
    await tellWhatsNew(ctx, v)
    // keep the newest three (and always the one before)
    const old = readdirSync(join(ctx.app, 'versions')).filter(d => VERSION.test(d)).sort((a, b) => vcmp(b, a))
    for (const d of old.slice(3)) if (d !== v && d !== now) rmSync(join(ctx.app, 'versions', d), { recursive: true, force: true })
    log(ctx, `update: now on ${v}`)
    say(`Updated to ${v}.`)
    return 0
  } finally {
    if (!handedOver) rmSync(lock, { recursive: true, force: true })
  }
}

/** `<name> rollback`: back to the version before; the one left is skipped by updates from then on. */
export async function rollback(ctx: Ctx, o: Out): Promise<number> {
  loadConf(ctx)
  const prev = basename(linkTarget(join(ctx.app, 'previous')) ?? '')
  if (!prev || !existsSync(join(ctx.app, 'versions', prev))) { o.say('There is no earlier version to go back to.'); return 1 }
  const now = ctx.version
  if (!(await activate(ctx, prev, false, { at: '' }))) { o.say(`Going back to ${prev} failed (see ${ctx.logFile}).`); return 1 }
  markBad(ctx, now); istateSet(ctx, { installed: prev, last_result: `rolled back ${now} -> ${prev}` })
  o.say(`Went back: ${now} -> ${prev}. ${now} will be skipped by updates.`)
  return 0
}

/**
 * `<name> update-timer`: the hourly update job, written again by this version and reloaded when the scheduler still has
 * another. An update is run by the version before it, which can't reload the job it runs in: the new bridge runs this
 * two minutes after it starts (src/lib/upkeep.ts). Never while an update runs (reloading its job would end it): busy.
 * Says one word: current | reloaded | busy | failed.
 */
export async function updateTimer(ctx: Ctx, o: Out): Promise<number> {
  loadConf(ctx)
  if (!existsSync(join(ctx.app, 'current'))) { o.say('failed'); return 1 }
  const f = join(ctx.c.LAUNCHD_DIR || join(ctx.app, 'launchd'), `${label(ctx, 'update')}.${ctx.win ? 'xml' : 'plist'}`)
  const before = readf(f)
  if (kit(ctx, cur(ctx, 'scripts', 'kit-config.ts'), ['files'], { capture: true, log: true }).status !== 0) { o.say('failed'); return 1 }
  if (before != null && before === readf(f) && await isLoaded(label(ctx, 'update'))) { o.say('current'); return 0 }
  if (updateRunning(ctx)) { o.say('busy'); return 75 }
  if (await loadService(ctx, 'update')) { log(ctx, 'update timer: every hour, and at sign-in'); o.say('reloaded'); return 0 }
  o.say('failed'); return 1
}
