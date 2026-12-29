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

test('the welcome on Windows: people notes wait for old chats, nothing about sign-ins, and the old-chats step is the PC\'s', { skip: process.platform !== 'win32' }, async () => {
  const { welcomeMessages, OLD_CHATS_STEP } = await import('../src/lib/onboarding.ts')
  const { DEFAULTS } = await import('../src/lib/features.ts')
  const s = structuredClone(DEFAULTS); s.features.people = true
  const m = welcomeMessages('Sam', s, { first: true, historyReady: false }).join('\n')
  assert.match(m, /People notes are on\. Once I can read your old chats/)
  assert.ok(!/sign-in|claude-token|Mac/i.test(m))
  assert.match(OLD_CHATS_STEP(false, 'Old chats'), /^Old chats needs WhatsApp for Windows on your PC first/)
  assert.match(OLD_CHATS_STEP(true, 'Old chats'), /^Old chats needs one yes on your PC first\. At your PC, ask Claude: turn on .+'s old chats\.$/)
})
