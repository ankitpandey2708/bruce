// What this computer is called in what Bruce says ("your Mac", "your PC") and which system version it runs.

import { execFileSync } from 'node:child_process'
import { release } from 'node:os'

/** "Mac" on macOS, "PC" on Windows (and anything else). */
export const deviceWord = (platform: NodeJS.Platform = process.platform): 'Mac' | 'PC' => (platform === 'darwin' ? 'Mac' : 'PC')

/** macOS's version (sw_vers, e.g. 26.2), or '' on another system or when it can't be read. */
export function macosVersion(platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'darwin') return ''
  try {
    const v = execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8', timeout: 5000 }).trim()
    return /^\d{1,2}(?:\.\d{1,2}){0,2}$/.test(v) ? v : ''
  } catch { return '' }
}

/** Windows' build number (26100 for Windows 11 24H2), or 0 on another system. */
export function windowsBuild(platform: NodeJS.Platform = process.platform, rel: string = release()): number {
  if (platform !== 'win32') return 0
  const m = rel.match(/^10\.0\.(\d+)/)
  return m ? Number(m[1]) : 0
}

/** Windows 10 21H2 and later (build 19044): what psmux and conhost --headless need. */
export const MIN_WINDOWS_BUILD = 19044
