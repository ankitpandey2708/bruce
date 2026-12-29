// A real bridge (stand-in WhatsApp, its own state folder and port) asked to stop over its loopback API: it answers,
// then stops the way it does for launchd's SIGTERM (bridge.stop(): the link closed, the login's writes finished) and
// ends with code 0, so a supervisor or launchd starts it again only when the job is kept alive.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const KIT = fileURLToPath(new URL('..', import.meta.url))
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

async function startBridge() {
  const state = mkdtempSync(join(tmpdir(), 'bridge-stop-'))
  const port = 47000 + (process.pid % 1000) * 2
  const p = spawn(process.execPath, [join(KIT, 'src', 'bridge.ts')], {
    cwd: KIT, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, CLAUDE_WA_STANDIN: '1', CLAUDE_WA_STATE: state, CLAUDE_WA_PORT: String(port), CLAUDE_WA_NO_CONFIG: '1', CLAUDE_WA_SERVICE: '' },
  })
  const exited = new Promise<number | null>(r => p.on('exit', c => r(c)))
  const end = Date.now() + 60_000
  for (;;) {
    if (existsSync(join(state, 'token'))) {
      const ok = await fetch(`http://127.0.0.1:${port}/ping`, { headers: { authorization: `Bearer ${readFileSync(join(state, 'token'), 'utf8').trim()}` } }).then(r => r.ok, () => false)
      if (ok) break
    }
    if (Date.now() > end) { p.kill(); throw new Error('the bridge did not start') }
    await sleep(300)
  }
  const token = readFileSync(join(state, 'token'), 'utf8').trim()
  return { p, port, state, token, exited, done: async () => { p.kill(); await exited; rmSync(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } }
}

test('POST /stop: the bridge answers, stops cleanly and ends with code 0', { timeout: 120_000 }, async () => {
  const b = await startBridge()
  try {
    const r = await fetch(`http://127.0.0.1:${b.port}/stop`, { method: 'POST', headers: { authorization: `Bearer ${b.token}`, 'content-type': 'application/json' }, body: '{}' })
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), { ok: true, stopping: true })
    const code = await Promise.race([b.exited, sleep(20_000).then(() => 'still running')])
    assert.equal(code, 0)
  } finally { await b.done() }
})

test('POST /stop without the token is refused, and the bridge keeps running', { timeout: 120_000 }, async () => {
  const b = await startBridge()
  try {
    const r = await fetch(`http://127.0.0.1:${b.port}/stop`, { method: 'POST', headers: { authorization: 'Bearer wrong' }, body: '{}' })
    assert.equal(r.status, 401)
    const code = await Promise.race([b.exited, sleep(1500).then(() => 'still running')])
    assert.equal(code, 'still running')
  } finally { await b.done() }
})
