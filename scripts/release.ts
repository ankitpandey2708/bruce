// Publishes this checkout as a release: the public repo's own GitHub releases (product.ts releasesUrl).
//
//   node scripts/release.ts           -> checks, builds (scripts/pack.ts), publishes v<version> with its files
//   node scripts/release.ts --dry-run -> checks and builds only
//   node scripts/release.ts --ci      -> GitHub's own run, after its Windows tests passed in that run
//                                       (.github/workflows/test.yml): a version already out is nothing to do
//
// Normally GitHub publishes by itself: raise the version in package.json and push to main. By hand, it is refused
// unless: no uncommitted changes, on main, main pushed, this version not released yet, and GitHub's run for this
// commit passed (the tests are not run again here: that run is the gate). What a release holds: <name>-<v>.tgz, its .sha256,
// latest.json (what installs and updates read), install.sh and install.ps1. GitHub's "latest" release is what
// .../releases/latest/download/... points at, so the newest release is marked latest.

import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { releasesUrl } from '../src/lib/product.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const dry = process.argv.includes('--dry-run'), ci = process.argv.includes('--ci')
const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8' }).trim()
const fail = (s: string): never => { console.error(`release: ${s}`); process.exit(1) }

/** What the release page says: the one line to paste on each system (nothing here is downloaded by hand). */
export function releaseNotes(v: string, releases: string): string {
  return [`Bruce ${v}`, '', 'Nothing to download by hand: paste one line, and it fetches and checks the rest.', '',
    '**Mac** (in Terminal):', '```', `curl -fsSL ${releases}/latest/download/install.sh | bash`, '```', '',
    '**Windows** (in PowerShell):', '```', `irm ${releases}/latest/download/install.ps1 | iex`, '```', '',
    'Already installed? It updates itself every hour.', '',
    'The files below are what those lines use: `install.sh` (Mac) and `install.ps1` (Windows) are the installers,',
    `\`bruce-${v}.tgz\` is the program they fetch (checked against its \`.sha256\`), and \`latest.json\` tells installs and updates which version is newest.`].join('\n')
}

/** owner/name of the releases repo, from its https://github.com/OWNER/NAME/releases link. */
export function releasesRepo(url: string): string {
  const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\/?$/.exec(url)
  if (!m) throw new Error(`the releases location is not a GitHub repo's releases: ${url}`)
  return m[1]
}

function main(): void {
  const v: string = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
  const repo = releasesRepo(releasesUrl())
  if (sh('git', ['status', '--porcelain'])) fail('uncommitted changes; commit first')
  const tags = sh('gh', ['release', 'list', '-R', repo, '--limit', '200', '--json', 'tagName', '--jq', '.[].tagName']).split('\n')
  if (tags.includes(`v${v}`)) {
    if (ci) { console.log(`v${v} is already released: nothing to publish`); return }
    fail(`v${v} is already released; raise the version in package.json first`)
  }
  if (!ci) {
    if (sh('git', ['rev-parse', '--abbrev-ref', 'HEAD']) !== 'main') fail('not on main')
    sh('git', ['fetch', '-q', 'origin', 'main'])
    const head = sh('git', ['rev-parse', 'HEAD'])
    if (head !== sh('git', ['rev-parse', 'origin/main'])) fail('main is not pushed (or is behind origin)')
    // GitHub's run for this very commit, (it must have passed)
    const runs = JSON.parse(sh('gh', ['run', 'list', '--commit', head, '--json', 'conclusion,status,name', '--limit', '5']))
    if (!runs.some((r: { conclusion: string }) => r.conclusion === 'success')) fail(`GitHub's tests have not passed for ${head.slice(0, 7)} yet (gh run list --commit ${head})`)
  }
  const p = spawnSync(process.execPath, [join(ROOT, 'scripts', 'pack.ts')], { cwd: ROOT, encoding: 'utf8' })
  if (p.status !== 0) fail(`build failed:\n${p.stderr}`)
  console.log(p.stdout.trim())
  const dist = join(ROOT, 'dist')
  const files = [`bruce-${v}.tgz`, `bruce-${v}.tgz.sha256`, 'latest.json', 'install.sh', 'install.ps1'].map(f => join(dist, f))
  for (const f of files) if (!existsSync(f)) fail(`missing from the build: ${f}`)
  if (dry) { console.log(`dry run: v${v} built, not published (${repo})`); return }
  // the tag is this very commit (in GitHub's run, the one its tests just passed)
  sh('gh', ['release', 'create', `v${v}`, '-R', repo, '--target', sh('git', ['rev-parse', 'HEAD']), '--title', `${v}`, '--notes', releaseNotes(v, `https://github.com/${repo}/releases`), '--latest', ...files])
  console.log(`published v${v}: https://github.com/${repo}/releases/tag/v${v}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
