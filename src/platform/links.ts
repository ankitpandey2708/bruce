// The `current` / `previous` links of the installed product (APP_DIR/current → versions/0.8.1). macOS: a symbolic
// link with a relative target, swapped in by rename (never a moment without one). Windows: a directory junction,
// which any user may make (a symbolic link needs Developer Mode or admin) and which points by absolute path; a
// junction can't be renamed over another, so the old one goes first (removing a junction never touches its folder).
import { lstatSync, readlinkSync, renameSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const isLink = (p: string): boolean => { try { return lstatSync(p).isSymbolicLink() } catch { return false } }

/** Point link at target (a folder; relative to the link's folder, as `versions/0.8.1`). */
export function setLink(link: string, target: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') {
    removeLink(link, platform)
    symlinkSync(resolve(dirname(link), target), link, 'junction')
    return
  }
  const tmp = `${link}.${process.pid}.new`
  try { unlinkSync(tmp) } catch {}
  symlinkSync(target, tmp)
  renameSync(tmp, link)
}

/** Where the link points (as stored: relative on macOS, absolute on Windows), or null when there is no link. */
export function linkTarget(link: string): string | null {
  if (!isLink(link)) return null
  return readlinkSync(link).replace(/^\\\\\?\\/, '').replace(/[\\/]$/, '')
}

/** Take the link away; the folder it points at stays. A real folder or file of that name is never removed. */
export function removeLink(link: string, platform: NodeJS.Platform = process.platform): void {
  if (!isLink(link)) {
    try { lstatSync(link) } catch { return }
    throw new Error(`${link} is not a link: not removing it`)
  }
  if (platform === 'win32') rmdirSync(link)
  else unlinkSync(link)
}
