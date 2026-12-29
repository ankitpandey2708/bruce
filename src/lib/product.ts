// The product's name, in ONE place: product.json at the repo root. Everything else (the command, the folder
// it installs into, the background services, the tmux session, the name WhatsApp shows under Linked devices,
// the release files) is made from it. Renaming = change product.json, rename the GitHub repo, cut a release.

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tilde, trimSep } from '../platform/pathText.ts'

/**
 * name: the command and folder. repo: the private code repository (older versions update from its GitHub releases).
 * npm: the package's name (its file is <npm>-<version>.tgz). It was on npm until 0.13.0; his words, 25 Dec 2026: "I don't
 * want it on NPM." install: the line people run in Terminal. releases: where installs and updates come from, laid out like
 * a GitHub repo's releases (his site keeps them; the only place since 28 Dec 2026). source: the repository the release
 * run is made in (scripts/public-sync.sh, .github/workflows/release.yml); private since 28 Dec 2026 ("this is proprietary,
 * built and not for public"), so the package names it nowhere (scripts/pack.ts takes it out with repo).
 */
export type Product = { name: string; title: string; repo?: string; npm: string; port: number; tagline: string; formerly?: string; setup?: string; install?: string; releases?: string; source?: string; gapReports?: string; liveCount?: string }

const ROOT = trimSep(fileURLToPath(new URL('../..', import.meta.url)))

/**
 * No product.json: these. Releases come from a public repo that holds only built releases (scripts/pack.ts,
 * scripts/release.ts); the code repo itself stays private. Its layout is the one the updater reads:
 * latest/download/latest.json, download/v<version>/<file>.
 */
const RELEASES_REPO = 'https://github.com/ankitpandey2708/bruce-releases'
const DEFAULT_PRODUCT = {
  name: 'bruce', npm: 'getbruce',
  releases: `${RELEASES_REPO}/releases`,
  install: `${RELEASES_REPO}/releases/latest/download/install.sh`,
}

/** Where releases are, laid out like a GitHub repo's releases. */
export const releasesUrl = (p: Product = PRODUCT): string => p.releases ?? ''

export function readProduct(root = ROOT): Product {
  const file = join(root, 'product.json')
  const j = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : DEFAULT_PRODUCT   // no product.json: the defaults
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(j.name)) throw new Error('product.json: name must be a short lowercase word')
  if (j.repo != null && !/^[\w.-]+\/[\w.-]+$/.test(j.repo)) throw new Error('product.json: repo must be owner/name')
  if (!/^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(j.npm ?? '') || String(j.npm).length > 214) throw new Error('product.json: npm must be an npm package name (lowercase, optional @scope/)')
  if (j.setup != null && !/^https:\/\/[\w.-]+\/\S+$/.test(j.setup)) throw new Error('product.json: setup must be an https link')
  for (const k of ['install', 'releases']) if (j[k] != null && !/^https:\/\/[\w.-]+\/[\w./-]+$/.test(j[k])) throw new Error(`product.json: ${k} must be an https link`)
  if (j.source != null && !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(j.source)) throw new Error('product.json: source must be a GitHub repo link')
  // where a gap report goes, only after the person's yes (src/lib/gap-reports.ts)
  if (j.gapReports != null && !/^https:\/\/[\w.-]+\/\S+$/.test(j.gapReports)) throw new Error('product.json: gapReports must be an https link')
  // where the weekly count goes (src/lib/live-count.ts): a random code made fresh each week and the version, nothing else
  if (j.liveCount != null && !/^https:\/\/[\w.-]+\/\S+$/.test(j.liveCount)) throw new Error('product.json: liveCount must be an https link')
  return { name: j.name, title: String(j.title || j.name), ...(j.repo ? { repo: j.repo } : {}), npm: j.npm, port: Number(j.port) || 4517, tagline: String(j.tagline || ''), formerly: j.formerly ? String(j.formerly) : undefined, ...(j.setup ? { setup: String(j.setup) } : {}), ...(j.install ? { install: String(j.install) } : {}), ...(j.releases ? { releases: String(j.releases) } : {}), ...(j.source ? { source: String(j.source) } : {}), ...(j.gapReports ? { gapReports: String(j.gapReports) } : {}), ...(j.liveCount ? { liveCount: String(j.liveCount) } : {}) }
}

export const PRODUCT = readProduct()

/**
 * The one line people paste into the Claude app (or Claude Code) to set it up: product.json "setup" is a link on the
 * owner's site that sends Claude to the newest release's own SETUP.md.
 */
export const SETUP_PROMPT = (p: Product = PRODUCT) => `Go to ${p.setup ?? `${p.source}/blob/main/SETUP.md`} and follow the instructions.`

/**
 * What a person pastes in Terminal to set the product up, or to see how it is (his words, 28 Nov 2026: "cant it work
 * without them typing alfred"). The `<name>` command setup links is an extra nothing ever tells them about.
 */
export const RUN = (p: Product = PRODUCT) => `curl -fsSL ${p.install} | bash`

/** The same for one job on a Mac where it is set up (`${CLI()} link`): the version in use, so it works offline too. */
export const CLI = (p: Product = PRODUCT) => `~/.${p.name}/current/bin/cli`

/**
 * How Claude runs the product's command in one of his Claude Code chats: the version in use, by its full path (the
 * `<name>` command may not be on PATH, and nothing depends on it). Without an installed folder: the usual place.
 */
export function cliPath(appDir: string, home = process.env.HOME ?? '', p: Product = PRODUCT, platform: NodeJS.Platform = process.platform): string {
  // Windows: the launcher by its full path (Git Bash, PowerShell and cmd all run it so), quoted when it holds a space
  if (platform === 'win32') { const f = win32.join(appDir || win32.join(home || homedir(), `.${p.name}`), 'current', 'bin', `${p.name}.cmd`); return /\s/.test(f) ? `"${f}"` : f }
  if (!appDir) return CLI(p)
  const cli = `${appDir}/current/bin/cli`
  const short = tilde(cli, home)
  return short !== cli ? short : cli.includes(' ') ? `'${cli}'` : cli
}

/** Where it installs on a person's Mac: ~/.<name> (override: <NAME>_HOME, used by the sandbox). */
export function appDir(p: Product = PRODUCT, env = process.env, home = homedir()): string {
  return env[`${p.name.toUpperCase().replace(/-/g, '_')}_HOME`] || join(home, `.${p.name}`)
}
