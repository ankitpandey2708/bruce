// The Mac around Bruce, read without any window or permission prompt (fresh-user stories, 12 Dec 2026):
//   - is she at it? (FB-19) A yes on her phone that opens something needing a click on the Mac (the keychain prompt
//     for her Chrome logins, a sign-in window) waits on a screen nobody sees. So those run only when she is at the
//     Mac: her login is the one on the screen, the screen is unlocked, and the keyboard or mouse moved in the last
//     two minutes. ioreg reads all three; nothing is shown and nothing asks.
//   - a notification when WhatsApp has logged Bruce out (FB-21), or was never linked: WhatsApp can't carry that news.
//   - keep-awake while plugged in (FB-3): `caffeinate -s` (no password; only on AC power; the lid shut still sleeps),
//     held for as long as the bridge runs.
//   - WhatsApp for Mac opened hidden once after each Mac start, so old chats stay fresh (FR-17), on her yes.

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { keepAwakeCommand } from '../platform/keepAwake.ts'
import { lidFor } from '../platform/lid.ts'
import { notify } from '../platform/notify.ts'
import { bootTime as platformBootTime, winPresence } from '../platform/presence.ts'

const run = (cmd: string, args: string[], timeoutMs = 5000): Promise<string | null> => new Promise(r => {
  execFile(cmd, args, { timeout: timeoutMs, encoding: 'utf8', maxBuffer: 4 << 20 }, (e, out) => r(e ? null : out))
})

/** at the Mac = the keyboard or mouse moved within this long, on her unlocked screen (a prompt then waits 10 minutes for her) */
export const AT_MAC_IDLE_S = 300

/** HIDIdleTime (nanoseconds) from `ioreg -c IOHIDSystem`, in seconds; null = not found */
export function parseIdle(ioreg: string): number | null {
  const m = ioreg.match(/"HIDIdleTime"\s*=\s*(\d+)/)
  return m ? Math.floor(Number(m[1]) / 1e9) : null
}

/**
 * Her login's entry in IOConsoleUsers (`ioreg -n Root -d1`): is it the one on the screen, and is the screen locked?
 * null = her login has no entry (nobody, or another account, at the screen).
 */
export function parseConsole(ioreg: string, uid: number): { onConsole: boolean; locked: boolean } | null {
  const m = ioreg.match(/"IOConsoleUsers"\s*=\s*\((.*)\)/)
  if (!m) return null
  for (const part of m[1]!.split(/\}\s*,\s*\{/)) {
    if (!new RegExp(`"kCGSSessionUserIDKey"\\s*=\\s*${uid}\\b`).test(part)) continue
    return { onConsole: /"kCGSSessionOnConsoleKey"\s*=\s*Yes/.test(part), locked: /"CGSSessionScreenIsLocked"\s*=\s*Yes/.test(part) }
  }
  return null
}

export type AtMac = { at: boolean; why: string }

/** Is she at this Mac right now? CLAUDE_WA_AT_MAC=1/0 decides instead (tests, the stand-in proof). */
export async function atMac(env: NodeJS.ProcessEnv = process.env): Promise<AtMac> {
  if (env.CLAUDE_WA_AT_MAC === '1') return { at: true, why: 'set' }
  if (env.CLAUDE_WA_AT_MAC === '0') return { at: false, why: 'set' }
  if (process.platform === 'win32') {
    const p = await winPresence()
    if (!p) return { at: false, why: 'idle time unknown' }
    if (!p.onConsole) return { at: false, why: 'another login is on the screen, or none' }
    if (p.locked) return { at: false, why: 'the screen is locked' }
    if (p.idleS == null) return { at: false, why: 'idle time unknown' }
    return p.idleS <= AT_MAC_IDLE_S ? { at: true, why: `idle ${p.idleS} s` } : { at: false, why: `idle ${Math.round(p.idleS / 60)} min` }
  }
  const uid = process.getuid?.() ?? -1
  const [hid, root] = await Promise.all([run('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4', '-r', '-k', 'HIDIdleTime']), run('/usr/sbin/ioreg', ['-n', 'Root', '-d1'])])
  const c = root ? parseConsole(root, uid) : null
  if (!c || !c.onConsole) return { at: false, why: 'another login is on the screen, or none' }
  if (c.locked) return { at: false, why: 'the screen is locked' }
  const idle = hid ? parseIdle(hid) : null
  if (idle == null) return { at: false, why: 'idle time unknown' }
  return idle <= AT_MAC_IDLE_S ? { at: true, why: `idle ${idle} s` } : { at: false, why: `idle ${Math.round(idle / 60)} min` }
}

