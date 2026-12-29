// Keeps the WhatsApp Claude session alive in a hidden tmux session (psmux on Windows), and runs the self-healing
// watchdog every 20 s. Run as a background job (<prefix>.session: launchd on macOS, Task Scheduler on Windows).
// Nothing shows on screen. Peek at it any time:  tmux attach -t <its tmux name>   (leave it running: ctrl-b, then d)
//
// Ends by itself (to be started again, on the new code) when this file changes: a keeper started before a change
// once kept launching the old model all day.

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, join, posix, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONFIG_FILE_PATH, CONFIG_VALUES, HOME_DIR, KIT_DIR, STATE_DIR, TMUX_BIN, TMUX_NAME } from '../src/lib/paths.ts'
import { joinPath } from '../src/platform/bins.ts'
import { ensureLoaded, isLoaded, kickstart } from '../src/platform/services.ts'
import { PRODUCT } from '../src/lib/product.ts'

const WIN = process.platform === 'win32'
const C = CONFIG_VALUES
const SELF = fileURLToPath(import.meta.url)
const NAME = TMUX_NAME
const TMUX = TMUX_BIN || 'tmux'
const NODE = C.NODE_BIN || process.execPath
const BRIDGE_LABEL = `${C.LABEL_PREFIX || `local.${PRODUCT.name}`}.bridge`
const LAUNCHD_DIR = C.LAUNCHD_DIR || join(KIT_DIR, 'launchd')
// The first time Claude Code opens the home folder with permission prompts off it asks twice (trust this folder? /
// accept Bypass Permissions mode?). It answers those only when he said yes to running with prompts off: setup's start
// writes this file after showing him what that means.
const CONSENT = join(STATE_DIR, 'permissions-off-accepted')
const ts = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z')
const say = (s: string) => console.log(`${ts()} ${s}`)
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

