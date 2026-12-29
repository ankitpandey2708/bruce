import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { linkTarget, removeLink, setLink } from '../src/platform/links.ts'
import { lastPart } from '../src/platform/pathText.ts'

test('current and previous switch between versions; removing a link keeps the version; a real folder is never removed', () => {
  const app = mkdtempSync(join(tmpdir(), 'bruce-links-'))
  try {
    for (const v of ['0.8.0', '0.8.1']) { mkdirSync(join(app, 'versions', v), { recursive: true }); writeFileSync(join(app, 'versions', v, 'v.txt'), v) }
    const cur = join(app, 'current'), prev = join(app, 'previous')
    assert.equal(linkTarget(cur), null)
    setLink(cur, 'versions/0.8.0')
    assert.equal(readFileSync(join(cur, 'v.txt'), 'utf8'), '0.8.0')
    setLink(prev, linkTarget(cur)!)
    setLink(cur, 'versions/0.8.1')
    assert.equal(readFileSync(join(cur, 'v.txt'), 'utf8'), '0.8.1')
    assert.equal(readFileSync(join(prev, 'v.txt'), 'utf8'), '0.8.0')
    assert.equal(lastPart(linkTarget(cur)!), '0.8.1')
    assert.equal(lastPart(linkTarget(prev)!), '0.8.0')
    removeLink(prev)
    assert.equal(existsSync(prev), false)
    assert.equal(readFileSync(join(app, 'versions', '0.8.0', 'v.txt'), 'utf8'), '0.8.0')
    removeLink(prev) // nothing there: no error
    assert.throws(() => removeLink(join(app, 'versions')), /not a link/)
    assert.equal(existsSync(join(app, 'versions', '0.8.1', 'v.txt')), true)
  } finally {
    for (const l of ['current', 'previous']) try { removeLink(join(app, l)) } catch {}
    rmSync(app, { recursive: true, force: true })
  }
})

test('a version without its own config.env reads the installed product\'s one (Windows has no file links)', async () => {
  const { configFile } = await import('../src/lib/paths.ts')
  const app = mkdtempSync(join(tmpdir(), 'bruce-conf-'))
  try {
    const v = join(app, 'versions', '0.8.1'); mkdirSync(v, { recursive: true })
    assert.equal(configFile(v, {}), join(v, 'config.env')) // nothing anywhere: its own place (setup writes it there)
    writeFileSync(join(app, 'config.env'), 'X=1\n')
    assert.equal(configFile(v, {}), join(app, 'config.env'))
    writeFileSync(join(v, 'config.env'), 'X=2\n')
    assert.equal(configFile(v, {}), join(v, 'config.env')) // its own (a link on macOS) wins
    assert.equal(configFile(v, { CLAUDE_WA_CONFIG: 'elsewhere' }), 'elsewhere')
    const kit = join(app, 'kit'); mkdirSync(kit) // an unzipped kit, not under versions/: never the folder above
    assert.equal(configFile(kit, {}), join(kit, 'config.env'))
  } finally { rmSync(app, { recursive: true, force: true }) }
})
