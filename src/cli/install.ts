// The first run on Windows (and a repair): checks the PC, gets tmux (psmux) if missing, sets this version up, links
// WhatsApp, starts the background jobs, and says what to do next. The core screens of bin/cli's install (macOS);
// the parts Windows does not have yet (old chats, voice notes, Bruce's browser logins) are said as skipped.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { arch, release } from 'node:os'
import { dirname, join } from 'node:path'
import { ensureLogs, loadConf, log, out, type Ctx, type Out } from './ctx.ts'
import { claudeSaid, cur, findClaude, gone, istateGet, istateSet, kit, label, linkWhatsapp, NO_CODE_CHECK, startServices, tryBackgroundClaude, bridgeGet } from './core.ts'
import { claudeFallback } from './commands.ts'
import { ask, pressEnter } from './tty.ts'
import { MIN_WINDOWS_BUILD, windowsBuild } from '../platform/device.ts'
import { findProgram, joinPath } from '../platform/bins.ts'
import { linkTarget, setLink } from '../platform/links.ts'
import { isInside, lastPart, tilde } from '../platform/pathText.ts'
import { makePrivate } from '../platform/privateDir.ts'
import { kickstart, isLoaded, stop } from '../platform/services.ts'

/** psmux (tmux for Windows), pinned: the release zip and its SHA-256 (as Scoop's manifest gives them). */
export const PSMUX = {
  version: '3.4.0',
  x64: 'a66b6be7c13c6fa0dc3660a267b9e34eaa91a4eb7f07fbd55a0468018bd0f721',
  arm64: 'b123398e3b37408032bc268b4da6e7a6eab5b56461e0c3414914513a57a7a5cf',
  url: (v: string, a: string) => `https://github.com/psmux/psmux/releases/download/v${v}/psmux-v${v}-windows-${a}.zip`,
}
const sys32 = (exe: string) => join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe)
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

class Stop extends Error {}

