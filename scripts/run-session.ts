// Starts the assistant's Claude Code session. The keeper (scripts/session-keeper.ts) runs this inside the hidden tmux
// session (psmux on Windows); claude runs as this program's child, with the terminal, and this ends with its code.
//
//   node scripts/run-session.ts            start the session (only from the keeper)
//   node scripts/run-session.ts --print    print the command it would run (the token is never printed)
//   node scripts/run-session.ts --keeper   as from the keeper: the pane stays 5 s after claude ends, so its last words can be read
//
// Model and effort come from home/session.conf, read fresh at every start. Permission prompts are OFF
// (--dangerously-skip-permissions) so it can work while he is away; home/settings.json holds deny rules
// that keep the WhatsApp login, the tokens and the bridge's queue out of reach even so.
// The Claude account: the long-lived token from `claude setup-token` in <state>/claude-token (or kept in the system's
// secret store: TOKEN_KEYCHAIN), passed in the environment only (never on a command line, where any program could
// read it); without one, his normal Claude Code login. When this computer has ccd with an account added
// (src/lib/ccd.ts), the session starts through ccd instead, on the account with the most room.

import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { CONFIG_FILE_PATH, CONFIG_VALUES, HOME_DIR, KIT_DIR, STATE_DIR } from '../src/lib/paths.ts'
import { CLAUDE_BIN, TOKEN_FILE, keychainItem, readKeychain } from '../src/lib/reactpick.ts'
import { SIGNIN_FILE, refusedTokenPrint, tokenPrint } from '../src/lib/claude-blocked.ts'
import { PRODUCT } from '../src/lib/product.ts'

const WIN = process.platform === 'win32'
const C = CONFIG_VALUES
const NODE = C.NODE_BIN || process.execPath
const CLAUDE = C.CLAUDE_BIN || CLAUDE_BIN
const NAME_TITLE = PRODUCT.title && PRODUCT.title !== PRODUCT.name ? PRODUCT.title : PRODUCT.name[0]!.toUpperCase() + PRODUCT.name.slice(1)

/** MODEL and EFFORT from session.conf (KEY=value lines, quotes allowed); plain names only, else sonnet/medium. */
export function sessionConf(text: string): { model: string; effort: string; fellBack: boolean } {
  const v: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(MODEL|EFFORT)=(["']?)([^"'\s]*)\2\s*$/)
    if (m) v[m[1]!] = m[3]!
  }
  const model = v.MODEL ?? 'sonnet', effort = v.EFFORT ?? 'medium'
  if (!/^[A-Za-z0-9._-]+(\[[A-Za-z0-9]+\])?$/.test(model) || !/^[A-Za-z0-9_-]+$/.test(effort)) return { model: 'sonnet', effort: 'medium', fellBack: true }
  return { model, effort, fellBack: false }
}

/** Windows' answer to `env -i`: only what programs there need to run, then Bruce's own settings. */
export const WIN_KEEP = ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'OS', 'ProgramData',
  'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'PSModulePath', 'PATH', 'HOME', 'USER', 'LOGNAME',
  'TERM', 'LANG']
export function cleanEnv(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  if (platform !== 'win32') return { ...env } // the keeper already started this with env -i
  const out: NodeJS.ProcessEnv = {}
  const lower = new Map(Object.keys(env).map(k => [k.toLowerCase(), k]))
  for (const k of WIN_KEEP) { const real = lower.get(k.toLowerCase()); if (real && env[real] != null) out[k] = env[real] }
  for (const [k, v] of Object.entries(env)) if (/^(CLAUDE_WA_|TMUX_BIN$|PLAYWRIGHT_BROWSERS_PATH$)/.test(k) && v != null) out[k] = v
  return out
}

const tag = () => {
  try { const t = execFileSync(NODE, [join(KIT_DIR, 'scripts', 'features.ts'), 'tag'], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); return /^[0-9a-f]{6}$/.test(t) ? t : '000000' } catch { return '000000' }
}
const node = (script: string, args: string[], env: NodeJS.ProcessEnv, timeout = 60_000): string => {
  try { return execFileSync(NODE, [join(KIT_DIR, 'scripts', script), ...args], { encoding: 'utf8', timeout, env, cwd: KIT_DIR, stdio: ['ignore', 'pipe', 'ignore'] }) } catch (e) { return String((e as { stdout?: string }).stdout ?? '') }
}
const note = (file: string, data: Record<string, unknown>) => {
  try { writeFileSync(join(STATE_DIR, `${file}.tmp`), JSON.stringify(data)); renameSync(join(STATE_DIR, `${file}.tmp`), join(STATE_DIR, file)) } catch {}
}

export function sessionArgs(model: string, effort: string, t: string): string[] {
  return ['--dangerously-skip-permissions', '--mcp-config', join(HOME_DIR, 'mcp-whatsapp.json'), '--settings', join(HOME_DIR, 'settings.json'),
    '--model', model, '--effort', effort, '--dangerously-load-development-channels', 'server:whatsapp', '-n', `WhatsApp-${t}`]
}

