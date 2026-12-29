// "Message from your Claude": the two small hooks the product adds to the person's own Claude Code settings
// (~/.claude/settings.json, or the folder CLAUDE_CONFIG_DIR named at setup). Stop shows a check's exact words
// under the reply in that chat; UserPromptSubmit reads the person's next prompt there as the answer. Both run
// scripts/terminal-hook.sh of the version in use, which exits at once in every chat with nothing waiting. On Windows
// there may be no shell to run that (Git Bash is optional): there the hook is Claude Code's exec form, node run directly
// on scripts/terminal-hook.ts (`command` + `args`, no shell; https://code.claude.com/docs/en/hooks), which makes the same checks.
//
// Adding and removing touch only our two entries: every other key, hook and setting stays exactly as it was. Claude
// Code writes the file as JSON with two-space indents and a newline at the end, so a file it wrote comes back byte
// for byte after add + remove (test/terminal.test.ts checks that). A file that is not plain JSON is never touched.

import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { isInside } from '../platform/pathText.ts'

export const HOOK_SCRIPT = 'terminal-hook.sh'
const EVENTS = { Stop: 'stop', UserPromptSubmit: 'prompt' } as const
const TIMEOUTS = { Stop: 20, UserPromptSubmit: 15 } as const
type Event = keyof typeof EVENTS

const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
/** The script of the version in use, through the `current` link (an update needs no new hooks). */
export const hookScript = (appDir: string) => join(appDir, 'current', 'scripts', HOOK_SCRIPT)

/**
 * What Claude Code runs. If the product's folder is gone (deleted by hand), it does nothing and exits 0, so a
 * leftover hook never shows an error in his chats.
 */
export function hookCommand(appDir: string, event: Event): string {
  return `f=${sq(hookScript(appDir))}; [ -f "$f" ] && exec /bin/sh "$f" ${EVENTS[event]}; exit 0`
}

/** The Windows hook script (exec form: node runs it directly). */
export const hookScriptTs = (appDir: string) => join(appDir, 'current', 'scripts', 'terminal-hook.ts')

/** The whole hook entry: shell form on macOS (byte for byte as before), exec form on Windows. */
export function hookEntry(appDir: string, event: Event, o: { node?: string; platform?: NodeJS.Platform } = {}): Record<string, unknown> {
  if ((o.platform ?? process.platform) === 'win32') return { type: 'command', command: o.node ?? process.execPath, args: [hookScriptTs(appDir), EVENTS[event]], timeout: TIMEOUTS[event] }
  return { type: 'command', command: hookCommand(appDir, event), timeout: TIMEOUTS[event] }
}

/** One of ours: it runs this product's hook script (from this folder), in either form. Takes a hook entry or its command. */
export function isOurs(hook: unknown, appDir: string): boolean {
  if (typeof hook === 'string') return hook.includes(hookScript(appDir))
  const h = hook as { command?: unknown; args?: unknown } | null
  if (typeof h?.command === 'string' && h.command.includes(hookScript(appDir))) return true
  return Array.isArray(h?.args) && h.args.some(a => typeof a === 'string' && a.includes(hookScriptTs(appDir)))
}

export type HookResult = 'added' | 'already' | 'removed' | 'none' | 'unreadable'

/** Tests and an update's self-test run with CLAUDE_WA_NO_CONFIG=1: then only a file in a temporary folder may change. */
export function guard(path: string): void {
  if (process.env.CLAUDE_WA_NO_CONFIG !== '1') return
  let dir = path, rest = ''
  while (!existsSync(dir)) { rest = rest ? join(basename(dir), rest) : basename(dir); const up = dirname(dir); if (up === dir) break; dir = up }
  const real = join(realpathSync(dir), rest)
  const tmp = realpathSync(tmpdir())
  if (!isInside(real, tmp)) throw new Error(`refusing to change ${path} while testing (only files in ${tmp} may change)`)
}