/** One notification on the Mac (osascript's own; it controls no other app, so macOS asks nothing). */
export function notifyMac(title: string, text: string): Promise<boolean> {
  return notify(title, text) // a toast on Windows (src/platform/notify.ts)
}

// ---------------------------------------------------------------------------------------------------- her two switches

/** keep-awake.json: { on, at, until? } (until: Windows, when it ends by itself). open-whatsapp.json: { on, at, boot }
 *  (boot = the Mac start it was last opened in). */
export const KEEP_AWAKE_FILE = 'keep-awake.json'
export const OPEN_WHATSAPP_FILE = 'open-whatsapp.json'

export type Switch = { on: boolean; at?: string; boot?: number; until?: string; warned?: string }
export function readSwitch(stateDir: string, file: string): Switch {
  try { const d = JSON.parse(readFileSync(join(stateDir, file), 'utf8')); return { ...d, on: d?.on === true } } catch { return { on: false } }
}
export function writeSwitch(stateDir: string, file: string, v: Switch): void {
  const p = join(stateDir, file)
  writeFileSync(p + '.tmp', JSON.stringify({ ...v, at: v.at ?? new Date().toISOString() }))
  renameSync(p + '.tmp', p)
}

/** Windows: keep-awake ends by itself, as lfg does on a Mac: 3 hours unless she says how long. */
export const AWAKE_HOURS = 3
export const AWAKE_MAX_HOURS = 72
/** Windows: a WhatsApp heads-up this long before keep-awake ends, as lfg's notification (WARN_SECS) */
export const AWAKE_WARN_MS = 10 * 60_000

/** Keep-awake on (her words, or `awake on [hours]`): the switch, and on Windows when it ends. Saying it again while it
 *  is on never cuts a longer run short (lfg's rule). Returns the end (Windows) or undefined (a Mac: no end). */
export function awakeOn(stateDir: string, hours = AWAKE_HOURS, now = Date.now(), platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== 'win32') { writeSwitch(stateDir, KEEP_AWAKE_FILE, { on: true }); return undefined }
  const was = readSwitch(stateDir, KEEP_AWAKE_FILE), before = was.on ? Date.parse(was.until ?? '') || 0 : 0
  const until = new Date(Math.max(before, now + Math.min(Math.max(hours, 1), AWAKE_MAX_HOURS) * 3_600_000)).toISOString()
  writeSwitch(stateDir, KEEP_AWAKE_FILE, { on: true, until })
  return until
}

/** When it ends, on this computer's clock: "18:40", "18:40 tomorrow", or "18:40 on Thu 2 Jan". */
export function clockWords(iso: string, now = Date.now()): string {
  const t = new Date(iso), hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((day(t) - day(new Date(now))) / 86_400_000)
  if (days <= 0) return hm
  if (days === 1) return `${hm} tomorrow`
  return `${hm} on ${t.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '')}`
}

/**
 * Holds "don't sleep" for as long as this process lives (macOS: `caffeinate -s -w <pid>`, while plugged in; Windows: a
 * sleep request, on battery too; either ends by itself when the bridge ends, however it ends). sync() starts or stops
 * it to match the switch. On Windows the switch has an end: once it has passed, sync() turns it off, the lid comes back
 * and onEnded runs (the bridge tells her). A switch from before ends (0.1.16) gets one now.
 */
