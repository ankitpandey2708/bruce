// What every command of the product's command line knows: its names, its folders, this computer's settings, and how
// it prints (plain lines for an agent or a log, the look of Claude Code's first run in a terminal). The TypeScript
// side of bin/cli (zsh, macOS); the same words, so a person or a chat reading either sees the same thing.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseConfig } from '../lib/paths.ts'
import { readProduct } from '../lib/product.ts'
import { deviceWord } from '../platform/device.ts'
import { isInside, tilde, trimSep } from '../platform/pathText.ts'

export class CliExit extends Error { code: number; constructor(code: number) { super(`exit ${code}`); this.code = code } }

export type Ctx = ReturnType<typeof makeCtx>

/** Everything from the environment, once. root = this version's folder. */
export function makeCtx(env: NodeJS.ProcessEnv = process.env, root = trimSep(fileURLToPath(new URL('../..', import.meta.url))), platform: NodeJS.Platform = process.platform) {
  const win = platform === 'win32'
  const p = readProduct(root)
  const name = p.name, title = p.title
  let version = '0.0.0'
  for (const f of ['package.json', join('runtime', 'package.json')]) {
    try { version = JSON.parse(readFileSync(join(root, f), 'utf8')).version || version; break } catch {}
  }
  const up = name.toUpperCase().replace(/-/g, '_')
  const v = (k: string) => env[`${up}_${k}`] || ''
  const home = (win ? env.USERPROFILE : env.HOME) || homedir()
  const app = v('HOME') || join(home, `.${name}`)
  const me = win ? quoteWin(join(app, 'current', 'bin', `${name}.cmd`)) : `${tilde(app, home, platform)}/current/bin/cli`
  const conf = join(app, 'config.env')
  const ctx = {
    win, platform, env, root, name, title, version, up, home, app, me, conf,
    npmPkg: p.npm, defPort: p.port, install: p.install ? `curl -fsSL ${p.install} | bash` : '',
    state: join(app, 'state'), istate: join(app, 'install-state.json'), logFile: join(app, 'logs', `${name}.log`),
    labelPrefix: v('LABEL_PREFIX') || `local.${name}`,
    port: v('PORT') || String(p.port),
    tmuxName: v('TMUX') || name,
    sandbox: v('SANDBOX'), standin: v('STANDIN'), browserVar: v('BROWSER'), accept: v('ACCEPT_PROMPTS_OFF'),
    acceptVar: `${up}_ACCEPT_PROMPTS_OFF`, homeVar: `${up}_HOME`,
    device: deviceWord(platform),
    fancy: !v('PLAIN') && !!process.stdout.isTTY && !!process.stdin.isTTY,
    /** config.env's values once loaded (loadConf) */
    c: {} as Record<string, string>,
    node: process.execPath,
  }
  return ctx
}

/** A Windows path for a person or a chat to type: quoted when it holds a space. */
export const quoteWin = (p: string) => (/\s/.test(p) ? `"${p}"` : p)

/** config.env's values; what setup wrote wins over the defaults (port, tmux name). */
export function loadConf(ctx: Ctx): Record<string, string> {
  try { ctx.c = parseConfig(readFileSync(ctx.conf, 'utf8')) } catch { ctx.c = {} }
  if (ctx.c.CLAUDE_WA_PORT) ctx.port = ctx.c.CLAUDE_WA_PORT
  if (ctx.c.CLAUDE_WA_TMUX_NAME) ctx.tmuxName = ctx.c.CLAUDE_WA_TMUX_NAME
  if (ctx.c.NODE_BIN && existsSync(ctx.c.NODE_BIN)) ctx.node = ctx.c.NODE_BIN
  return ctx.c
}

/** A sandbox run must never touch the real install: everything must point inside the sandbox. */
export function sandboxProblem(ctx: Ctx): string | null {
  if (!ctx.sandbox) return null
  const sb = ctx.sandbox, cc = ctx.env.CLAUDE_CONFIG_DIR
  const ok = isInside(ctx.app, sb) && isInside(ctx.home, sb) && ctx.labelPrefix.includes('sbx') && ctx.port !== String(ctx.defPort)
    && ctx.tmuxName.includes('sbx') && !!ctx.standin && (!cc || isInside(cc, sb))
  return ok ? null : `${ctx.name}: sandbox settings not loaded (APP, HOME, labels, port, tmux name, the Claude Code folder and the stand-in WhatsApp must all be the sandbox's); refusing`
}

