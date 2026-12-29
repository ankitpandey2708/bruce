// The Mac forms of the smaller commands, in TypeScript (they were bin/cli's, zsh): open-whatsapp, files, get-node,
// check-name, voice-setup and history. Each does what bin/cli's did, in the same words.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, accessSync, constants } from 'node:fs'
import { arch } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Ctx, Out } from './ctx.ts'
import { loadConf, log } from './ctx.ts'
import { cur, hasSession, kit, label, readf, tmuxBin } from './core.ts'
import { isLoaded, kickstart } from '../platform/services.ts'
import { readProduct } from '../lib/product.ts'
import { DEFAULT_WHISPER_MODEL } from '../lib/transcribe.ts'

export const WHATSAPP_APP = '/Applications/WhatsApp.app'
export const FOLDERS = ['Desktop', 'Documents', 'Downloads'] as const

const writeSwitch = (ctx: Ctx, file: string, on: boolean) => {
  const p = join(ctx.state, file)
  writeFileSync(p + '.tmp', JSON.stringify({ on, at: new Date().toISOString() }))
  renameSync(p + '.tmp', p)
}
const running = (name: string) => spawnSync('/usr/bin/pgrep', ['-x', name], { stdio: 'ignore' }).status === 0

/** open-whatsapp on | off: WhatsApp for Mac opened hidden when this Mac starts (its old chats are read from its files). */
export function openWhatsAppMac(ctx: Ctx, o: Out, args: string[]): number {
  loadConf(ctx)
  const [w] = args
  if (w !== 'on' && w !== 'off') { o.say(`usage: ${ctx.me} open-whatsapp on | off`); return 2 }
  writeSwitch(ctx, 'open-whatsapp.json', w === 'on')
  if (w === 'on' && existsSync(WHATSAPP_APP) && !ctx.standin && !running('WhatsApp')) spawnSync('/usr/bin/open', ['-g', '-j', '-a', WHATSAPP_APP], { stdio: 'ignore' })
  o.ok(`WhatsApp for Mac ${w === 'on' ? 'opens hidden when this Mac starts' : 'is left alone'}`)
  return 0
}

/** Every folder Bruce may open, as files.json says (`files` writes it). */
export function filesOk(ctx: Ctx): boolean {
  const j = readf(join(ctx.state, 'files.json')) ?? ''
  return FOLDERS.every(f => j.includes(`"${f}":"ok"`))
}

/**
 * files: macOS asks once per folder whether "tmux" (Bruce's session) may open Desktop, Documents and Downloads. Each is
 * opened from inside the session, so the question names it; the answers go in <state>/files.json.
 */
export async function filesMac(ctx: Ctx, o: Out): Promise<number> {
  loadConf(ctx)
  const T = tmuxBin(ctx)
  for (let i = 0; i < 60 && !hasSession(ctx); i++) await sleep(1000)
  if (!hasSession(ctx)) { o.warn(`${ctx.title}'s session isn't running yet`, `try again in a minute: ${ctx.me} files`); return 1 }
  o.say(`Your Mac now asks up to 3 times whether "tmux" may open your Desktop, Documents and Downloads folders. That's ${ctx.title}: click Allow each time.`)
  const parts: string[] = []
  for (const f of FOLDERS) {
    const mark = join(ctx.state, `files-${f}`)
    rmSync(mark, { force: true })
    spawnSync(T, ['run-shell', '-b', '-t', `=${ctx.tmuxName}`, `/bin/ls "$HOME/${f}" >/dev/null 2>&1; echo $? > '${mark}'`], { stdio: 'ignore' })
    let r = 'no answer'
    for (let i = 0; i < 90; i++) {
      const s = readf(mark)?.trim()
      if (s) { r = s === '0' ? 'ok' : 'denied'; break }
      await sleep(1000)
    }
    rmSync(mark, { force: true })
    parts.push(`"${f}":"${r}"`)
    if (r === 'ok') o.ok(f, `${ctx.title} may open it`)
    else o.warn(`${f}: ${r}`, r === 'denied' ? 'System Settings > Privacy & Security > Files and Folders > tmux' : 'nobody clicked Allow')
  }
  writeFileSync(join(ctx.state, 'files.json'), `{${parts.join(',')},"at":"${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}"}\n`)
  return filesOk(ctx) ? 0 : 1
}

