// The product's command line (`<name> <command>`), on macOS and Windows. Commands moved to TypeScript run here; on a
// Mac the rest still go to bin/cli (zsh) until they move too; on Windows those say they are not there yet.
// With no terminal (an agent runs it, or <NAME>_PLAIN=1) it prints plain lines and asks nothing.
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { CliExit, ensureLogs, makeCtx, out, sandboxProblem, type Ctx } from '../src/cli/ctx.ts'
import * as cmd from '../src/cli/commands.ts'

/** Every command bin/cli knows: the ones not moved yet go there (macOS). */
const ZSH_ONLY: string[] = []

async function install(ctx: Ctx, args: string[]): Promise<number> {
  if (!ctx.win) return zsh(ctx, ['install', ...args])
  const { install: winInstall } = await import('../src/cli/install.ts')
  return winInstall(ctx, args)
}

function zsh(ctx: Ctx, argv: string[]): number {
  return spawnSync('/bin/zsh', [join(ctx.root, 'bin', 'cli'), ...argv], { stdio: 'inherit', env: ctx.env }).status ?? 1
}

export async function run(argv: string[], ctx: Ctx = makeCtx()): Promise<number> {
  const problem = sandboxProblem(ctx)
  if (problem) { process.stderr.write(problem + '\n'); return 90 }
  if (ctx.standin) ctx.env.CLAUDE_WA_STANDIN = '1' // a stand-in WhatsApp for every process this starts
  try { if (lstatSync(join(ctx.app, 'current')).isSymbolicLink()) ensureLogs(ctx) } catch {}
  const [c = 'status', ...rest] = argv
  let args = rest
  switch (c) {
    case 'status': return cmd.status(ctx)
    case 'install': case 'repair': return install(ctx, args)
    case 'again': { const r = await cmd.again(ctx); return r === -2 ? install(ctx, []) : r }
    case 'uninstall': return cmd.uninstall(ctx, args)
    case 'link': return cmd.link(ctx)
    case 'start': return cmd.start(ctx)
    case 'stop': return cmd.stopCmd(ctx)
    case 'restart': return cmd.restart(ctx)
    case 'logs': return cmd.logs(ctx)
    case 'settings': return cmd.settings(ctx)
    case 'on': case 'off': return cmd.onOff(ctx, c, args)
    case 'message': case 'chats': return cmd.message(ctx, c, args)
    case 'claude-check': return cmd.claudeCheck(ctx)
    case 'claude-token': return cmd.claudeToken(ctx)
    case 'version': case '--version': case '-v': out(ctx).say(`${ctx.title} ${ctx.version}`); return 0
    case 'help': case '--help': case '-h': cmd.help(ctx); return 0
  }
  // updates in TypeScript (src/cli/update.ts), on both systems; `update --to V` (bin/cli's) is <NAME>_UPDATE_TO
  if (c === 'update') { if (args[0] === '--to' && args[1]) { ctx.env[`${ctx.up}_UPDATE_TO`] = args[1]; args = args.slice(2) } return (await import('../src/cli/update.ts')).update(ctx, out(ctx), args) }
  if (c === 'rollback') return (await import('../src/cli/update.ts')).rollback(ctx, out(ctx))
  if (ctx.win && c === 'history') { const { loadConf } = await import('../src/cli/ctx.ts'); loadConf(ctx); return (await import('../src/cli/history-win.ts')).historySetup(ctx, out(ctx)) }
  if (ctx.win && c === 'voice-setup') { const { loadConf } = await import('../src/cli/ctx.ts'); loadConf(ctx); return (await import('../src/cli/voice-win.ts')).voiceSetupWin(ctx, out(ctx)) }
  if (c === 'update-timer') return (await import('../src/cli/update.ts')).updateTimer(ctx, out(ctx))
  // the same on both systems (src/cli/more.ts)
  if (['session-question', 'session-answer', 'apps', 'browser', 'vault'].includes(c)) return (await import('../src/cli/more.ts')).scripted(ctx, out(ctx), c, args)
  if (c === 'awake') return (await import('../src/cli/more.ts')).awake(ctx, out(ctx), args)
  // Windows forms (a Mac keeps bin/cli's until zsh goes)
  if (ctx.win && c === 'open-whatsapp') return (await import('../src/cli/more.ts')).openWhatsApp(ctx, out(ctx), args)
  if (ctx.win && c === 'files') return (await import('../src/cli/more.ts')).files(ctx, out(ctx))
  if (ctx.win && c === 'get-node') return (await import('../src/cli/more.ts')).getNode(ctx, out(ctx))
  if (ctx.win && c === 'check-name') return (await import('../src/cli/more.ts')).checkName(ctx, out(ctx))
  // the Mac forms (src/cli/mac.ts)
  if (!ctx.win && ['open-whatsapp', 'files', 'get-node', 'check-name', 'voice-setup', 'history'].includes(c)) {
    const m = await import('../src/cli/mac.ts'), o = out(ctx)
    switch (c) {
      case 'open-whatsapp': return m.openWhatsAppMac(ctx, o, args)
      case 'files': return m.filesMac(ctx, o)
      case 'get-node': return m.getNodeMac(ctx, o)
      case 'check-name': return m.checkNameMac(ctx, o)
      case 'voice-setup': return m.voiceSetupMac(ctx, o)
      case 'history': return m.historySetupMac(ctx, o)
    }
  }
  if (ZSH_ONLY.includes(c)) {
    if (!ctx.win) return zsh(ctx, [c, ...args])
    out(ctx).say(`${ctx.name} ${c} is not on Windows yet.`)
    return 2
  }
  out(ctx).say(`Unknown command: ${c}`)
  cmd.help(ctx)
  return 2
}

if (process.argv[1] && /[\\/]cli\.ts$/.test(process.argv[1])) {
  let code: number
  try { code = await run(process.argv.slice(2)) } catch (e) {
    if (!(e instanceof CliExit)) throw e
    code = e.code
  }
  process.exitCode = code
  void existsSync
}
