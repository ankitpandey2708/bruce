// The updater in TypeScript (src/cli/update.ts), in a sandbox: version A installed (this checkout), version B built by
// scripts/pack.ts and offered from a folder. update fetches, checks, unpacks, tests and switches to B; rollback goes back
// to A and B is skipped from then on; a release whose file does not match its checksum is refused. No background jobs
// run in the sandbox (their labels are the test's own), so the switch writes the settings files and reads them back.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, appendFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { makeCtx, out } from '../src/cli/ctx.ts'
import { update, rollback } from '../src/cli/update.ts'
import { linkTarget, setLink, removeLink } from '../src/platform/links.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '')
const A = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string
const B = A.replace(/\d+$/, n => String(Number(n) + 1))

test('update switches to a newer release, rollback goes back and skips it, a bad checksum is refused', { timeout: 300_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'upd-')), app = join(dir, 'app'), rel = join(dir, 'releases'), claude = join(dir, 'claude')
  mkdirSync(join(app, 'versions'), { recursive: true }); mkdirSync(join(app, 'logs')); mkdirSync(join(app, 'state')); mkdirSync(claude); mkdirSync(join(dir, 'home'))
  try {
    // B, built as a release, offered from a folder
    const p = spawnSync(process.execPath, [join(ROOT, 'scripts', 'pack.ts')], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PACK_DIRTY: '1', PACK_OUT: rel, PACK_VERSION: B } })
    assert.equal(p.status, 0, p.stderr)
    writeFileSync(join(rel, 'releases.json'), JSON.stringify([{ version: B }]))
    // A is this checkout
    setLink(join(app, 'versions', A), ROOT)
    setLink(join(app, 'current'), join('versions', A))
    const linkModules = `node -e "require('fs').symlinkSync(process.argv[1], 'node_modules', 'junction')" "${join(ROOT, 'node_modules')}"`
    const env = {
      ...process.env, HOME: join(dir, 'home'), USERPROFILE: join(dir, 'home'), BRUCE_HOME: app, BRUCE_SANDBOX: dir, BRUCE_STANDIN: '1', BRUCE_PLAIN: '1', BRUCE_RELEASES: `dir:${rel}`,
      BRUCE_TMUX: `sbx-${process.pid}`, BRUCE_LABEL_PREFIX: `sbx.bruce.${process.pid}`, BRUCE_PORT: '47991', BRUCE_PREPARE_CMD: linkModules,
      BRUCE_UPDATE_WAIT: '0 1', CLAUDE_CONFIG_DIR: claude,
    }
    const said: string[] = []
    const o = { ...out(makeCtx(env)), say: (s: string) => { said.push(s) } } as ReturnType<typeof out>
    const ctx = () => makeCtx(env, basename(linkTarget(join(app, 'current')) ?? '') === A ? ROOT : join(app, 'versions', B))

    assert.equal(await update(ctx(), o, ['--check']), 0)
    assert.equal(said.pop(), `newer ${B}`)
    const code = await update(ctx(), o, [])
    const sc = join(app, 'logs', `start-check-${B}.log`)
    assert.equal(code, 0, `${said.join('\n')}\n${readFileSync(join(app, 'logs', 'bruce.log'), 'utf8')}\n${existsSync(sc) ? readFileSync(sc, 'utf8') : ''}`)
    assert.equal(said.at(-1), `Updated to ${B}.`)
    assert.equal(basename(linkTarget(join(app, 'current'))!), B)
    assert.equal(basename(linkTarget(join(app, 'previous'))!), A)
    assert.ok(!existsSync(join(app, 'versions', B, 'test')), 'the release is the built one')
    const st = JSON.parse(readFileSync(join(app, 'install-state.json'), 'utf8'))
    assert.equal(st.installed, B); assert.match(st.last_result, new RegExp(`updated ${A} -> ${B}`))

    // back: B is skipped from then on
    assert.equal(await rollback(ctx(), o), 0)
    assert.equal(said.at(-1), `Went back: ${B} -> ${A}. ${B} will be skipped by updates.`)
    assert.equal(basename(linkTarget(join(app, 'current'))!), A)
    assert.equal(await update(ctx(), o, ['--check']), 0)
    assert.equal(said.pop(), `skipped ${B}`)

    // a release whose file does not match its checksum: nothing changes
    writeFileSync(join(app, 'install-state.json'), JSON.stringify({}))
    rmSync(join(app, 'versions', B), { recursive: true, force: true })
    appendFileSync(join(rel, `bruce-${B}.tgz`), 'x')
    assert.equal(await update(ctx(), o, []), 1)
    assert.match(said.at(-1)!, new RegExp(`Could not get ${B}; still on ${A}`))
    assert.equal(basename(linkTarget(join(app, 'current'))!), A)
    assert.ok(!existsSync(join(app, '.update-lock')), 'the lock is let go')
  } finally {
    for (const l of ['current', 'previous', join('versions', A)]) try { removeLink(join(app, l)) } catch {}
    try { removeLink(join(app, 'versions', B, 'node_modules')) } catch {}
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
})
