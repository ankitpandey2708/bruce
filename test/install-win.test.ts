// The whole setup on Windows, the way a person gets it: a release built by scripts/pack.ts and served by a stand-in
// releases site, the one-line installer (install.ps1) run in PowerShell, and setup carried on to the end; then status,
// repair, and an uninstall that leaves nothing behind. Everything is real but WhatsApp (the stand-in, its "scan" made by
// this test) and Claude Code (test/support/fake-claude.ts, behind a small claude.exe built here, as Bruce runs the real
// claude.exe): the packages, psmux, the Task Scheduler jobs, the bridge, the session, the hooks and the skill.
//
// A sandbox copy under its own names (labels local.bruce.sbx<pid>.*, its own port, tmux name and folders): it never
// touches a real Bruce. It registers and removes real Task Scheduler jobs for the person running it, so it runs only
// where asked: BRUCE_INSTALL_TEST=1 (the install job of .github/workflows/test.yml). Like Batcave's test/e2e-win.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureUnloaded, isLoaded } from '../src/platform/services.ts'
import { processList } from '../src/platform/processes.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '')
const V = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string
const WIN = process.platform === 'win32'
const skip = !WIN ? 'Windows only' : !process.env.BRUCE_INSTALL_TEST && 'registers real Task Scheduler jobs: set BRUCE_INSTALL_TEST=1 (the install job in CI)'
const JOBS = ['bridge', 'session', 'people', 'update', 'browser', 'history']
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** A child run without blocking: the stand-in site lives in this same process and must keep answering. */
// run from inside the sandbox (cwd): whatever a program writes beside itself (PowerShell's module cache) stays there
function runAsync(cmd: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number, cwd: string): Promise<{ status: number | null; out: string }> {
  return new Promise(resolve => {
    const c = spawn(cmd, args, { env, windowsHide: true, cwd })
    let out = ''
    c.stdout.on('data', d => { out += d }); c.stderr.on('data', d => { out += d })
    const t = setTimeout(() => { out += `\n[the test stopped it after ${timeoutMs / 1000} s]`; spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore' }) }, timeoutMs)
    c.on('close', status => { clearTimeout(t); resolve({ status, out }) })
  })
}

/** claude.exe for the sandbox: runs `node fake-claude.ts <its own arguments, exactly as given>`, sharing its input and
 *  output, and ends with its exit code. Built with the C# compiler every Windows has (.NET Framework 4). */
function standinClaude(binDir: string): string {
  const csc = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  const cs = (s: string) => '@"' + s.replace(/"/g, '""') + '"'
  const src = join(binDir, 'claude.cs'), exe = join(binDir, 'claude.exe')
  writeFileSync(src, `using System; using System.Diagnostics;
class Claude { static int Main() {
  string cl = Environment.CommandLine; int i;
  if (cl.StartsWith("\\"")) i = cl.IndexOf('"', 1) + 1; else { i = cl.IndexOf(' '); if (i < 0) i = cl.Length; }
  var psi = new ProcessStartInfo(${cs(process.execPath)}, "\\"" + ${cs(join(ROOT, 'test', 'support', 'fake-claude.ts'))} + "\\"" + cl.Substring(i));
  psi.UseShellExecute = false;
  var p = Process.Start(psi); p.WaitForExit(); return p.ExitCode;
} }
`)
  const r = spawnSync(csc, ['/nologo', '/target:exe', `/out:${exe}`, src], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  return exe
}

test('setup from the one-line installer to Bruce running, then status, repair, and an uninstall that leaves nothing', { skip, timeout: 900_000 }, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bruce-setup-')))
  // the stand-in claude.exe goes where Bruce looks first (src/platform/bins.ts binDirs: <home>\.local\bin, before the
  // person's npm and WinGet folders and PATH), so the real Claude Code of whoever runs this is never the one found
  const dist = join(dir, 'dist'), home = join(dir, 'home'), bin = join(home, '.local', 'bin'), app = join(home, '.bruce'), claudeDir = join(dir, '.claude')
  const state = join(app, 'state')
  mkdirSync(bin, { recursive: true })
  const prefix = `local.bruce.sbx${process.pid}`, port = '47621'
  const srv = createServer((req, res) => {
    const f = join(dist, (req.url ?? '').split('/').pop() ?? '')
    if (!existsSync(f)) { res.writeHead(404); res.end(); return }
    res.writeHead(200); res.end(readFileSync(f))
  })
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()))
  const site = `http://127.0.0.1:${(srv.address() as { port: number }).port}`
  let scanning: NodeJS.Timeout | undefined
  const said: string[] = []
  try {
    // the release, as GitHub would serve it
    const p = spawnSync(process.execPath, [join(ROOT, 'scripts', 'pack.ts')], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PACK_DIRTY: '1', PACK_OUT: dist, PACK_RELEASES: site } })
    assert.equal(p.status, 0, p.stderr)
    standinClaude(bin)
    for (const f of ['claude.cs']) rmSync(join(bin, f), { force: true })

    // every setting the sandbox check wants to be the sandbox's (src/cli/ctx.ts sandboxProblem), as in test/cli.test.ts
    const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BRUCE_|CLAUDE_WA_|CLAUDE_CONFIG_DIR$)/.test(k)))
    Object.assign(env, {
      HOME: home, USERPROFILE: home, BRUCE_HOME: app, BRUCE_SANDBOX: dir, BRUCE_LABEL_PREFIX: prefix, BRUCE_PORT: port, BRUCE_TMUX: `sbx${process.pid}`,
      BRUCE_STANDIN: '1', BRUCE_PLAIN: '1', BRUCE_ACCEPT_PROMPTS_OFF: '1', BRUCE_RELEASES: `web:${site}`, BRUCE_PROBLEM_URL: `file:${join(dir, 'reports.jsonl')}`,
      CLAUDE_CONFIG_DIR: claudeDir, PSModulePath: '',
    })
    const cli = (...args: string[]) => runAsync(process.execPath, [join(app, 'current', 'bin', 'cli.ts'), ...args], env, 300_000, dir)
    // with the token in its state folder, as the command line asks (src/cli/core.ts bridgeGet): without it the bridge refuses
    const ping = async () => {
      let token = ''; try { token = readFileSync(join(state, 'token'), 'utf8').trim() } catch {}
      try { return (await fetch(`http://127.0.0.1:${port}/ping`, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(5000) })).ok } catch { return false }
    }

    // the phone: once the code is up, it is "scanned" (the stand-in WhatsApp links when this file appears)
    scanning = setInterval(() => {
      if (existsSync(join(state, 'standin-qr.txt')) && !existsSync(join(state, 'standin-scan'))) writeFileSync(join(state, 'standin-scan'), '1')
    }, 500)

    // 1. the one-line installer, and setup to the end
    const ps = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const r = await runAsync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `irm ${site}/latest/download/install.ps1 | iex`], env, 600_000, dir)
    said.push(r.out)
    assert.equal(r.status, 0, r.out)
    assert.match(r.out, /ok: Claude Code \s+\(uses the login/, 'the stand-in is the Claude Code found (it gives no version)')
    for (const line of [`ok: bruce ${V}`, 'ok: Claude answers from the background', 'ok: WhatsApp linked', 'ok: bruce is running'])
      assert.ok(r.out.includes(line), `setup says "${line}"\n${r.out}`)
    assert.ok(existsSync(join(app, 'versions', V, '.release-sha256')), 'the release unpacked where setup runs it')
    assert.ok(await ping(), 'the bridge answers')
    for (const j of ['bridge', 'session', 'people', 'update']) assert.ok(await isLoaded(`${prefix}.${j}`), `the ${j} job is in Task Scheduler`)
    const settings = readFileSync(join(claudeDir, 'settings.json'), 'utf8')
    assert.ok(settings.includes(app.replace(/\\/g, '\\\\')), 'the Claude Code hooks point at this install')
    assert.ok(existsSync(join(claudeDir, 'skills', 'bruce', 'SKILL.md')), 'the skill is in this Claude Code folder')

    // 2. status: what a person or a chat sees
    const st = await cli('status')
    said.push(st.out)
    assert.match(st.out, new RegExp(`bruce ${V.replace(/\./g, '\\.')}`))
    assert.match(st.out, /ok: WhatsApp connected/)

    // 3. repair: setup again over itself, still running after
    const rp = await cli('repair')
    said.push(rp.out)
    assert.equal(rp.status, 0, rp.out)
    assert.ok(rp.out.includes('ok: WhatsApp is linked'), `repair keeps the link\n${rp.out}`)
    assert.ok(rp.out.includes('ok: bruce is running'), rp.out)
    assert.ok(await ping(), 'the bridge answers after repair')

    // 4. uninstall: nothing of it left
    clearInterval(scanning); scanning = undefined
    const un = await cli('uninstall', '--yes')
    said.push(un.out)
    if (un.status !== 0) {   // what was still there, to say which program kept a file open
      const walk = (d: string): string[] => { try { return readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]) } catch { return [] } }
      said.push('left in the folder:\n' + walk(app).slice(0, 40).join('\n'))
      said.push('processes of the sandbox:\n' + (processList() ?? []).filter(p => (p.command ?? '').toLowerCase().includes(dir.toLowerCase())).map(p => `${p.pid} ${p.command}`).join('\n'))
    }
    assert.equal(un.status, 0, un.out)
    for (const j of JOBS) assert.equal(await isLoaded(`${prefix}.${j}`), false, `the ${j} job is gone`)
    for (let i = 0; i < 20 && existsSync(app); i++) await sleep(500)
    assert.equal(existsSync(app), false, `the folder is gone: ${existsSync(app) ? readdirSync(app).join(', ') : ''}`)
    assert.equal(await ping(), false, 'nothing answers on its port')
    const left = (processList() ?? []).filter(p => (p.command ?? '').toLowerCase().includes(app.toLowerCase()))
    assert.deepEqual(left.map(p => p.command), [], 'no process of it is left')
    // its hooks out of Claude Code's settings (a settings file that held nothing else goes altogether)
    const after = existsSync(join(claudeDir, 'settings.json')) ? readFileSync(join(claudeDir, 'settings.json'), 'utf8') : ''
    assert.ok(!after.includes(app.replace(/\\/g, '\\\\')), 'its hooks are out of Claude Code\'s settings')
    assert.equal(existsSync(join(claudeDir, 'skills', 'bruce')), false, 'the skill is gone')
  } catch (e) {
    try { said.push(readFileSync(join(app, 'logs', 'bruce.log'), 'utf8')) } catch {}
    console.log(said.join('\n----\n'))
    throw e
  } finally {
    if (scanning) clearInterval(scanning)
    srv.close()
    // whatever a failure left: the sandbox's jobs out, its processes ended, its folder gone
    for (const j of JOBS) await ensureUnloaded(`${prefix}.${j}`).catch(() => {})
    spawnSync(join(dir, 'home', '.bruce', 'psmux', 'tmux.exe'), ['kill-session', '-t', `=sbx${process.pid}`], { stdio: 'ignore' })
    for (const p of processList() ?? []) if ((p.command ?? '').toLowerCase().includes(dir.toLowerCase()) && p.pid !== process.pid) spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' })
    await sleep(1000)
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
  }
})
