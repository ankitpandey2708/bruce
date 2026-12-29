// Old chats on Windows: what the WhatsApp app hands over (src/lib/history-windows.ts reads it through the app's
// debugging port) is written as the same database WhatsApp for Mac keeps, so every history question is answered by
// the same code on both systems. A made-up export stands in for the app here.

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { History } from '../src/lib/history.ts'
import { writeChatStorage, exportCopier, type AppExport } from '../src/lib/history-windows.ts'

const now = Math.floor(Date.now() / 1000)
const key = Buffer.alloc(32, 7)
const sample = (): AppExport => ({
  chats: [
    { jid: '111@lid', name: 'Asha Rao', kind: 'person', t: now - 60, unread: 1 },
    { jid: '222@g.us', name: 'Trek crew', kind: 'group', t: now - 120, unread: 0 },
    { jid: '333@lid', name: 'Old friend', kind: 'person', t: now - 90 * 86400, unread: 0, archived: true },
  ],
  members: [
    { chat: '222@g.us', jid: '444@lid', name: 'Ravi' },
    { chat: '222@g.us', jid: '555@lid', push: 'Meera' },
  ],
  pushNames: [{ jid: '555@lid', name: 'Meera' }],
  msgs: [
    { chat: '111@lid', id: 'A1', fromMe: false, t: now - 3600, type: 'chat', text: 'are we still on for dinner?' },
    { chat: '111@lid', id: 'A2', fromMe: true, t: now - 3000, type: 'chat', text: 'yes, 8 pm' },
    { chat: '111@lid', id: 'A3', fromMe: false, t: now - 60, type: 'image', text: 'the menu',
      media: { key: key.toString('base64'), path: '/v/t62.7118-24/abc', mime: 'image/jpeg', size: 1234, sha: Buffer.alloc(32, 1).toString('base64') } },
    { chat: '222@g.us', id: 'G1', fromMe: false, t: now - 500, type: 'chat', text: 'leaving at 6 am', author: '444@lid' },
    { chat: '222@g.us', id: 'G2', fromMe: false, t: now - 120, type: 'chat', text: 'bring the tent', author: '555@lid' },
    { chat: '333@lid', id: 'O1', fromMe: false, t: now - 90 * 86400, type: 'chat', text: 'long time!' },
  ],
})

const setup = (exp: () => AppExport) => {
  const dir = mkdtempSync(join(tmpdir(), 'hw-'))
  const h = new History({ workDir: dir, copier: exportCopier(async () => exp()), maxAgeMs: 0 })
  return { h, done: () => { h.close(); rmSync(dir, { recursive: true, force: true }) } }
}

test('the chats from the app are listed, newest first, as people and groups', async () => {
  const { h, done } = setup(sample)
  try {
    await h.refresh()
    const chats = h.listChats({ limit: 10 })
    assert.deepEqual(chats.map(c => c.name), ['Asha Rao', 'Trek crew', 'Old friend'])
    assert.deepEqual(chats.map(c => c.kind), ['person', 'group', 'person'])
  } finally { done() }
})

test('a group chat is read with who said what, oldest first', async () => {
  const { h, done } = setup(sample)
  try {
    await h.refresh()
    const { messages } = h.readChat('Trek crew')
    assert.deepEqual(messages.map(m => `${m.from}: ${m.text}`), ['Ravi: leaving at 6 am', 'Meera: bring the tent'])
  } finally { done() }
})

test('search finds a message by its words, and a person is found by name', async () => {
  const { h, done } = setup(sample)
  try {
    await h.refresh()
    assert.deepEqual(h.search({ query: 'dinner' }).map(m => m.chat), ['Asha Rao'])
    assert.equal(h.findPeople('asha')[0]?.jid, '111@lid')
  } finally { done() }
})

test('a photo is fetched over the bridge with its key and server path, and checked', async () => {
  const { h, done } = setup(sample)
  try {
    await h.refresh()
    const ref = h.readChat('Asha Rao').messages.find(m => m.file)!.ref
    let asked: any
    h.fetcher = async m => { asked = m; return Buffer.from('not the photo') }
    await assert.rejects(h.media(ref, { fetch: true }), /did not match/)
    assert.equal(asked.mediaKey.length, 32)
    assert.ok(asked.mediaKey.equals(key))
    assert.equal(asked.directPath, '/v/t62.7118-24/abc')
    assert.deepEqual(asked.key, { remoteJid: '111@lid', id: 'A3', fromMe: false })
  } finally { done() }
})

test('the same export again is "unchanged": the file is not rebuilt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw-'))
  try {
    const copy = exportCopier(async () => sample())
    const a = await copy('', join(dir, 'a.sqlite'), '', 5000)
    const b = await copy('', join(dir, 'b.sqlite'), a.stamp!, 5000)
    assert.ok(a.stamp && !a.unchanged)
    assert.equal(b.unchanged, true)
    writeChatStorage(sample(), join(dir, 'c.sqlite'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the app not answering is a clear message, not a crash', async () => {
  const copy = exportCopier(async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:9250') })
  const r = await copy('', join(tmpdir(), 'never.sqlite'), '', 5000)
  assert.match(r.error ?? '', /WhatsApp/)
})

test('WhatsApp closed: it is opened (minimized) once and read; closed again soon after: not opened again at once', async () => {
  const { appReader } = await import('../src/lib/history-windows.ts')
  let open = false, opened = 0
  const read = appReader({ gapMs: 60_000, open: async () => { opened++; open = true; return true }, read: async () => { if (!open) throw new Error('fetch failed'); return sample() } })
  assert.equal((await read()).chats.length, 3)
  assert.equal(opened, 1)
  open = false
  await assert.rejects(read(), /fetch failed/)
  assert.equal(opened, 1)
})
