// The history helper (src/native/wa-history-copy.c), macOS only: the one program that opens WhatsApp Desktop's data,
// so the macOS pop-up "… would like to access data from other apps" is never tied to bridge restarts. It runs as its
// own launchd agent; he gives this ONE small program Full Disk Access once. (Was scripts/history-helper.sh.)
//
//   cli history-helper build                  bin/wa-history-copy for this Mac: the release's prebuilt one (checksum
//                                             checked) for the usual install folder, else compiled here
//   cli history-helper prebuild DIR           the release's build (both chips, signed ad hoc, with its checksum)
//   cli history-helper install                no-pop-up mode: the helper reads WhatsApp's data only once Full Disk
//                                             Access is on for it; never a pop-up
//   cli history-helper install --allow-popup  no Full Disk Access needed: macOS asks once at every Mac login
//                                             ("wa-history-copy would like to access data from other apps"), Allow
//                                             lasts until the Mac restarts
//   cli history-helper restart                after Full Disk Access was switched on (not needed: it looks again by itself)
//   cli history-helper status                 running? Full Disk Access on? (asks the helper; shows nothing)
//   cli history-helper uninstall              stop and remove it
//
// Rebuilding makes a new program as far as macOS is concerned, so its Full Disk Access switch would have to be given
// again: `build` does nothing when the source and the state folder are unchanged. `install` makes macOS show its
// "Background Items Added" notice once.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { askHelper } from './history.ts'

export type HelperConf = {
  /** this version's folder: src/native/wa-history-copy.c, prebuilt/ */
  root: string
  /** the bridge's state folder (the socket and the no-pop-up mark live here) */
  state: string
  /** where the helper goes */
  bin: string
  labelPrefix: string
  /** where kit-config writes the launchd files */
  launchdDir: string
  /** the product's name (bruce): the prebuilt one is only for ~/.<name>/state */
  name: string
  home: string
  node: string
}

type Run = (cmd: string, args: string[]) => { status: number | null; stdout?: string; stderr?: string }
const realRun: Run = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8' }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' } }

const sha256 = (file: string): string => { try { return createHash('sha256').update(readFileSync(file)).digest('hex') } catch { return '' } }
const readText = (file: string): string => { try { return readFileSync(file, 'utf8').trim() } catch { return '' } }
const isExe = (file: string): boolean => { try { return (statSync(file).mode & 0o111) !== 0 && statSync(file).isFile() } catch { return false } }

export const paths = (c: HelperConf) => ({
  src: join(c.root, 'src', 'native', 'wa-history-copy.c'),
  prebuilt: join(c.root, 'prebuilt', 'wa-history-copy'),
  sock: join(c.state, 'history-helper.sock'),
  noPopup: join(c.state, 'history-helper.no-popup'),
  label: `${c.labelPrefix}.history`,
  /** the program's own default state folder when none is compiled in */
  defaultState: join(c.home, '.claude', 'channels', 'whatsapp'),
})

export type Built = { ok: boolean; replaced: boolean; lines: string[] }

/**
 * The prebuilt helper in the package, for the default install folder (~/.<name>/state): nothing is compiled on her Mac,
 * so Apple's command line tools are not needed (they need ~19 GB free: fresh-Mac run, 12 Dec 2026). Built from this very
 * source, its checksum and its signature checked before it replaces anything. null = not for this install (compile).
 */
export function fromPrebuilt(c: HelperConf, run: Run = realRun): Built | null {
  const p = paths(c), lines: string[] = []
  if (c.state !== join(c.home, `.${c.name}`, 'state') || !existsSync(p.prebuilt) || !existsSync(p.prebuilt + '.sha256')) return null
  const srcSum = sha256(p.src)
  if (!srcSum || readText(p.prebuilt + '.source-sha256') !== srcSum) { lines.push('the prebuilt helper is not from this source: not used'); return { ok: false, replaced: false, lines } }
  const want = readText(p.prebuilt + '.sha256').split(/\s+/)[0] ?? '', got = sha256(p.prebuilt)
  if (!want || want !== got) { lines.push('the prebuilt helper does not match its checksum: not used'); return { ok: false, replaced: false, lines } }
  if (isExe(c.bin) && readText(c.bin + '.source-sha256') === `prebuilt ${want}`) return { ok: true, replaced: false, lines: [`in place already: ${c.bin}`] }
  mkdirSync(dirname(c.bin), { recursive: true })
  const tmp = c.bin + '.tmp'
  copyFileSync(p.prebuilt, tmp); chmodSync(tmp, 0o755)
  // checked before it replaces anything: a bad file never takes the place of a helper that works
  if (run('/usr/bin/codesign', ['--verify', tmp]).status !== 0) { rmSync(tmp, { force: true }); lines.push("the prebuilt helper's signature does not verify: not used"); return { ok: false, replaced: false, lines } }
  if (isExe(c.bin)) lines.push(`NOTE: a new helper: if Full Disk Access was on for the old one, it has to be given again (${c.name} history).`)
  renameSync(tmp, c.bin)
  writeFileSync(c.bin + '.source-sha256', `prebuilt ${want}\n`)
  lines.push(`in place: ${c.bin} (prebuilt, checksum checked)`)
  return { ok: true, replaced: true, lines }
}

