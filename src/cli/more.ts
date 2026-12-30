// The smaller commands, in TypeScript. `awake`, `apps`, `browser`, `vault`, `session-question` and `session-answer`
// behave the same on both systems; `open-whatsapp`, `files`, `get-node` and `check-name` have a Windows form here
// (the Mac's are in src/cli/mac.ts).

import { renameSync, writeFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Ctx, Out } from './ctx.ts'
import { loadConf } from './ctx.ts'
import { cur, kit } from './core.ts'
import { findProgram } from '../platform/bins.ts'
import { lidFor } from '../platform/lid.ts'
import { AWAKE_HOURS, awakeOn, clockWords } from '../lib/mac.ts'

const writeSwitch = (ctx: Ctx, file: string, on: boolean) => {
  const p = join(ctx.state, file)
  writeFileSync(p + '.tmp', JSON.stringify({ on, at: new Date().toISOString() }))
  renameSync(p + '.tmp', p)
}
const switchOn = (ctx: Ctx, file: string) => { try { return JSON.parse(readFileSync(join(ctx.state, file), 'utf8')).on === true } catch { return false } }

/** awake on [hours] | off: kept awake (the bridge holds it; no password). A Mac: while plugged in, until off. Windows:
 *  lid shut or not, plugged in or not, for 3 hours or the hours given (as lfg does on a Mac). With nothing: on or off now. */
export function awake(ctx: Ctx, o: Out, args: string[]): number {
  loadConf(ctx)
  const [w] = args
  if (w === 'on' || w === 'off') {
    const hours = Number(args[1]) || AWAKE_HOURS
    const until = w === 'on' ? awakeOn(ctx.state, hours, Date.now(), ctx.win ? 'win32' : 'darwin') : undefined
    if (w === 'off') writeSwitch(ctx, 'keep-awake.json', false)
    // Windows: the lid now, not at the bridge's next minute (and also when the bridge is not running)
    // (never in a test copy: ctx.standin or ctx.sandbox, so a test never changes this PC's real lid)
    const lid = ctx.standin || ctx.sandbox ? 'none' : lidFor(w === 'on', ctx.state, { platform: ctx.win ? 'win32' : 'darwin' })
    if (w === 'on') o.ok(ctx.win && until ? `it stays awake until ${clockWords(until)}` : 'it stays awake while plugged in', ctx.win
      ? (lid === 'none' ? 'within a minute; then it sleeps as usual' : 'with the lid shut too, plugged in or on battery; then it sleeps as usual')
      : 'within a minute; the lid shut still sleeps')
    else o.ok('it sleeps as usual again', lid === 'restored' ? 'the lid and the screen and sleep timers are as they were before' : undefined)
    return 0
  }
  o.say(switchOn(ctx, 'keep-awake.json') ? 'on' : 'off')
  return 0
}

/** open-whatsapp on | off (Windows): WhatsApp for Windows opened minimized when Bruce starts, so old chats stay readable. */
export async function openWhatsApp(ctx: Ctx, o: Out, args: string[]): Promise<number> {
  loadConf(ctx)
  const [w] = args
  if (w !== 'on' && w !== 'off') { o.say(`usage: ${ctx.me} open-whatsapp on | off`); return 2 }
  writeSwitch(ctx, 'open-whatsapp.json', w === 'on')
  if (w === 'on' && !ctx.standin) await (await import('../lib/history-windows.ts')).openWhatsAppMinimized().catch(() => false)
  o.ok(`WhatsApp for Windows ${w === 'on' ? 'opens minimized when this PC starts' : 'is left alone'}`)
  return 0
}

/** files (Windows): Windows does not ask before a program opens Desktop, Documents or Downloads; nothing to allow. */
export function files(ctx: Ctx, o: Out): number {
  o.ok('Desktop, Documents and Downloads', `Windows does not ask: ${ctx.title} can open them already`)
  return 0
}

/** get-node (Windows): the Node setup put in <app>\node, else the one running this. */
export function getNode(ctx: Ctx, o: Out): number {
  const own = join(ctx.app, 'node', 'node.exe')
  o.say(findProgram('node', { extra: [join(ctx.app, 'node')] }) || own || process.execPath)
  return 0
}

/** check-name (Windows): is another program on this PC called by this name (not this product's own command)? */
export function checkName(ctx: Ctx, o: Out): number {
  const found = findProgram(ctx.name)
  // ours: inside the product's folder, or the launcher setup writes into WindowsApps, which starts the product's own command
  const ours = found && (resolve(found).toLowerCase().startsWith(resolve(ctx.app).toLowerCase())
    || (() => { try { return readFileSync(found, 'utf8').includes(join(ctx.app, 'current')) } catch { return false } })())
  if (!found || ours) { o.say(`the name ${ctx.name} is free on this PC`); return 0 }
  o.say(`another program is called ${ctx.name} (${found}): ${ctx.title} leaves it alone and works without a command of its own`)
  return 1
}

/** The ones that only hand over to a script of the product's own, the same on both systems. */
export function scripted(ctx: Ctx, o: Out, c: string, args: string[]): number {
  loadConf(ctx)
  const script = (n: string) => cur(ctx, 'scripts', n)
  switch (c) {
    case 'session-question': return kit(ctx, script('dialogs.ts'), ['show']).status
    case 'session-answer': return kit(ctx, script('dialogs.ts'), ['pick', args[0] ?? '']).status
    case 'apps': {
      const [w = 'list'] = args
      if (w === 'list') return kit(ctx, script('apps.ts'), ['list', '--told']).status
      if (w === 'scan') { kit(ctx, script('apps.ts'), ['scan'], { capture: true }); return kit(ctx, script('apps.ts'), ['list', '--told']).status }
      if (w === 'on' || w === 'off') return kit(ctx, script('apps.ts'), args).status
      o.say(`usage: ${ctx.me} apps [list | scan | on NAME | off NAME]`); return 2
    }
    case 'browser': {
      const [w, ...rest] = args
      if (w === 'import') { kit(ctx, script('browser.ts'), ['asked', 'yes'], { capture: true }); return kit(ctx, script('browser.ts'), ['import', ...rest]).status }
      if (w === 'no') { const r = kit(ctx, script('browser.ts'), ['asked', 'no'], { capture: true }).status; if (r === 0) o.say('noted: the Chrome logins are not copied (on WhatsApp: copy my logins)'); return r }
      if (w && ['profiles', 'wipe', 'done', 'log', 'status', 'remove-banking'].includes(w)) return kit(ctx, script('browser.ts'), args).status
      o.say(`usage: ${ctx.me} browser import [--profile NAME] | profiles | no | wipe | done | log [days] | status`); return 2
    }
    case 'vault': {
      const [w] = args
      if (w === 'install' || w === 'status') return kit(ctx, script('vault.ts'), [w]).status
      o.say(`usage: ${ctx.me} vault install | status`); return 2
    }
  }
  return 2
}
