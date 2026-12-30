// The lid shut on a Windows laptop, while it is plugged in. "Keep my PC awake" also makes closing the lid do nothing
// then (on battery it still sleeps, so a laptop in a bag doesn't run hot); "let my PC sleep" puts back what the lid did
// before. A per-user power setting, so no administrator: `powercfg /setacvalueindex ... LIDACTION`. Windows hides that
// setting on many laptops, so it is read with /qh (which lists hidden ones too). The Mac's lid is lfg's job, not this.
// What the lid did before is kept in the state folder, once: set again only after it was put back, so a change the person
// makes meanwhile stands, and a restart of Bruce changes nothing.

import { spawnSync } from 'node:child_process'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const LID_FILE = 'lid-before.json'

export type Run = (args: string[]) => { status: number | null; stdout: string }
const powercfg: Run = args => {
  const r = spawnSync('powercfg', args, { encoding: 'utf8', windowsHide: true, timeout: 15_000 })
  return { status: r.status, stdout: r.stdout || '' }
}

/** What closing the lid does on AC power now (0 nothing, 1 sleep, 2 hibernate, 3 shut down), or null: no lid, or
 *  powercfg could not say. The labels are in Windows' own language, so the value is found by its form: the first
 *  0x........ is the AC one (the DC one follows; the choices are listed as plain 000, 001 ...). */
export function lidNow(run: Run = powercfg): number | null {
  const r = run(['/qh', 'SCHEME_CURRENT', 'SUB_BUTTONS', 'LIDACTION'])
  if (r.status !== 0) return null
  const m = /0x([0-9a-f]{8})/i.exec(r.stdout)
  return m ? parseInt(m[1], 16) : null
}

const setLid = (n: number, run: Run) =>
  run(['/setacvalueindex', 'SCHEME_CURRENT', 'SUB_BUTTONS', 'LIDACTION', String(n)]).status === 0
  && run(['/setactive', 'SCHEME_CURRENT']).status === 0

const savedLid = (file: string): number | null => {
  try { const v = JSON.parse(readFileSync(file, 'utf8')).ac; return Number.isInteger(v) && v >= 0 && v <= 3 ? v : null } catch { return null }
}

/** Keep-awake on: closing the lid does nothing while plugged in, and what it did is kept. Off: that is put back.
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
      writeFileSync(file + '.tmp', JSON.stringify({ ac: now, at: new Date().toISOString() })); renameSync(file + '.tmp', file)
      if (now !== 0 && !setLid(0, run)) { rmSync(file, { force: true }); return 'none' }
      return 'set'
    }
    if (saved === null) return 'none'
    if (!setLid(saved, run)) return 'none'   // kept, so the next sync tries again
    rmSync(file, { force: true })
    return 'restored'
  } catch { return 'none' }
}