/**
 * Compile + sign. Hardened runtime: macOS then refuses to load anyone else's code into this program
 * (DYLD_INSERT_LIBRARIES and friends), so its Full Disk Access can't be borrowed. The state folder is compiled in when
 * it is not the default one (the program takes no arguments).
 */
export function compile(c: HelperConf, out: string, run: Run = realRun): boolean {
  // Without Apple's command line tools, cc is Apple's stand-in that opens its install window (~19 GB): never call it then.
  if (run('/usr/bin/xcode-select', ['-p']).status !== 0) return false
  const p = paths(c)
  const flags = c.state !== p.defaultState ? [`-DWA_STATE_DIR="${c.state}"`] : []
  return run('cc', ['-O2', '-Wall', '-Wextra', ...flags, '-o', out, p.src, '-lsqlite3']).status === 0
    && run('codesign', ['--force', '--sign', '-', '--options', 'runtime', out]).status === 0
}

/** The helper for this Mac. One built here from the same source stays: replacing it would cost its Full Disk Access. */
export function build(c: HelperConf, run: Run = realRun): Built {
  const p = paths(c)
  const want = `${sha256(p.src)} ${c.state}`
  if (isExe(c.bin) && readText(c.bin + '.source-sha256') === want) return { ok: true, replaced: false, lines: [`built already: ${c.bin}`] }
  const pre = fromPrebuilt(c, run)
  if (pre?.ok) return pre
  const lines = pre?.lines ?? []
  if (run('/usr/bin/xcode-select', ['-p']).status !== 0) return { ok: false, replaced: false, lines: [...lines, "no compiler on this Mac (Apple's command line tools aren't in)"] }
  if (isExe(c.bin)) lines.push(`NOTE: this is a new build: if Full Disk Access was on for the old one, it has to be given again (${c.name} history).`)
  mkdirSync(dirname(c.bin), { recursive: true })
  if (!compile(c, c.bin, run)) return { ok: false, replaced: false, lines: [...lines, 'build failed (needs the Xcode command line tools: xcode-select --install)'] }
  writeFileSync(c.bin + '.source-sha256', want + '\n')
  return { ok: true, replaced: true, lines: [...lines, `built: ${c.bin}`] }
}

/**
 * The release's own build: Apple silicon and Intel in one file, macOS 13.5 and later, the install folder under the
 * real home folder, hardened runtime, signed ad hoc, and its checksums beside it.
 */
export function prebuild(c: HelperConf, out: string, run: Run = realRun): Built {
  const p = paths(c)
  mkdirSync(out, { recursive: true })
  const tmp = mkdtempSync(join(tmpdir(), 'wa-history-copy-'))
  const exe = join(out, 'wa-history-copy')
  const cc = (arch: string) => run('cc', ['-O2', '-Wall', '-Wextra', '-mmacosx-version-min=13.5', `-DWA_STATE_REL=".${c.name}/state"`, '-arch', arch, '-o', join(tmp, arch), p.src, '-lsqlite3']).status === 0
  const ok = cc('arm64') && cc('x86_64')
    && run('lipo', ['-create', '-output', exe, join(tmp, 'arm64'), join(tmp, 'x86_64')]).status === 0
    && run('codesign', ['--force', '--sign', '-', '--options', 'runtime', exe]).status === 0
  rmSync(tmp, { recursive: true, force: true })
  if (!ok) return { ok: false, replaced: false, lines: ['prebuild failed'] }
  writeFileSync(exe + '.sha256', `${sha256(exe)}  wa-history-copy\n`)
  writeFileSync(exe + '.source-sha256', sha256(p.src) + '\n')
  return { ok: true, replaced: true, lines: [`built: ${exe} (${(run('lipo', ['-archs', exe]).stdout ?? '').trim()})`] }
}

/** What the helper said, in his words; code 0 = old chats readable (or readable after a pop-up he allows). */
export function statusText(r: { ok?: boolean; timedOut?: boolean; error?: string; fda?: boolean; pid?: number; busyWith?: string; busyMs?: number } | null, noPopup: boolean, c: Pick<HelperConf, 'bin' | 'name'>): { text: string; code: number } {
  if (!r) return { text: `not installed (or not started yet): chat history can't be read. Install: ${c.name} history`, code: 1 }
  const busy = r.busyWith ? ` Busy now: ${r.busyWith} (${Math.round((r.busyMs ?? 0) / 1000)} s; it stops a stuck job by itself after 15 s).` : ''
  const code = r.ok && (r.fda || !noPopup) ? 0 : 3
  if (r.timedOut) return { text: `helper is running but not answering: a macOS pop-up may be waiting on the Mac screen, or it is stuck. Fix: ${c.name} history-helper restart`, code }
  if (!r.ok) return { text: `helper is not running: ${r.error ?? 'no answer'}`, code }
  if (r.fda) return { text: `helper running (pid ${r.pid}). Full Disk Access: ON. macOS will never ask.${busy}`, code }
  if (noPopup) return { text: `helper running (pid ${r.pid}). Full Disk Access: OFF, no-pop-up mode: chat history stays unreadable (and no pop-up can come) until Full Disk Access is switched on for ${c.bin} (${c.name} history)`, code }
  return { text: `helper running (pid ${r.pid}). Full Disk Access: OFF. macOS asks once after every Mac login; Allow lasts until the Mac restarts.`, code }
}

