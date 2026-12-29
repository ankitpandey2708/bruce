// The hourly update job (Windows; a Mac's is written by bin/cli until zsh goes, checklist task 60): looks for a new
// release at sign-in and every hour, tests it before switching, switches only while Bruce is free, goes back by itself
// if it fails (src/cli/update.ts). The minute is picked at random once and kept (install-state.json update_minute), so
// every computer doesn't ask at the same moment (owner, 17 Dec 2026: most Macs only took 0.10.0 ten hours late).
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { ServiceJob } from '../platform/services.ts'

/** The kept minute, picked now when there is none. */
export function updateMinute(appDir: string, pick = () => Math.floor(Math.random() * 60)): number {
  const f = join(appDir, 'install-state.json')
  let j: Record<string, unknown> = {}
  try { j = JSON.parse(readFileSync(f, 'utf8')) } catch {}
  const m = Number(j.update_minute)
  if (Number.isInteger(m) && m >= 0 && m <= 59 && j.update_minute !== '' && j.update_minute != null) return m
  const n = pick()
  try { writeFileSync(`${f}.tmp`, JSON.stringify({ ...j, update_minute: String(n) }, null, 1) + '\n'); renameSync(`${f}.tmp`, f) } catch {}
  return n
}

export function updateJob(o: { label: string; node: string; appDir: string; env: Record<string, string>; minute: number }): ServiceJob {
  return {
    label: o.label,
    note: 'Looks for a new release at sign-in and every hour; tests it before switching; switches only while it is free; goes back by itself if it fails.',
    // through current: the job always runs the version in use (an update moves current under it)
    program: [o.node, join(o.appDir, 'current', 'bin', 'cli.ts'), 'update', '--auto'],
    cwd: o.appDir, env: o.env, log: join(o.appDir, 'logs', 'update.log'),
    atLoad: true, hourly: { minute: o.minute }, background: true,
  }
}
