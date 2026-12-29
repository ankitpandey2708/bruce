// Builds a release from this checkout into dist/: the program as it is in the repo (no tests, no repo files), the
// files installs and updates read, and the two one-line installers.
//
//   node scripts/pack.ts            -> dist/<name>-<v>.tgz, its .sha256, latest.json, install.sh, install.ps1
//
// The code is public, so it ships as written (Node runs the .ts files itself, and a problem report's place in the code
// matches the repo). The release is checked before it is kept: all its code loads (scripts/start-check.ts) and its own
// command answers.
//
// latest.json is what the updater reads (bin/cli latest_release, src/cli/update.ts): version, file, integrity (sha512).

import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { PRODUCT, releasesUrl } from '../src/lib/product.ts'
import { removeLink, setLink } from '../src/platform/links.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const WIN = process.platform === 'win32'
const TAR = WIN ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'

/** What a release leaves out: the tests, the repo's own files, the checklist, the installer templates. */
export function shipped(file: string): boolean {
  return !/^(test\/|\.github\/|installer\/|checklist\.md$|\.gitattributes$|\.gitignore$|tsconfig\.json$|README|CLAUDE\.md$|docs\/)/.test(file)
}


/**
 * The Mac's history helper, ready-made (src/lib/history-helper.ts): GitHub's Mac builds it for each version of its C
 * source (.github/workflows/test.yml, its helper job) into a release tagged helper-<the source's sha256, 12 characters>. A release
 * carries it in prebuilt/, so no Mac has to compile it (Apple's command line tools need ~19 GB free).
 */
export const helperTag = (sourceSha256: string) => `helper-${sourceSha256.slice(0, 12)}`
export const HELPER_FILES = ['wa-history-copy', 'wa-history-copy.sha256', 'wa-history-copy.source-sha256'] as const

/** The three files are the helper for this very source, whole: null, or what is wrong. */
export function helperProblem(files: Record<string, Buffer>, sourceSha256: string): string | null {
  const exe = files['wa-history-copy'], sum = files['wa-history-copy.sha256']?.toString().split(/\s+/)[0], src = files['wa-history-copy.source-sha256']?.toString().trim()
  if (!exe || !sum || !src) return 'a file is missing'
  if (src !== sourceSha256) return 'built from other source'
  if (createHash('sha256').update(exe).digest('hex') !== sum) return 'does not match its checksum'
  return null
}

/** The helper for this source into <stage>/prebuilt, from the releases place; a warning (never a stop) when there is none. */
async function addHelper(stage: string, releases: string): Promise<string> {
  const src = createHash('sha256').update(readFileSync(join(ROOT, 'src', 'native', 'wa-history-copy.c'))).digest('hex')
  const files: Record<string, Buffer> = {}
  for (const f of HELPER_FILES) {
    try {
      const r = await fetch(`${releases}/download/${helperTag(src)}/${f}`, { signal: AbortSignal.timeout(30_000) })
      if (!r.ok) return `no ready-made Mac helper for this source (${helperTag(src)}: ${r.status}); Macs compile it`
      files[f] = Buffer.from(await r.arrayBuffer())
    } catch (e) { return `the ready-made Mac helper could not be fetched (${(e as Error).message}); Macs compile it` }
  }
  const bad = helperProblem(files, src)
  if (bad) return `the ready-made Mac helper was not used: ${bad}; Macs compile it`
  mkdirSync(join(stage, 'prebuilt'), { recursive: true })
  for (const f of HELPER_FILES) writeFileSync(join(stage, 'prebuilt', f), files[f]!)
  return `with the ready-made Mac helper (${helperTag(src)})`
}

/** The installers, with this product's name and where its releases are. */
export function renderInstaller(template: string, o: { name: string; title: string; releases: string }): string {
  return template.replaceAll('@@NAME@@', o.name).replaceAll('@@TITLE@@', o.title).replaceAll('@@RELEASES@@', o.releases)
}

