// A folder only its owner can open: chmod 700 on macOS; on Windows an access list with no inherited entries, full
// access for the user (by SID: names differ by language and may hold spaces) and SYSTEM, which Windows itself needs.
// Windows has no mode bits worth reading (Node reports 0o666 / 0o777), so nothing here checks them there.
import { chmodSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { psEnv } from './processes.ts'

const SYSTEM_SID = 'S-1-5-18'
// by full path: Git for Windows puts its own whoami (another program, other flags) earlier on PATH
const sys32 = (exe: string) => join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe)

/** The user's SID (S-1-5-21-…), from whoami. */
export function userSid(): string {
  const out = execFileSync(sys32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true })
  const sid = out.trim().split(',').pop()?.replace(/"/g, '')
  if (!sid || !/^S-1-5-21-[\d-]+$/.test(sid)) throw new Error(`could not read this user's SID from whoami: ${out.trim()}`)
  return sid
}

/** Make the folder (if missing) and keep everyone but its owner out. */
export function makePrivate(dir: string, platform: NodeJS.Platform = process.platform): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (platform !== 'win32') { chmodSync(dir, 0o700); return }
  execFileSync(sys32('icacls.exe'), [dir, '/inheritance:r', '/grant:r', `*${userSid()}:(OI)(CI)F`, `*${SYSTEM_SID}:(OI)(CI)F`, '/q'], { windowsHide: true, stdio: 'ignore' })
}

/** Who may open the folder (Windows): the SIDs on its access list, and whether any entry is inherited. */
export function accessList(dir: string): { sids: string[]; inherited: boolean } {
  const ps = `$a = Get-Acl -LiteralPath $env:BRUCE_DIR; $a.Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value + '|' + $_.IsInherited }`
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, env: psEnv({ BRUCE_DIR: dir }) })
  const rows = out.split(/\r?\n/).filter(Boolean).map(l => l.trim().split('|'))
  return { sids: [...new Set(rows.map(r => r[0]!))].sort(), inherited: rows.some(r => r[1] === 'True') }
}