/** One file of nodejs.org's SHASUMS256.txt for this Mac: [sha256, file name], or null. */
export function pickNode(sums: string, cpu: string): [string, string] | null {
  const a = `-darwin-${cpu === 'x64' || cpu === 'x86_64' ? 'x64' : 'arm64'}.tar.gz`
  for (const line of sums.split('\n')) {
    const [sha, f] = line.trim().split(/\s+/)
    if (f && f.endsWith(a) && /^node-v24\.\d+\.\d+-darwin-(x64|arm64)\.tar\.gz$/.test(f) && /^[0-9a-f]{64}$/.test(sha ?? '')) return [sha!, f]
  }
  return null
}

/**
 * get-node: Node 24 from nodejs.org into <app>/node (no password, no Homebrew; Intel too): the newest 24.x, its SHA-256
 * checked against nodejs.org's own list before it is unpacked. <app>/node/current -> the one in use.
 */
export async function getNodeMac(ctx: Ctx, o: Out): Promise<number> {
  const base = ctx.env[`${ctx.up}_NODE_DIST`] || 'https://nodejs.org/dist/latest-v24.x'
  const get = async (u: string, s: number): Promise<Buffer | null> => {
    if (u.startsWith('file://')) { try { return readFileSync(new URL(u)) } catch { return null } }
    try { const r = await fetch(u, { signal: AbortSignal.timeout(s * 1000) }); return r.ok ? Buffer.from(await r.arrayBuffer()) : null } catch { return null }
  }
  const sums = await get(`${base}/SHASUMS256.txt`, 60)
  const pick = sums && pickNode(sums.toString('utf8'), arch())
  if (!pick) return 1
  const [want, f] = pick
  const nodeDir = join(ctx.app, 'node')
  mkdirSync(nodeDir, { recursive: true })
  const tmp = mkdtempSync(join(nodeDir, '.get-'))
  try {
    const tgz = await get(`${base}/${f}`, 900)
    if (!tgz) return 1
    if (createHash('sha256').update(tgz).digest('hex') !== want) { log(ctx, "Node's download does not match nodejs.org's checksum; not used"); return 1 }
    writeFileSync(join(tmp, f), tgz)
    if (spawnSync('/usr/bin/tar', ['-xzf', join(tmp, f), '-C', tmp]).status !== 0) return 1
    const dir = f.replace(/\.tar\.gz$/, '')
    if (!existsSync(join(tmp, dir, 'bin', 'node'))) return 1
    rmSync(join(nodeDir, dir), { recursive: true, force: true })
    renameSync(join(tmp, dir), join(nodeDir, dir))
    rmSync(join(nodeDir, 'current'), { force: true })
    symlinkSync(dir, join(nodeDir, 'current'))
    writeFileSync(join(nodeDir, `.${ctx.name}-node`), `Node from nodejs.org, put here by ${ctx.title}'s setup\n`)
  } finally { rmSync(tmp, { recursive: true, force: true }) }
  o.say(join(nodeDir, 'current', 'bin', 'node'))
  return 0
}

/** A file that is this product's own: in its folder, or the npm package's launcher for a product of this name. */
function ours(ctx: Ctx, p: string): boolean {
  let real = p
  try { real = realpathSync(p) } catch {}
  if (real.startsWith(ctx.app + '/') || p.startsWith(ctx.app + '/')) return true
  try {
    if (!(readFileSync(real, 'utf8').split('\n').slice(0, 2).join('\n')).includes('# This file is the npm launcher.')) return false
    return readProduct(dirname(dirname(real))).name === ctx.name
  } catch { return false }
}

/** Another program called by this product's name on this Mac (not its own command), or ''. */
export function foreignCommand(ctx: Ctx): string {
  const found = (spawnSync('/bin/zsh', ['-c', `whence -ap ${ctx.name}`], { encoding: 'utf8' }).stdout ?? '').split('\n').filter(Boolean)
  for (const d of ['/opt/homebrew/bin', '/usr/local/bin']) { const p = join(d, ctx.name); try { statSync(p); found.push(p) } catch { if (existsSync(p)) found.push(p) } }
  for (const p of found) {
    if (ctx.sandbox) { let r = p; try { r = realpathSync(p) } catch {}; if (!r.startsWith(ctx.sandbox + '/') && !p.startsWith(ctx.sandbox + '/')) continue }
    if (ours(ctx, p)) continue
    return p
  }
  return ''
}