export async function install(ctx: Ctx, _args: string[]): Promise<number> {
  const t0 = Date.now()
  const o = out(ctx), { B, D, R, PINK } = o.L
  const short = (p: string) => tilde(p, ctx.home, 'win32')
  // too old a PC is said first, before the welcome, and nothing is installed
  const build = windowsBuild()
  if (build && build < MIN_WINDOWS_BUILD) o.fail(`This PC has Windows ${release()}. ${ctx.title} needs Windows 10 21H2 (build ${MIN_WINDOWS_BUILD}) or newer.`, 'Update Windows (Settings > Windows Update), then run the same line again. Nothing was installed.')
  mkdirSync(join(ctx.app, 'versions'), { recursive: true }); ensureLogs(ctx); makePrivate(ctx.state)

  // 1. Welcome (the yes to permission prompts off is given here)
  o.clear()
  if (ctx.fancy) {
    for (const l of ['', `  ${B}Welcome to ${PINK}${ctx.title}${R} ${D}v${ctx.version}${R}`, '',
      `  ${B}Claude Code in your WhatsApp.${R} ${D}Message yourself; this PC does the work.${R}`, '',
      `  ${D}·${R} Claude Code runs with permission prompts off, so it works while you're away.`,
      `  ${D}·${R} It links WhatsApp the way WhatsApp Web does (unofficial, a small risk).`,
      `  ${D}·${R} What it reads goes to Claude. Nothing goes to anyone without your yes.`,
      `  ${D}·${R} Exceptions: a short line to the Bruce team when it can't do something.`,
      `  ${D}·${R} And a weekly count: a random code, new each week, and Bruce's version.`,
      `  ${D}·${R} And if something breaks: where it broke, never anything of yours.`, '']) o.say(l)
    if (!(await pressEnter(ctx, o, 'Press Enter to set it up · Esc to leave'))) { o.say(''); o.say('  Nothing was changed. Run the same line again any time.'); return 0 }
  } else {
    o.say(`${ctx.title} ${ctx.version}: Claude Code in your WhatsApp. Setting it up on this PC.`)
    o.say('It runs Claude Code with permission prompts off, links WhatsApp like WhatsApp Web (unofficial), works while the PC is awake.')
  }
  log(ctx, `install ${ctx.version} start (fancy=${ctx.fancy ? 1 : 0})`)

  // 2. The PC
  o.clear(); o.header()
  if (ctx.fancy) { o.say(`  ${B}Checking your PC${R}`); o.say('') }
  o.ok(`Windows ${release()}`, arch() === 'arm64' ? 'Arm' : 'x64')
  o.ok(`Node ${process.versions.node}`)
  let tmux = ctx.c.TMUX_BIN && existsSync(ctx.c.TMUX_BIN) ? ctx.c.TMUX_BIN : findProgram('tmux', { home: ctx.home, extra: [psmuxDir(ctx)] })
  if (!tmux) {
    tmux = await step(ctx, o, 'Getting tmux (psmux)', () => getPsmux(ctx))
    if (!tmux) o.fail('tmux (psmux) did not download', 'Check the internet connection, then run the same line again. Nothing else changed.')
  }
  o.ok('tmux', 'psmux')
  const claude = findClaude(ctx)
  // like the Mac: Claude Code is the person's own, installed and signed in by them (signing in needs their browser)
  if (!claude) o.fail('Claude Code is not on this PC', `${ctx.title} runs on Claude Code. Install it (in PowerShell: irm https://claude.ai/install.ps1 | iex), sign in once by running claude, then run the same line again.`)
  const cv = spawnSync(claude, ['--version'], { encoding: 'utf8', windowsHide: true }).stdout?.split(/\s/)[0] ?? ''
  o.ok(`Claude Code ${cv}`, 'uses the login you already have')

  // this version, its packages, this PC's settings
  if (!isInside(ctx.root, join(ctx.app, 'versions'))) o.fail(`run ${ctx.install || 'the install line'} (it unpacks into ${join(ctx.app, 'versions')})`)
  if (!(await step(ctx, o, `Getting ${ctx.title}'s packages`, () => prepareVersion(ctx)))) o.fail('the packages did not install', `Nothing changed. See ${ctx.logFile}`)
  const here = lastPart(ctx.root), curLink = join(ctx.app, 'current')
  const was = linkTarget(curLink)
  if (!was || lastPart(was) !== here) {
    if (was) setLink(join(ctx.app, 'previous'), was)
    setLink(curLink, join('versions', here))
  }
  if (!writeConfig(ctx, tmux)) o.fail("could not write this PC's settings", `See ${ctx.logFile}`)
  loadConf(ctx)
  o.ok(`${ctx.title} ${ctx.version}`, short(ctx.app))
  log(ctx, `the ${ctx.name} command: ${linkCommand(ctx)}`) // an extra, never mentioned
  // voice notes: whisper.cpp, ffmpeg and the model (~550 MB) get in in the background, as on the Mac (src/cli/voice-win.ts)
  if (!ctx.sandbox) {
    const { spawn } = await import('node:child_process')
    spawn(process.execPath, [cur(ctx, 'bin', 'cli.ts'), 'voice-setup'], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env }).unref()
    o.ok('Voice notes', 'getting ready in the background (a one-time download)')
  } else o.skip('Voice notes', 'not in a sandbox')

  // the Claude login, tried the way the background job will use it
  if (!tryBackgroundClaude(ctx, claude)) {
    await sleep(5000) // a sign-in finished seconds ago may not be readable yet
    if (!tryBackgroundClaude(ctx, claude)) {
      if (ctx.fancy) { if (!(await claudeFallback(ctx))) o.fail('Claude could not be reached from the background', `See ${ctx.logFile}, then run the same line again.`) }
      else {
        const said = claudeSaid(ctx)
        o.fail(`Claude could not be reached from the background${said ? ` (Claude Code says: ${said})` : ''}`,
          `Next: open a terminal window that runs "${ctx.me} claude-token". The person approves in the browser and pastes one token there; it never goes through this chat. Then run the setup again.`)
      }
    }
  }
  o.ok('Claude answers from the background')
  o.doneAdd(o.okLine('Your PC is ready', 'Node, tmux, Claude Code'))

  // 3. WhatsApp
  let linked = true, why: '' | 'no_code' | 'refused' = ''
  const { waLinked } = await import('./core.ts')
  if (waLinked(ctx)) o.doneAdd(o.okLine('WhatsApp is linked', `to link again: ${ctx.me} link`))
  else {
    // a bridge still running (a repair) is gone before the code shows: never two holders of the new login
    try { writeFileSync(join(ctx.state, 'bridge-stopped'), `${process.pid}\n`) } catch {}
    await stop(label(ctx, 'bridge')); await gone(ctx, 'bridge')
    const r = await linkWhatsapp(ctx, o)
    linked = r.linked; why = r.why
    if (linked) o.doneAdd(o.okLine('WhatsApp linked', 'this PC is under Linked devices on your phone'))
    else if (why === 'no_code') o.doneAdd(o.skipLine('WhatsApp not linked: it sent no code', `${ctx.me} link tries again`))
    else if (why === 'refused') o.doneAdd(o.skipLine('WhatsApp turned the link down', `${ctx.me} link tries again`))
    else o.doneAdd(o.skipLine('WhatsApp not linked yet', `${ctx.me} link when you have your phone`))
  }
  // old chats: read through WhatsApp for Windows; offered here, where the person is at the PC for Windows's yes
  {
    const h = await import('../lib/history-windows.ts')
    if (h.policyValue() === h.POLICY_VALUE) o.doneAdd(o.okLine('Old chats', 'read through WhatsApp for Windows'))
    else if (!h.whatsAppPackage()) o.doneAdd(o.skipLine('Old chats', `need WhatsApp for Windows (free, Microsoft Store), then ${ctx.me} history`))
    else if (ctx.sandbox || !ctx.fancy) o.doneAdd(o.skipLine('Old chats', `one yes on this PC: ${ctx.me} history`))
    else {
      o.clear(); o.header()
      const r = await ask(ctx, o, 'Read your old chats?', `So ${ctx.title} can find people and look back in your chats. Read through WhatsApp for Windows.`,
        ['Yes|Windows asks for a yes; WhatsApp restarts once', `Not now|${ctx.me} history any time`])
      if (r !== 1) o.doneAdd(o.skipLine('Old chats', `${ctx.me} history any time`))
      else if (await (await import('./history-win.ts')).historySetup(ctx, o) === 0) o.doneAdd(o.okLine('Old chats', 'read through WhatsApp for Windows'))
      else o.doneAdd(o.skipLine('Old chats', `not on yet: ${ctx.me} history any time`))
    }
  }

  // 4. Start it
  o.clear(); o.header()
  const started = await startServices(ctx)
  if (started === 0) o.doneAdd(o.okLine(`${ctx.title} is running`, 'in the background, and after a restart'))
  else if (started === 2) o.doneAdd(o.warnLine(`${ctx.title} is set up but not started`, `tell the person: Claude Code will run with permission prompts off, so it can work while they're away; WhatsApp links like WhatsApp Web (unofficial); it works while the PC is awake. After their yes: set ${ctx.acceptVar}=1 and run ${ctx.me} start`))
  else o.doneAdd(o.warnLine(`${ctx.title} did not start`, `${ctx.me} repair (log: ${join(ctx.state, 'bridge.log')})`))
  await appsScreen(ctx, o)
  const before = istateGet(ctx, 'installed')
  istateSet(ctx, { installed: ctx.version, installed_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z') })
  if (before && before !== ctx.version && newer(ctx.version, before)) { istateSet(ctx, { previous: before }); await tellWhatsNew(ctx) }
  log(ctx, `install ${ctx.version} done in ${Math.round((Date.now() - t0) / 1000)} s`)

  // 5. What to do now
  finishScreen(ctx, o, linked, why)
  return 0
}

/** "Label…" while it runs, output to the log; the ✓ line comes from the caller. */
export async function step<T>(ctx: Ctx, o: Out, label: string, f: () => T | Promise<T>): Promise<T> {
  if (ctx.fancy) process.stdout.write(`  ${o.L.SKY}…${o.L.R}  ${label}`); else o.say(`  ${label}...`)
  const r = await f()
  if (ctx.fancy) process.stdout.write('\r\x1b[K')
  return r
}

export const psmuxDir = (ctx: Ctx) => join(ctx.app, 'tools', 'psmux')

/** psmux's release zip, checked against its pinned SHA-256, unpacked into the product's own folder. No admin. */
export async function getPsmux(ctx: Ctx, fetchZip: (url: string) => Promise<Buffer> = async u => Buffer.from(await (await fetch(u, { signal: AbortSignal.timeout(120_000) })).arrayBuffer())): Promise<string> {
  const a = arch() === 'arm64' ? 'arm64' : 'x64'
  try {
    const zip = await fetchZip(PSMUX.url(PSMUX.version, a))
    const got = createHash('sha256').update(zip).digest('hex')
    if (got !== PSMUX[a]) { log(ctx, `psmux's download does not match its checksum (${got}); not used`); return '' }
    const dir = psmuxDir(ctx)
    rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true })
    const file = join(dir, 'psmux.zip')
    writeFileSync(file, zip)
    // Windows' own tar (bsdtar) unpacks zip files; Git's tar, earlier on PATH, does not
    if (spawnSync(sys32('tar.exe'), ['-xf', file, '-C', dir], { windowsHide: true }).status !== 0) return ''
    rmSync(file, { force: true })
    return findIn(dir, 'tmux.exe')
  } catch (e) { log(ctx, `psmux did not download: ${(e as Error).message}`); return '' }
}
function findIn(dir: string, name: string): string {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isFile() && e.name.toLowerCase() === name) return p
    if (e.isDirectory()) { const f = findIn(p, name); if (f) return f }
  }
  return ''
}