function read(path: string): { obj: Record<string, any>; indent: string | number; newline: boolean } | null | 'missing' {
  if (!existsSync(path)) return 'missing'
  let text: string
  try { text = readFileSync(path, 'utf8') } catch { return null }
  if (!text.trim()) return { obj: {}, indent: 2, newline: true }
  let obj: unknown
  try { obj = JSON.parse(text) } catch { return null }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const m = text.match(/^\{\r?\n([ \t]+)"/)
  return { obj: obj as Record<string, any>, indent: m ? (m[1]!.includes('\t') ? '\t' : m[1]!.length) : 2, newline: text.endsWith('\n') }
}

function write(link: string, obj: Record<string, any>, indent: string | number, newline: boolean): void {
  // a settings file kept elsewhere behind a link (a dotfiles folder): the file it points at changes, the link stays
  let path = link
  try { path = realpathSync(link) } catch {}
  guard(path)
  mkdirSync(dirname(path), { recursive: true })
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600
  const tmp = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(obj, null, indent) + (newline ? '\n' : ''), { mode })
    chmodSync(tmp, mode)
    renameSync(tmp, path)
  } catch (e) { try { unlinkSync(tmp) } catch {} throw e }
}

/** Our two hooks in this settings file. Idempotent; an older entry of ours with another command is replaced. */
export function addHooks(settingsPath: string, appDir: string, o: { node?: string; platform?: NodeJS.Platform } = {}): HookResult {
  const r = read(settingsPath)
  if (r === null) return 'unreadable'
  const { obj, indent, newline } = r === 'missing' ? { obj: {} as Record<string, any>, indent: 2, newline: true } : r
  if (obj.hooks != null && (typeof obj.hooks !== 'object' || Array.isArray(obj.hooks))) return 'unreadable'
  const hooks: Record<string, any> = obj.hooks ?? {}
  let changed = false
  for (const ev of Object.keys(EVENTS) as Event[]) {
    if (hooks[ev] != null && !Array.isArray(hooks[ev])) return 'unreadable'
    const groups: any[] = hooks[ev] ?? []
    const want = hookEntry(appDir, ev, o)
    const mine = groups.flatMap(g => (Array.isArray(g?.hooks) ? g.hooks : [])).filter((h: any) => isOurs(h, appDir))
    if (mine.length === 1 && JSON.stringify(mine[0]) === JSON.stringify(want)) continue
    // drop any older or doubled entry of ours, then add the one
    const kept = stripOurs(groups, appDir)
    kept.push({ hooks: [want] })
    hooks[ev] = kept
    changed = true
  }
  if (!changed) return 'already'
  obj.hooks = hooks
  write(settingsPath, obj, indent, newline)
  return 'added'
}

/** Takes our entries out, and only them. A group or event that held only ours goes too; the rest stays as it was. */
export function removeHooks(settingsPath: string, appDir: string): HookResult {
  const r = read(settingsPath)
  if (r === 'missing') return 'none'
  if (r === null) return 'unreadable'
  const { obj, indent, newline } = r
  const hooks = obj.hooks
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return 'none'
  let changed = false
  for (const ev of Object.keys(hooks)) {
    const groups = hooks[ev]
    if (!Array.isArray(groups)) continue
    const had = groups.some(g => Array.isArray(g?.hooks) && g.hooks.some((h: any) => isOurs(h, appDir)))
    if (!had) continue
    const kept = stripOurs(groups, appDir)
    if (kept.length) hooks[ev] = kept
    else delete hooks[ev]
    changed = true
  }
  if (!changed) return 'none'
  if (!Object.keys(hooks).length) delete obj.hooks
  write(settingsPath, obj, indent, newline)
  return 'removed'
}

function stripOurs(groups: any[], appDir: string): any[] {
  const out: any[] = []
  for (const g of groups) {
    if (!Array.isArray(g?.hooks) || !g.hooks.some((h: any) => isOurs(h, appDir))) { out.push(g); continue }
    const rest = g.hooks.filter((h: any) => !isOurs(h, appDir))
    if (rest.length) out.push({ ...g, hooks: rest })
  }
  return out
}

