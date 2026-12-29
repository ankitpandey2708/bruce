// Path text that holds on both systems: Windows paths use \ (and also accept /), and their letters' case does not
// matter (C:\Users\Sam is c:\users\sam). macOS paths use / only.

const isWin = (platform: NodeJS.Platform) => platform === 'win32'
const fold = (s: string, platform: NodeJS.Platform) => (isWin(platform) ? s.replace(/\//g, '\\').toLowerCase() : s)

/** The path without a separator at its end (a drive's root, C:\, and / keep theirs). */
export function trimSep(p: string, platform: NodeJS.Platform = process.platform): string {
  const t = p.replace(isWin(platform) ? /[\\/]+$/ : /\/+$/, '')
  return t === '' ? p.slice(0, 1) : isWin(platform) && /^[A-Za-z]:$/.test(t) ? `${t}\\` : t
}

/** Is p inside folder dir (strictly below it)? */
export function isInside(p: string, dir: string, platform: NodeJS.Platform = process.platform): boolean {
  const d = fold(trimSep(dir, platform), platform), q = fold(p, platform)
  const sep = isWin(platform) ? '\\' : '/'
  return q.startsWith(d.endsWith(sep) ? d : d + sep) && q.length > d.length + 1
}

/** "~/Documents" (or ~\Documents on Windows) for a path under home; the path itself otherwise. */
export function tilde(p: string, home: string, platform: NodeJS.Platform = process.platform): string {
  if (!home) return p
  if (fold(trimSep(p, platform), platform) === fold(trimSep(home, platform), platform)) return '~'
  return isInside(p, home, platform) ? `~${p.slice(trimSep(home, platform).length)}` : p
}

/** The last part of a path, either separator on Windows. */
export const lastPart = (p: string, platform: NodeJS.Platform = process.platform): string =>
  trimSep(p, platform).split(isWin(platform) ? /[\\/]/ : '/').pop() ?? p