/** A version's packages (tried twice: one network hiccup must not cost a release). npm runs through node: no shell. */
export function prepareVersion(ctx: Ctx, dir = ctx.root): boolean {
  if (existsSync(join(dir, 'node_modules', '@whiskeysockets', 'baileys'))) return true
  const prep = ctx.env[`${ctx.up}_PREPARE_CMD`]
  if (prep) return spawnSync(prep, { cwd: dir, shell: true, stdio: 'ignore' }).status === 0
  // npm beside this node (Windows: node_modules\npm; a Mac's nodejs.org node: lib/node_modules/npm)
  const npm = [join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'), join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')].find(p => existsSync(p))
  if (!npm) return false
  for (let i = 0; i < 2; i++) {
    if (spawnSync(process.execPath, [npm, 'ci', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: dir, stdio: 'ignore', windowsHide: true }).status === 0) return true
  }
  return false
}

/** This computer's settings, kept across versions in APP/config.env, then the files made from them. */
export function writeConfig(ctx: Ctx, tmux: string): boolean {
  const extra: string[] = []
  if (ctx.standin) extra.push('--standin', '1')
  if (ctx.browserVar) extra.push('--browser', ctx.browserVar)
  if (!/^CLAUDE_CONFIG_DIR=/m.test(existsSync(ctx.conf) ? readFileSync(ctx.conf, 'utf8') : '')) extra.push('--claude-config', ctx.env.CLAUDE_CONFIG_DIR || join(ctx.home, '.claude'))
  const sep = ctx.win ? ';' : ':'
  const env = { ...ctx.env, CLAUDE_WA_CONFIG: ctx.conf, PATH: joinPath([dirname(tmux), ...(ctx.env.PATH ?? '').split(sep)], ctx.platform) }
  const kc = cur(ctx, 'scripts', 'kit-config.ts')
  const run = (args: string[]) => spawnSync(ctx.node, [kc, ...args], { env, stdio: 'ignore', windowsHide: true }).status === 0
  return run(['write', '--kit', join(ctx.app, 'current'), '--app-dir', ctx.app, '--state', ctx.state, '--port', ctx.port, '--tmux', ctx.tmuxName, '--label-prefix', ctx.labelPrefix, ...extra])
    && run(['files'])
}