async function main(): Promise<number> {
  if (!existsSync(CONFIG_FILE_PATH) && !process.env.CLAUDE_WA_NO_CONFIG) { console.log('no config.env: run setup first'); return 1 }
  let conf = { model: 'sonnet', effort: 'medium', fellBack: false }
  try { conf = sessionConf(readFileSync(join(HOME_DIR, 'session.conf'), 'utf8')) } catch {}
  if (conf.fellBack) console.error('session.conf has an unusable MODEL/EFFORT; using sonnet/medium')
  const args = sessionArgs(conf.model, conf.effort, tag())
  const tokenFile = join(STATE_DIR, TOKEN_FILE)
  let fileToken: string | null = null
  try { fileToken = readFileSync(tokenFile, 'utf8').trim() || null } catch {}
  const refused = refusedTokenPrint(STATE_DIR)

  if (process.argv.includes('--print')) {
    let acct = fileToken ? 'token file (claude setup-token)' : C.TOKEN_KEYCHAIN ? 'keychain' : 'Claude Code login'
    if (fileToken && refused === tokenPrint(fileToken)) acct = 'Claude Code login (the saved token was refused: set aside until a new one is saved)'
    console.log(`account: ${acct}`)
    console.log(`folder: ${HOME_DIR}`)
    console.log(node('ccd.ts', ['status'], process.env).trim())
    console.log(`${CLAUDE} ${args.join(' ')}`)
    return 0
  }

  const env = cleanEnv(process.env)
  // Never bill a pay-per-use key by accident, never another server.
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_OAUTH_TOKEN']) delete env[k]
  let signin: 'token' | 'keychain' | 'login' = 'login', fp = ''
  if (fileToken) {
    if (!WIN) try { chmodSync(tokenFile, 0o600) } catch {}
    env.CLAUDE_CODE_OAUTH_TOKEN = fileToken
    // Not CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: on Claude Code 2.1.332 it forces the permission mode back to "manual" (measured).
    signin = 'token'
  } else if (C.TOKEN_KEYCHAIN) {
    const kc = keychainItem(C.TOKEN_KEYCHAIN, C.TOKEN_KEYCHAIN_FILE)
    const t = kc ? readKeychain(kc) : null
    if (t) { env.CLAUDE_CODE_OAUTH_TOKEN = t; signin = 'keychain' }
  }
  if (env.CLAUDE_CODE_OAUTH_TOKEN) {
    fp = tokenPrint(env.CLAUDE_CODE_OAUTH_TOKEN)
    if (refused === fp) {
      console.error("the saved Claude token was refused before: starting on this computer's own Claude login instead (until a new one is saved)")
      delete env.CLAUDE_CODE_OAUTH_TOKEN
      signin = 'login'; fp = ''
    }
  }
  // the assistant's own session: `<name> message` (for his other Claude Code chats) refuses to run here
  env.CLAUDE_WA_ASSISTANT = '1'
  // group intro: his own recent intros next to the rules (CLAUDE.md pulls in intros.md); never holds up the start
  node('intros.ts', [join(HOME_DIR, 'intros.md')], env)
  // ccd: "<ccd path><TAB><accounts to pass over><TAB><chat id>" when it names an account to start on, else nothing
  const ccd = node('ccd.ts', ['session', ...(env.CLAUDE_CODE_OAUTH_TOKEN ? ['--own-token'] : [])], { ...env, CLAUDE_WA_STATE: STATE_DIR, CLAUDE_WA_CONFIG: CONFIG_FILE_PATH }).trim().split('\t')
  const onCcd = ccd.length === 3 && isAbsolute(ccd[0]!)
  // Apps from her Claude account: only the ones she keeps load (src/lib/apps.ts); anything short of a good scan = none (fail closed)
  let appsSrc = onCcd ? 'ccd' : env.CLAUDE_CODE_OAUTH_TOKEN ? 'token' : 'login'
  if (/^(login|token|ccd)$/.test(process.env.CLAUDE_WA_APPS_SOURCE ?? '')) appsSrc = process.env.CLAUDE_WA_APPS_SOURCE! // proofs only
  const apps = node('apps.ts', ['refresh', join(HOME_DIR, 'settings.json'), '--source', appsSrc, '--session-env'], { ...env, CLAUDE_WA_STATE: STATE_DIR, CLAUDE_WA_CLAUDE_BIN: CLAUDE })
  if (!(appsSrc === 'login' && apps.includes('"ok":true') && apps.includes('"applied":true'))) env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
  // How it is signed in now (CLAUDE.md pulls in signin.md), and the one fix that works for email and calendar.
  const lines: string[] = []
  if (appsSrc === 'token' && fileToken) lines.push(`You run on a saved Claude sign-in (a token), not his own Claude login. Apps from his Claude account (Gmail, Calendar, Drive …) can never load on it: never offer to connect one to Claude or Claude Code, it can't work here. When he asks for email, calendar or Drive, say in one line: "Email and calendar need Claude signed in the normal way on your Mac. At your Mac, open the Claude app and say: switch ${NAME_TITLE} to my Claude login." Never his mail in a browser: Google's own pages never go in one.`)
  else if (appsSrc !== 'login') lines.push("You run on a saved Claude account (through ccd or a key kept on this Mac), not his own Claude login. Apps from his Claude account (Gmail, Calendar, Drive …) can never load on it: never offer to connect one to Claude or Claude Code. When he asks for email, calendar or Drive, say in one line that apps from his Claude account don't load with the sign-in you use on this Mac. Never his mail in a browser: Google's own pages never go in one.")
  else lines.push(`You run on his own Claude login. Apps from his Claude account (Gmail, Calendar, Drive …) load here only as he chose: he can say "which apps can you use?" or "let ${NAME_TITLE} use Slack".`)
  // His Desktop, Documents and Downloads: macOS asks once per folder (a window naming "tmux"); Windows never asks.
  let files = ''
  try { files = readFileSync(join(STATE_DIR, 'files.json'), 'utf8') } catch {}
  if (WIN || ['Desktop', 'Documents', 'Downloads'].every(f => files.includes(`"${f}":"ok"`))) lines.push(`His Desktop, Documents and Downloads folders are open to you${WIN ? '' : ' (he allowed them at setup)'}.`)
  else lines.push(`His Desktop, Documents and Downloads may not be open to you yet (unless he allowed them after setup): his Mac asks him once per folder, in a window naming "tmux" (that's you). Before your first look into one of them in this chat, send him one line first: "Your Mac will ask whether 'tmux' may open your Desktop, Documents and Downloads. That's me: click Allow." If he says he isn't at his Mac, don't look: ask him to say it again when he is, or to send the file from WhatsApp for Mac. Never wait minutes on a folder that doesn't answer: stop, and tell him in one line.`)
  try { writeFileSync(join(HOME_DIR, 'signin.md'), lines.join('\n') + '\n') } catch {}
  args[args.indexOf('-n') + 1] = `WhatsApp-${tag()}` // the apps scan may have changed the stamp
  // macOS without Apple's command line tools: git, python3 and the rest are stand-ins that open Apple's install window
  // on a Mac nobody may be at; each gets a stand-in that says why it can't run (and an invalid DEVELOPER_DIR).
  if (!WIN && !xcodeSelect()) appleToolShims(env)
  const run = (cmd: string, a: string[]) => runChild(cmd, a, env)
  if (onCcd && /^[0-9a-f-]{36}$/.test(ccd[2]!)) {
    env.CCD_SKIP = ccd[1]
    note(SIGNIN_FILE, { source: 'ccd', fp: '', at: Date.now() })
    note('session-chat.json', { sessionId: ccd[2], at: Date.now() })
    return run(ccd[0]!, [...args, '--session-id', ccd[2]!])
  }
  note(SIGNIN_FILE, { source: signin, fp, at: Date.now() })
  const chat = randomUUID()
  note('session-chat.json', { sessionId: chat, at: Date.now() })
  return run(CLAUDE, [...args, '--session-id', chat])
}

