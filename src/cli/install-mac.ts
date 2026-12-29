// The first run on a Mac (and a repair), in TypeScript: it was bin/cli's install (zsh). bin/cli (a short launcher)
// has already found Node 24 or got it from nodejs.org, so this runs on it. Checks the Mac, gets tmux (Homebrew) if
// missing, sets this version up, links WhatsApp, offers old chats, starts the background jobs, and says what next.
// Where a setup stops is told to the Bruce team (setupReport: a step's code, never anything of the person's).

import { spawn, spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync, chmodSync, lstatSync, readlinkSync, realpathSync, symlinkSync, rmSync } from 'node:fs'
import { arch } from 'node:os'
import { dirname, join } from 'node:path'
import { ensureLogs, loadConf, log, out, type Ctx, type Out } from './ctx.ts'
import { claudeSaid, cur, findClaude, gone, istateGet, istateSet, kit, label, linkWhatsapp, loadService, startServices, tryBackgroundClaude, waLinked } from './core.ts'
import { claudeFallback } from './commands.ts'
import { appsScreen, finishScreen, prepareVersion, step, tellWhatsNew, writeConfig } from './install.ts'
import { WHATSAPP_APP, brewWritable, checkNameMac, filesMac, filesOk, findBrew, foreignCommand, historyReadableMac, historySetupMac, openWhatsAppMac } from './mac.ts'
import { ask, pressEnter } from './tty.ts'
import { linkTarget, setLink } from '../platform/links.ts'
import { isInside, lastPart, tilde } from '../platform/pathText.ts'
import { stop } from '../platform/services.ts'
import { readProduct } from '../lib/product.ts'
import { vcmp } from '../lib/your-changes.ts'

export const MIN_MACOS = '13.5'
const LFG_LINE = 'curl -fsSL https://raw.githubusercontent.com/udayanwalvekar/lfg/main/lfg.sh | bash'
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

const macVersion = (ctx: Ctx) => ctx.env[`${ctx.up}_MACOS`] || (spawnSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).stdout ?? '').trim()
const toolDirs = (ctx: Ctx) => (ctx.env[`${ctx.up}_TOOL_DIRS`] || '/opt/homebrew/bin /usr/local/bin').split(/\s+/).filter(Boolean)
const isExe = (p: string) => { try { accessSync(p, constants.X_OK); return true } catch { return false } }
const isAdmin = (ctx: Ctx) => {
  const set = ctx.env[`${ctx.up}_ADMIN`]
  if (set) return set === '1'
  return ` ${(spawnSync('/usr/bin/id', ['-Gn'], { encoding: 'utf8' }).stdout ?? '').trim()} `.includes(' admin ')
}
function haveTmux(ctx: Ctx): boolean {
  if (!ctx.env[`${ctx.up}_TOOL_DIRS`] && spawnSync('/bin/zsh', ['-c', 'command -v tmux'], { stdio: 'ignore' }).status === 0) return true
  return toolDirs(ctx).some(d => isExe(join(d, 'tmux')))
}
const tmuxPath = (ctx: Ctx) => toolDirs(ctx).map(d => join(d, 'tmux')).find(isExe)
  || (spawnSync('/bin/zsh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).stdout ?? '').trim() || 'tmux'
const brewBegun = (ctx: Ctx) => toolDirs(ctx).some(d => existsSync(join(dirname(d), 'Cellar')))
const awakeOn = (ctx: Ctx) => { try { return JSON.parse(readFileSync(join(ctx.state, 'keep-awake.json'), 'utf8')).on === true } catch { return false } }
const awakeSwitch = (ctx: Ctx, on: boolean) => writeFileSync(join(ctx.state, 'keep-awake.json'), JSON.stringify({ on, at: new Date().toISOString() }))
const browserInUse = (ctx: Ctx) => (ctx.c.BROWSER || 'headless') !== 'off' && !!ctx.c.BROWSER_PORT && existsSync(join(ctx.app, 'launchd', `${label(ctx, 'browser')}.plist`))
const hasLfg = () => spawnSync('/bin/zsh', ['-c', 'command -v lfg'], { stdio: 'ignore' }).status === 0

/**
 * One line to the Bruce team when a setup stops at a step: the step's code, the version, macOS, the chip and Node's
 * version, nothing else. Once per version and step; only an installed copy sends (a sandbox only to its test's file).
 */
export async function setupReport(ctx: Ctx, code: string): Promise<void> {
  if (!/^[A-Z][A-Z0-9_]*$/.test(code) || code.length > 40 || !/^\d+\.\d+\.\d+$/.test(ctx.version)) return
  let url = ''
  if (ctx.sandbox) url = ctx.env[`${ctx.up}_PROBLEM_URL`] || ''
  else if (isInside(ctx.root, join(ctx.app, 'versions'))) url = (readProduct(ctx.root) as { problemReports?: string }).problemReports || ''
  if (!url) return
  const mark = existsSync(ctx.state) ? join(ctx.state, `.setup-report-${ctx.version}-${code.replace(/^HOMEBREW_.*/, 'HOMEBREW')}`) : ''
  if (mark && existsSync(mark)) return
  let macos = macVersion(ctx); if (!/^\d+(\.\d+){0,2}$/.test(macos)) macos = ''
  const chip = arch() === 'x64' ? 'x64' : arch() === 'arm64' ? 'arm64' : ''
  const body = JSON.stringify({ version: ctx.version, from: ctx.version, step: 'setup', macos, chip, node: process.versions.node, error: '', code, at: '' })
  if (url.startsWith('file:')) appendFileSync(url.slice(5), body + '\n')
  else if (url.startsWith('https://')) {
    try { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(10_000) }); if (!r.ok) throw new Error(String(r.status)) } catch { log(ctx, `setup report: not sent (${code})`); return }
  } else return
  if (mark) writeFileSync(mark, '')
  log(ctx, `setup report: sent (${code})`)
}

