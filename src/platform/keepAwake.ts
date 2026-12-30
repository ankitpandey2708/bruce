// Keeping the computer from sleeping for as long as a process lives (the bridge, while "keep awake" is on).
// macOS: `caffeinate -s -w <pid>` (only on AC power; the lid shut still sleeps). Windows: a hidden PowerShell that holds
// SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED) and waits for that process to end
// (Windows lets go of the request by itself when the holder ends, however it ends). The display too, as lfg's
// `caffeinate -d`: on a Modern Standby laptop (S0 low power idle, no S3) the screen's idle timeout is what starts standby,
// and system-required alone does not stop that (seen on this PC, 30 Dec: lid shut and set to do nothing, standby 5
// minutes later, "Reason: Idle Timeout", network off). Keep-awake ends by itself after 3 hours (src/lib/mac.ts).

export function keepAwakeCommand(pid: number, platform: NodeJS.Platform = process.platform): [string, string[]] {
  if (platform !== 'win32') return ['/usr/bin/caffeinate', ['-s', '-w', String(pid)]]
  const script = [
    "Add-Type -Namespace BruceAwake -Name Power -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'",
    '[void][BruceAwake.Power]::SetThreadExecutionState(0x80000003)', // ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED, on this thread
    `Wait-Process -Id ${Math.trunc(pid)} -ErrorAction SilentlyContinue`,
  ].join('; ')
  return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script]]
}
