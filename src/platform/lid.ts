// The lid shut on a Windows laptop, as lfg does it on a Mac (github.com/udayanwalvekar/lfg: `pmset -a disablesleep 1`,
// on the charger and on battery, for a few hours). "Keep my PC awake" also makes closing the lid do nothing, plugged
// in or not, for as long as keep-awake is on (3 hours unless she says, src/lib/mac.ts KeepAwake); then, or on "let my PC
// sleep", the lid does what it did before. Per-user power settings, so no administrator: `powercfg /setacvalueindex` and
// `/setdcvalueindex ... LIDACTION`. Windows hides them on many laptops, so they are read with /qh (hidden ones too).
// What the lid did before is kept in the state folder, once: set again only after it was put back, so a change the person
// makes meanwhile stands, and a restart of Bruce changes nothing. A file from 0.1.16 (charger only) puts back that one.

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

/** What closing the lid does now (0 nothing, 1 sleep, 2 hibernate, 3 shut down) on the charger (ac) and on battery
 *  (dc), or null: no lid, or powercfg could not say. The labels are in Windows' own language, so the values are found
 *  by their form: the first 0x........ is the AC one, the second the DC one (the choices are listed as 000, 001 ...).
 *  A desktop has no battery setting: dc is left out then. */
export function lidNow(run: Run = powercfg): Lid | null {
  const r = run(['/qh', 'SCHEME_CURRENT', 'SUB_BUTTONS', 'LIDACTION'])
  if (r.status !== 0) return null
  const m = [...r.stdout.matchAll(/0x([0-9a-f]{8})/gi)].map(x => parseInt(x[1], 16))
  if (!m.length) return null
  return m.length > 1 ? { ac: m[0], dc: m[1] } : { ac: m[0] }
}

const setLid = (l: Lid, run: Run) =>
  run(['/setacvalueindex', 'SCHEME_CURRENT', 'SUB_BUTTONS', 'LIDACTION', String(l.ac)]).status === 0
  && (l.dc === undefined || run(['/setdcvalueindex', 'SCHEME_CURRENT', 'SUB_BUTTONS', 'LIDACTION', String(l.dc)]).status === 0)
  && run(['/setactive', 'SCHEME_CURRENT']).status === 0

const ok = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 3
const savedLid = (file: string): Lid | null => {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'))
    if (!ok(j.ac)) return null
    return ok(j.dc) ? { ac: j.ac, dc: j.dc } : { ac: j.ac }
  } catch { return null }
}

/** Keep-awake on: closing the lid does nothing, on the charger and on battery, and what it did is kept. Off: that is put back.
 *  Windows only; elsewhere, or with no lid, nothing. Cheap when nothing changes (no powercfg run): sync() calls it
 *  every minute. Never throws. */
export function lidFor(on: boolean, stateDir: string, o: { platform?: NodeJS.Platform; run?: Run } = {}): 'set' | 'kept' | 'restored' | 'none' {
  try {
    if ((o.platform ?? process.platform) !== 'win32') return 'none'
    const run = o.run ?? powercfg, file = join(stateDir, LID_FILE), saved = savedLid(file)
    if (on) {
      if (saved !== null) return 'kept'
      const now = lidNow(run)
      if (now === null) return 'none'
      writeFileSync(file + '.tmp', JSON.stringify({ ...now, at: new Date().toISOString() })); renameSync(file + '.tmp', file)
      const off: Lid = now.dc === undefined ? { ac: 0 } : { ac: 0, dc: 0 }
      if ((now.ac !== 0 || (now.dc ?? 0) !== 0) && !setLid(off, run)) { setLid(now, run); rmSync(file, { force: true }); return 'none' }
      return 'set'
    }
    if (saved === null) return 'none'
    if (!setLid(saved, run)) return 'none'   // kept, so the next sync tries again
    rmSync(file, { force: true })
    return 'restored'
  } catch { return 'none' }
}
