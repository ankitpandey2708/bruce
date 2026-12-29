// The Mac forms of the smaller commands (src/cli/mac.ts), moved from bin/cli (zsh).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { filesOk, pickNode, openWhatsAppMac, checkNameMac } from '../src/cli/mac.ts'
import { makeCtx, out } from '../src/cli/ctx.ts'
import { readProduct } from '../src/lib/product.ts'

const SHA = 'a'.repeat(64), SHB = 'b'.repeat(64)
const SUMS = [`${SHA}  node-v24.12.0-darwin-arm64.tar.gz`, `${SHB}  node-v24.12.0-darwin-x64.tar.gz`, `${'c'.repeat(64)}  node-v24.12.0-linux-x64.tar.gz`].join('\n')

test('get-node picks this Mac\'s build from nodejs.org\'s list, with its checksum', () => {
  assert.deepEqual(pickNode(SUMS, 'arm64'), [SHA, 'node-v24.12.0-darwin-arm64.tar.gz'])
  assert.deepEqual(pickNode(SUMS, 'x64'), [SHB, 'node-v24.12.0-darwin-x64.tar.gz'])
  assert.equal(pickNode(`nothex  node-v24.12.0-darwin-arm64.tar.gz`, 'arm64'), null, 'a checksum that is not one')
  assert.equal(pickNode(`${SHA}  node-v25.0.0-darwin-arm64.tar.gz`, 'arm64'), null, 'Node 24 only')
})

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'mac-')), app = join(dir, 'app')
  mkdirSync(join(app, 'state'), { recursive: true }); mkdirSync(join(app, 'logs'))
  const lines: string[] = []
  const ctx = makeCtx({ ...process.env, HOME: dir, BRUCE_HOME: app, BRUCE_SANDBOX: dir, BRUCE_PLAIN: '1', BRUCE_STANDIN: '1' } as NodeJS.ProcessEnv)
  const o = { ...out(ctx), say: (s: string) => lines.push(s), ok: (a: string) => lines.push('ok: ' + a), warn: (a: string) => lines.push('note: ' + a), fail: (a: string): never => { lines.push('error: ' + a); throw new Error(a) } }
  return { dir, app, ctx, o: o as unknown as ReturnType<typeof out>, lines, done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('files is done only when every folder said ok', () => {
  const s = sandbox()
  try {
    writeFileSync(join(s.app, 'state', 'files.json'), '{"Desktop":"ok","Documents":"ok","Downloads":"denied"}')
    assert.equal(filesOk(s.ctx), false)
    writeFileSync(join(s.app, 'state', 'files.json'), '{"Desktop":"ok","Documents":"ok","Downloads":"ok"}')
    assert.equal(filesOk(s.ctx), true)
  } finally { s.done() }
})

test('open-whatsapp notes the switch (a stand-in opens nothing)', () => {
  const s = sandbox()
  try {
    assert.equal(openWhatsAppMac(s.ctx, s.o, ['off']), 0)
    assert.equal(JSON.parse(readFileSync(join(s.app, 'state', 'open-whatsapp.json'), 'utf8')).on, false)
    assert.match(s.lines.join('\n'), /WhatsApp for Mac is left alone/)
    assert.equal(openWhatsAppMac(s.ctx, s.o, ['maybe']), 2)
  } finally { s.done() }
})

test('check-name: an earlier install under a former name stops the setup', { skip: process.platform === 'win32' && 'the Mac form' }, (t) => {
  const s = sandbox()
  try {
    const former = readProduct().formerly?.split(/\s+/)[0]
    if (!former) { t.skip('no former name'); return }
    assert.equal(checkNameMac(s.ctx, s.o), 0)
    mkdirSync(join(s.dir, `.${former}`)); writeFileSync(join(s.dir, `.${former}`, 'install-state.json'), '{}')
    assert.throws(() => checkNameMac(s.ctx, s.o))
    assert.match(s.lines.join('\n'), new RegExp(`called ${former}`))
  } finally { s.done() }
})
