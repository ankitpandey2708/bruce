// The everyday commands: status, help, start / stop / restart, logs, link, settings, on / off, message, chats,
// claude-check, claude-token, uninstall, again, version. The same words on both systems, with Mac or PC as fits.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConf, log, out, type Ctx } from './ctx.ts'
import {
  badList, bridgeGet, browserHalt, claudeSaid, cur, exit, findClaude, gone, hasSession, istateGet, kit, label, linkWhatsapp,
  loadService, NO_CODE_CHECK, readf, serviceFile, startServices, stopServices, tmuxBin, tryBackgroundClaude,
} from './core.ts'
import { ask, pressEnter, readHidden } from './tty.ts'
import { ensureUnloaded, isLoaded, stop } from '../platform/services.ts'
import { isInside, lastPart, tilde } from '../platform/pathText.ts'
import { linkTarget, removeLink } from '../platform/links.ts'
import { saveSecret } from '../platform/secrets.ts'

/** The version in use's command by its full path (a chat or a Terminal line with no ~). */
const meFull = (ctx: Ctx) => (ctx.win ? ctx.me : join(ctx.app, 'current', 'bin', 'cli'))
const short = (ctx: Ctx, p: string) => tilde(p, ctx.home, ctx.platform)

export function help(ctx: Ctx): void {
  const o = out(ctx), { SKY: c, R: r, D: d } = o.L, me = ctx.me
  o.say(`${ctx.title}: Claude Code in your WhatsApp. You talk to it in Message yourself:`)
  o.say("settings, turning things off and asking if it's there all happen in WhatsApp.")
  o.say('')
  o.say(`  ${c}${me} again${r}       ${d}how it is, and repair it${r}`)
  o.say(`  ${c}${me} uninstall${r}   ${d}remove it all, and unlink WhatsApp${r}`)
  o.say(`  ${c}${me} history${r}     ${d}read your old chats (one ${ctx.device} switch)${r}`)
  o.say(`  ${c}${me} link${r}        ${d}link WhatsApp again (a code to scan)${r}`)
  o.say(`  ${c}${me} update${r}      ${d}the newest version now${r}`)
  o.say('')
  o.say(`  ${d}Also: status, repair, settings, awake on|off, restart, rollback, start, stop,${r}`)
  o.say(`  ${d}logs, version.${r}`)
}