/** check-name: another program by this name is only noted; an earlier install under a former name stops the setup. */
export function checkNameMac(ctx: Ctx, o: Out): number {
  const foreign = foreignCommand(ctx)
  if (foreign) log(ctx, `another program is called ${ctx.name} (${foreign}): our command is not linked`)
  for (const former of (readProduct(ctx.root).formerly ?? '').split(/\s+/).filter(Boolean)) {
    const dir = join(ctx.home, `.${former}`)
    const there = existsSync(join(dir, 'install-state.json')) || existsSync(join(dir, 'current'))
    if (there && (!ctx.sandbox || dir.startsWith(ctx.sandbox + '/'))) {
      o.fail(`an earlier install, from when this was called ${former}, is on this Mac (${dir})`, `Remove it first: ${former} uninstall (or delete that folder), then run the same line again.`)
      return 1
    }
  }
  return 0
}

/** Homebrew's brew, from the usual places (<NAME>_TOOL_DIRS in tests). */
export function findBrew(ctx: Ctx): string | null {
  const dirs = (ctx.env[`${ctx.up}_TOOL_DIRS`] || '/opt/homebrew/bin /usr/local/bin').split(/\s+/).filter(Boolean)
  return dirs.map(d => join(d, 'brew')).find(b => { try { accessSync(b, constants.X_OK); return true } catch { return false } }) ?? null
}
/** Can this user install with that brew (its Cellar is theirs)? */
export function brewWritable(brew: string): boolean {
  const p = dirname(dirname(brew))
  const w = (f: string) => { try { accessSync(f, constants.W_OK); return true } catch { return false } }
  return existsSync(join(p, 'Cellar')) ? w(join(p, 'Cellar')) : w(p)
}

const has = (ctx: Ctx, envKey: string, bin: string) => {
  const set = ctx.c[envKey]
  if (set) { try { accessSync(set, constants.X_OK); return true } catch {} }
  return spawnSync('/bin/zsh', ['-c', `command -v ${bin}`], { stdio: 'ignore' }).status === 0
}

/** voice-setup: whisper.cpp and ffmpeg from Homebrew, the model (~550 MB) from Hugging Face; noted for the bridge. */
export async function voiceSetupMac(ctx: Ctx, o: Out): Promise<number> {
  loadConf(ctx)
  const note = (why: string) => { try { writeFileSync(join(ctx.state, 'voice-setup.json'), JSON.stringify({ ok: why === 'ok', why, at: new Date().toISOString() })) } catch {} }
  note('running')
  const brew = findBrew(ctx)
  if (!brew || !brewWritable(brew)) { note('no-homebrew'); return 1 }
  const want = [...(has(ctx, 'WHISPER_BIN', 'whisper-cli') ? [] : ['whisper-cpp']), ...(has(ctx, 'FFMPEG_BIN', 'ffmpeg') ? [] : ['ffmpeg'])]
  if (want.length) spawnSync(brew, ['install', ...want], { stdio: 'inherit' })
  const model = ctx.c.WHISPER_MODEL || DEFAULT_WHISPER_MODEL
  if (!existsSync(model) || statSync(model).size === 0) {
    const { download, MODEL } = await import('./voice-win.ts') // the download, checked against the model's SHA-256: the same on both systems
    await download(MODEL.url, model, MODEL.sha256)
  }
  const ready = existsSync(model) && statSync(model).size > 0 && has(ctx, 'WHISPER_BIN', 'whisper-cli') && has(ctx, 'FFMPEG_BIN', 'ffmpeg')
  note(ready ? 'ok' : 'download')
  // Bruce's own browser, when the setup could not get it (no network then): then start it
  if (ctx.c.BROWSER !== 'off' && ctx.c.BROWSER_PORT && existsSync(join(ctx.app, 'launchd', `${label(ctx, 'browser')}.plist`))
    && kit(ctx, cur(ctx, 'scripts', 'browser.ts'), ['install']).status === 0 && await isLoaded(label(ctx, 'browser'))) await kickstart(label(ctx, 'browser'))
  const { writeConfig } = await import('./install.ts')
  if (writeConfig(ctx, ctx.c.TMUX_BIN || 'tmux') && await isLoaded(label(ctx, 'bridge'))) await kickstart(label(ctx, 'bridge'), { kill: true })
  log(ctx, 'voice setup done')
  return ready ? 0 : 1
}