/**
 * The `<name>` command, an extra: a one-line launcher in a folder already on PATH that every user can write to
 * (WindowsApps in the user's own AppData), never anyone else's file. Returns what happened, for the log.
 */
export function linkCommand(ctx: Ctx): string {
  if (ctx.sandbox) return 'not linked (sandbox)'
  const other = findProgram(ctx.name, { home: ctx.home })
  const dir = join(ctx.env.LOCALAPPDATA || join(ctx.home, 'AppData', 'Local'), 'Microsoft', 'WindowsApps')
  const file = join(dir, `${ctx.name}.cmd`)
  const body = launcherShim(join(ctx.app, 'current', 'bin', `${ctx.name}.cmd`))
  if (other && other.toLowerCase() !== file.toLowerCase()) return `not linked: another program is called ${ctx.name} (${other})`
  if (existsSync(file) && !readFileSync(file, 'utf8').includes(join(ctx.app, 'current'))) return `not linked: ${file} is someone else's`
  if (!existsSync(dir)) return 'not linked: no WindowsApps folder'
  writeFileSync(file, body)
  writeFileSync(join(ctx.app, 'command-link'), file + '\n')
  return 'linked'
}
/** One line, so cmd.exe never reads the file again after the command ends (an uninstall removes it); `call` reads
 *  errorlevel after the command ends, so its exit code passes through. */
