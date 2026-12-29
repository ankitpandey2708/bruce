// `history` on Windows: turns on old chats. They are read through WhatsApp for Windows itself (src/lib/history-windows.ts),
// which needs the app's debugging port: a Windows policy value for WhatsApp's web view, written once with the person's
// administrator yes (Windows asks), then WhatsApp restarts once. `historyOff` takes the value away again (uninstall).
//
// The port answers on 127.0.0.1 only, but any program on this PC can use it while WhatsApp is open; the person is told.

import { spawnSync } from 'node:child_process'
import type { Ctx, Out } from './ctx.ts'
import { kit, cur } from './core.ts'
import { POLICY_KEY, POLICY_NAME, POLICY_VALUE, whatsAppPackage, policyValue, appAnswers } from '../lib/history-windows.ts'

const STORE_LINK = 'ms-windows-store://pdp/?ProductId=9NKSQGP7F2NH'

const ps = (command: string): { status: number; out: string } => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true, timeout: 120_000 })
  return { status: r.status ?? 1, out: (r.stdout ?? '').trim() }
}

/** Runs one PowerShell command as administrator: Windows asks the person. false = refused or failed. */
function asAdmin(command: string): boolean {
  const encoded = Buffer.from(command, 'utf16le').toString('base64')
  const r = ps(`try { $p = Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded}'; exit $p.ExitCode } catch { exit 5 }`)
  return r.status === 0
}

/** WhatsApp closed and opened again, so its web view starts with the new value; then waits for its page. */
async function restartWhatsApp(family: string, waitMs = 60_000): Promise<boolean> {
  ps("Get-Process -Name 'WhatsApp.Root' -ErrorAction SilentlyContinue | Stop-Process -Force")
  await new Promise(r => setTimeout(r, 2000))
  spawnSync('explorer.exe', [`shell:AppsFolder\\${family}!App`], { windowsHide: true })
  const until = Date.now() + waitMs
  while (Date.now() < until) {
    if (await appAnswers()) return true
    await new Promise(r => setTimeout(r, 2000))
  }
  return false
}

export async function historySetup(ctx: Ctx, o: Out): Promise<number> {
  if (ctx.sandbox) { o.warn('sandbox: nothing is changed on this PC'); return 1 }
  const family = whatsAppPackage()
  if (!family) {
    o.warn('Old chats need WhatsApp for Windows', `free in the Microsoft Store (${STORE_LINK}); link it to your phone, then ${ctx.me} history`)
    return 1
  }
  kit(ctx, cur(ctx, 'scripts', 'features.ts'), ['on', 'history'], { capture: true, log: true })
  if (policyValue() === POLICY_VALUE && await appAnswers()) { o.ok('Old chats are on', 'read through WhatsApp for Windows'); return 0 }
  if (policyValue() !== POLICY_VALUE) {
    o.say(`  One yes: Windows asks to let ${ctx.title} read your chats through WhatsApp for Windows (administrator).`)
    o.say(`  ${o.L.D}WhatsApp restarts once. While it is open, other programs on this PC could read it the same way.${o.L.R}`)
    const set = `New-Item -Path '${POLICY_KEY}' -Force | Out-Null; Set-ItemProperty -Path '${POLICY_KEY}' -Name '${POLICY_NAME}' -Value '${POLICY_VALUE}'`
    if (!asAdmin(set) || policyValue() !== POLICY_VALUE) {
      o.warn('Old chats are not on', `Windows's yes was not given; ${ctx.me} history any time`)
      return 1
    }
  }
  if (!await restartWhatsApp(family)) {
    o.warn('Old chats are switched on, but WhatsApp did not answer yet', 'open WhatsApp on this PC; they are read from then on')
    return 1
  }
  o.ok('Old chats are on', 'read through WhatsApp for Windows')
  return 0
}

/** Takes the debugging port's value away (uninstall). Windows asks for the yes; refused = said, not an error. */
export function historyOff(ctx: Ctx, o: Out): boolean {
  if (ctx.sandbox || policyValue() == null) return true
  o.say(`  Windows asks once more: to switch WhatsApp's old-chats setting off again (administrator).`)
  if (asAdmin(`Remove-ItemProperty -Path '${POLICY_KEY}' -Name '${POLICY_NAME}' -ErrorAction SilentlyContinue`) && policyValue() == null) {
    o.ok('WhatsApp is back to its usual settings', 'from its next start')
    return true
  }
  o.warn("WhatsApp's old-chats setting is still on", `as administrator: Remove-ItemProperty '${POLICY_KEY}' -Name '${POLICY_NAME}'`)
  return false
}