export async function status(c: HelperConf): Promise<{ text: string; code: number }> {
  const p = paths(c)
  if (!existsSync(p.sock)) return statusText(null, false, c)
  return statusText(await askHelper(p.sock, 'status', 3000), existsSync(p.noPopup), c)
}

/** The helper from a config: the installed one's (config.env's values) or a kit run from its own folder. */
export function helperConf(o: { root: string; c: Record<string, string>; app: string; state: string; labelPrefix: string; name: string; home?: string; node: string }): HelperConf {
  return {
    root: o.root, name: o.name, node: o.node, home: o.home ?? homedir(),
    state: o.c.CLAUDE_WA_STATE || o.state,
    bin: o.c.HELPER_BIN || join(o.app, 'bin', 'wa-history-copy'),
    labelPrefix: o.c.LABEL_PREFIX || o.labelPrefix,
    launchdDir: o.c.LAUNCHD_DIR || join(o.app, 'launchd'),
  }
}

/** `cli history-helper …`: the lines it prints and its exit code. macOS only. */
export async function helperCommand(c: HelperConf, args: string[], say: (line: string) => void, kitConfigFiles: () => boolean): Promise<number> {
  const svc = await import('../platform/services.ts')
  const p = paths(c)
  const show = async () => { const s = await status(c); say(s.text); return s.code }
  switch (args[0]) {
    case 'build': { const b = build(c); b.lines.forEach(say); return b.ok ? 0 : 1 }
    case 'prebuild': {
      if (!args[1]) { say('usage: history-helper prebuild DIR'); return 2 }
      const b = prebuild(c, args[1]); b.lines.forEach(say); return b.ok ? 0 : 1
    }
    case 'install': {
      const b = build(c); b.lines.forEach(say)
      if (!b.ok) return 1
      mkdirSync(c.state, { recursive: true }); chmodSync(c.state, 0o700)
      if (args[1] === '--allow-popup') rmSync(p.noPopup, { force: true }); else writeFileSync(p.noPopup, '')
      const made = join(c.launchdDir, `${p.label}.plist`)
      if (!existsSync(made) && !kitConfigFiles()) return 1
      const agents = join(homedir(), 'Library', 'LaunchAgents')
      mkdirSync(agents, { recursive: true }); copyFileSync(made, join(agents, `${p.label}.plist`))
      if (await svc.isLoaded(p.label)) {
        // a new file: the running helper is the old one, so it is started again (its Full Disk Access is the new file's).
        // Otherwise never restart a running helper here: in --allow-popup mode that throws away its Allow (a new pop-up).
        if (b.replaced) await svc.kickstart(p.label, { kill: true })
        else say('already installed and running; the mode is updated (the helper reads it on every request).')
      } else if (await svc.ensureLoaded(p.label, c.launchdDir) === 'failed') { say('could not start the helper'); return 1 }
      await new Promise(r => setTimeout(r, 2000))
      return show()
    }
    case 'restart':
      if (!existsSync(p.noPopup)) say('NOTE: pop-up mode: unless Full Disk Access is on, macOS asks once more now (wa-history-copy would like to access data from other apps).')
      if (!(await svc.kickstart(p.label, { kill: true }))) { say('the helper is not installed'); return 1 }
      await new Promise(r => setTimeout(r, 2000))
      return show()
    case 'build-to': return args[1] && compile(c, args[1]) ? 0 : 1   // for the tests: the installed recipe, to another path
    case 'status': {
      const code = await show()
      // Only the open WhatsApp app writes new messages into its database.
      if (spawnSync('/usr/bin/pgrep', ['-x', 'WhatsApp']).status !== 0) say('NOTE: WhatsApp is not open on this Mac: the history stops at the moment it was closed and catches up once it is opened.')
      return code
    }
    case 'uninstall': {
      if (await svc.ensureUnloaded(p.label) === 'failed') { say('could not stop the helper; nothing removed'); return 1 }
      for (const f of [p.sock, p.sock + '.lock', p.noPopup]) rmSync(f, { force: true })
      say("removed: chat history can't be read until it is installed again")
      return 0
    }
    default:
      say('usage: history-helper build | prebuild DIR | install [--allow-popup] | restart | status | uninstall')
      return 2
  }
}
