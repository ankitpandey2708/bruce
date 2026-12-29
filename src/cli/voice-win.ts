// `voice-setup` on Windows: voice notes -> text on this PC, nothing leaves it. The same three parts as on the Mac:
//  - whisper.cpp: its own Windows build (GitHub release, pinned, checked against the checksum GitHub publishes),
//    unpacked into <app>\tools\whisper;
//  - ffmpeg: from winget (Windows's own installer; it checks its download), when this PC has none;
//  - the model: the same file as the Mac's (~550 MB), checked against its published SHA-256.
// What happened goes in <state>\voice-setup.json for the bridge's line (src/lib/transcribe.ts voiceReady):
// running | ok | no-winget | download.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { arch, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Ctx, Out } from './ctx.ts'
import { findProgram } from '../platform/bins.ts'
import { DEFAULT_WHISPER_MODEL } from '../lib/transcribe.ts'

/** whisper.cpp's Windows builds, release b5907 (20 Nov 2026), with the SHA-256 GitHub publishes for each. */
export const WHISPER_BUILDS = {
  x64: { url: 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip', sha256: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b' },
  arm64: { url: 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-win-cpu-arm64.zip', sha256: '4e522946827dcbc517d3cd7ee8d6cfe760e8143076924ac8513622694aa3ccfd' },
} as const
export const MODEL = {
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin',
  sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
}

const note = (ctx: Ctx, why: string) => {
  try { writeFileSync(join(ctx.state, 'voice-setup.json'), JSON.stringify({ ok: why === 'ok', why, at: new Date().toISOString() })) } catch {}
}

/** Downloads `url` to `file`, checked against `sha256` on the way; a file that does not match is removed. */
export async function download(url: string, file: string, sha256: string): Promise<boolean> {
  mkdirSync(dirname(file), { recursive: true })
  const part = file + '.part'
  try {
    const res = await fetch(url, { redirect: 'follow' })
    if (!res.ok || !res.body) return false
    const hash = createHash('sha256')
    const body = Readable.fromWeb(res.body as any)
    body.on('data', (c: Buffer) => hash.update(c))
    await pipeline(body, createWriteStream(part))
    if (hash.digest('hex') !== sha256) { rmSync(part, { force: true }); return false }
    renameSync(part, file)
    return true
  } catch { rmSync(part, { force: true }); return false }
}

const findIn = (dir: string, name: string): string | null => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isFile() && e.name.toLowerCase() === name) return p
    if (e.isDirectory()) { const f = findIn(p, name); if (f) return f }
  }
  return null
}

/** whisper.cpp's build into <app>\tools\whisper (its folder: whisper-cli.exe and the libraries next to it). */
async function getWhisper(ctx: Ctx): Promise<boolean> {
  const build = arch() === 'arm64' ? WHISPER_BUILDS.arm64 : WHISPER_BUILDS.x64
  const tmp = mkdtempSync(join(tmpdir(), `${ctx.name}-whisper-`))
  try {
    const zip = join(tmp, 'whisper.zip')
    if (!await download(build.url, zip, build.sha256)) return false
    const out = join(tmp, 'x'); mkdirSync(out)
    const tar = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    if (spawnSync(tar, ['-xf', zip, '-C', out], { windowsHide: true, timeout: 120_000 }).status !== 0) return false
    const cli = findIn(out, 'whisper-cli.exe')
    if (!cli) return false
    const dest = join(ctx.app, 'tools', 'whisper')
    rmSync(dest, { recursive: true, force: true }); mkdirSync(dirname(dest), { recursive: true })
    renameSync(dirname(cli), dest)
    return existsSync(join(dest, 'whisper-cli.exe'))
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}

export async function voiceSetupWin(ctx: Ctx, o: Out): Promise<number> {
  note(ctx, 'running')
  const whisperDir = join(ctx.app, 'tools', 'whisper')
  if (!findProgram('whisper-cli', { extra: [whisperDir] })) {
    o.say('  Getting whisper.cpp (about 9 MB)…')
    if (!await getWhisper(ctx)) { note(ctx, 'download'); o.warn('whisper.cpp did not download', `${ctx.me} voice-setup tries again`); return 1 }
  }
  if (!findProgram('ffmpeg')) {
    if (!findProgram('winget')) { note(ctx, 'no-winget'); o.warn('Voice notes need ffmpeg, and this PC has no winget to get it', 'install "App Installer" from the Microsoft Store, then voice-setup again'); return 1 }
    o.say('  Getting ffmpeg (winget)…')
    spawnSync(findProgram('winget'), ['install', '--id', 'Gyan.FFmpeg', '-e', '--silent', '--accept-source-agreements', '--accept-package-agreements'], { stdio: 'ignore', windowsHide: true, timeout: 600_000 })
  }
  const model = process.env.CLAUDE_WA_WHISPER_MODEL || DEFAULT_WHISPER_MODEL
  if (!existsSync(model) || statSync(model).size === 0) {
    o.say('  Getting the voice model (about 550 MB, once)…')
    if (!await download(MODEL.url, model, MODEL.sha256)) { note(ctx, 'download'); o.warn('The voice model did not download', `${ctx.me} voice-setup tries again`); return 1 }
  }
  // ffmpeg from winget lands on PATH for new programs only: the links folder winget keeps is among the places looked in
  if (!findProgram('ffmpeg')) { note(ctx, 'download'); o.warn('ffmpeg is not there yet', `${ctx.me} voice-setup tries again`); return 1 }
  note(ctx, 'ok')
  o.ok('Voice notes work', 'transcribed on this PC')
  return 0
}
