// Bruce's own browser on each system: where Playwright's Chrome for Testing is, what it tells websites it runs on,
// and how its processes are recognised (Windows quotes a profile folder with a space in it).

import test from 'node:test'
import assert from 'node:assert/strict'
import { join, win32, posix } from 'node:path'
import { browsersPath, findChrome, chromeArgs, isOurChrome } from '../src/lib/agent-chrome.ts'

test('Playwright\'s folder: Library/Caches on a Mac, AppData\\Local on Windows; its own setting first', () => {
  assert.equal(browsersPath({}, '/Users/sam', 'darwin'), posix.join('/Users/sam', 'Library', 'Caches', 'ms-playwright'))
  assert.equal(browsersPath({ LOCALAPPDATA: 'C:\\Users\\Sam\\AppData\\Local' }, 'C:\\Users\\Sam', 'win32'), win32.join('C:\\Users\\Sam\\AppData\\Local', 'ms-playwright'))
  assert.equal(browsersPath({}, 'C:\\Users\\Sam', 'win32'), win32.join('C:\\Users\\Sam', 'AppData', 'Local', 'ms-playwright'))
  assert.equal(browsersPath({ PLAYWRIGHT_BROWSERS_PATH: 'D:\\pw' }, 'C:\\Users\\Sam', 'win32'), 'D:\\pw')
})

test('Chrome for Testing is found in Playwright\'s Windows folder, the newest first', () => {
  const dir = 'C:\\pw'
  const have = new Set([win32.join(dir, 'chromium-1100', 'chrome-win', 'chrome.exe'), win32.join(dir, 'chromium-1200', 'chrome-win64', 'chrome.exe')])
  const names = ['chromium-1100', 'chromium-1200', 'ffmpeg-1010']
  assert.equal(findChrome('', dir, p => have.has(p), 'win32', () => names), win32.join(dir, 'chromium-1200', 'chrome-win64', 'chrome.exe'))
  assert.equal(findChrome('', dir, () => false, 'win32', () => names), '')
})

test('it tells websites the system it really runs on', () => {
  const ua = (platform: NodeJS.Platform) => chromeArgs({ profile: 'p', major: '140', mode: 'hidden', port: 9333 }, platform).find(a => a.startsWith('--user-agent='))!
  assert.match(ua('darwin'), /Macintosh/)
  assert.match(ua('win32'), /Windows NT 10\.0; Win64; x64/)
  assert.ok(!chromeArgs({ profile: 'p', mode: 'hidden', port: 9333 }, 'win32').includes('--use-mock-keychain'))
})

test('its processes are recognised by its profile, quoted or not, and never another profile\'s', () => {
  const exe = 'C:\\Users\\Sam\\AppData\\Local\\ms-playwright\\chromium-1200\\chrome-win64\\chrome.exe'
  const profile = 'C:\\Users\\Sam Rao\\.bruce\\state\\browser-profile'
  assert.ok(isOurChrome(`"${exe}" "--user-data-dir=${profile}" --headless about:blank`, profile))
  assert.ok(isOurChrome(`/x/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing --user-data-dir=/u/p --headless`, '/u/p'))
  assert.ok(!isOurChrome(`"${exe}" "--user-data-dir=${profile}-old" --headless`, profile))
  assert.ok(!isOurChrome(`"${exe}" --type=renderer "--user-data-dir=${profile}"`, profile))
  assert.ok(!isOurChrome(`"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" "--user-data-dir=${profile}"`, profile))
})