/** The history helper's settings for this install (src/lib/history-helper.ts). */
export async function helperOf(ctx: Ctx) {
  loadConf(ctx)
  const h = await import('../lib/history-helper.ts')
  return { h, c: h.helperConf({ root: ctx.root, c: ctx.c, app: ctx.app, state: ctx.state, labelPrefix: ctx.labelPrefix, name: ctx.name, home: ctx.home, node: ctx.node }) }
}

/** `cli history-helper build | install | restart | status | uninstall | prebuild DIR` (was scripts/history-helper.sh). */
export async function historyHelperMac(ctx: Ctx, o: Out, args: string[]): Promise<number> {
  const { h, c } = await helperOf(ctx)
  return h.helperCommand(c, args, line => o.say(line), () => kit(ctx, join(ctx.root, 'scripts', 'kit-config.ts'), ['files'], { capture: true }).status === 0)
}

/** Old chats readable: the small helper has Full Disk Access. */
export async function historyReadableMac(ctx: Ctx): Promise<boolean> {
  const { h, c } = await helperOf(ctx)
  return (await h.status(c)).text.includes('Full Disk Access: ON')
}

/**
 * history: the small helper put in place, then one switch for it in System Settings (Full Disk Access): Settings opens
 * there, and a Finder window shows the file to drag in. Waits up to 3 minutes for the switch (Enter skips).
 */
export async function historySetupMac(ctx: Ctx, o: Out): Promise<number> {
  loadConf(ctx)
  if (ctx.sandbox) { o.warn('sandbox: System Settings is not opened and no helper is installed'); return 1 }
  const { h, c: hc } = await helperOf(ctx)
  const lines: string[] = []
  await h.helperCommand(hc, ['install'], line => lines.push(line), () => kit(ctx, join(ctx.root, 'scripts', 'kit-config.ts'), ['files'], { capture: true }).status === 0)
  try { writeFileSync(ctx.logFile, lines.join('\n') + '\n', { flag: 'a' }) } catch {}
  const bin = hc.bin
  let exe = false
  try { accessSync(bin, constants.X_OK); exe = true } catch {}
  if (!exe) {
    // the ready-made helper was refused (see the log) and there is nothing to build it with: never open Apple's ~19 GB
    // installer from here (the person can still ask for "install Apple's command line tools")
    if (spawnSync('/usr/bin/xcode-select', ['-p'], { stdio: 'ignore' }).status === 0) o.warn('the small helper could not be built', `see ${ctx.logFile}`)
    else o.warn('the small helper could not be put in place', `see ${ctx.logFile}; or install Apple's command line tools (about 19 GB free needed), then ${ctx.me} history`)
    return 1
  }
  kit(ctx, cur(ctx, 'scripts', 'features.ts'), ['on', 'history'], { capture: true })
  spawnSync('/usr/bin/open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'], { stdio: 'ignore' })
  await sleep(1000)
  spawnSync('/usr/bin/open', ['-R', bin], { stdio: 'ignore' })
  o.say('')
  o.say('  One switch: Full Disk Access')
  o.say('  System Settings is open, and a Finder window shows a file called wa-history-copy.')
  o.say('')
  o.say('  1. Drag that file into the list in System Settings.')
  o.say('  2. Make sure its switch is on (blue). macOS may ask for your password or fingerprint.')
  o.say('')
  o.say("  It is the only thing that reads WhatsApp's data. Nothing else gets this switch.")
  o.say(`  Waiting for the switch… (Enter to skip; ${ctx.me} history any time)`)
  let skipped = false
  const onKey = (b: Buffer) => { if (b.includes(0x0a) || b.includes(0x0d) || b.includes(0x1b)) skipped = true }
  if (ctx.fancy) { process.stdin.setRawMode?.(true); process.stdin.on('data', onKey); process.stdin.resume() }
  try {
    for (let i = 0; i < 90 && !skipped; i++) {
      if (await historyReadableMac(ctx)) return 0
      await sleep(2000)
    }
  } finally {
    if (ctx.fancy) { process.stdin.off('data', onKey); process.stdin.setRawMode?.(false); process.stdin.pause() }
  }
  return 1
}
