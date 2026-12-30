// A stand-in for Claude Code in the end-to-end test: no account, no model. What Bruce relies on is the same:
//   - the start-up screen: the development-channel question (answered with Enter by the keeper), then the footer
//   - the WhatsApp channel started from --mcp-config as an MCP server over stdio, its messages arriving as
//     notifications/claude/channel, answered with its reply tool
// It answers each message with "echo: <the message's last line>".
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
if (args[0] === 'mcp' || args[0] === '--version') process.exit(0) // the apps scan and version checks: nothing to report
// a one-shot quick talker call (`-p`, src/lib/reactpick.ts haikuArgs), as setup makes to see Claude answers from the
// background: one answer in the talker's shape (src/lib/talker.ts parseTalk), after reading what it was given
if (args.includes('-p')) {
  process.stdin.resume(); process.stdin.on('data', () => {})
  process.stdin.on('end', () => { console.log(JSON.stringify({ route: 'chat', emoji: '👍', say: 'hi' })); process.exit(0) })
  await new Promise(() => {})
}
const cfg = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1]!, 'utf8')).mcpServers.whatsapp
const server = spawn(cfg.command, cfg.args, { env: { ...process.env, ...cfg.env }, stdio: ['pipe', 'pipe', 'inherit'] })
let id = 0
const send = (m: object) => server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
const call = (method: string, params: object) => send({ id: ++id, method, params })

console.log('Loading development channels: server:whatsapp')
console.log('  ❯ 1. I am using this for local development')
const keys = createInterface({ input: process.stdin })
keys.once('line', () => {
  console.log('fake claude ready · bypass permissions on')
  call('initialize', { protocolVersion: '2025-06-18', capabilities: { experimental: { 'claude/channel': {} } }, clientInfo: { name: 'fake-claude', version: '0' } })
  send({ method: 'notifications/initialized' })
})
createInterface({ input: server.stdout }).on('line', line => {
  let m: any
  try { m = JSON.parse(line) } catch { return }
  if (m.method === 'notifications/claude/channel') {
    const text = String(m.params?.content ?? '').trim().split('\n').filter(Boolean).at(-1) ?? ''
    console.log(`message: ${text}`)
    call('tools/call', { name: 'reply', arguments: { text: `echo: ${text}` } })
  }
})
server.on('exit', c => { console.log(`channel ended ${c}`); process.exit(1) })