export async function status(ctx: Ctx): Promise<number> {
  loadConf(ctx)
  const o = out(ctx)
  if (!existsSync(join(ctx.app, 'current'))) { o.say(`${ctx.title} is not installed.`); return 1 }
  if (ctx.fancy) o.header(); else o.say(`${ctx.title} ${ctx.version}`)
  const h = await bridgeGet(ctx, '/health')
  if (h) {
    let j: any = {}
    try { j = JSON.parse(h) } catch {}
    const st = String(j.status ?? ''), linked = j.linked === true
    if (st === 'connected') o.ok('WhatsApp connected')
    else if (st === 'logged_out' && linked) o.warn(`WhatsApp logged this ${ctx.device} out`, `the phone was unused for 14 days, or this ${ctx.device} was removed under Linked devices: link again (${ctx.me} link)`)
    else o.warn(`WhatsApp: ${st}`, linked ? '' : `not linked: ${ctx.me} link`)
  } else o.warn('not running', `${ctx.me} start`)
  if (hasSession(ctx)) o.ok('Claude Code session running', `peek: tmux attach -t ${ctx.tmuxName}`)
  else o.warn('no Claude Code session yet', `it starts within 20 s of ${ctx.me} start`)
  // the session keeper's last PROBLEM line, only while it still holds; questions kept apart from the rest
  let q = '', p = ''
  for (const l of (readf(join(ctx.state, 'session.log')) ?? '').split(/\r?\n/)) {
    if (/ starting session /.test(l)) q = p = ''
    if (/ answered Claude Code.s question| Claude Code.s question is gone/.test(l)) q = ''
    if (/ PROBLEM: /.test(l)) { if (/asking a question/.test(l)) q = l; else p = l }
  }
  if (q || p) o.say(`  ✗ ${q || p}`)
  const spell = readf(join(ctx.state, 'claude-blocked.json')) ?? ''
  if (spell.includes('"kind":"limit"')) o.warn("Claude can't answer: the Claude plan's usage limit", 'it answers again when the limit resets')
  else if (/"kind":"(login|account)"/.test(spell)) o.warn("Claude can't answer: it needs you to sign in again", `claude auth login, then: ${meFull(ctx)} claude-check`)
  if (ctx.win) {
    const h = await import('../lib/history-windows.ts')
    if (h.policyValue() === h.POLICY_VALUE) {
      if (await h.appAnswers()) o.ok('Old chats', 'read through WhatsApp for Windows')
      else o.skip('Old chats', 'on; read while WhatsApp is open on this PC')
    } else if (!h.whatsAppPackage()) o.skip('Old chats', `need WhatsApp for Windows first (free, Microsoft Store), then ${ctx.me} history`)
    else o.skip('Old chats', `${ctx.me} history`)
  }
  else {
    const { historyReadableMac } = await import('./mac.ts')
    if (await historyReadableMac(ctx)) o.ok('Old chats', 'readable')
    else if (!existsSync('/Applications/WhatsApp.app')) o.skip('Old chats', `need WhatsApp for Mac first (free: whatsapp.com/download), then ${ctx.me} history`)
    else o.skip('Old chats', `${ctx.me} history`)
  }
  const aw = (() => { try { return JSON.parse(readf(join(ctx.state, 'keep-awake.json')) ?? '') } catch { return {} } })()
  const awUntil = aw.on === true && ctx.win && Date.parse(aw.until ?? '') > Date.now() ? (await import('../lib/mac.ts')).clockWords(aw.until) : ''
  if (aw.on === true && (!ctx.win || awUntil)) o.ok(awUntil ? `Stays awake until ${awUntil}` : 'Stays awake while plugged in', `on WhatsApp: let my ${ctx.device} sleep`)
  else o.skip('Sleeps as usual', `on WhatsApp: keep my ${ctx.device} awake`)
  const al = readf(join(ctx.state, 'apps-last.json')) ?? ''
  if (al.includes('"source":"login"')) {
    if (al.includes('"ok":true')) o.ok('Apps from your Claude account', `only the ones kept: ${meFull(ctx)} apps`)
    else if (al.includes('no claude.ai connector listed')) o.skip('Apps from your Claude account', 'none connected (claude.ai/customize/connectors)')
    else o.warn('Apps from your Claude account: none loaded this time', 'the check at the last start failed; the next start tries again')
  }
  if (browserInUse(ctx)) {
    const bs = kit(ctx, cur(ctx, 'scripts', 'browser.ts'), ['status'], { capture: true }).stdout
    if (bs.includes('"signingIn":true')) o.ok(`${ctx.title}'s browser`, `a sign-in window is open on this ${ctx.device}`)
    else if (bs.includes('"running":true')) o.ok(`${ctx.title}'s browser`, bs.includes('"imported":true') ? 'signed in with your Chrome logins' : 'running, signed out')
    else o.warn(`${ctx.title}'s browser is not running`, `${ctx.me} restart`)
  }
  o.ok(`Version ${ctx.version}`, `last update check: ${istateGet(ctx, 'last_check') || 'never'}`)
  const bad = badList(ctx)
  if (bad) o.warn(`skipped after failing their checks: ${bad}`)
  o.say('')
  o.say(`  ${o.L.D}What is on (type settings in WhatsApp to change it):${o.L.R}`)
  kit(ctx, cur(ctx, 'scripts', 'features.ts'), ['chat'], { capture: false })
  return 0
}

export const browserInUse = (ctx: Ctx) => (ctx.c.BROWSER || 'headless') !== 'off' && !!ctx.c.BROWSER_PORT && existsSync(serviceFile(ctx, 'browser'))

