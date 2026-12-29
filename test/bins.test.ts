import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { binDirs, exeNames, findProgram, joinPath, resolveShim, runnable } from '../src/platform/bins.ts'

const WIN = process.platform === 'win32'

test('a program has one name on macOS and its runnable forms on Windows', () => {
  assert.deepEqual(exeNames('claude', 'darwin'), ['claude'])
  assert.deepEqual(exeNames('claude', 'win32'), ['claude.exe', 'claude.cmd', 'claude.bat'])
})

test('the usual install places come first: Homebrew on macOS; the native installer, npm, scoop and winget on Windows', () => {
  const mac = binDirs('/Users/sam', 'darwin', '')
  assert.deepEqual(mac.slice(0, 3), ['/Users/sam/.local/bin', '/opt/homebrew/bin', '/usr/local/bin'])
  const win = binDirs('C:\\Users\\sam', 'win32', '', { APPDATA: 'C:\\Users\\sam\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\sam\\AppData\\Local', ProgramFiles: 'C:\\Program Files' })
  assert.deepEqual(win.slice(0, 5), ['C:\\Users\\sam\\.local\\bin', 'C:\\Users\\sam\\AppData\\Roaming\\npm', 'C:\\Users\\sam\\scoop\\shims',
    'C:\\Users\\sam\\AppData\\Local\\Microsoft\\WinGet\\Links', 'C:\\Program Files\\nodejs'])
})

test('a PATH is joined with this system\'s separator, without repeats or empties', () => {
  assert.equal(joinPath(['/a', '', '/b', '/a'], 'darwin'), '/a:/b')
  assert.equal(joinPath(['C:\\a', 'C:\\b', 'C:\\a'], 'win32'), 'C:\\a;C:\\b')
})

test('an npm wrapper on Windows is followed to the program it starts', { skip: process.platform !== 'win32' && 'npm wrappers are Windows files' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'bins-'))
  try {
    const exe = join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')
    mkdirSync(dirname(exe), { recursive: true }); writeFileSync(exe, '')
    writeFileSync(join(dir, 'claude.cmd'), '@ECHO off\r\nGOTO start\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n')
    assert.equal(resolveShim(join(dir, 'claude.cmd')), exe)
    // a wrapper that runs a script through node is left as it is (it is not one program)
    writeFileSync(join(dir, 'other.cmd'), '"%_prog%"  "%dp0%\\node_modules\\x\\cli.js" %*\r\n')
    assert.equal(resolveShim(join(dir, 'other.cmd')), join(dir, 'other.cmd'))
    assert.equal(resolveShim('/usr/bin/env'), '/usr/bin/env')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a program is found in the places given first, then the usual ones, then PATH; nothing found is empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bins-'))
  try {
    const name = `bruce-fake-${process.pid}`
    const file = join(dir, WIN ? `${name}.exe` : name)
    writeFileSync(file, '', { mode: 0o755 })
    assert.equal(findProgram(name, { extra: [dir] }), file)
    assert.equal(findProgram(name, { pathEnv: dir }), file)
    assert.equal(findProgram(`${name}-none`, { extra: [dir] }), '')
    const node = findProgram(basename(process.execPath).replace(/\.exe$/i, ''), { extra: [dirname(process.execPath)] })
    assert.equal(node.toLowerCase(), process.execPath.toLowerCase())
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('an npm wrapper that starts a node script is run as node with that script, never through a shell', { skip: process.platform !== 'win32' && 'npm wrappers are Windows files' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'shim-'))
  try {
    const script = join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    mkdirSync(dirname(script), { recursive: true }); writeFileSync(script, '')
    const cmd = join(dir, 'codex.cmd')
    writeFileSync(cmd, '@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n')
    assert.deepEqual(runnable(cmd), { cmd: process.execPath, args: [script] })
    assert.deepEqual(runnable('C:\\x\\tool.exe'), { cmd: 'C:\\x\\tool.exe', args: [] })
    writeFileSync(join(dir, 'odd.cmd'), '@echo off\r\nset /p X=\r\n')
    assert.equal(runnable(join(dir, 'odd.cmd')), null)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
