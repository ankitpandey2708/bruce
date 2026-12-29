// Builds a release from this checkout into dist/: the program built and minified (no comments, no tests, no history),
// the files installs and updates read, and the two one-line installers.
//
//   node scripts/pack.ts            -> dist/<name>-<v>.tgz, its .sha256, latest.json, install.sh, install.ps1
//
// The code repo is private; the release goes to a public releases repo (scripts/release.ts), so a release holds only
// what runs. Every .ts file is turned into minified JavaScript under its own name: Node runs it the same way, and no
// path in the code changes (paths name files like scripts/run-session.ts). The release is checked before it is kept:
// all its code loads (scripts/start-check.ts) and its own command answers.
//
// latest.json is what the updater reads (bin/cli latest_release, src/cli/update.ts): version, file, integrity (sha512).

import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import { PRODUCT, releasesUrl } from '../src/lib/product.ts'
import { removeLink, setLink } from '../src/platform/links.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const WIN = process.platform === 'win32'
const TAR = WIN ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'

/** What a release leaves out: the tests, the repo's own files, the checklist, the installer templates. */
export function shipped(file: string): boolean {
  return !/^(test\/|\.github\/|installer\/|checklist\.md$|\.gitattributes$|\.gitignore$|tsconfig\.json$|README|CLAUDE\.md$|docs\/)/.test(file)
}

/** One file of the program, built: TypeScript to minified JavaScript (the first line kept when it is a #! line). */
export function build(source: string, file: string): string {
  const out = transformSync(source, { loader: 'ts', format: 'esm', target: 'node24', minify: true, legalComments: 'none', sourcefile: file }).code
  return out
}

/** The installers, with this product's name and where its releases are. */
export function renderInstaller(template: string, o: { name: string; title: string; releases: string }): string {
  return template.replaceAll('@@NAME@@', o.name).replaceAll('@@TITLE@@', o.title).replaceAll('@@RELEASES@@', o.releases)
}

function main(): void {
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
  let built = 0
  for (const f of files) {
    const dest = join(stage, f)
    mkdirSync(dirname(dest), { recursive: true })
    if (f.endsWith('.ts')) { writeFileSync(dest, build(readFileSync(join(ROOT, f), 'utf8'), f)); built++ }
    else cpSync(join(ROOT, f), dest)
  }
  if (v !== pkg.version) writeFileSync(join(stage, 'package.json'), JSON.stringify({ ...pkg, version: v }, null, 2) + '\n')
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
  console.log(`${file}: ${built} files built, ${files.length - built} copied; ${sc.stdout.trim()}; ${(bytes.length / 1024).toFixed(0)} KB`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