export const launcherShim = (target: string) => `@"${target}" %* & call exit /b %%errorlevel%%\r\n`


export async function appsScreen(ctx: Ctx, o: Out): Promise<void> {
  kit(ctx, cur(ctx, 'scripts', 'apps.ts'), ['scan'], { capture: true, log: true })
  const list = kit(ctx, cur(ctx, 'scripts', 'apps.ts'), ['list', '--told'], { capture: true }).stdout.trimEnd()
  if (!list.includes('•')) return
  if (!ctx.fancy) { o.say(list); o.say(`(Apps from the person's Claude account: ask which to keep; then: ${ctx.me} apps on NAME)`); return }
  const { B, D, R } = o.L
  o.clear(); o.header()
  o.say(`  ${B}Apps from your Claude account${R}`)
  o.say(`  ${D}${ctx.title} uses only the ticked ones. Work apps stay off until you say so.${R}`)
  o.say('')
  for (const l of list.split('\n').filter(l => l.includes('•'))) o.say(`  ${l}`)
  o.say('')
  o.say(`  ${D}To change one, on WhatsApp: let ${ctx.title} use Slack, or stop using Gmail.${R}`)
  o.say('')
  await Promise.race([pressEnter(ctx, o, 'Press Enter to go on'), sleep(60_000)])
  o.doneAdd(o.okLine('Apps from your Claude account', 'only the ticked ones; on WhatsApp: which apps can you use?'))
}

const newer = (a: string, b: string) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) { if ((x[i] ?? 0) > (y[i] ?? 0)) return true; if ((x[i] ?? 0) < (y[i] ?? 0)) return false }
  return false
}

