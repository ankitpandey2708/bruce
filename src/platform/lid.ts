// The lid shut on a Windows laptop, as lfg does it on a Mac (github.com/udayanwalvekar/lfg: `pmset -a disablesleep 1`,
// on the charger and on battery, for a few hours). "Keep my PC awake" also makes closing the lid do nothing, plugged
// in or not, for as long as keep-awake is on (3 hours unless she says, src/lib/mac.ts KeepAwake); then, or on "let my PC
// sleep", the lid does what it did before. Per-user power settings, so no administrator: `powercfg /setacvalueindex` and
// `/setdcvalueindex`. Windows hides some on many laptops, so they are read with /qh (hidden ones too).
// The idle timers too, for the same while: turn the screen off after, sleep after, and the screen off on the lock screen,
// all "never" (0). On a Modern Standby laptop (S0 low power idle, no S3) the lid set to do nothing is not enough: with
// the lid shut the panel is off, Windows then ignores a program's "keep the system on" request, and "sleep after"
// starts standby, network off (this PC, 30 Dec: twice, 5 minutes after the lid shut, "Reason: Idle Timeout", with
// ES_SYSTEM_REQUIRED and then ES_DISPLAY_REQUIRED held; its 1,058 standbys since July were only ever started from awake
// by Idle Timeout, the lid, the power button or Sleep/critical battery).
// What they were before is kept in the state folder, once: set again only after it was put back, so a change the person
// makes meanwhile stands, and a restart of Bruce changes nothing. A file from 0.1.16 to 0.1.19 ({ac, dc}: the lid only)
// puts back the lid.

import { spawnSync } from 'node:child_process'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const LID_FILE = 'lid-before.json'

export type Run = (args: string[]) => { status: number | null; stdout: string }
const powercfg: Run = args => {
  const r = spawnSync('powercfg', args, { encoding: 'utf8', windowsHide: true, timeout: 15_000 })
  return { status: r.status, stdout: r.stdout || '' }
}

export type Lid = { ac: number; dc?: number }

/** The settings keep-awake changes, each to 0 (the lid: do nothing; a timer: never). `range`: Windows prints a timer's
 *  minimum, maximum and step (three 0x values) before its current ones; the lid's choices are printed as 000, 001 ... */
export const AWAKE_SETTINGS = [
  { key: 'lid', sub: 'SUB_BUTTONS', set: 'LIDACTION', range: false },
  { key: 'screen', sub: 'SUB_VIDEO', set: 'VIDEOIDLE', range: true },
  { key: 'sleep', sub: 'SUB_SLEEP', set: 'STANDBYIDLE', range: true },
  { key: 'locked', sub: 'SUB_VIDEO', set: 'VIDEOCONLOCK', range: true },
] as const
type Key = typeof AWAKE_SETTINGS[number]['key']
type Saved = Partial<Record<Key, Lid>>

/** One setting now, on the charger (ac) and on battery (dc), or null: not on this PC, or powercfg could not say. The
 *  labels are in Windows' own language, so the values are found by their form: after a timer's three range values, the
 *  first 0x........ is the AC one, the second the DC one. A desktop has no battery value: dc is left out then. */
function readSetting(s: typeof AWAKE_SETTINGS[number], run: Run): Lid | null {
  const r = run(['/qh', 'SCHEME_CURRENT', s.sub, s.set])
  if (r.status !== 0) return null
  const m = [...r.stdout.matchAll(/0x([0-9a-f]{8})/gi)].map(x => parseInt(x[1], 16)).slice(s.range ? 3 : 0)
  if (!m.length) return null
  return m.length > 1 ? { ac: m[0], dc: m[1] } : { ac: m[0] }
}

/** What closing the lid does now (0 nothing, 1 sleep, 2 hibernate, 3 shut down), or null: no lid. */
export const lidNow = (run: Run = powercfg): Lid | null => readSetting(AWAKE_SETTINGS[0], run)

const write = (s: typeof AWAKE_SETTINGS[number], l: Lid, run: Run) =>
  run(['/setacvalueindex', 'SCHEME_CURRENT', s.sub, s.set, String(l.ac)]).status === 0
  && (l.dc === undefined || run(['/setdcvalueindex', 'SCHEME_CURRENT', s.sub, s.set, String(l.dc)]).status === 0)

/** Puts each saved setting back (or to `to`; one already there is not written), then applies the plan. False when any
 *  of it failed. */
function apply(saved: Saved, run: Run, to?: (l: Lid) => Lid): boolean {
  let ok = true
  for (const s of AWAKE_SETTINGS) {
    const l = saved[s.key]; if (!l) continue
    const v = to ? to(l) : l
    if (to && v.ac === l.ac && v.dc === l.dc) continue
    if (!write(s, v, run)) ok = false
  }
  return run(['/setactive', 'SCHEME_CURRENT']).status === 0 && ok
}
const NEVER = (l: Lid): Lid => l.dc === undefined ? { ac: 0 } : { ac: 0, dc: 0 }
const keep = (file: string, saved: Saved) => { writeFileSync(file + '.tmp', JSON.stringify({ ...saved, at: new Date().toISOString() })); renameSync(file + '.tmp', file) }

const isVal = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0xffffffff
const asLid = (j: any): Lid | null => !j || !isVal(j.ac) ? null : isVal(j.dc) ? { ac: j.ac, dc: j.dc } : { ac: j.ac }
/** What was kept, and whether it is a file from 0.1.16 to 0.1.19 (the lid only, kept before the timers were). */
function savedFile(file: string): (Saved & { old?: true }) | null {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'))
    if (isVal(j.ac)) return j.ac <= 3 ? { lid: asLid(j)!, old: true } : null
    const out: Saved = {}
    for (const s of AWAKE_SETTINGS) { const l = asLid(j[s.key]); if (l) out[s.key] = l }
    return Object.keys(out).length ? out : null
  } catch { return null }
}

/** Keep-awake on: closing the lid does nothing and the idle timers are off, on the charger and on battery, and what they
 *  were is kept. Off: that is put back. Windows only; elsewhere, or with none of them, nothing. Cheap when nothing changes
 *  (no powercfg run): sync() calls it every minute. Never throws. */
export function lidFor(on: boolean, stateDir: string, o: { platform?: NodeJS.Platform; run?: Run } = {}): 'set' | 'kept' | 'restored' | 'none' {
  try {
    if ((o.platform ?? process.platform) !== 'win32') return 'none'
    const run = o.run ?? powercfg, file = join(stateDir, LID_FILE), saved = savedFile(file)
    if (on) {
      if (saved !== null && !saved.old) return 'kept'
      // A keep-awake that 0.1.16 to 0.1.19 started has the lid kept and set already: the timers are added to it now, so it
      // does not run on to its end with them (an update lands mid-run; 30 Dec, this PC)
      const now: Saved = saved?.old ? { lid: saved.lid } : {}
      for (const s of AWAKE_SETTINGS) { if (now[s.key]) continue; const l = readSetting(s, run); if (l) now[s.key] = l }
      if (!Object.keys(now).length) return 'none'
      keep(file, now)
      const fresh: Saved = saved?.old ? { ...now, lid: undefined } : now   // the old run's lid is set already
      if (!apply(fresh, run, NEVER)) {
        apply(fresh, run)
        if (saved?.old) keep(file, { lid: saved.lid }); else rmSync(file, { force: true })
        return 'none'
      }
      return 'set'
    }
    if (saved === null) return 'none'
    if (!apply(saved, run)) return 'none'   // kept, so the next sync tries again
    rmSync(file, { force: true })
    return 'restored'
  } catch { return 'none' }
}
