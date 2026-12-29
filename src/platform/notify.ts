// One notification on this computer. macOS: osascript's own (it controls no other app, so macOS asks nothing).
// Windows: a toast from Windows PowerShell's own app id (no app to register); the title and text reach the script
// through its environment, never inside the script, so nothing in them is ever run.

import { execFile } from 'node:child_process'

const WIN_TOAST = [
  '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
  '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
  '$x = New-Object Windows.Data.Xml.Dom.XmlDocument',
  '$x.LoadXml("<toast><visual><binding template=""ToastGeneric""><text/><text/></binding></visual></toast>")',
  '$t = $x.GetElementsByTagName("text"); [void]$t.Item(0).AppendChild($x.CreateTextNode($env:BRUCE_NOTE_TITLE)); [void]$t.Item(1).AppendChild($x.CreateTextNode($env:BRUCE_NOTE_TEXT))',
  '$app = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe"',
  '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($x))',
].join('\n')

/** The program, its arguments and its environment for one notification. */
export function notifyCommand(title: string, text: string, platform: NodeJS.Platform = process.platform): { cmd: string; args: string[]; env?: NodeJS.ProcessEnv } {
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WIN_TOAST], env: { ...process.env, BRUCE_NOTE_TITLE: title, BRUCE_NOTE_TEXT: text } }
  return { cmd: '/usr/bin/osascript', args: ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', title, text] }
}

export function notify(title: string, text: string): Promise<boolean> {
  const c = notifyCommand(title, text)
  return new Promise(r => execFile(c.cmd, c.args, { timeout: 15_000, env: c.env, windowsHide: true }, e => r(!e)))
}