export async function tellWhatsNew(ctx: Ctx): Promise<void> {
  const v = ctx.version
  let news = ''
  try {
    const t = readFileSync(join(ctx.app, 'versions', v, 'WHATSNEW.md'), 'utf8')
    const m = t.split(/\n(?=## )/).find(s => s.startsWith(`## ${v}`))
    news = m ? m.split('\n').slice(1).filter(l => l.trim()).map(l => l.replace(/^[-*] /, '• ')).slice(0, 4).join('\n') : ''
  } catch {}
  if (!news) return
  writeFileSync(join(ctx.state, 'whats-new.json'), JSON.stringify({ version: v, text: `Updated to ${v}. What's new:\n${news}` }))
  if (await bridgeGet(ctx, '/ping') && await isLoaded(label(ctx, 'bridge'))) await kickstart(label(ctx, 'bridge'), { kill: true })
}

export function finishScreen(ctx: Ctx, o: Out, linked: boolean, why: string, next = ''): void {
  const here = `this ${ctx.device}`, term = ctx.win ? 'in a terminal' : 'in Terminal'
  const hooked = kit(ctx, cur(ctx, 'scripts', 'kit-config.ts'), ['hooked'], { capture: true }).status === 0
  const skilled = kit(ctx, cur(ctx, 'scripts', 'kit-config.ts'), ['skilled'], { capture: true }).status === 0
  const { B, D, R, SKY, TEAL, AMBER } = o.L, me = ctx.me
  o.clear(); o.header()
  if (!ctx.fancy) {
    o.say('')
    if (!linked) {
      // "Done" stays the line's first word: a chat waiting on the setup looks for it
      o.say(why === 'no_code' ? `Done, except WhatsApp isn't linked: it sent no code to scan, so ${ctx.title} can't answer. ${NO_CODE_CHECK(ctx)} Then ask Claude to link ${ctx.title}'s WhatsApp.`
        : why === 'refused' ? `Done, except WhatsApp isn't linked: it turned the link down, so ${ctx.title} can't answer. Ask Claude to link ${ctx.title}'s WhatsApp: that shows a new code.`
          : `Done, except WhatsApp isn't linked yet, so ${ctx.title} can't answer. When you have your phone, ask Claude to link ${ctx.title}'s WhatsApp.`)
      if (hooked) o.say(`Once it's linked, any Claude chat on ${here} can WhatsApp someone after the person's yes (typed in a Claude Code chat ${term}; on WhatsApp from the Claude app): it added two small hooks to their Claude Code settings.`)
      if (skilled) o.say(`Every Claude Code chat on ${here} now knows ${ctx.title}: it added a small skill to their Claude Code.`)
      o.say('It starts by itself at login and updates itself.')
      o.say(`To see how it is, link WhatsApp or remove it: ${me} again`)
      if (next) o.say(next)
      return
    }
    o.say('Done. Now: open WhatsApp on your phone, search your own name to find Message yourself, and pin it.')
    o.say("Replies there won't buzz your phone: they come from your own number. Say hi. Type settings any time.")
    if (hooked) o.say("Any Claude chat on ${here} can now WhatsApp someone after the person's yes (typed in a Claude Code chat ${term}; on WhatsApp from the Claude app): it added two small hooks to their Claude Code settings.")
    if (skilled) o.say(`Every Claude Code chat on ${here} now knows ${ctx.title}: it added a small skill to their Claude Code.`)
    o.say("Everything else happens in WhatsApp: settings, turning things off, asking if it's there. It starts by itself at login and updates itself.")
    o.say(`To see how it is, link WhatsApp again or remove it: ${me} again`)
    if (next) o.say(next)
    return
  }
  o.rule(); o.say('')
  if (!linked) {
    if (why === 'no_code') { o.say(`  ${AMBER}!${R}  ${B}Almost there.${R} WhatsApp sent no code to scan, so ${ctx.title} can't answer you.`); o.say(`     ${NO_CODE_CHECK(ctx)}`); o.say(`     Then run ${SKY}${me} link${R} and scan the code.`) }
    else if (why === 'refused') { o.say(`  ${AMBER}!${R}  ${B}Almost there.${R} WhatsApp turned the link down, so ${ctx.title} can't answer you.`); o.say(`     Run ${SKY}${me} link${R} and scan the new code.`) }
    else { o.say(`  ${AMBER}!${R}  ${B}Almost there.${R} WhatsApp isn't linked yet, so ${ctx.title} can't answer you.`); o.say('     When you have your phone, run this and scan the code:'); o.say(`     ${SKY}${me} link${R}`) }
    o.say('')
    if (hooked) { o.say(`  ${D}Once it's linked, any Claude Code chat here can WhatsApp someone after your${R}`); o.say(`  ${D}yes: it added two small hooks to your Claude Code.${R}`) }
    if (skilled) { o.say(`  ${D}Every Claude Code chat here now knows ${ctx.title}: it added a small skill to${R}`); o.say(`  ${D}your Claude Code.${R}`) }
    o.say(''); o.say(`  ${D}It starts by itself at login and updates itself. To see how it is or to remove it:${R}`); o.say(`  ${SKY}${me} again${R}`); o.say('')
    return
  }
  o.say(`  ${TEAL}${B}✓${R}  ${B}You're set up.${R} ${D}Now, on your phone:${R}`)
  o.say('')
  o.say(`  1. Open WhatsApp and search your own name: that's ${B}Message yourself${R}.`)
  o.say('  2. Pin it, so it stays on top.')
  o.say(`     ${D}Replies there won't buzz your phone: they come from your own number.${R}`)
  o.say(`  3. Say ${B}hi${R}.`)
  o.say('')
  o.say(`  ${D}Type ${R}settings${D} there any time to turn things on or off.${R}`)
  if (hooked) o.say(`  ${D}Any Claude Code chat here can now WhatsApp someone after your yes: it added two small hooks to your Claude Code.${R}`)
  if (skilled) o.say(`  ${D}Every Claude Code chat here now knows ${ctx.title}: it added a small skill to your Claude Code.${R}`)
  o.say('')
  o.say(`  ${D}It starts by itself at login and updates itself. To see how it is, link WhatsApp again or remove it:${R}`)
  o.say(`  ${SKY}${me} again${R}`)
  o.say('')
}

export { ask, Stop }