/** The welcome picture (assets/<name>.txt, then the word alone), centred, when the window is big enough for it and the rest. */
function picture(ctx: Ctx, o: Out, file: string, otherLines: string[]): boolean {
  if (!ctx.fancy || !existsSync(file)) return false
  const strip = (l: string) => l.replace(/\x1b\[[0-9;]*m/g, '')
  const lines = readFileSync(file, 'utf8').replace(/\n$/, '').split('\n')
  const shown = lines.filter(l => strip(l).trim())
  if (!shown.length) return false
  const cut = Math.min(...shown.map(l => strip(l).match(/^ */)![0].length))
  const w = Math.max(...lines.map(l => [...strip(l)].length - cut))
  const cols = process.stdout.columns || 80, rows = process.stdout.rows || 24
  const need = lines.length + otherLines.reduce((n, l) => n + Math.max(1, Math.ceil([...strip(l)].length / cols)), 0)
  if (w > cols || need > rows) return false
  const pad = ' '.repeat(Math.floor((cols - w) / 2))
  for (let l of lines) {
    if (!strip(l).trim()) { o.say(''); continue }
    let head = '', k = cut
    while (k > 0) {
      const m = l.match(/^(\x1b\[[0-9;]*m)(.*)$/s)
      if (m) { head += m[1]; l = m[2]! } else if (l.startsWith(' ')) { l = l.slice(1); k-- } else break
    }
    l = head + l
    if (l.includes('\x1b')) l = ctx.env.NO_COLOR ? strip(l) : l + '\x1b[0m'
    o.say(pad + l)
  }
  return true
}

/**
 * The `<name>` command, an extra: a link to this product's command in a folder on PATH the person can write to (never
 * replacing anyone else's file; `npm install -g`'s own launcher is left as it is). 0 linked, 1 linked off PATH, 2 not.
 */
export function linkCommandMac(ctx: Ctx): 0 | 1 | 2 {
  if (foreignCommand(ctx)) return 2
  const target = join(ctx.app, 'current', 'bin', 'cli')
  const isOurs = (p: string) => {
    try { const t = readlinkSync(p); if (t.startsWith(ctx.app + '/')) return true } catch {}
    try { return realpathSync(p).startsWith(ctx.app + '/') } catch { return false }
  }
  const exists = (p: string) => { try { lstatSync(p); return true } catch { return false } }
  const link = (p: string) => { try { rmSync(p, { force: true }); symlinkSync(target, p); writeFileSync(join(ctx.app, 'command-link'), p + '\n'); return true } catch { return false } }
  const path = ':' + (ctx.env.PATH ?? '') + ':'
  const dirs = ctx.sandbox ? [join(ctx.home, '.local', 'bin')] : ['/opt/homebrew/bin', '/usr/local/bin', join(ctx.home, '.local', 'bin'), join(ctx.home, 'bin')]
  for (const d of dirs) {
    let w = false; try { accessSync(d, constants.W_OK); w = true } catch {}
    if (!path.includes(`:${d}:`) || !existsSync(d) || !w) continue
    const p = join(d, ctx.name)
    if (exists(p) && !isOurs(p)) continue
    if (link(p)) return 0
  }
  const last = join(ctx.home, '.local', 'bin', ctx.name)
  if (exists(last) && !isOurs(last)) { log(ctx, `not linking ${last}: something else is called ${ctx.name} there`); return 2 }
  mkdirSync(dirname(last), { recursive: true })
  return link(last) ? 1 : 2
}

/** Homebrew's own installer, fetched whole first, then run at the person's keyboard. Each way it stops has its next step. */
async function installHomebrew(ctx: Ctx, o: Out, fail: (code: string, a: string, b?: string) => Promise<never>): Promise<void> {
  const had = brewBegun(ctx)
  const url = ctx.env[`${ctx.up}_BREW_INSTALLER`] || 'https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh'
  let script = ''
  try { script = url.startsWith('file://') ? readFileSync(new URL(url), 'utf8') : await (await fetch(url, { signal: AbortSignal.timeout(60_000) })).text() } catch {}
  if (!script.startsWith('#!')) await fail('HOMEBREW_DOWNLOAD', "Homebrew's installer did not download", 'Check the internet connection, then run the same line again.\n     Nothing was installed.')
  const f = join(ctx.state, '.homebrew-install.sh')
  writeFileSync(f, script)
  let stopped = false
  const onInt = () => { stopped = true }
  process.on('SIGINT', onInt)
  const r = spawnSync('/bin/bash', [f], { stdio: 'inherit' })
  process.off('SIGINT', onInt)
  rmSync(f, { force: true }); o.say('')
  if (stopped || r.signal === 'SIGINT') { o.fail("You stopped Homebrew's installer", `${ctx.title} needs Homebrew. Run the same line again when you're ready.`) }
  if (r.status !== 0) {
    if (!had && !brewBegun(ctx)) await fail('HOMEBREW_NOT_STARTED', 'Homebrew stopped before it installed anything', 'Its last lines above say why. Nothing shows while you type a password.\n     Run the same line to try again.')
    if (spawnSync('/usr/bin/xcode-select', ['-p'], { stdio: 'ignore' }).status !== 0) await fail('HOMEBREW_APPLE_TOOLS', "Homebrew stopped: Apple's command line tools aren't on this Mac", "Run xcode-select --install and click Install in Apple's window. It needs\n     about 19 GB free. When it's done, run the same line again.")
    await fail('HOMEBREW_UNFINISHED', 'Homebrew stopped partway', 'Its last lines above say why.\n     Run the same line again: it goes on from there.')
  }
  if (!findBrew(ctx)) await fail('HOMEBREW_NOT_FOUND', "Homebrew's installer finished, but Homebrew isn't on this Mac", 'Install it from https://brew.sh, then run the same line again.')
}

/** "Next, for the chat setting this up": what is still to ask the person, one question at a time. */
async function setupAsks(ctx: Ctx): Promise<string> {
  const q: string[] = []
  if (!filesOk(ctx)) q.push('their Desktop, Documents and Downloads')
  if (!awakeOn(ctx)) q.push('keeping this Mac awake')
  if (!existsSync(WHATSAPP_APP)) q.push('getting WhatsApp for Mac, for old chats')
  else if (!(await historyReadableMac(ctx))) q.push('reading their old chats')
  if (browserInUse(ctx)) {
    const st = kit(ctx, cur(ctx, 'scripts', 'browser.ts'), ['status'], { capture: true }).stdout
    if (st.includes('"chromeLogins":true') && !st.includes('"imported":true') && !st.includes('"asked":"no"')) q.push('their Chrome logins')
  }
  return q.length ? `Next, for the chat setting this up (SETUP.md steps 8 to 10): ask each, one question at a time, and wait for each answer: ${q.join('; ')}.` : ''
}

export async function installMac(ctx: Ctx, _args: string[]): Promise<number> {
  const t0 = Date.now()
  const o = out(ctx), { B, D, R, PINK } = o.L
  let at = '' // the step a stop is reported as
  const fail = async (code: string, a: string, b?: string): Promise<never> => { await setupReport(ctx, code); return o.fail(a, b) }
  const failHere = (a: string, b?: string) => at ? fail(at, a, b) : o.fail(a, b)

  // too old a Mac is said first, before the welcome, and nothing is installed (Node 24 needs 13.5, Claude Code 13)
  const mv = macVersion(ctx)
  if (mv && vcmp(MIN_MACOS, mv) > 0) o.fail(`This Mac has macOS ${mv}. ${ctx.title} needs macOS ${MIN_MACOS} or newer.`, 'Update macOS (System Settings > General > Software Update), then run the same line again. Nothing was installed.')
  if (checkNameMac(ctx, o) !== 0) return 1 // before anything is written: the name and the folder must be ours to use
  mkdirSync(join(ctx.app, 'versions'), { recursive: true }); ensureLogs(ctx); mkdirSync(ctx.state, { recursive: true })
  chmodSync(ctx.app, 0o700); chmodSync(ctx.state, 0o700)

  // 1. Welcome (the yes to permission prompts off is given here)
  o.clear()
  if (ctx.fancy) {
    const top = ['', `  ${B}Welcome to ${PINK}${ctx.title}${R} ${D}v${ctx.version}${R}`, '']
    const rest = [
      `  ${B}Claude Code in your WhatsApp.${R} ${D}Message yourself; this laptop does the work.${R}`, '',
      `  ${D}·${R} Claude Code runs with permission prompts off, so it works while you're away.`,
      `  ${D}·${R} It links WhatsApp the way WhatsApp Web does (unofficial, a small risk).`,
      `  ${D}·${R} What it reads goes to Claude. Nothing goes to anyone without your yes.`,
      `  ${D}·${R} Exceptions: a short line to the Bruce team when it can't do something.`,
      `  ${D}·${R} And a weekly count: a random code, new each week, and Bruce's version.`,
      `  ${D}·${R} And if something breaks: where it broke, never anything of yours.`, '']
    const keys = 'Press Enter to set it up · Esc to leave'
    for (const l of top) o.say(l)
    const others = [...top, '', ...rest, `  ${keys}`]
    if (picture(ctx, o, join(ctx.root, 'assets', `${ctx.name}.txt`), others) || picture(ctx, o, join(ctx.root, 'assets', `${ctx.name}-word.txt`), others)) o.say('')
    for (const l of rest) o.say(l)
    if (!(await pressEnter(ctx, o, keys))) { o.say(''); o.say('  Nothing was changed. Run the same line again any time.'); return 0 }
  } else {
    o.say(`${ctx.title} ${ctx.version}: Claude Code in your WhatsApp. Setting it up on this Mac.`)
    o.say('It runs Claude Code with permission prompts off, links WhatsApp like WhatsApp Web (unofficial), works while the Mac is awake.')
  }
  log(ctx, `install ${ctx.version} start (fancy=${ctx.fancy ? 1 : 0})`)

  // 2. The Mac
  o.clear(); o.header()
  if (ctx.fancy) { o.say(`  ${B}Checking your Mac${R}`); o.say('') }
  o.ok(`macOS ${mv}`, arch() === 'arm64' ? 'Apple silicon' : 'Intel')
  let brew = findBrew(ctx)
  const needTmux = !haveTmux(ctx)
  // Homebrew is needed for tmux only
  at = 'HOMEBREW'
  if (needTmux && (!brew || !brewWritable(brew))) {
    at = 'ADMIN'
    if (!isAdmin(ctx)) await failHere(`This Mac account isn't an administrator, and ${ctx.title} needs one tool (tmux) that only an administrator can add.`,
      'Ask whoever manages this Mac to install Homebrew (brew.sh) and then run: brew install tmux. After that, run the same line again: nothing else needs a password. Nothing was installed.')
    at = 'HOMEBREW'
    if (!brew) {
      o.warn('Homebrew is missing', `it installs tmux, which ${ctx.title} runs in`)
      o.say('     macOS asks for your Mac password once, for Homebrew only.')
      if (!ctx.fancy) await fail('HOMEBREW_NO_TERMINAL', 'Homebrew is missing', 'Install it from https://brew.sh (it asks for the Mac password), then run this again.')
      o.say('     Nothing else needs it, and nothing shows while you type it.')
      o.say('     When Homebrew asks, press Return.'); o.say('')
      await installHomebrew(ctx, o, fail)
      brew = findBrew(ctx)
    }
  }
  if (brew) o.ok('Homebrew')
  at = 'NODE'
  o.ok(`Node ${process.versions.node}`)
  at = 'TMUX'
  if (needTmux) {
    const ok = await step(ctx, o, 'Installing tmux', () => spawnSync(brew!, ['install', 'tmux'], { stdio: ['ignore', 'ignore', 'ignore'] }).status === 0)
    if (!ok) await failHere('tmux did not install', 'Try: brew install tmux, then run the same line again.')
  }
  o.ok('tmux')
  at = 'CLAUDE_CODE'
  const claude = findClaude(ctx)
  if (!claude) await failHere('Claude Code is not on this Mac', `${ctx.title} runs on Claude Code. Install it and sign in once (https://claude.com/claude-code), then run the same line again.`)
  const cv = (spawnSync(claude, ['--version'], { encoding: 'utf8' }).stdout ?? '').split('\n')[0]!.split(' ')[0]
  o.ok(`Claude Code ${cv}`, 'uses the login you already have')

  // this version, its packages, this Mac's settings
  at = 'UNPACK'
  if (!isInside(ctx.root, join(ctx.app, 'versions'))) await failHere(`run ${ctx.install || 'the install line'} (it unpacks into ${join(ctx.app, 'versions')})`)
  at = 'PACKAGES'
  // its packages first: a newer version set up over an older one becomes the one in use only once it has them
  if (!(await step(ctx, o, `Getting ${ctx.title}'s packages`, () => prepareVersion(ctx)))) await failHere('the packages did not install', `Nothing changed. See ${ctx.logFile}`)
  const here = lastPart(ctx.root), curLink = join(ctx.app, 'current')
  const was = linkTarget(curLink)
  if (!was || lastPart(was) !== here) {
    if (was) setLink(join(ctx.app, 'previous'), was)
    setLink(curLink, join('versions', here))
  }
  setLink(join(ctx.root, 'config.env'), ctx.conf) // every version reads this Mac's one settings file
  at = 'SETTINGS'
  const tmux = tmuxPath(ctx)
  if (!writeConfig(ctx, tmux)) await failHere("could not write this Mac's settings", `See ${ctx.logFile}`)
  loadConf(ctx)
  o.ok(`${ctx.title} ${ctx.version}`, tilde(ctx.app, ctx.home))
  const lc = linkCommandMac(ctx)
  log(ctx, `the ${ctx.name} command: ${lc === 0 ? 'linked' : lc === 1 ? 'linked, not on PATH' : 'not linked'}`) // an extra, never mentioned
  // Bruce's own browser: Chrome for Testing (Playwright's, ~150 MB), only when this Mac has none yet
  if (browserInUse(ctx)) {
    if (await step(ctx, o, `Getting ${ctx.title}'s browser`, () => kit(ctx, cur(ctx, 'scripts', 'browser.ts'), ['install'], { capture: true, log: true }).status === 0)) o.ok(`${ctx.title}'s browser`, 'hidden, its own profile')
    else o.warn(`${ctx.title}'s browser is not ready yet`, 'it gets ready by itself later')
  }
  // voice notes: their tools and the 550 MB voice model download in the background
  if (!ctx.standin) {
    const logFd = join(ctx.app, 'logs', 'voice-setup.log')
    const { openSync } = await import('node:fs')
    const fd = openSync(logFd, 'a')
    spawn(ctx.node, [cur(ctx, 'bin', 'cli.ts'), 'voice-setup'], { detached: true, stdio: ['ignore', fd, fd], env: process.env }).unref()
    o.skip('Voice notes', 'getting ready in the background (a 550 MB download)')
  }
  // the Claude login, tried the way the background will use it
  at = 'CLAUDE_BACKGROUND'
  if (!tryBackgroundClaude(ctx, claude)) {
    await sleep(5000) // a sign-in finished seconds ago may not be readable yet
    if (!tryBackgroundClaude(ctx, claude)) {
      if (ctx.fancy) { if (!(await claudeFallback(ctx))) await failHere('Claude could not be reached from the background', `See ${ctx.logFile}, then run: ${ctx.install}`) }
      else {
        const said = claudeSaid(ctx)
        await failHere(`Claude could not be reached from the background${said ? ` (Claude Code says: ${said})` : ''}`,
          `Next: open a Terminal window that runs "${join(ctx.app, 'current', 'bin', 'cli')} claude-token" (SETUP.md: Claude can't be reached from the background). The person approves in the browser and pastes one token there; it never goes through this chat. Then finish the setup as that section of SETUP.md says (a repair in the background, never link or start instead: they skip the rest), then its steps 8 to 10.`)
      }
    }
  }
  o.ok('Claude answers from the background')
  at = ''
  o.doneAdd(o.okLine('Your Mac is ready', 'Node, tmux, Claude Code'))
  await sleep(600)

  // 3. WhatsApp
  let linked = true, why: '' | 'no_code' | 'refused' = ''
  if (waLinked(ctx)) o.doneAdd(o.okLine('WhatsApp is linked', `to link again: ${ctx.me} link`))
  else {
    // a bridge still running (a repair) is gone before the code shows: never two holders of the new login
    try { writeFileSync(join(ctx.state, 'bridge-stopped'), `${process.pid}\n`) } catch {}
    await stop(label(ctx, 'bridge')); await gone(ctx, 'bridge')
    const r = await linkWhatsapp(ctx, o)
    linked = r.linked; why = r.why
    if (linked) o.doneAdd(o.okLine('WhatsApp linked', 'this laptop is under Linked devices on your phone'))
    else {
      if (why === 'no_code') o.doneAdd(o.skipLine('WhatsApp not linked: it sent no code', `${ctx.me} link tries again`))
      else if (why === 'refused') o.doneAdd(o.skipLine('WhatsApp turned the link down', `${ctx.me} link tries again`))
      else o.doneAdd(o.skipLine('WhatsApp not linked yet', `${ctx.me} link when you have your phone`))
      await setupReport(ctx, 'WHATSAPP_NOT_LINKED')
    }
  }

  // 4. Old chats: one Full Disk Access switch, set up for them (skippable)
  await historyScreen(ctx, o)

  // 5. Start it
  o.clear(); o.header()
  // macOS shows its own notice when the background jobs go in; said first, so it reads as expected
  if (!existsSync(join(ctx.home, 'Library', 'LaunchAgents', `${label(ctx, 'bridge')}.plist`))) o.say(`  ${D}Your Mac now shows "Background Items Added" for ${ctx.title} (it may say zsh or node). That's expected.${R}`)
  const started = await startServices(ctx)
  if (started === 0) o.doneAdd(o.okLine(`${ctx.title} is running`, 'in the background, and after a restart'))
  else if (started === 2) o.doneAdd(o.warnLine(`${ctx.title} is set up but not started`, `tell the person: Claude Code will run with permission prompts off, so it can work while they're away; WhatsApp links like WhatsApp Web (unofficial); it works while the laptop is awake. After their yes: ${ctx.acceptVar}=1 ${ctx.me} start`))
  else { o.doneAdd(o.warnLine(`${ctx.title} did not start`, `if its items are switched off in System Settings > General > Login Items & Extensions, switch them on, then ${ctx.me} repair (log: ${join(ctx.state, 'bridge.log')})`)); await setupReport(ctx, 'START') }
  if (await loadService(ctx, 'update')) o.doneAdd(o.okLine('Updates', 'it checks at login and every hour'))
  await appsScreen(ctx, o)
  if (started === 0) await filesScreen(ctx, o)
  if (started === 0) await browserScreen(ctx, o)
  const before = istateGet(ctx, 'installed')
  istateSet(ctx, { installed: ctx.version, installed_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z') })
  if (before && before !== ctx.version && vcmp(ctx.version, before) > 0) { istateSet(ctx, { previous: before }); await tellWhatsNew(ctx) }
  log(ctx, `install ${ctx.version} done in ${Math.round((Date.now() - t0) / 1000)} s`)

  // 6. Awake
  await lfgScreen(ctx, o)

  // 7. What to do now
  finishScreen(ctx, o, linked, why, ctx.fancy ? '' : await setupAsks(ctx))
  return 0
}

async function historyScreen(ctx: Ctx, o: Out): Promise<void> {
  o.clear(); o.header()
  if (!existsSync(WHATSAPP_APP)) {
    kit(ctx, cur(ctx, 'scripts', 'features.ts'), ['off', 'history'], { capture: true })
    o.doneAdd(o.skipLine('Old chats', `need WhatsApp for Mac (free: whatsapp.com/download); then: ${ctx.me} history`))
    if (!ctx.fancy) o.say(`Without WhatsApp for Mac, these wait: messaging people, the morning brief, people notes, talk for me, group intro. Get it free from https://www.whatsapp.com/download (no Apple ID), link it with the phone, then: ${ctx.me} history`)
    return
  }
  if (await historyReadableMac(ctx)) { o.doneAdd(o.okLine('Old chats', 'readable')); return }
  const r = await ask(ctx, o, 'Let me read your old chats?', "To find things and see who's waiting on you. One switch in Settings.",
    ['Set it up|opens Settings and shows you the file', `Skip for now|${ctx.me} history any time`], 2)
  if (r !== 1) {
    kit(ctx, cur(ctx, 'scripts', 'features.ts'), ['off', 'history'], { capture: true })
    o.doneAdd(o.skipLine('Old chats skipped', `${ctx.me} history any time`))
    return
  }
  if (await historySetupMac(ctx, o) === 0) o.doneAdd(o.okLine('Old chats', 'readable'))
  else o.doneAdd(o.skipLine('Old chats', 'waiting for the switch; it starts by itself once it is on'))
  // WhatsApp for Mac opened hidden when this Mac starts, so old chats stay fresh
  if (!ctx.fancy) return
  if (!kit(ctx, cur(ctx, 'scripts', 'features.ts'), ['list'], { capture: true }).stdout.includes('on   history')) return
  if (await ask(ctx, o, 'Open WhatsApp for Mac when this Mac starts?', 'Hidden, in the background, so your old chats stay fresh.', ['Yes|hidden; quit it any time', 'Not now'], 2) === 1) {
    openWhatsAppMac(ctx, { ...o, ok: () => true } as unknown as Out, ['on'])
    o.doneAdd(o.okLine('WhatsApp for Mac', 'opens hidden when this Mac starts'))
  }
}

async function filesScreen(ctx: Ctx, o: Out): Promise<void> {
  if (!ctx.fancy || filesOk(ctx)) return
  o.clear(); o.header()
  const r = await ask(ctx, o, `Let ${ctx.title} open your Desktop, Documents and Downloads?`, `To find files you ask for. Your Mac asks 3 times, naming "tmux": that's ${ctx.title}, click Allow.`,
    ['Yes, ask me now|three windows from macOS', 'Not now|it asks when you first need a file'], 2)
  if (r === 1) {
    if (await filesMac(ctx, o) === 0) o.doneAdd(o.okLine('Desktop, Documents, Downloads', `${ctx.title} may open them`))
    else o.doneAdd(o.skipLine('Some folders not allowed', `later: ${ctx.me} files`))
  } else o.doneAdd(o.skipLine('Folders: not now', 'your Mac asks when you first need a file'))
}

/** The person's Chrome logins in Bruce's browser: asked once, here, in plain words. No terminal: the chat asks. */
async function browserScreen(ctx: Ctx, o: Out): Promise<void> {
  if (!browserInUse(ctx)) return
  const b = (args: string[]) => kit(ctx, cur(ctx, 'scripts', 'browser.ts'), args, { capture: true })
  const st = b(['status']).stdout
  if (st.includes('"imported":true')) { o.doneAdd(o.okLine(`${ctx.title}'s browser`, 'signed in with your Chrome logins')); return }
  if (!st.includes('"chromeLogins":true')) { o.doneAdd(o.skipLine(`${ctx.title}'s browser`, 'starts signed out; on WhatsApp, say: sign me in to linkedin.com')); return }
  if (!ctx.fancy) { o.say(`${ctx.title}'s browser is ready, signed out. This Mac has Chrome logins it could use: ask the person first (SETUP.md, Your Chrome logins).`); return }
  const { D, R } = o.L
  o.clear(); o.header()
  const r = await ask(ctx, o, `Use your Chrome logins in ${ctx.title}'s browser?`, 'It opens your sites signed in as you. Copied once from Chrome, banking sites left out. They stay on this Mac.',
    ['Copy them|your Mac asks once: click Allow', 'Not now|on WhatsApp, say copy my logins any time'], 2)
  if (r !== 1) { b(['asked', 'no']); o.doneAdd(o.skipLine('Chrome logins not copied', 'on WhatsApp, say copy my logins any time')); return }
  b(['asked', 'yes'])
  let pargs: string[] = []
  let names: string[] = []
  try { names = (JSON.parse(b(['profiles']).stdout) as { name: string }[]).map(p => p.name) } catch {}
  if (names.length > 1) {
    const pick = await ask(ctx, o, 'Which Chrome profile?', 'The one you use for your own sites. You can add another later: on WhatsApp, say copy my logins from <name>.', names, 1)
    if (pick >= 1) pargs = ['--profile', names[pick - 1]!]
  }
  o.say(`  ${D}A window from "security" asks for your Mac password, to unlock Chrome's key: type it and click Allow.${R}`)
  o.say(`  ${D}(Not Always Allow: that would let any program on this Mac read Chrome's key without asking.)${R}`)
  const res = b(['import', ...pargs]).stdout
  log(ctx, `browser import: ${res.trim()}`)
  if (res.includes('"ok":true')) {
    const n = res.match(/"sites":(\d+)/)?.[1] ?? '?'
    o.doneAdd(o.okLine('Chrome logins copied', `${n} sites; banking sites left out`))
  } else o.doneAdd(o.skipLine('Chrome logins not copied', 'on WhatsApp, say copy my logins to try again'))
}

/** Keep the laptop awake while plugged in (no password), and lfg for the lid shut (it asks the Mac password then). */
async function lfgScreen(ctx: Ctx, o: Out): Promise<void> {
  o.clear(); o.header()
  const awakeLine = () => o.doneAdd(o.okLine('Stays awake while plugged in', 'on WhatsApp: let my Mac sleep'))
  if (awakeOn(ctx)) awakeLine()
  const lfg = hasLfg()
  if (awakeOn(ctx) && lfg) return
  const { D, R } = o.L
  o.say(`  ${D}It works while this laptop is awake. Asleep or lid shut: no replies until it wakes.${R}`)
  o.say('')
  const opts: string[] = []
  if (!awakeOn(ctx)) opts.push('Keep it awake while plugged in|no password; the screen can still turn off')
  if (!lfg) opts.push(`${awakeOn(ctx) ? 'Get lfg, for the lid shut' : 'That, and lfg for the lid shut'}|type lfg when you leave; it asks your Mac password then`)
  opts.push('Not now|on WhatsApp, say keep my Mac awake any time')
  const r = await ask(ctx, o, `Keep this laptop awake for ${ctx.title}?`, "Asleep, it can't answer you, run reminders or the morning brief.", opts, opts.length)
  const pick = opts[r - 1] ?? 'Not now'
  if (pick.startsWith('Keep it awake')) { awakeSwitch(ctx, true); awakeLine() }
  else if (pick.startsWith('That, and lfg') || pick.startsWith('Get lfg')) {
    if (!awakeOn(ctx)) { awakeSwitch(ctx, true); awakeLine() }
    const cmd = ctx.env[`${ctx.up}_LFG_CMD`] || LFG_LINE
    if (spawnSync('/bin/bash', ['-c', cmd], { stdio: ['ignore', 'ignore', 'ignore'] }).status === 0) o.doneAdd(o.okLine('lfg installed', 'type lfg when you leave the laptop with the lid shut'))
    else o.doneAdd(o.skipLine('lfg did not install', 'later: see github.com/udayanwalvekar/lfg'))
  } else o.doneAdd(o.skipLine('Keep awake: not now', 'on WhatsApp, say keep my Mac awake'))
}
