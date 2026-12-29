// Processes on this computer, the same on every system: the process table (pid, parent, command line), one
// process's command line, and who listens on a local port. macOS asks ps and lsof (as Bruce always did); Windows asks
// its own process table through PowerShell (Win32_Process: every process's parent and command line) and its TCP table.

import { execFile, execFileSync } from 'node:child_process'
import { type ProcRow, parsePs } from '../lib/idle.ts'

const WIN = process.platform === 'win32'

/** PowerShell, without a profile or a window; what it prints, or null when it failed. */
/** Windows PowerShell 5 started from PowerShell 7 inherits 7's module path and then can't load its own modules
 *  (Get-ScheduledTask, Get-Acl): every PowerShell this starts gets the path its own way. */
export function psEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, ...extra }
  for (const k of Object.keys(e)) if (k.toLowerCase() === 'psmodulepath') delete e[k]
  return e
}

export function powershell(script: string, timeout = 20_000): string | null {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'], env: psEnv() })
  } catch { return null }
}

/** The same without waiting: the bridge must not stop for a PowerShell start (1-2 s). */
export function powershellAsync(script: string, timeout = 20_000): Promise<string | null> {
  return new Promise(res => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 64 << 20, env: psEnv() }, (err, out) => res(err ? null : out)))
}

function run(cmd: string, args: string[]): string | null {
  try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 10_000, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null }
}

/**
 * Windows' process table as PowerShell prints it (ConvertTo-Json): an array, or one object for a table of one. A process
 * whose command line Windows hides from this account (a system process) is named by its image instead.
 */
export function parseCim(json: string): ProcRow[] {
  let j: unknown
  try { j = JSON.parse(json) } catch { return [] }
  const list = Array.isArray(j) ? j : j && typeof j === 'object' ? [j] : []
  return list.flatMap((r: any) => Number.isInteger(r?.ProcessId)
    ? [{ pid: r.ProcessId, ppid: Number(r.ParentProcessId) || 0, command: String(r.CommandLine ?? r.Name ?? '') }]
    : [])
}

const CIM = (filter = '') => `Get-CimInstance Win32_Process${filter} | Select-Object ProcessId,ParentProcessId,CommandLine,Name | ConvertTo-Json -Compress`

/** Every process: pid, parent pid, command line. null = the table could not be read. */
export function processList(): ProcRow[] | null {
  if (WIN) { const o = powershell(CIM()); return o ? parseCim(o) : null }
  const o = run('/bin/ps', ['-axo', 'pid=,ppid=,command=']); return o ? parsePs(o) : null
}

/** The command line of one process; null when it is gone; undefined when the process table could not be read. */
export function processCommand(pid: number): string | null | undefined {
  if (!Number.isInteger(pid) || pid <= 0) return null
  if (WIN) {
    const o = powershell(CIM(` -Filter "ProcessId=${pid}"`))
    return o == null ? undefined : parseCim(o)[0]?.command ?? null
  }
  try {
    return execFileSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null
  } catch (e) {
    return (e as { status?: number }).status === 1 ? null : undefined // 1 = ps looked, and that process is gone
  }
}

/** The processes listening on 127.0.0.1:port (or on every address), first found first. */
export function listenerPids(port: number): number[] {
  if (!Number.isInteger(port) || port <= 0) return []
  const out = WIN
    ? powershell(`Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -in @('127.0.0.1','0.0.0.0','::','::1') } | ForEach-Object { $_.OwningProcess }`)
    : run('/usr/sbin/lsof', ['-nP', `-iTCP@127.0.0.1:${port}`, '-sTCP:LISTEN', '-t'])
  return [...new Set((out ?? '').split(/\s+/).map(Number).filter(n => Number.isInteger(n) && n > 0))]
}

/** Is this process still running? On macOS an exited process its parent has not collected yet (a zombie) is gone too. */
export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0) } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
  if (WIN) return true
  return !(run('/bin/ps', ['-p', String(pid), '-o', 'stat=']) ?? '').includes('Z')
}

/** processList, without blocking the event loop (the bridge asks while it serves WhatsApp). */
export function processListAsync(): Promise<ProcRow[] | null> {
  const [cmd, args, parse] = WIN
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', CIM()], parseCim] as const
    : ['/bin/ps', ['-axo', 'pid=,ppid=,command='], parsePs] as const
  return new Promise(res => {
    execFile(cmd, [...args], { encoding: 'utf8', timeout: 20_000, windowsHide: true, maxBuffer: 64 << 20, ...(WIN ? { env: psEnv() } : {}) },
      (err, out) => res(err ? null : parse(out)))
  })
}