/** A line in the product's own log (an install of ours only: the logs folder exists). */
export function log(ctx: Ctx, line: string): void {
  if (!existsSync(join(ctx.app, 'logs'))) return
  try { appendFileSync(ctx.logFile, `${new Date().toISOString().replace(/\.\d+Z$/, 'Z')} ${line}\n`) } catch {}
}
export const ensureLogs = (ctx: Ctx) => { try { mkdirSync(join(ctx.app, 'logs'), { recursive: true }) } catch {} }

// ---------------------------------------------------------------------------------------------- the look
// Claude Code's first run is the benchmark; the colours are ccdm's (teal, sky, violet, pink, rose; amber to fix).
export function look(ctx: Ctx) {
  const colour = ctx.fancy && !ctx.env.NO_COLOR
  const tc = /^(truecolor|24bit)$/.test(ctx.env.COLORTERM ?? '')
  const c = (r: number, g: number, b: number, n: number) => (!colour ? '' : tc ? `\x1b[38;2;${r};${g};${b}m` : `\x1b[38;5;${n}m`)
  const plain = !colour
  return {
    R: plain ? '' : '\x1b[0m', B: plain ? '' : '\x1b[1m', D: plain ? '' : '\x1b[2m',
    TEAL: c(45, 212, 191, 43), SKY: c(56, 189, 248, 39), VIOLET: c(167, 139, 250, 141), PINK: c(244, 114, 182, 205), ROSE: c(251, 113, 133, 204), AMBER: c(251, 191, 36, 214),
  }
}

export function out(ctx: Ctx) {
  const L = look(ctx), F = ctx.fancy
  const w = (s: string) => process.stdout.write(s + '\n')
  const extra = (s?: string) => (s ? `  ${L.D}${s}${L.R}` : '')
  const o = {
    L,
    say: (s = '') => w(s),
    okLine: (a: string, b?: string) => (F ? `  ${L.TEAL}✓${L.R}  ${a}${extra(b)}` : `  ok: ${a}${b ? ` (${b})` : ''}`),
    warnLine: (a: string, b?: string) => (F ? `  ${L.AMBER}!${L.R}  ${a}${extra(b)}` : `  note: ${a}${b ? ` (${b})` : ''}`),
    skipLine: (a: string, b?: string) => (F ? `  ${L.D}·  ${a}${b ? `  ${b}` : ''}${L.R}` : `  skipped: ${a}${b ? ` (${b})` : ''}`),
    ok: (a: string, b?: string) => w(o.okLine(a, b)),
    warn: (a: string, b?: string) => w(o.warnLine(a, b)),
    skip: (a: string, b?: string) => w(o.skipLine(a, b)),
    /** the error line, its next step, then the command ends with 1 */
    fail: (a: string, b?: string): never => {
      w(F ? `  ${L.ROSE}✗${L.R}  ${a}` : `  error: ${a}`)
      if (b) w(`     ${b}`)
      log(ctx, `FAIL ${a}`)
      throw new CliExit(1)
    },
    rule: () => { if (F) w(`  ${L.VIOLET}${L.D}${'·'.repeat(60)}${L.R}`) },
    clear: () => { if (F) process.stdout.write('\x1b[2J\x1b[H') },
    done: [] as string[],
    /** what is done so far: shown under the mark on every screen of the first run; no terminal: said at once */
    doneAdd: (line: string) => { o.done.push(line); if (!F) w(line) },
    header: () => {
      if (!F) return
      w(''); w(`  ${L.PINK}✦${L.R} ${L.B}${ctx.title}${L.R} ${L.D}v${ctx.version}${L.R}`); w('')
      for (const l of o.done) w(l)
      if (o.done.length) w('')
    },
  }
  return o
}
export type Out = ReturnType<typeof out>
