import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanEnv, sessionConf } from '../scripts/run-session.ts'

const KIT = fileURLToPath(new URL('..', import.meta.url))

test('session.conf gives the model and effort; anything unusable falls back to sonnet/medium', () => {
  assert.deepEqual(sessionConf('MODEL=opus\nEFFORT=high\n'), { model: 'opus', effort: 'high', fellBack: false })
  assert.deepEqual(sessionConf('MODEL="opus[1m]"\r\nEFFORT=\'xhigh\'\r\n'), { model: 'opus[1m]', effort: 'xhigh', fellBack: false })
  assert.deepEqual(sessionConf(''), { model: 'sonnet', effort: 'medium', fellBack: false })
  assert.deepEqual(sessionConf('MODEL=$(rm -rf ~)\n'), { model: 'sonnet', effort: 'medium', fellBack: false }) // not a plain value: not read at all
  assert.deepEqual(sessionConf('MODEL=a;b\n'), { model: 'sonnet', effort: 'medium', fellBack: true })
})

test('on Windows the session gets only what programs need there, and Bruce\'s own settings', () => {
  const env = cleanEnv({ SystemRoot: 'C:\\Windows', Path: 'C:\\x', SECRET_THING: 'no', ANTHROPIC_API_KEY: 'no', CLAUDE_WA_STATE: 's', TMUX_BIN: 't', USERPROFILE: 'C:\\Users\\sam' }, 'win32')
  assert.deepEqual(env, { SystemRoot: 'C:\\Windows', PATH: 'C:\\x', USERPROFILE: 'C:\\Users\\sam', CLAUDE_WA_STATE: 's', TMUX_BIN: 't' })
  assert.deepEqual(cleanEnv({ A: '1' }, 'darwin'), { A: '1' }) // macOS: the keeper's env -i already did it
})

test('--print says which account, which folder and the exact command, never the token', () => {
  const dir = mkdtempSync(join(tmpdir(), 'run-session-'))
  try {
    const home = join(dir, 'home'), state = join(dir, 'state')
    mkdirSync(home); mkdirSync(state)
    writeFileSync(join(home, 'session.conf'), 'MODEL=opus\nEFFORT=high\n')
    writeFileSync(join(state, 'claude-token'), `sk-ant-oat01-${'s'.repeat(40)}\n`)
    const conf = join(dir, 'config.env')
    writeFileSync(conf, `CLAUDE_WA_STATE="${state.replace(/\\/g, '\\\\')}"\nHOME_DIR="${home.replace(/\\/g, '\\\\')}"\nCLAUDE_BIN="claude-test"\n`)
    const r = spawnSync(process.execPath, [join(KIT, 'scripts', 'run-session.ts'), '--print'], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, CLAUDE_WA_CONFIG: conf, CLAUDE_WA_STATE: '', CLAUDE_WA_HOME: '' } })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^account: token file \(claude setup-token\)$/m)
    assert.ok(r.stdout.includes(`folder: ${home}`))
    assert.match(r.stdout, /^claude-test --dangerously-skip-permissions --mcp-config .*mcp-whatsapp\.json --settings .*settings\.json --model opus --effort high --dangerously-load-development-channels server:whatsapp -n WhatsApp-[0-9a-f]{6}$/m)
    assert.ok(!r.stdout.includes('sk-ant'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the keeper starts run-session in tmux with a clean environment on macOS, and directly (argv kept) in psmux on Windows', async () => {
  const { sessionCommand } = await import('../scripts/session-keeper.ts')
  const mac = sessionCommand({ node: '/opt/node', kit: '/k it', home: "/Users/o'neil", user: 'sam', path: '/usr/bin:/bin', platform: 'darwin' })
  assert.equal(mac.length, 1)
  assert.match(mac[0]!, /^env -i HOME='\/Users\/o'\\''neil' USER='sam' LOGNAME='sam' SHELL=\/bin\/zsh TERM=xterm-256color LANG=en_US\.UTF-8 PATH='\/usr\/bin:\/bin' '\/opt\/node' '\/k it[\\/]scripts[\\/]run-session\.ts' --keeper$/)
  assert.match(sessionCommand({ node: '/n', kit: '/k', home: '/h', user: 'u', path: '/b', platform: 'darwin', config: '/c/config.env' })[0]!, / PATH='\/b' CLAUDE_WA_CONFIG='\/c\/config\.env' '\/n' /)
  const win = sessionCommand({ node: 'C:\\node.exe', kit: 'C:\\k', home: '', user: '', path: '', platform: 'win32' })
  assert.deepEqual(win.map(s => s.replace(/\\/g, '/')), ['C:/node.exe', 'C:/k/scripts/run-session.ts', '--keeper'])
})

test('Windows: the session gets this keeper\'s own settings, never those of another install sharing the psmux server', async () => {
  const { sessionEnvArgs } = await import('../scripts/session-keeper.ts')
  const args = sessionEnvArgs({ CLAUDE_WA_CONFIG: 'C:\\t\\config.env', CLAUDE_WA_PORT: '46000', TMUX_BIN: 'C:\\psmux\\tmux.exe', PATH: 'x' }, 'win32')
  const pairs = args.filter((_, i) => i % 2 === 1)
  assert.ok(args.filter((_, i) => i % 2 === 0).every(a => a === '-e'))
  assert.ok(pairs.includes('CLAUDE_WA_CONFIG=C:\\t\\config.env'))
  assert.ok(pairs.includes('CLAUDE_WA_PORT=46000'))
  assert.ok(pairs.includes('TMUX_BIN=C:\\psmux\\tmux.exe'))
  assert.ok(pairs.includes('CLAUDE_WA_STATE='), 'one the keeper does not have is blanked, so the server\'s cannot come through')
  assert.ok(!pairs.some(p => p.startsWith('PATH=')))
  assert.deepEqual(sessionEnvArgs({ CLAUDE_WA_CONFIG: '/c' }, 'darwin'), [], 'a Mac starts it with env -i and its config')
})