export class KeepAwake {
  private child: ChildProcess | null = null
  private o: { stateDir: string; spawnFn?: typeof spawn; pid?: number; lid?: (on: boolean, stateDir: string) => unknown; platform?: NodeJS.Platform; now?: () => number }
  /** run once when keep-awake ended by itself (Windows) */
  onEnded?: () => void
  /** run once, 10 minutes before keep-awake ends by itself (Windows), with the end */
  onEnding?: (until: string) => void
  constructor(o: { stateDir: string; spawnFn?: typeof spawn; pid?: number; lid?: (on: boolean, stateDir: string) => unknown; platform?: NodeJS.Platform; now?: () => number }) { this.o = o }
  get holding(): boolean { return !!this.child && this.child.exitCode == null }
  sync(): boolean {
    const sw = readSwitch(this.o.stateDir, KEEP_AWAKE_FILE), now = (this.o.now ?? Date.now)()
    let on = sw.on, ended = false, ending = ''
    if (on && (this.o.platform ?? process.platform) === 'win32') {
      const until = Date.parse(sw.until ?? '')
      if (!until) awakeOn(this.o.stateDir, AWAKE_HOURS, now, 'win32')
      else if (now >= until) { writeSwitch(this.o.stateDir, KEEP_AWAKE_FILE, { on: false }); on = false; ended = true }
      // the heads-up, once for this end (kept in the switch, so a restart does not say it again), and only for a run
      // that was longer than that when it was set (lfg's rule: a 5-minute run gets no 10-minute warning)
      else if (until - now <= AWAKE_WARN_MS && sw.warned !== sw.until && until - (Date.parse(sw.at ?? '') || 0) > AWAKE_WARN_MS) {
        writeSwitch(this.o.stateDir, KEEP_AWAKE_FILE, { ...sw, warned: sw.until })
        ending = sw.until!
      }
    }
    const lid = this.o.lid ?? lidFor
    lid(on, this.o.stateDir)   // Windows: the lid shut does nothing while it is on, and comes back after (src/platform/lid.ts)
    if (on && !this.holding) {
      try {
        const [cmd, args] = keepAwakeCommand(this.o.pid ?? process.pid) // caffeinate on macOS, a sleep request on Windows
        const c = (this.o.spawnFn ?? spawn)(cmd, args, { stdio: 'ignore', windowsHide: true })
        c.on('error', () => { if (this.child === c) this.child = null })
        c.on('exit', () => { if (this.child === c) this.child = null })
        this.child = c
      } catch { this.child = null }
    } else if (!on && this.child) {
      try { this.child.kill('SIGTERM') } catch {}
      this.child = null
    }
    if (ended) try { this.onEnded?.() } catch {}
    if (ending) try { this.onEnding?.(ending) } catch {}
    return on
  }
  stop(): void { try { this.child?.kill('SIGTERM') } catch {}; this.child = null }
}

const FOR_HOURS = / for (\d{1,2}) ?(?:hours?|hrs?|h)$/
/** Her words for the keep-awake switch (exact phrases, no model), or null. "... for 6 hours" says how long (Windows). */
export function awakeWords(text: string): 'on' | 'off' | null {
  const t = text.trim().toLowerCase().replace(/[.!]+$/, '').replace(/\s+/g, ' ').replace(/ please$/, '').replace(FOR_HOURS, '')
  if (/^(please )?(keep|stay) (my |the |this )?(mac|laptop|macbook|computer|pc)? ?awake$|^keep awake on$|^turn on keep awake$/.test(t)) return 'on'
  if (/^(please )?(let|allow) (my |the |this )?(mac|laptop|macbook|computer|pc) (to )?sleep( again)?$|^stop keeping (my |the |this )?(mac|laptop|macbook|computer|pc) awake$|^keep awake off$|^turn off keep awake$/.test(t)) return 'off'
  return null
}
/** The hours in "keep my PC awake for 6 hours", or undefined. */
export function awakeHours(text: string): number | undefined {
  const m = FOR_HOURS.exec(text.trim().toLowerCase().replace(/[.!]+$/, '').replace(/\s+/g, ' ').replace(/ please$/, ''))
  return m ? Number(m[1]) : undefined
}