export async function start(ctx: Ctx): Promise<number> {
  loadConf(ctx)
  const o = out(ctx)
  const r = await startServices(ctx)
  if (r === 0) { o.ok('started'); return 0 }
  if (r === 2) o.warn('not started', `run it in ${ctx.win ? 'a terminal' : 'Terminal'}, or after the person's yes: ${ctx.win ? `set ${ctx.acceptVar}=1 and run ${ctx.me} start` : `${ctx.acceptVar}=1 ${ctx.me} start`}`)
  else o.warn('did not start', `see ${join(ctx.state, 'bridge.log')}`)
  return 1
}
export async function stopCmd(ctx: Ctx): Promise<number> { loadConf(ctx); await stopServices(ctx); out(ctx).ok('stopped'); return 0 }
export async function restart(ctx: Ctx): Promise<number> {
  loadConf(ctx); await stopServices(ctx)
  if ((await startServices(ctx)) === 0) { out(ctx).ok('restarted'); return 0 }
  return 1
}

/** The last 40 lines of the bridge's, the session's and the product's logs (as `tail -n 40` shows several files). */
export function logs(ctx: Ctx): number {
  loadConf(ctx)
  const files = [join(ctx.state, 'bridge.log'), join(ctx.state, 'session.log'), ctx.logFile].filter(f => existsSync(f))
  files.forEach((f, i) => {
    const lines = readFileSync(f, 'utf8').split('\n')
    if (lines.at(-1) === '') lines.pop()
    process.stdout.write(`${i ? '\n' : ''}==> ${f} <==\n${lines.slice(-40).map(l => l + '\n').join('')}`)
  })
  return files.length ? 0 : 1
}

export function settings(ctx: Ctx): number {
  loadConf(ctx)
  const r = kit(ctx, cur(ctx, 'scripts', 'features.ts'), ['chat'])
  const { D, R } = out(ctx).L
  out(ctx).say(`  ${D}Change one: type it in WhatsApp (turn off morning brief), or: ${ctx.me} off <part>${R}`)
  return r.status
}
export const onOff = (ctx: Ctx, cmd: 'on' | 'off', args: string[]) => { loadConf(ctx); return kit(ctx, cur(ctx, 'scripts', 'features.ts'), [cmd, ...args]).status }
export const message = (ctx: Ctx, cmd: 'message' | 'chats', args: string[]) => { loadConf(ctx); return kit(ctx, join(ctx.root, 'scripts', 'message.ts'), [cmd, ...args]).status }

export async function link(ctx: Ctx): Promise<number> {
  // link WhatsApp again = a new code: the old link is logged out first (so the phone keeps no stale entry), then gone
  loadConf(ctx)
  const o = out(ctx)
  // the bridge is stopped on purpose until loadService below; the watchdog reads this note (this command's pid)
  try { writeFileSync(join(ctx.state, 'bridge-stopped'), `${process.pid}\n`) } catch {}
  await stop(label(ctx, 'bridge'))
  if (!(await gone(ctx, 'bridge'))) log(ctx, 'link: the bridge was still running after 10 s') // never two holders of one login
  if ((readf(join(ctx.state, 'session', 'creds.json')) ?? '').length) {
    kit(ctx, cur(ctx, 'src', 'bridge.ts'), ['--unlink'], { capture: true, log: true })
    rmSync(join(ctx.state, 'session'), { recursive: true, force: true })
  }
  const r = await linkWhatsapp(ctx, o)
  if (r.linked) o.ok('WhatsApp linked', 'say hi in Message yourself')
  else if (r.why === 'no_code') { o.warn('WhatsApp is not linked: it sent no code to scan'); o.say(`     ${NO_CODE_CHECK(ctx)}`); o.say(`     Then: ${ctx.me} link`) }
  else if (r.why === 'refused') o.warn('WhatsApp is not linked: it turned the link down', `${ctx.me} link shows a new code`)
  else o.warn('WhatsApp is not linked', `${ctx.me} link again when you have your phone`)
  await loadService(ctx, 'bridge')
  return 0
}