/** Are both of ours in this file now? */
export function hasHooks(settingsPath: string, appDir: string): boolean {
  const r = read(settingsPath)
  if (!r || r === 'missing') return false
  return (Object.keys(EVENTS) as Event[]).every(ev => Array.isArray(r.obj.hooks?.[ev])
    && r.obj.hooks[ev].some((g: any) => Array.isArray(g?.hooks) && g.hooks.some((h: any) => isOurs(h, appDir))))
}

// ------------------------------------------------------------------------------------- Bruce's code stays as released
// His words, 28 Dec 2026: "strict rules on Bruce that no one can modify the code, use it for all agents. That this is
// proprietary, built and not for public." So the person's own Claude Code gets deny rules for the folders that hold the
// code: in every chat there, its file tools refuse to change a file in them, whatever the chat was asked. (A shell command
// is held back by the rule in the skill and in the code's own CLAUDE.md / AGENTS.md / GEMINI.md, scripts/pack.ts.)
// Added at setup and at every update, whichever parts are on; taken out on uninstall and before going back to a version
// that knows nothing of them. Only our exact rules are ever added or taken out; every other rule stays as it was.

/** The folders of the installed product that hold its code (the state, add-ons and the session's notes are not code). */
export const CODE_FOLDERS = ['versions', 'current', 'previous', 'bin'] as const
/** Our deny rules: "//" makes a path in a rule absolute (Claude Code's permission rules), as in the session's own. */
export const codeDenyRules = (appDir: string): string[] => CODE_FOLDERS.map(f => `Edit(/${appDir.replace(/\/+$/, '')}/${f}/**)`)

/** Our deny rules in this settings file. Idempotent: only the ones missing are added, after theirs. */
export function addCodeRules(settingsPath: string, appDir: string): HookResult {
  const r = read(settingsPath)
  if (r === null) return 'unreadable'
  const { obj, indent, newline } = r === 'missing' ? { obj: {} as Record<string, any>, indent: 2, newline: true } : r
  if (obj.permissions != null && (typeof obj.permissions !== 'object' || Array.isArray(obj.permissions))) return 'unreadable'
  const perms: Record<string, any> = obj.permissions ?? {}
  if (perms.deny != null && !Array.isArray(perms.deny)) return 'unreadable'
  const deny: unknown[] = perms.deny ?? []
  const missing = codeDenyRules(appDir).filter(rule => !deny.includes(rule))
  if (!missing.length) return 'already'
  perms.deny = [...deny, ...missing]
  obj.permissions = perms
  write(settingsPath, obj, indent, newline)
  return 'added'
}

/** Takes our deny rules out, and only them. A deny list (and then a permissions block) left empty goes too. */
export function removeCodeRules(settingsPath: string, appDir: string): HookResult {
  const r = read(settingsPath)
  if (r === 'missing') return 'none'
  if (r === null) return 'unreadable'
  const { obj, indent, newline } = r
  const perms = obj.permissions
  if (!perms || typeof perms !== 'object' || Array.isArray(perms) || !Array.isArray(perms.deny)) return 'none'
  const ours = new Set(codeDenyRules(appDir))
  const kept = perms.deny.filter((rule: unknown) => !(typeof rule === 'string' && ours.has(rule)))
  if (kept.length === perms.deny.length) return 'none'
  if (kept.length) perms.deny = kept
  else delete perms.deny
  if (!Object.keys(perms).length) delete obj.permissions
  write(settingsPath, obj, indent, newline)
  return 'removed'
}

/** Are all of our deny rules in this file now? */
export function hasCodeRules(settingsPath: string, appDir: string): boolean {
  const r = read(settingsPath)
  if (!r || r === 'missing') return false
  const deny = r.obj.permissions?.deny
  return Array.isArray(deny) && codeDenyRules(appDir).every(rule => deny.includes(rule))
}
