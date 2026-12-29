import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ruleAbs, rulePath, sessionSettings } from '../scripts/kit-config.ts'
import { CONF } from './services-fixture.ts'

test('rule paths in Claude Code\'s form: ~/ under home, //abs otherwise, and C:\\x as //c/x on Windows', () => {
  assert.equal(ruleAbs('/opt/kit', 'darwin'), '//opt/kit')
  assert.equal(ruleAbs('D:\\Bruce\\kit', 'win32'), '//d/Bruce/kit')
  assert.equal(rulePath('C:\\Users\\Sam\\.bruce\\state', 'C:\\Users\\sam', 'win32'), '~/.bruce/state')
  assert.equal(rulePath('/Users/sam/.bruce/state', '/Users/sam', 'darwin'), '~/.bruce/state')
})

test('on Windows the session\'s deny rules use those paths, and every shell rule holds for PowerShell too', () => {
  const W = 'C:\\Users\\sam\\.bruce'
  const c = { ...CONF, KIT_DIR: `${W}\\current`, CLAUDE_WA_STATE: `${W}\\state`, HOME_DIR: `${W}\\home`, APP_DIR: W }
  const deny: string[] = JSON.parse(sessionSettings(c, 'win32', 'C:\\Users\\sam')).permissions.deny
  for (const r of ['Read(~/.bruce/state/token)', 'Read(~/.bruce/state/session/**)', 'Edit(~/.bruce/state/**)', 'Edit(//c/Users/sam/.bruce/current/src/**)',
    'Edit(//c/Users/sam/.bruce/home/settings.json)', 'Edit(//c/Users/sam/.bruce/current/**)', 'Edit(//c/Users/sam/.bruce/current/home/CLAUDE.local.md)',
    'Bash(*.bruce/state*)', 'Bash(*.bruce\\state*)', 'PowerShell(*.bruce\\state*)', 'PowerShell(*CLAUDE_CODE_OAUTH_TOKEN*)']) assert.ok(deny.includes(r), r)
  assert.ok(!deny.some(r => r.includes('\\Users')), 'no Windows-form path in a rule')
  assert.equal(deny.filter(r => r.startsWith('PowerShell(')).length, deny.filter(r => r.startsWith('Bash(')).length)
  const mac: string[] = JSON.parse(sessionSettings(CONF, 'darwin', '/Users/sam')).permissions.deny
  assert.ok(mac.includes('Edit(//Users/sam/.bruce/current/home/CLAUDE.local.md)'))
  assert.ok(!mac.some(r => r.startsWith('PowerShell(')))
})
