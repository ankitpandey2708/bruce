// Is the person at this computer right now, and when did it start? Read without any window or permission prompt.
// macOS: ioreg (HIDIdleTime; IOConsoleUsers for whose login is on the screen and whether it is locked); sysctl kern.boottime.
// Windows: GetLastInputInfo for the idle time; this session being the console session; the lock screen (LogonUI)
// running for locked; Win32_OperatingSystem.LastBootUpTime.

import { execFile } from 'node:child_process'
import { powershell, powershellAsync } from './processes.ts'

export type Presence = { onConsole: boolean; locked: boolean; idleS: number | null }

/** What the Windows presence script prints: {"console":true,"locked":false,"idle":12}. */
export function parseWinPresence(out: string): Presence | null {
  try {
    const d = JSON.parse(out.trim())
    if (typeof d?.console !== 'boolean' || typeof d?.locked !== 'boolean') return null
    return { onConsole: d.console, locked: d.locked, idleS: Number.isFinite(d.idle) ? Math.max(0, Math.floor(d.idle)) : null }
  } catch { return null }
}

const WIN_PRESENCE = [
  "Add-Type -Namespace BrucePresence -Name Input -MemberDefinition '[StructLayout(LayoutKind.Sequential)] public struct LII { public uint cbSize; public uint dwTime; }",
  '[DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LII p);',
  "[DllImport(\"kernel32.dll\")] public static extern uint WTSGetActiveConsoleSessionId();'",
  '$l = New-Object BrucePresence.Input+LII; $l.cbSize = 8',
  '$idle = if ([BrucePresence.Input]::GetLastInputInfo([ref]$l)) { ([Environment]::TickCount - [int]$l.dwTime) / 1000 } else { $null }',
  '$me = (Get-Process -Id $PID).SessionId',
  '$console = [BrucePresence.Input]::WTSGetActiveConsoleSessionId() -eq $me',
  '$locked = [bool](Get-Process LogonUI -ErrorAction SilentlyContinue | Where-Object SessionId -eq $me)',
  '@{ console = $console; locked = $locked; idle = $idle } | ConvertTo-Json -Compress',
].join('\n')

/** Windows: this person's session on the screen, locked or not, and how long since the last key or mouse move. */
export async function winPresence(): Promise<Presence | null> {
  const out = await powershellAsync(WIN_PRESENCE)
  return out == null ? null : parseWinPresence(out)
}

/** The same, waited for (1-2 s): for a rare check that must answer at once (is he at the PC for an installer). */
export function winPresenceSync(): Presence | null {
  const out = powershell(WIN_PRESENCE)
  return out == null ? null : parseWinPresence(out)
}

const run = (cmd: string, args: string[]): Promise<string | null> =>
  new Promise(r => execFile(cmd, args, { timeout: 15_000, encoding: 'utf8', windowsHide: true }, (e, out) => r(e ? null : out)))

/** The computer's start time (whole seconds since 1970), so "once per start" can be told apart from a restart of Bruce. */
export async function bootTime(platform: NodeJS.Platform = process.platform): Promise<number | null> {
  if (platform === 'win32') {
    const o = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[int64](((Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime()) - [datetime]"1970-01-01").TotalSeconds'])
    const n = Number(o?.trim())
    return o && Number.isFinite(n) && n > 0 ? n : null
  }
  const o = await run('/usr/sbin/sysctl', ['-n', 'kern.boottime'])
  const m = o?.match(/sec\s*=\s*(\d+)/)
  return m ? Number(m[1]) : null
}
