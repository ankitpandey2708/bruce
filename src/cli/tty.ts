// Keys from the terminal: one question as Claude Code asks it (a ❯ list), Enter to go on, a hidden paste. With no
// terminal nothing is asked: a question takes its default (0 = skipped, as Esc), the rest returns at once.
import type { Ctx, Out } from './ctx.ts'

/** Raw keys until done() returns a value; Ctrl-C and the end of input count as Esc (null). */
function keys<T>(onKey: (k: string) => T | undefined): Promise<T | null> {
  const stdin = process.stdin
  return new Promise(resolve => {
    const wasRaw = stdin.isRaw
    stdin.setRawMode?.(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    const finish = (v: T | null) => { stdin.off('data', on); stdin.off('end', end); stdin.setRawMode?.(wasRaw); stdin.pause(); resolve(v) }
    const end = () => finish(null)
    const on = (data: string) => {
      // a paste may come wrapped in the terminal's bracketed-paste marks: never read as Esc
      for (const k of data.replace(/\x1b\[20[01]~/g, '').match(/\x1b\[[A-Z]|\x1bO[A-Z]|[\s\S]/g) ?? []) {
        if (k === '\x03') return finish(null)
        const v = onKey(k)
        if (v !== undefined) return finish(v)
      }
    }
    stdin.on('data', on); stdin.on('end', end)
  })
}

/** ask(question, dim line, ["Label|note", ...]) -> 1-based pick, 0 = Esc / Ctrl-C (skip). No terminal: dflt. */
export async function ask(ctx: Ctx, o: Out, q: string, sub: string, opts: string[], dflt = 0): Promise<number> {
  if (!ctx.fancy) return dflt
  const { B, D, R, TEAL } = o.L
  const n = opts.length
  let sel = 1, first = true
  const draw = () => {
    let s = first ? '' : `\x1b[${n + 4}A`
    first = false
    s += `  ${B}${q}${R}\x1b[K\n  ${D}${sub}${R}\x1b[K\n`
    opts.forEach((opt, i) => {
      const [label, note] = opt.includes('|') ? [opt.slice(0, opt.indexOf('|')), opt.slice(opt.indexOf('|') + 1)] : [opt, '']
      const nt = note ? `  ${D}· ${note}${R}` : ''
      s += i + 1 === sel ? `  ${TEAL}${B}❯${R} ${TEAL}${i + 1}. ${label}${R}${nt}\x1b[K\n` : `    ${D}${i + 1}.${R} ${label}${nt}\x1b[K\n`
    })
    s += `\x1b[K\n  ${D}Enter to confirm · Esc to skip${R}\x1b[K\n`
    process.stdout.write(s)
  }
  process.stdout.write('\x1b[?25l')
  draw()
  const pick = await keys<number>(k => {
    if (k === '\x1b[A' || k === '\x1bOA' || k === 'k') { sel = sel > 1 ? sel - 1 : n; draw(); return undefined }
    if (k === '\x1b[B' || k === '\x1bOB' || k === 'j') { sel = sel < n ? sel + 1 : 1; draw(); return undefined }
    if (/^[1-9]$/.test(k) && Number(k) <= n) return Number(k)
    if (k === '\r' || k === '\n') return sel
    if (k === '\x1b') return 0
    return undefined
  })
  process.stdout.write('\x1b[?25h')
  return pick ?? 0
}

/** Enter to go on; Esc or Ctrl-C leaves (false). No terminal: true at once. */
export async function pressEnter(ctx: Ctx, o: Out, line: string): Promise<boolean> {
  if (!ctx.fancy) return true
  process.stdout.write(`  ${o.L.D}${line}${o.L.R}`)
  const r = await keys<boolean>(k => (k === '\r' || k === '\n' ? true : k === '\x1b' ? false : undefined))
  process.stdout.write('\n')
  return r === true
}

/** A line typed with nothing shown (a pasted token). null = Esc / Ctrl-C. */
export async function readHidden(ctx: Ctx, prompt: string): Promise<string | null> {
  if (!ctx.fancy) return null
  process.stdout.write(prompt)
  let s = ''
  const r = await keys<string>(k => {
    if (k === '\r' || k === '\n') return s
    if (k === '\x1b') return ''
    if (k === '\x7f' || k === '\b') { s = s.slice(0, -1); return undefined }
    if (k.length === 1 && k >= ' ') s += k
    return undefined
  })
  process.stdout.write('\n')
  return r || null
}
