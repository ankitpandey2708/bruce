// Bruce through Batcave (src/lib/vault.ts): what has to hold for a person's saved passwords, on a Mac and on Windows.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { batcavePipe, batcavePlaces, installerScript, socketCall, useVault, VaultRefused, type VaultControl } from '../src/lib/vault.ts'

test('on Windows Bruce knocks on the pipe Batcave really listens on', () => {
  // The name Batcave's gateway/door.mjs gives its agents' pipe for an install in C:\ProgramData (checked against a live
  // Batcave 0.1.3 on a PC, 30 Dec 2026): another name and Bruce would never reach it.
  const live = '\\\\.\\pipe\\batcave-77c4a926b077da0c54729cfd'
  assert.equal(batcavePipe('C:\\ProgramData\\Batcave\\data\\gateway.sock'), live)
  assert.equal(batcavePipe('c:\\programdata\\batcave\\data\\gateway.sock'), live)
  assert.equal(batcavePlaces('win32', { ProgramData: 'C:\\ProgramData', ProgramFiles: 'C:\\Program Files' }).sock, live)
})

// A Batcave that only records what it is asked.
function fakeBatcave(tabs: { tab: number; url: string }[] = []) {
  const asked: any[] = []
  const v: VaultControl = {
    fits: () => ({ ok: true }), admin: () => true, atMac: () => true, installed: () => true,
    send: async req => { asked.push(req); return req.cmd === 'tabs' ? { tabs } : { ok: true } },
    openInstaller: async () => ({ ok: true }), openUninstaller: async () => ({ ok: true }),
  }
  return { v, asked }
}

test('bank, payment and mail sites are refused before Batcave is asked to open or sign in on them', async () => {
  for (const url of ['https://www.onlinesbi.sbi/login', 'https://netbanking.hdfcbank.com/', 'https://pay.example.com/', 'https://mail.google.com/', 'https://accounts.google.com/']) {
    const { v, asked } = fakeBatcave()
    await assert.rejects(useVault(v, { cmd: 'open', url }), VaultRefused, url)
    assert.equal(asked.length, 0, url)
  }
  // a tab that got to a bank by itself: no sign-in there
  const { v, asked } = fakeBatcave([{ tab: 3, url: 'https://www.icicibank.com/login' }])
  await assert.rejects(useVault(v, { cmd: 'login', tab: 3 }), VaultRefused)
  assert.deepEqual(asked.map(r => r.cmd), ['tabs'])
  // an ordinary site goes through
  const ok = fakeBatcave()
  await useVault(ok.v, { cmd: 'open', url: 'https://www.example.org/login' })
  assert.deepEqual(ok.asked.map(r => r.cmd), ['open'])
})

test('one request goes to Batcave\'s door and its answer comes back (a named pipe on Windows, a socket on a Mac)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bruce-batcave-'))
  const door = process.platform === 'win32' ? batcavePipe(join(dir, 'gateway.sock')) : join(dir, 'gateway.sock')
  let got = ''
  const server = createServer(c => {
    let buf = ''
    c.on('data', d => {
      buf += d
      if (buf.includes('\n')) { got = buf; const req = JSON.parse(buf); c.end(JSON.stringify({ result: 'signed_in', tab: Number(req.tab), by: req.caller }) + '\n') }
    })
  })
  await new Promise<void>(r => server.listen(door, r))
  try {
    const reply = await socketCall(door, { cmd: 'login', tab: '2', caller: 'alfred' }, 10_000)
    assert.deepEqual(reply, { result: 'signed_in', tab: 2, by: 'alfred' })
    assert.equal(got.split('\n').filter(Boolean).length, 1)
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('on Windows the installer\'s window runs its script, then removes the folder it was written in', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'bruce-batcave-')), file = join(dir, 'batcave-install.ps1'), mark = join(tmpdir(), `bruce-ran-${process.pid}`)
  // the install line swapped for one that leaves a mark, so the test installs nothing
  writeFileSync(file, installerScript(`Set-Content -LiteralPath '${mark}' -Value ran`, 'win32'))
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8', windowsHide: true, timeout: 60_000 })
  try {
    assert.equal(r.status, 0, r.stderr)
    assert.ok(existsSync(mark), 'the install line ran')
    assert.ok(!existsSync(dir), 'its folder is gone')
  } finally { rmSync(mark, { force: true }); rmSync(dir, { recursive: true, force: true }) }
})