export async function claudeCheck(ctx: Ctx): Promise<number> {
  loadConf(ctx)
  const o = out(ctx)
  const claude = findClaude(ctx)
  if (!claude) { o.warn(`Claude Code is not on this ${ctx.device}`); return 1 }
  if (tryBackgroundClaude(ctx, claude)) {
    writeFileSync(join(ctx.state, 'claude-retry-now'), '')
    o.ok('Claude answers from the background', 'what waited is answered within a minute')
    return 0
  }
  const said = claudeSaid(ctx)
  const hasToken = (readf(join(ctx.state, 'claude-token')) ?? '').length > 0
  o.warn(`Claude does not answer from the background${said ? ` (Claude Code says: ${said})` : ''}`,
    hasToken ? `it runs on a saved token: make a new one (${meFull(ctx)} claude-token, in ${ctx.win ? 'a terminal' : 'Terminal'})` : 'sign in again: claude auth login; then this again')
  return 1
}

/** `<name> claude-token`: claude setup-token right here, then the token pasted once (never through a chat). */
export async function claudeToken(ctx: Ctx): Promise<number> {
  loadConf(ctx)
  const o = out(ctx), { B, D, R } = o.L
  const where = ctx.win ? 'a terminal window' : 'a Terminal window', inT = ctx.win ? 'a terminal' : 'Terminal'
  if (!ctx.fancy) { o.say(`This needs ${where}: run ${meFull(ctx)} claude-token in ${inT}.`); return 1 }
  const claude = findClaude(ctx)
  if (!claude) { o.warn(`Claude Code is not on this ${ctx.device}`); return 1 }
  // Windows: the login works now but ends within days, so a long-lived sign-in is worth making even then
  if (!(ctx.win && !ctx.c.TOKEN_KEYCHAIN) && tryBackgroundClaude(ctx, claude)) { o.ok('Claude already answers from the background', 'nothing to do'); return 0 }
  o.header()
  o.say(ctx.win ? `  ${B}A long-lived Claude sign-in just for ${ctx.title}, so it keeps answering.${R}` : `  ${B}${ctx.title} can't use your Claude sign-in from the background on this ${ctx.device}.${R}`)
  o.say(`  ${D}One fix, once: a long-lived sign-in just for ${ctx.title}.${R}`)
  o.say(`  ${D}(With it, email and calendar from Claude's connectors don't work in ${ctx.title}.)${R}`)
  o.say('')
  o.say('  1. A browser page opens: click Authorize.')
  o.say(`  2. This window then shows a long code starting with sk-ant-. Select it and copy it (${ctx.win ? 'Ctrl-C' : 'Cmd-C'}).`)
  o.say('')
  if (!(await pressEnter(ctx, o, 'Press Enter to start · Esc to leave'))) return 0
  spawnSync(claude, ['setup-token'], { stdio: 'inherit' })
  o.say('')
  if (!(await claudeFallback(ctx, true))) { o.warn("That didn't work", `run this again: ${meFull(ctx)} claude-token`); return 1 }
  o.ok('Claude answers from the background now')
  if (await isLoaded(label(ctx, 'bridge'))) { await stopServices(ctx); if ((await startServices(ctx)) === 0) o.ok(`${ctx.title} restarted`) }
  return 0
}

/** The token from claude setup-token, pasted once and kept where only this user can read it; then tried. */
export async function claudeFallback(ctx: Ctx, pasteOnly = false): Promise<boolean> {
  const o = out(ctx)
  if (!ctx.fancy) return false
  if (!pasteOnly) {
    o.clear(); o.header()
    o.warn(`Claude Code's login can't be used from the background on this ${ctx.device}`)
    o.say('')
    o.say(`  One more step, once: in a new ${ctx.win ? 'terminal' : 'Terminal tab'} run ${o.L.SKY}claude setup-token${o.L.R}`)
    o.say(`  ${o.L.D}A browser opens: approve it. It prints a long token starting with sk-ant-.${o.L.R}`)
    o.say('')
  }
  const t = (await readHidden(ctx, '  Paste the token here (nothing shows), then press Enter: '))?.replace(/\s/g, '') ?? ''
  if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(t)) { o.warn('that does not look like a token'); return false }
  if (ctx.win) {
    // Windows: in the system's own secret store (Credential Manager), never in a file
    saveSecret({ service: ctx.name, account: 'claude-token' }, t)
    writeConfValue(ctx, 'TOKEN_KEYCHAIN', `${ctx.name}/claude-token`)
  } else {
    writeFileSync(join(ctx.state, 'claude-token.tmp'), t, { mode: 0o600 })
    renameSync(join(ctx.state, 'claude-token.tmp'), join(ctx.state, 'claude-token'))
  }
  writeFileSync(join(ctx.state, 'account-note'), `${new Date().toISOString().replace(/\.\d+Z$/, 'Z')} a token from claude setup-token is in use: the login could not be used from the background\n`, { flag: 'a' })
  return tryBackgroundClaude(ctx, findClaude(ctx))
}

