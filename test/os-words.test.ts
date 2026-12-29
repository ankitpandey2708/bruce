import { test } from 'node:test'
import assert from 'node:assert/strict'
import { forOs, pcWords } from '../src/lib/os-words.ts'
import { cliPath } from '../src/lib/product.ts'

test('Mac words become PC on Windows only; macOS and words that merely contain Mac stay', () => {
  const t = 'His Mac keeps it. Get WhatsApp for Mac. Two Macs. macOS 15. iMac stays.'
  assert.equal(pcWords(t, 'darwin'), t)
  assert.equal(pcWords(t, 'win32'), 'His PC keeps it. Get WhatsApp for Windows. Two PCs. macOS 15. iMac stays.')
})

test('a template keeps only its own system\'s marked parts', () => {
  const t = 'top on this Mac\n<!-- os: mac -->\n- Apple tools\n<!-- /os -->\n<!-- os: windows -->\n- Git Bash\n<!-- /os -->\nend\n'
  assert.equal(forOs(t, 'darwin'), 'top on this Mac\n- Apple tools\nend\n')
  assert.equal(forOs(t, 'win32'), 'top on this PC\n- Git Bash\nend\n')
})

test('the command Claude runs: the Mac path on macOS, the launcher by full path on Windows', () => {
  const p = { name: 'bruce', title: 'bruce', npm: 'getbruce', port: 4517, tagline: '' }
  assert.equal(cliPath('/Users/sam/.bruce', '/Users/sam', p, 'darwin'), '~/.bruce/current/bin/cli')
  assert.equal(cliPath('C:\\Users\\sam\\.bruce', 'C:\\Users\\sam', p, 'win32'), 'C:\\Users\\sam\\.bruce\\current\\bin\\bruce.cmd')
  assert.equal(cliPath('C:\\Users\\Sam Lee\\.bruce', '', p, 'win32'), '"C:\\Users\\Sam Lee\\.bruce\\current\\bin\\bruce.cmd"')
})

test('the shipped rules render on Windows with no Apple-only line and no "Mac" left', async () => {
  const { readFileSync } = await import('node:fs')
  const t = readFileSync(new URL('../home/CLAUDE.template.md', import.meta.url), 'utf8')
  const w = forOs(t, 'win32')
  assert.doesNotMatch(w, /\bMac\b|DEVELOPER_DIR|<!-- os/)
  assert.match(w, /Git Bash/)
  assert.match(forOs(t, 'darwin'), /DEVELOPER_DIR/)
})

test('the welcome on Windows: no people notes before old chats exist there, and the sign-in note when there is no long-lived one', { skip: process.platform !== 'win32' }, async () => {
  const { welcomeMessages, TOKEN_NOTE, OLD_CHATS_STEP } = await import('../src/lib/onboarding.ts')
  const { DEFAULTS } = await import('../src/lib/features.ts')
  const s = structuredClone(DEFAULTS); s.features.people = true
  const note = TOKEN_NOTE('C:\\x\\bruce.cmd')
  const m = welcomeMessages('Sam', s, { first: true, tokenNote: note })
  assert.ok(!m.join('\n').includes('People notes are on'))
  assert.equal(m.at(-1), note)
  assert.ok(note.includes('C:\\x\\bruce.cmd claude-token'))
  assert.equal(welcomeMessages('Sam', s, { first: true }).length, m.length - 1)
  assert.equal(OLD_CHATS_STEP(false, 'Old chats'), "Old chats isn't on Windows yet.")
})