/** "copy my logins" from the phone while she is away from the Mac (FB-19): nothing opens. */
export const AWAY_FOR_LOGINS = "Copying your Chrome logins needs your Mac password and one click on your Mac, and your Mac hasn't been used for a few minutes (or it's locked). When you're at it, unlocked, touch the keyboard, then say copy my logins."

/** The Mac notification when WhatsApp logged this Mac out (FB-21). */
export const loggedOutNote = (title: string) => `WhatsApp logged ${title} out, so it can't reach you there. Open the Claude app on this Mac and say: link ${title}'s WhatsApp again.`
/** The saved login on this Mac can't be used (src/lib/auth-state.ts): not WhatsApp's doing, the same next step. */
export const linkLostNote = (title: string) => `${title} lost its WhatsApp link on this Mac, so it can't reach you there. Open the Claude app on this Mac and say: link ${title}'s WhatsApp again.`
/** WhatsApp was never linked on this Mac (the setup's code was skipped, or nobody scanned it in time): the owner's words, 23 Dec 2026. */
export const neverLinkedNote = (title: string) => `${title} isn't linked to WhatsApp yet, so it can't answer you there. Open the Claude app on this Mac and say: link ${title}'s WhatsApp.`

export const AWAKE_ON = 'Done. Your Mac stays awake while it is plugged in, so I can answer any time. The screen can still turn off. With the lid shut it still sleeps. Say let my Mac sleep to stop this.'
/** Windows: on until a time, lid shut or not, plugged in or not (lfg's way). */
export const awakeOnWin = (until: string, now = Date.now()) =>
  `Done. Your PC stays awake until ${clockWords(until, now)}, with the lid shut too, plugged in or on battery, so I can answer any time. Meanwhile the screen and sleep timers are off too; they come back as they were. Then it sleeps as usual again. Say let my PC sleep to stop sooner, or keep my PC awake for 6 hours for longer.`
export const awakeEndingWin = (until: string, now = Date.now()) =>
  `Heads-up: your PC goes back to sleeping as usual at ${clockWords(until, now)}, and closing the lid will put it to sleep. Say keep my PC awake for 3 hours to keep it going.`
export const AWAKE_ENDED = 'Your PC\'s keep-awake time is up: it sleeps as usual again, and closing the lid puts it to sleep. Say keep my PC awake for another 3 hours.'
export const AWAKE_OFF = 'OK. Your Mac sleeps as usual again, and I answer only while it is awake.'

/** The Mac's start time (seconds), so "once per Mac start" can be told apart from a bridge restart. */
export const bootTime = (): Promise<number | null> => platformBootTime()

export const WHATSAPP_APP = '/Applications/WhatsApp.app'

/**
 * Old chats come from WhatsApp for Mac, and are only as new as the last time it was open. On her yes, the bridge opens
 * it hidden (no window comes forward) once after each Mac start, if it isn't running. Returns what it did.
 */
export async function openWhatsAppOnce(stateDir: string, o: { app?: string; boot?: () => Promise<number | null>; running?: () => Promise<boolean>; open?: (app: string) => Promise<boolean> } = {}): Promise<'off' | 'no-app' | 'done-this-boot' | 'running' | 'opened' | 'failed'> {
  const sw = readSwitch(stateDir, OPEN_WHATSAPP_FILE)
  if (!sw.on) return 'off'
  const app = o.app ?? WHATSAPP_APP
  if (!existsSync(app)) return 'no-app'
  const boot = await (o.boot ?? bootTime)()
  if (boot != null && sw.boot === boot) return 'done-this-boot'
  const running = await (o.running ?? (async () => (await run('/usr/bin/pgrep', ['-x', 'WhatsApp'])) != null))()
  if (!running) {
    const ok = await (o.open ?? (async (a: string) => (await run('/usr/bin/open', ['-g', '-j', '-a', a], 15_000)) != null))(app)
    if (!ok) return 'failed'
  }
  writeSwitch(stateDir, OPEN_WHATSAPP_FILE, { on: true, at: sw.at, ...(boot != null ? { boot } : {}) })
  return running ? 'running' : 'opened'
}