/** One KEY="value" in config.env, the rest kept. */
export function writeConfValue(ctx: Ctx, key: string, value: string): void {
  const lines = (readf(ctx.conf) ?? '').split(/\r?\n/).filter(l => l && !l.startsWith(`${key}=`))
  lines.push(`${key}="${value.replace(/["\\$`]/g, '\\$&')}"`)
  writeFileSync(ctx.conf, lines.join('\n') + '\n')
  ctx.c[key] = value
}

export async function uninstall(ctx: Ctx, args: string[]): Promise<number> {
  loadConf(ctx)
  const o = out(ctx)
  if (!existsSync(ctx.app)) { o.say(`${ctx.title} is not installed.`); return 0 }
  const laptop = ctx.win ? 'PC' : 'laptop'
  if (args[0] !== '--yes') {
    if (!ctx.fancy) { o.say(`Run: ${ctx.me} uninstall --yes  (stops it, unlinks WhatsApp, removes ${ctx.app})`); return 1 }
    o.header()
    const r = await ask(ctx, o, `Remove ${ctx.title} from this ${laptop}?`, `It stops, leaves Linked devices, and deletes ${short(ctx, ctx.app)} (notes too).`, ['Keep it', 'Remove it all'])
    if (r !== 2) { o.say('  Nothing was changed.'); return 0 }
  }
  // 1. WhatsApp: this computer leaves the phone's Linked devices
  let unlinked = 2
  if ((readf(join(ctx.state, 'session', 'creds.json')) ?? '').length) {
    await stop(label(ctx, 'session')); await stop(label(ctx, 'bridge'))
    await gone(ctx, 'bridge'); await new Promise(r => setTimeout(r, 1000))
    const said = '\n' + kit(ctx, cur(ctx, 'src', 'bridge.ts'), ['--unlink'], { capture: true, log: true }).stdout
    unlinked = said.includes('\nUNLINKED') ? 1 : said.includes('\nNOT_LINKED') ? 2 : 0
  }
  if (unlinked === 1) o.ok('WhatsApp unlinked', `this ${laptop} is gone from Linked devices`)
  if (unlinked === 0) o.warn('WhatsApp did not confirm the unlink', `on the phone: Settings > Linked devices > ${ctx.title} > Log out`)
  // 2. the background jobs first: nothing running may re-make the hooks or the skill after they are taken out
  await browserHalt(ctx)
  for (const j of ['update', 'session', 'bridge', 'history', 'people', 'browser']) await ensureUnloaded(label(ctx, j))
  spawnSync(tmuxBin(ctx), ['kill-session', '-t', `=${ctx.tmuxName}`], { stdio: 'ignore', windowsHide: true, timeout: 15_000 })
  o.ok('background services removed')
  // Windows: the lid does what it did before keep-awake (src/platform/lid.ts); nothing if keep-awake never changed it
  if (ctx.win && !ctx.standin && !ctx.sandbox && (await import('../platform/lid.ts')).lidFor(false, ctx.state) === 'restored') o.ok('the lid and the screen and sleep timers are as they were before')
  // Windows: WhatsApp's old-chats setting (its debugging port) goes too; Windows asks for the yes
  if (ctx.win) (await import('./history-win.ts')).historyOff(ctx, o)
  // 3. the two Claude Code hooks, the rules for Bruce's code and the skill: only ours, the rest stays as it was
  const kc = (w: string) => kit(ctx, cur(ctx, 'scripts', 'kit-config.ts'), [w], { capture: true, log: true }).stdout
  const hk = kc('unhook')
  if (hk.startsWith('removed')) o.ok('the two Claude Code hooks removed', 'the rest of your Claude Code settings is untouched')
  else if (hk.includes('not plain JSON')) o.warn('your Claude Code settings are not plain JSON', `take out the two hooks that mention ${short(ctx, ctx.app)} by hand`)
  if (kc('unguard').startsWith('removed')) o.ok("the Claude Code rules for Bruce's code removed", 'the rest of your Claude Code settings is untouched')
  if (kc('unskill').startsWith('removed')) o.ok('the Claude Code skill removed', 'a skill of yours is never touched')
  // 4. the command and the folder
  const cl = (readf(join(ctx.app, 'command-link')) ?? '').trim()
  if (cl && !cl.startsWith('npm:') && isOurCommand(ctx, cl)) rmSync(cl, { force: true })
  if (cl.startsWith('npm:')) o.skip(`the ${ctx.name} command from npm install -g stays`, `npm uninstall -g ${ctx.npmPkg} removes it`)
  // the assistant's own conversations, which Claude Code keeps under the folder it ran in
  const slug = (ctx.c.HOME_DIR || join(ctx.app, 'home')).replace(/[^A-Za-z0-9]/g, '-')
  if (slug.length > 10) for (const d of [join(ctx.home, '.claude', 'projects', slug), ...(ctx.win ? [] : [join(ctx.home, 'Library', 'Caches', 'claude-cli-nodejs', slug)])]) rmSync(d, { recursive: true, force: true })
  if ((ctx.app === join(ctx.home, `.${ctx.name}`) || ctx.sandbox) && ctx.app.length > 8) {
    for (const l of ['current', 'previous']) try { removeLink(join(ctx.app, l)) } catch {}
    process.chdir(ctx.home) // never inside the folder being removed
    try { rmSync(ctx.app, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch (e) {
      // a program still has a file open inside it (Windows): everything else is gone; say what is left, no stack trace
      log(ctx, `uninstall: ${ctx.app} not fully removed: ${(e as Error).message}`)
      o.warn(`${short(ctx, ctx.app)} could not be removed completely`, 'a program still has a file in it open: sign out and in, then delete that folder')
      return 1
    }
  }
  o.ok(`${short(ctx, ctx.app)} removed`, `the voice model in ${ctx.win ? '~\\models\\whisper' : '~/models/whisper'} stays`)
  return 0
}

/** A command file that is ours: a link into the product's folder, or (Windows) our launcher that runs it. */
function isOurCommand(ctx: Ctx, file: string): boolean {
  const t = linkTarget(file)
  if (t) return isInside(t, ctx.app) || isInside(join(file, '..', t), ctx.app)
  if (!ctx.win) return false
  return (readf(file) ?? '').includes(join(ctx.app, 'current'))
}

export async function again(ctx: Ctx): Promise<number> {
  loadConf(ctx)
  const o = out(ctx)
  await status(ctx)
  o.say('')
  if (!ctx.fancy) {
    o.say("It runs by itself; nothing here is needed day to day.")
    o.say(`Repair: ${ctx.me} repair · link WhatsApp again: ${ctx.me} link · remove it: ${ctx.me} uninstall`)
    return 0
  }
  const r = await ask(ctx, o, 'What now?', "It runs by itself; nothing here is needed day to day.",
    ['Leave it as it is', 'Repair it|run the setup again', 'Link WhatsApp again|a new code to scan', 'Remove it|and unlink WhatsApp'])
  if (r === 2) return exit(-2) // the dispatcher runs install
  if (r === 3) return link(ctx)
  if (r === 4) return uninstall(ctx, [])
  o.say(`  ${o.L.D}Nothing changed.${o.L.R}`)
  return 0
}

/** The release's folder name of the version in use. */
export const currentVersion = (ctx: Ctx) => { const t = linkTarget(join(ctx.app, 'current')); return t ? lastPart(t) : '' }
export { readdirSync }
