// End to end, with everything real but WhatsApp and the model: a stand-in WhatsApp → the bridge → the session keeper
// (scripts/session-keeper.ts) → tmux (psmux on Windows) → scripts/run-session.ts → a stand-in Claude Code
// (test/support/fake-claude.ts) → the WhatsApp channel (src/channel.ts) → its reply tool → back to the stand-in phone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findProgram } from '../src/platform/bins.ts'
import { FEATURE_NAMES, SETTINGS_FILE, SETTINGS_VERSION } from '../src/lib/features.ts'

const KIT = fileURLToPath(new URL('..', import.meta.url))
const TMUX = process.env.TMUX_BIN || findProgram('tmux')
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

async function until<T>(what: string, f: () => Promise<T | undefined> | T | undefined, ms: number, log: () => string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v !== undefined) return v
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}\n${log()}`)
    await sleep(500)
  }
}

test('a message goes from the phone through the bridge, the keeper\'s session and the channel, and the answer comes back', { skip: !TMUX && 'no tmux or psmux here', timeout: 240_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bruce-e2e-'))
  const state = join(dir, 'state'), home = join(dir, 'home'), name = `brucetest${process.pid}`
  const port = 46000 + (process.pid % 1000) * 2
  mkdirSync(join(state, 'session'), { recursive: true }); mkdirSync(home)
  writeFileSync(join(state, 'session', 'creds.json'), JSON.stringify({ standin: true, me: { id: '15550100001:1@s.whatsapp.net', name: 'Sam' } }))
  writeFileSync(join(state, 'permissions-off-accepted'), '')
  // every optional part off: the quick talker, for one, would answer with the real Claude login of this computer
  writeFileSync(join(state, SETTINGS_FILE), JSON.stringify({ version: SETTINGS_VERSION, features: Object.fromEntries(FEATURE_NAMES.map(f => [f, false])) }))
  writeFileSync(join(home, 'settings.json'), '{}\n')
  writeFileSync(join(home, 'session.conf'), 'MODEL=haiku\nEFFORT=low\n')
  writeFileSync(join(home, 'mcp-whatsapp.json'), JSON.stringify({ mcpServers: { whatsapp: { command: process.execPath, args: [join(KIT, 'src', 'channel.ts')],
    env: { CLAUDE_WA_STATE: state, CLAUDE_WA_PORT: String(port), CLAUDE_WA_NO_CONFIG: '1' } } } }))
  const conf = join(dir, 'config.env')
  writeFileSync(conf, Object.entries({ CLAUDE_WA_STATE: state, HOME_DIR: home, CLAUDE_WA_PORT: String(port), CLAUDE_WA_TMUX_NAME: name, STANDIN: '1',
    CLAUDE_BIN: join(KIT, 'test', 'support', 'fake-claude.ts'), TMUX_BIN: TMUX, NODE_BIN: process.execPath, LABEL_PREFIX: 'local.brucetest', LAUNCHD_DIR: join(dir, 'launchd') })
    .map(([k, v]) => `${k}=${q(v)}`).join('\n') + '\n')
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE_WA_')))
  Object.assign(env, { CLAUDE_WA_CONFIG: conf, CLAUDE_WA_STANDIN: '1', TMUX_BIN: TMUX })
  let out = ''
  const procs: ChildProcess[] = []
  const run = (script: string) => {
    const p = spawn(process.execPath, [join(KIT, script)], { cwd: KIT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    p.stdout!.on('data', d => { out += `[${script}] ${d}` }); p.stderr!.on('data', d => { out += `[${script}!] ${d}` })
    procs.push(p)
    return p
  }
  const pane = () => { try { return execFileSync(TMUX, ['capture-pane', '-p', '-t', `=${name}:`], { encoding: 'utf8', timeout: 10_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return '' } }
  const log = () => `${out.slice(-3000)}\n--- pane ---\n${pane()}`
  try {
    run('src/bridge.ts')
    const token = await until('the bridge', () => existsSync(join(state, 'token')) ? readFileSync(join(state, 'token'), 'utf8').trim() : undefined, 60_000, log)
    const control = (path: string, body?: object) => fetch(`http://127.0.0.1:${port + 1}${path}`, body
      ? { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : { headers: { authorization: `Bearer ${token}` } }).then(r => r.ok ? r.json() : undefined, () => undefined)
    await until('the stand-in phone', () => control('/sent'), 60_000, log)
    run('scripts/session-keeper.ts')
    await until('the session to be up (the keeper answered its start-up question)', () => pane().includes('bypass permissions on') || undefined, 120_000, log)
    // A first channel starts from "now" (no flood of old messages), marked in channel-cursor: a message sent before that
    // mark is behind it and never relayed. The screen can be up first (a slow Mac runner, 30 Dec): wait for the mark.
    await until('the channel to mark where it starts', () => existsSync(join(state, 'channel-cursor')) || undefined, 60_000, log)
    await control('/say', { text: 'hello e2e' })
    const reply = await until('the answer on the phone', async () => {
      const sent = (await control('/sent')) as { text?: string }[] | undefined
      return sent?.find(s => s.text?.includes('echo:') && s.text.includes('hello e2e'))
    }, 90_000, log)
    assert.match(reply.text!, /echo: .*hello e2e/)
  } finally {
    for (const p of procs) p.kill()
    try { execFileSync(TMUX, ['kill-session', '-t', `=${name}`], { stdio: 'ignore', timeout: 10_000, windowsHide: true }) } catch {}
    await Promise.all(procs.map(p => p.exitCode != null ? null : new Promise(r => p.on('exit', r))))
    // best effort: psmux's server can hold the folder a little longer on Windows
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }) } catch {}
  }
})