function xcodeSelect(): boolean {
  try { execFileSync(process.env.CLAUDE_WA_XCODE_SELECT || '/usr/bin/xcode-select', ['-p'], { stdio: 'ignore', timeout: 10_000 }); return true } catch { return false }
}

function appleToolShims(env: NodeJS.ProcessEnv): void {
  env.DEVELOPER_DIR = '/nonexistent-apple-command-line-tools-not-installed'
  const shims = join(C.APP_DIR || KIT_DIR, 'no-apple-tools')
  mkdirSync(shims, { recursive: true })
  for (const t of ['git', 'python3', 'python', 'pip3', 'pip', 'make', 'cc', 'c++', 'clang', 'clang++', 'gcc', 'g++', 'xcrun', 'swift', 'swiftc', 'lldb']) {
    writeFileSync(join(shims, t), `#!/bin/sh\necho "${t}: Apple's command line tools aren't on this Mac, so ${t} can't run here. Do it another way (node is there), or tell him in one line that it needs Apple's command line tools." >&2\nexit 127\n`, { mode: 0o755 })
  }
  env.PATH = `${shims}:${env.PATH ?? ''}`
  writeFileSync(join(shims, 'env.sh'), `export PATH="${shims}:$PATH"\nexport DEVELOPER_DIR=${env.DEVELOPER_DIR}\n`)
  env.CLAUDE_ENV_FILE = join(shims, 'env.sh')
}

/** claude (or ccd) with this terminal; its exit code. A stop signal is passed on to it. */
function runChild(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise(resolve => {
    // a claude that is a node script (an npm install's cli.js, the tests' stand-in) runs with node
    const [prog, argv] = /\.(c?js|mjs|ts)$/.test(cmd) ? [NODE, [cmd, ...args]] : [cmd, args]
    const child = spawn(prog, argv, { stdio: 'inherit', env, cwd: HOME_DIR })
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => { try { child.kill(sig) } catch {} })
    child.on('error', e => { console.error(`could not start ${cmd}: ${e.message}`); resolve(127) })
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)))
  })
}

if (process.argv[1] && /run-session\.ts$/.test(process.argv[1])) {
  const code = await main()
  if (process.argv.includes('--keeper')) await new Promise(r => setTimeout(r, 5000))
  process.exit(code)
}
