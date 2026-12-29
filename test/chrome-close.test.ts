import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeChrome } from '../src/platform/chrome.ts'

const CANDIDATES = process.platform === 'win32'
  ? ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe']
  : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
const browser = CANDIDATES.find(p => existsSync(p))
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

test('a Chromium browser is closed over DevTools (Browser.close), so it ends by itself and saves what it holds', { skip: !browser && 'no Chrome or Edge here', timeout: 90_000 }, async () => {
  const profile = mkdtempSync(join(tmpdir(), 'chrome-close-'))
  const port = 49200 + (process.pid % 500)
  const p = spawn(browser!, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' })
  const exited = new Promise<number | null>(r => p.on('exit', c => r(c)))
  try {
    const end = Date.now() + 30_000
    while (!(await fetch(`http://127.0.0.1:${port}/json/version`).then(r => r.ok, () => false))) {
      if (Date.now() > end) throw new Error('the browser did not start')
      await sleep(300)
    }
    assert.equal(await closeChrome(port), true)
    const code = await Promise.race([exited, sleep(20_000).then(() => 'still running')])
    assert.notEqual(code, 'still running')
  } finally {
    p.kill()
    await Promise.race([exited, sleep(5000)])
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
})

test('closing a browser that is not there says no', async () => {
  assert.equal(await closeChrome(1), false)
})
