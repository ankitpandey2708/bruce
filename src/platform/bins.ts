// Finding the programs Bruce runs (node, claude, tmux, whisper-cli, ffmpeg, codex) the same way on both systems.
// macOS: ~/.local/bin (Claude Code's native installer), Homebrew on Apple silicon and Intel, then PATH.
// Windows: ~/.local/bin (the native installer's claude.exe), npm's global folder, scoop's shims (psmux), winget's links,
// Node's own folder, then PATH; each name as .exe, .cmd or .bat. An npm wrapper (.cmd) that only starts a program is
// followed to that program: node cannot start a .cmd without a shell, and Bruce never runs one through a shell.

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, posix, win32 } from 'node:path'

export const exeNames = (name: string, platform: NodeJS.Platform = process.platform): string[] =>
  platform === 'win32' ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name]

/** The usual install places on this system, then the folders on PATH. */
export function binDirs(home = homedir(), platform: NodeJS.Platform = process.platform, pathEnv = process.env.PATH ?? '', env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform === 'win32') {
    const p = win32
    const appData = env.APPDATA || p.join(home, 'AppData', 'Roaming')
    const local = env.LOCALAPPDATA || p.join(home, 'AppData', 'Local')
    return [p.join(home, '.local', 'bin'), p.join(appData, 'npm'), p.join(home, 'scoop', 'shims'), p.join(local, 'Microsoft', 'WinGet', 'Links'),
      p.join(env.ProgramFiles || 'C:\\Program Files', 'nodejs'), ...pathEnv.split(';')].filter(Boolean)
  }
  return [posix.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', ...pathEnv.split(':'), '/usr/bin', '/bin'].filter(Boolean)
}

/** Folders as one PATH, in order, each once. */
export const joinPath = (dirs: string[], platform: NodeJS.Platform = process.platform): string =>
  [...new Set(dirs.filter(d => d && d !== '.'))].join(platform === 'win32' ? ';' : ':')

/** An npm .cmd wrapper that starts one program → that program; anything else as it is. */
export function resolveShim(file: string): string {
  if (!/\.cmd$/i.test(file)) return file
  try {
    const m = readFileSync(file, 'utf8').match(/^\s*"%dp0%\\([^"]+\.exe)"/m)
    if (m) { const exe = win32.join(dirname(file), m[1]!); if (existsSync(exe)) return exe }
  } catch {}
  return file
}

/**
 * How to start a program found by findProgram without a shell: itself, or for an npm wrapper that runs a node script
 * (Codex's), this node with that script. null = a .cmd that is neither: Bruce does not run it (a shell would read the
 * words passed to it, and those can come from a WhatsApp message).
 */
export function runnable(file: string): { cmd: string; args: string[] } | null {
  if (!/\.(cmd|bat)$/i.test(file)) return { cmd: file, args: [] }
  try {
    const m = readFileSync(file, 'utf8').match(/"%_prog%"\s+"%dp0%\\([^"]+\.(?:c|m)?js)"/)
    if (m) { const script = win32.join(dirname(file), m[1]!); if (existsSync(script)) return { cmd: process.execPath, args: [script] } }
  } catch {}
  return null
}

/** The first place the program is: the places given, the usual ones, then PATH (followed through npm wrappers); '' when nowhere. */
export function findProgram(name: string, o: { extra?: string[]; home?: string; pathEnv?: string; platform?: NodeJS.Platform } = {}): string {
  const platform = o.platform ?? process.platform
  const join = platform === 'win32' ? win32.join : posix.join
  for (const dir of [...(o.extra ?? []), ...binDirs(o.home, platform, o.pathEnv ?? process.env.PATH ?? '')]) {
    for (const n of exeNames(name, platform)) {
      const f = join(dir, n)
      if (existsSync(f)) return platform === 'win32' ? resolveShim(f) : f
    }
  }
  return ''
}
