// Keeping the computer from sleeping for as long as a process lives (the bridge, while "keep awake" is on).
// macOS: `caffeinate -s -w <pid>` (only on AC power; the lid shut still sleeps). Windows: a hidden PowerShell that holds
// SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) and waits for that process to end (the screen can still
// turn off; Windows lets go of the request by itself when the holder ends, however it ends).

export function keepAwakeCommand(pid: number, platform: NodeJS.Platform = process.platform): [string, string[]] {
  if (platform !== 'win32') return ['/usr/bin/caffeinate', ['-s', '-w', String(pid)]]
  const script = [
    "Add-Type -Namespace BruceAwake -Name Power -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'",
    '[void][BruceAwake.Power]::SetThreadExecutionState(0x80000001)', // ES_CONTINUOUS | ES_SYSTEM_REQUIRED, on this thread
    `Wait-Process -Id ${Math.trunc(pid)} -ErrorAction SilentlyContinue`,
  ].join('; ')
  return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script]]
}