async function main(): Promise<void> {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const v: string = process.env.PACK_VERSION || pkg.version, name = PRODUCT.name   // PACK_VERSION: tests only (an update to try)
  const releases = process.env.PACK_RELEASES || releasesUrl()   // tests: a stand-in on this machine
  if (!releases) throw new Error('no releases location (product.ts releasesUrl)')
  const dist = process.env.PACK_OUT || join(ROOT, 'dist'), top = `${name}-${v}`, stage = join(dist, top)
  rmSync(dist, { recursive: true, force: true }); mkdirSync(stage, { recursive: true })
  // only what git keeps, as committed (a file being edited is not released by accident)
  const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).trim()
  if (dirty && !process.env.PACK_DIRTY) throw new Error(`uncommitted changes; commit first:\n${dirty}`)
  // a test build of work in progress (PACK_DIRTY) takes the new files too; a release has none (checked above)
  const listed = execFileSync('git', ['ls-files', '-z', ...(process.env.PACK_DIRTY ? ['--cached', '--others', '--exclude-standard'] : [])], { cwd: ROOT, encoding: 'utf8' })
  const files = [...new Set(listed.split('\0').filter(Boolean))].filter(shipped).filter(f => existsSync(join(ROOT, f)))
  for (const f of files) {
    const dest = join(stage, f)
    mkdirSync(dirname(dest), { recursive: true })
    cpSync(join(ROOT, f), dest)
  }
  if (v !== pkg.version) writeFileSync(join(stage, 'package.json'), JSON.stringify({ ...pkg, version: v }, null, 2) + '\n')
  // a test build (PACK_DIRTY) goes without, unless it says where from
  const helperFrom = process.env.PACK_HELPER_FROM || (process.env.PACK_DIRTY ? '' : releasesUrl())
  const helper = helperFrom ? await addHelper(stage, helperFrom) : 'no Mac helper (a test build)'
  // the check: all of it loads, and its command answers (with this checkout's packages linked in for the check only;
  // an install gets its own with npm ci)
  const nm = join(stage, 'node_modules')
  setLink(nm, join(ROOT, 'node_modules'))
  const sc = spawnSync(process.execPath, [join(stage, 'scripts', 'start-check.ts')], { encoding: 'utf8', cwd: stage })
  const help = spawnSync(process.execPath, [join(stage, 'bin', 'cli.ts'), 'help'], { encoding: 'utf8', cwd: stage, env: { ...process.env, [`${name.toUpperCase()}_HOME`]: join(dist, 'nohome') } })
  removeLink(nm)
  if (sc.status !== 0) throw new Error(`the built release does not load:\n${sc.stdout}${sc.stderr}`)
  if (help.status !== 0 || !help.stdout.includes(name)) throw new Error(`the built release's command does not answer:\n${help.stdout}${help.stderr}`)
  const file = `${top}.tgz`
  const t = spawnSync(TAR, ['-czf', join(dist, file), '-C', dist, top], { encoding: 'utf8' })
  if (t.status !== 0) throw new Error(`tar failed: ${t.stderr}`)
  const bytes = readFileSync(join(dist, file))
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  writeFileSync(join(dist, `${file}.sha256`), `${sha256}  ${file}\n`)
  writeFileSync(join(dist, 'latest.json'), JSON.stringify({ version: v, file, integrity }) + '\n')
  for (const [tpl, out] of [['install.sh.in', 'install.sh'], ['install.ps1.in', 'install.ps1']] as const) {
    const p = join(ROOT, 'installer', tpl)
    if (existsSync(p)) writeFileSync(join(dist, out), renderInstaller(readFileSync(p, 'utf8'), { name, title: PRODUCT.title, releases }))
  }
  rmSync(stage, { recursive: true, force: true })
  console.log(`${file}: ${files.length} files, ${helper}; ${sc.stdout.trim().split('\n').at(-1)}; ${(bytes.length / 1024).toFixed(0)} KB`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main()
