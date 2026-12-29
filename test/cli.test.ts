// The command line's words, held to by bin/cli.ts. On macOS every case runs both ways: bin/cli.ts itself, and bin/cli
// (the launcher) as older versions and the installer start it, /bin/zsh bin/cli; on Windows bin/cli.ts, in its own
// words where Windows differs (the command's path, "a terminal").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { removeLink, setLink } from '../src/platform/links.ts'

const KIT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '')
const WIN = process.platform === 'win32'
const VERSION = JSON.parse(readFileSync(join(KIT, 'package.json'), 'utf8')).version
const IMPLS: [string, string[]][] = [['cli.ts', [process.execPath, join(KIT, 'bin', 'cli.ts')]], ...(process.platform === 'darwin' ? [['launcher', ['/bin/zsh', join(KIT, 'bin', 'cli')]] as [string, string[]]] : [])]

type Sb = { dir: string; app: string; env: NodeJS.ProcessEnv; me: string; meFull: string }
function sandbox(): Sb {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bruce-cli-')))
  const home = join(dir, 'home'), app = join(home, '.bruce')
  mkdirSync(home)
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BRUCE_|CLAUDE_WA_)/.test(k)))
  Object.assign(env, { HOME: home, USERPROFILE: home, BRUCE_HOME: app, BRUCE_SANDBOX: dir, BRUCE_LABEL_PREFIX: `local.bruce.sbx${process.pid}`, BRUCE_PORT: '47611',
    BRUCE_TMUX: `sbx${process.pid}`, BRUCE_STANDIN: '1', BRUCE_PLAIN: '1', CLAUDE_CONFIG_DIR: join(dir, '.claude') })
  const me = WIN ? join(app, 'current', 'bin', 'bruce.cmd') : '~/.bruce/current/bin/cli'
  return { dir, app, env, me, meFull: WIN ? me : join(app, 'current', 'bin', 'cli') }
}
/** An installed sandbox: current → this checkout, a config.env pointing at the sandbox's state. */
function installed(sb: Sb): void {
  mkdirSync(join(sb.app, 'state'), { recursive: true })
  setLink(join(sb.app, 'current'), KIT)
  const v = { CLAUDE_WA_STATE: join(sb.app, 'state'), CLAUDE_WA_PORT: '47611', CLAUDE_WA_TMUX_NAME: sb.env.BRUCE_TMUX!, APP_DIR: sb.app, HOME_DIR: join(sb.app, 'home'),
    KIT_DIR: join(sb.app, 'current'), LABEL_PREFIX: sb.env.BRUCE_LABEL_PREFIX!, LAUNCHD_DIR: join(sb.app, 'launchd'), STANDIN: '1', NODE_BIN: process.execPath }
  writeFileSync(join(sb.app, 'config.env'), Object.entries(v).map(([k, x]) => `${k}="${x.replace(/["\\$`]/g, '\\$&')}"`).join('\n') + '\n')
}
const run = (impl: string[], sb: Sb, ...args: string[]) => {
  const r = spawnSync(impl[0]!, [...impl.slice(1), ...args], { env: sb.env, encoding: 'utf8', timeout: 120_000, cwd: sb.dir })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const each = (name: string, f: (impl: string[], sb: Sb) => void) => {
  for (const [which, impl] of IMPLS) test(`${name} [${which}]`, () => {
    const sb = sandbox()
    try { f(impl, sb) } finally {
      removeLink(join(sb.app, 'current')) // the link to this checkout goes first: nothing below may follow it
      rmSync(sb.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
  })
}
const helpText = (sb: Sb) => [
  'bruce: Claude Code in your WhatsApp. You talk to it in Message yourself:',
  "settings, turning things off and asking if it's there all happen in WhatsApp.",
  '',
  `  ${sb.me} again       how it is, and repair it`,
  `  ${sb.me} uninstall   remove it all, and unlink WhatsApp`,
  `  ${sb.me} history     read your old chats (one ${WIN ? 'PC' : 'Mac'} switch)`,
  `  ${sb.me} link        link WhatsApp again (a code to scan)`,
  `  ${sb.me} update      the newest version now`,
  '',
  '  Also: status, repair, settings, awake on|off, restart, rollback, start, stop,',
  '  logs, version.',
  ''].join('\n')

each('version', (impl, sb) => assert.deepEqual(run(impl, sb, 'version'), { out: `bruce ${VERSION}\n`, err: '', code: 0 }))
each('help', (impl, sb) => assert.equal(run(impl, sb, 'help').out, helpText(sb)))
each('an unknown command: said, then help, exit 2', (impl, sb) => {
  const r = run(impl, sb, 'frobnicate')
  assert.equal(r.out, `Unknown command: frobnicate\n${helpText(sb)}`)
  assert.equal(r.code, 2)
})
each('status, not installed', (impl, sb) => assert.deepEqual(run(impl, sb, 'status'), { out: 'bruce is not installed.\n', err: '', code: 1 }))
each('status is the default command', (impl, sb) => assert.equal(run(impl, sb).out, 'bruce is not installed.\n'))
each('uninstall, not installed', (impl, sb) => assert.deepEqual(run(impl, sb, 'uninstall'), { out: 'bruce is not installed.\n', err: '', code: 0 }))
each('uninstall with no terminal asks for --yes', (impl, sb) => {
  mkdirSync(sb.app)
  assert.deepEqual(run(impl, sb, 'uninstall'), { out: `Run: ${sb.me} uninstall --yes  (stops it, unlinks WhatsApp, removes ${sb.app})\n`, err: '', code: 1 })
})
each('start with no terminal and no yes to permission prompts off: nothing starts', (impl, sb) => {
  installed(sb)
  const how = WIN ? `run it in a terminal, or after the person's yes: set BRUCE_ACCEPT_PROMPTS_OFF=1 and run ${sb.me} start` : `run it in Terminal, or after the person's yes: BRUCE_ACCEPT_PROMPTS_OFF=1 ${sb.me} start`
  assert.deepEqual(run(impl, sb, 'start'), { out: `  note: not started (${how})\n`, err: '', code: 1 })
})
each('claude-token needs a terminal', (impl, sb) => {
  installed(sb)
  const r = run(impl, sb, 'claude-token')
  assert.equal(r.out, WIN ? `This needs a terminal window: run ${sb.meFull} claude-token in a terminal.\n` : `This needs a Terminal window: run ${sb.meFull} claude-token in Terminal.\n`)
  assert.equal(r.code, 1)
})
each('settings: what is on, then how to change one; off and on change it', (impl, sb) => {
  installed(sb)
  const s = run(impl, sb, 'settings')
  assert.equal(s.code, 0)
  assert.match(s.out, /\n {2}Change one: type it in WhatsApp \(turn off morning brief\), or: .* off <part>\n$/)
  assert.ok(s.out.includes(`or: ${sb.me} off <part>`))
  assert.equal(run(impl, sb, 'off', 'talker').code, 0)
  assert.equal(JSON.parse(readFileSync(join(sb.app, 'state', 'kit-settings.json'), 'utf8')).features.talker, false)
  assert.equal(run(impl, sb, 'on', 'talker').code, 0)
  assert.equal(JSON.parse(readFileSync(join(sb.app, 'state', 'kit-settings.json'), 'utf8')).features.talker, true)
})
each('logs: the last 40 lines of each log, as tail shows several files', (impl, sb) => {
  installed(sb)
  mkdirSync(join(sb.app, 'logs'), { recursive: true })
  const lines = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p} ${i + 1}`).join('\n') + '\n'
  writeFileSync(join(sb.app, 'state', 'bridge.log'), lines(50, 'b'))
  writeFileSync(join(sb.app, 'state', 'session.log'), lines(3, 's'))
  writeFileSync(join(sb.app, 'logs', 'bruce.log'), lines(2, 'k'))
  const want = `==> ${join(sb.app, 'state', 'bridge.log')} <==\n${lines(50, 'b').split('\n').slice(10).join('\n')}\n==> ${join(sb.app, 'state', 'session.log')} <==\n${lines(3, 's')}\n==> ${join(sb.app, 'logs', 'bruce.log')} <==\n${lines(2, 'k')}`
  assert.equal(run(impl, sb, 'logs').out, want)
})
each('a sandbox that points outside itself is refused', (impl, sb) => {
  sb.env.BRUCE_PORT = '4517' // the real port
  const r = run(impl, sb, 'version')
  assert.equal(r.code, 90)
  assert.match(r.err, /sandbox settings not loaded/)
})