// What the session and the scripts read: the config's values, the programs' folders first on PATH, and the user's name
// (Claude Code finds his login under it on macOS).
process.env.CLAUDE_WA_STATE = STATE_DIR
if (C.CLAUDE_WA_PORT) process.env.CLAUDE_WA_PORT = C.CLAUDE_WA_PORT
process.env.CLAUDE_WA_TMUX_NAME = NAME
if (C.CLAUDE_BIN) process.env.CLAUDE_WA_CLAUDE_BIN = C.CLAUDE_BIN
if (C.TMUX_BIN) process.env.TMUX_BIN = C.TMUX_BIN
const binDirs = [C.NODE_BIN, C.CLAUDE_BIN, C.TMUX_BIN].filter(Boolean).map(p => dirname(p!))
process.env.PATH = WIN ? joinPath([...binDirs, ...(process.env.PATH ?? '').split(';')], 'win32')
  : joinPath([...binDirs, ...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'], 'darwin')
const USER = process.env.USER || process.env.USERNAME || userInfo().username
process.env.USER ??= USER
process.env.LOGNAME ??= USER

// psmux would leave a hidden spare server (__warm__) behind, started in the kit's home folder: it outlives the session
// and holds the folder, so uninstall can't remove it. Bruce makes one session, so the spare buys nothing (psmux's docs:
// docs/warm-sessions.md, "Disabling Warm Sessions"). Set here, it goes to every psmux call and to the session's server.
if (WIN) process.env.PSMUX_NO_WARM = '1'
const tmux = (args: string[], timeout = 15_000): string | null => {
  try { return execFileSync(TMUX, args, { encoding: 'utf8', timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null }
}
const pane = () => tmux(['capture-pane', '-p', '-t', `=${NAME}:`])
const keys = (...k: string[]) => tmux(['send-keys', '-t', `=${NAME}:`, ...k])
const hasSession = () => tmux(['has-session', '-t', `=${NAME}`]) != null
const node = (script: string, args: string[], o: { input?: string; timeout?: number } = {}): string => {
  const r = spawnSync(NODE, [join(KIT_DIR, 'scripts', script), ...args], { encoding: 'utf8', timeout: o.timeout ?? 120_000, input: o.input, cwd: KIT_DIR, windowsHide: true })
  return (r.stdout ?? '').trim()
}

/** Pick "Yes" in a two-line menu whose default is "No, exit": one Down, check, then Enter. */
async function chooseYes(): Promise<boolean> {
  keys('Down')
  await sleep(400)
  const line = (pane() ?? '').split('\n').filter(l => l.includes('❯')).at(-1) ?? ''
  if (line.includes('Yes')) { keys('Enter'); return true }
  say(`expected the cursor on Yes, saw: ${line.replace(/[^\x20-\x7e]/g, '')}`)
  return false
}

/** The command the tmux session runs: run-session.ts with a clean environment (zsh's env -i on macOS; on Windows run-session.ts cleans it). */
export function sessionCommand(o: { node: string; kit: string; home: string; user: string; path: string; platform?: NodeJS.Platform; config?: string }): string[] {
  const win = (o.platform ?? process.platform) === 'win32'
  const script = (win ? win32 : posix).join(o.kit, 'scripts', 'run-session.ts')
  if (win) return [o.node, script, '--keeper']
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
  return [`env -i HOME=${q(o.home)} USER=${q(o.user)} LOGNAME=${q(o.user)} SHELL=/bin/zsh TERM=xterm-256color LANG=en_US.UTF-8 PATH=${q(o.path)}${o.config ? ` CLAUDE_WA_CONFIG=${q(o.config)}` : ''} ${q(o.node)} ${q(script)} --keeper`]
}

/** Bruce's settings a session reads at start: on Windows given to it with tmux's -e (blank when the keeper has none). */
const SESSION_KEYS = ['CLAUDE_WA_CONFIG', 'CLAUDE_WA_STATE', 'CLAUDE_WA_PORT', 'CLAUDE_WA_TMUX_NAME', 'CLAUDE_WA_APP_DIR', 'CLAUDE_WA_HOME', 'CLAUDE_WA_STANDIN', 'CLAUDE_WA_NO_CONFIG', 'TMUX_BIN']

/**
 * Windows: a new psmux session takes the psmux server's environment, which another install on this PC (the person's
 * real Bruce, beside a test or a sandbox) may have started: its settings would come through, and this session would
 * talk to that Bruce (29 Dec 2026). So the keeper's own settings go with the session, and the others are blanked.
 * A Mac starts it with env -i and its config (sessionCommand): nothing to add.
 */
export function sessionEnvArgs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== 'win32') return []
  const keys = new Set([...SESSION_KEYS, ...Object.keys(env).filter(k => k.startsWith('CLAUDE_WA_'))])
  return [...keys].flatMap(k => ['-e', `${k}=${env[k] ?? ''}`])
}

let consentNoted = 0
async function startSession(): Promise<void> {
  if (!existsSync(CONSENT)) {
    if (consentNoted++ % 180 === 0) say("not starting the session yet: setup's start has not been run (it asks him first about permission prompts being off)")
    return
  }
  let conf = ''
  try { conf = readFileSync(join(HOME_DIR, 'session.conf'), 'utf8').split(/\r?\n/).filter(l => /^(MODEL|EFFORT)=/.test(l)).join(' ') } catch {}
  say(`starting session (${conf})`)
  // the config the keeper was given (a setting elsewhere than beside the code) goes with the clean environment too
  const cmd = sessionCommand({ node: NODE, kit: KIT_DIR, home: process.env.HOME || homedir(), user: USER, path: process.env.PATH ?? '', config: process.env.CLAUDE_WA_CONFIG })
  tmux(['new-session', '-d', '-s', NAME, '-x', '220', '-y', '60', '-c', HOME_DIR, ...sessionEnvArgs(process.env), ...(WIN ? ['--', ...cmd] : cmd)])
  let trusted = false, accepted = false, confirmed = false
  // two minutes: run-session checks her Claude account's apps (up to 25 s) and asks ccd before claude starts
  for (let i = 1; i <= 120; i++) {
    await sleep(1000)
    const p = pane()
    if (p == null) return
    // Only the first start shows these two; Claude Code remembers both answers.
    if (p.includes('Yes, I trust this folder') && !trusted) { if (await chooseYes()) { trusted = true; say("trusted the kit's home folder (first start)") } continue }
    if (p.includes('Bypass Permissions mode') && p.includes('Yes, I accept') && !accepted) { if (await chooseYes()) { accepted = true; say('accepted permission prompts off (first start)') } continue }
    // Claude Code asks at every start to confirm a local (development) channel. Answer it.
    if (p.includes('Loading development channels') && p.includes('I am using this for local development') && !confirmed) {
      keys('Enter'); say('confirmed development channel'); confirmed = true; continue
    }
    // Claude Code's own questions at start ("Try the new fullscreen renderer?"): the safe answer, never a wait
    if (i % 3 === 0) await dialogCheck()
    // The chat prompt is up (its footer shows): every question is answered. Dialogs come in any order: only this ends the loop.
    if (confirmed && p.includes('bypass permissions on')) {
      // An organization account can block channels: the session then starts but drops every message.
      await sleep(6000)
      const q = pane() ?? ''
      if (q.includes("waiting for your organization's policy") || q.includes('Messages are dropped') || q.includes('enable channels')) {
        say("PROBLEM: Claude Code is not delivering WhatsApp messages to the session: this Claude account's organization has not allowed channels (an Owner enables them under claude.ai > Organization settings > Claude Code > Channels), or its policy did not load. A personal Pro/Max account has no such switch.")
      }
      return
    }
  }
  if (!confirmed) say('did not see the channel confirmation prompt')
}

/** Replace the session; queued = queue position at the decision; restart = a watchdog repair (its own limit). */
async function replaceSession(queued: string, restart: boolean): Promise<void> {
  tmux(['kill-session', '-t', `=${NAME}`])
  say(`replaced: ${node('idle-check.ts', ['finish', queued, ...(restart ? ['--restart'] : [])])}`)
  await startSession()
}

/** Restart the bridge; a job that is not loaded (a link step cut off in between) is loaded from its file instead. */
async function restartBridge(): Promise<void> {
  if (await isLoaded(BRIDGE_LABEL)) { if (!(await kickstart(BRIDGE_LABEL, { kill: true }))) say('could not restart the bridge') }
  else { say("the bridge's job was not loaded: loading it"); say(`loading the bridge: ${await ensureLoaded(BRIDGE_LABEL, LAUNCHD_DIR)}`) }
}

/** One watchdog tick (rules + tests: src/lib/watchdog.ts, src/lib/idle.ts): at most one line, an action for us or a note. */
async function watch(): Promise<void> {
  const out = node('watchdog.ts', ['tick'])
  if (!out) return
  if (out.startsWith('restart_bridge ')) { say(`watchdog: ${out}`); await restartBridge(); return }
  if (out.startsWith('restart_session ') || out.startsWith('roll ')) {
    const queued = out.split(/\s+/)[1] ?? ''
    if (!/^\d+$/.test(queued)) { say(`watchdog: unexpected output, doing nothing: ${out}`); return }
    say(`watchdog: ${out}`)
    await replaceSession(queued, !out.startsWith('roll '))
    return
  }
  say(`watchdog: ${out}`)
}

// Claude Code's own questions on the hidden screen. Known ones get their safe answer (scripts/dialogs.ts); an unknown
// one is a PROBLEM line at once, and if it is still up a minute later she hears it once on WhatsApp, with what to do.
let unknownQ = '', unknownSince = 0, toldQ = ''
async function dialogCheck(): Promise<void> {
  const p = pane()
  if (p == null) return
  const out = node('dialogs.ts', ['check'], { input: p })
  if (out.startsWith('answer ')) {
    const w = out.split(' ')
    for (let i = 0; i < Number(w[1]); i++) { keys('Down'); await sleep(300) }
    for (let i = 0; i < Number(w[2]); i++) { keys('Up'); await sleep(300) }
    keys('Enter')
    say(`answered Claude Code's question: ${w.slice(3).join(' ')}`)
    unknownQ = ''
  } else if (out.startsWith('unknown ')) {
    const q = out.slice(8)
    if (q !== unknownQ) {
      unknownQ = q; unknownSince = Date.now()
      say(`PROBLEM: Claude Code is asking a question on Bruce's screen that nothing here answers: "${q}" (at the computer: ask Claude to answer Bruce's Claude Code question)`)
    } else if (Date.now() - unknownSince >= 60_000 && toldQ !== q) {
      if (spawnSync(NODE, [join(KIT_DIR, 'scripts', 'dialogs.ts'), 'tell', q], { stdio: 'ignore', windowsHide: true, cwd: KIT_DIR }).status === 0) toldQ = q
    }
  } else {
    if (unknownQ) say(`Claude Code's question is gone: "${unknownQ}"`) // status stops showing its PROBLEM line
    unknownQ = ''
  }
}

async function main(): Promise<void> {
  if (!existsSync(CONFIG_FILE_PATH)) { console.log('no config.env: run setup first'); await sleep(60_000); process.exit(1) }
  const selfAt = statSync(SELF).mtimeMs
  for (let n = 0; ; n++) {
    let now = selfAt
    try { now = statSync(SELF).mtimeMs } catch {}
    if (now !== selfAt) { say('keeper script changed: reloading'); process.exit(0) } // the job starts it again, on the new code
    if (!hasSession()) await startSession()
    else { await dialogCheck(); await watch() }
    if (n % 1080 === 0) { // every ~6 hours: topics untouched for 30 days move to topics/archive (never deleted)
      const out = node('archive-topics.ts', [join(HOME_DIR, 'topics')])
      if (out) say(out)
    }
    await sleep(20_000)
  }
}

if (process.argv[1] && /session-keeper\.ts$/.test(process.argv[1])) await main()
