import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { jobFor, serviceEnv, updateJobFor } from '../scripts/kit-config.ts'
import { peopleJob } from '../src/lib/people-job.ts'
import { launchdPlist, serviceFiles, taskXml, type ServiceJob } from '../src/platform/services.ts'
import { CONF, neutral } from './services-fixture.ts'

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`fixtures/launchd/${name}.plist`, import.meta.url)), 'utf8')

for (const k of ['bridge', 'session', 'history', 'browser'] as const) {
  test(`the ${k} launchd file is the same as before the move to shared jobs`, () => {
    assert.equal(neutral(launchdPlist(jobFor(k, CONF, 'darwin'))), fixture(k))
  })
}

test('the nightly people-notes launchd file is the same as before the move to shared jobs', () => {
  assert.equal(neutral(launchdPlist(peopleJob(CONF, serviceEnv(CONF)))), fixture('people'))
})

const WIN = { node: 'C:\\Program Files\\nodejs\\node.exe', kitDir: 'C:\\Users\\sam\\.bruce\\current', jobFile: 'C:\\Users\\sam\\.bruce\\launchd\\local.bruce.bridge.job.json', user: 'PC\\sam' }
const always: ServiceJob = { label: 'local.bruce.bridge', program: ['node', 'src/bridge.ts'], atLoad: true, keepAlive: true, throttle: 10 }

test('a Windows task starts at sign-in, through the supervisor, with no window', () => {
  const x = taskXml(always, WIN)
  assert.match(x, /<LogonTrigger><Enabled>true<\/Enabled><UserId>PC\\sam<\/UserId><\/LogonTrigger>/)
  assert.doesNotMatch(x, /CalendarTrigger/)
  assert.match(x, /<Command>[^<]*\\System32\\conhost\.exe<\/Command>/)
  assert.match(x, /<Arguments>--headless "C:\\Program Files\\nodejs\\node\.exe" "C:\\Users\\sam\\\.bruce\\current\\scripts\\supervise\.ts" "C:\\Users\\sam\\\.bruce\\launchd\\local\.bruce\.bridge\.job\.json"<\/Arguments>/)
  assert.match(x, /<WorkingDirectory>C:\\Users\\sam\\\.bruce\\current<\/WorkingDirectory>/)
  assert.match(x, /<LogonType>InteractiveToken<\/LogonType>/)
  assert.match(x, /<RunLevel>LeastPrivilege<\/RunLevel>/)
  assert.match(x, /<MultipleInstancesPolicy>IgnoreNew<\/MultipleInstancesPolicy>/)
  assert.match(x, /<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/) // runs for as long as it likes
  assert.match(x, /<DisallowStartIfOnBatteries>false<\/DisallowStartIfOnBatteries>/)
  assert.match(x, /<StopIfGoingOnBatteries>false<\/StopIfGoingOnBatteries>/)
  assert.match(x, /<Hidden>true<\/Hidden>/)
  assert.match(x, /<RestartOnFailure><Interval>PT1M<\/Interval><Count>999<\/Count><\/RestartOnFailure>/)
})

test('a nightly Windows task runs at its time, and later when the PC was off or asleep then', () => {
  const x = taskXml({ label: 'local.bruce.people', program: ['node', 'scripts/people.ts', 'refresh'], daily: { hour: 2, minute: 30 }, background: true }, { ...WIN, jobFile: 'j.json' })
  assert.match(x, /<CalendarTrigger><StartBoundary>2026-01-01T02:30:00<\/StartBoundary><Enabled>true<\/Enabled><ScheduleByDay><DaysInterval>1<\/DaysInterval><\/ScheduleByDay><\/CalendarTrigger>/)
  assert.doesNotMatch(x, /LogonTrigger/)
  assert.match(x, /<StartWhenAvailable>true<\/StartWhenAvailable>/)
})

test('a Windows task escapes what XML would misread', () => {
  const x = taskXml({ ...always, note: 'Tom & Jerry <3' }, { ...WIN, kitDir: 'C:\\A&B' })
  assert.match(x, /<Description>Tom &amp; Jerry &lt;3<\/Description>/)
  assert.match(x, /<WorkingDirectory>C:\\A&amp;B<\/WorkingDirectory>/)
})

test('on Windows a job is two files: the task (UTF-16, as Task Scheduler reads it) and what the supervisor runs', () => {
  const job: ServiceJob = { ...always, cwd: 'C:\\kit', env: { A: '1' }, log: 'C:\\state\\bridge.log' }
  const files = serviceFiles(job, { node: WIN.node, kitDir: WIN.kitDir, dir: 'C:\\x\\launchd', user: 'PC\\sam', platform: 'win32' })
  assert.deepEqual(files.map(f => f[0].replace(/\\/g, '/')), ['C:/x/launchd/local.bruce.bridge.xml', 'C:/x/launchd/local.bruce.bridge.job.json'])
  const xml = files[0]![1] as Buffer
  assert.deepEqual([...xml.subarray(0, 2)], [0xff, 0xfe]) // UTF-16 LE byte order mark
  assert.match(xml.toString('utf16le'), /^\uFEFF<\?xml version="1\.0" encoding="UTF-16"\?>/)
  assert.deepEqual(JSON.parse(files[1]![1] as string), job)
})

test('on macOS a job is one launchd file', () => {
  const files = serviceFiles(always, { node: '/n', kitDir: '/k', dir: '/x/launchd', platform: 'darwin' })
  assert.deepEqual(files.map(f => f[0].replace(/\\/g, '/')), ['/x/launchd/local.bruce.bridge.plist'])
  assert.equal(files[0]![1], launchdPlist(always))
})

test('the bridge job says how to ask it to stop: its own API with its token (launchd\'s file is unchanged by it)', () => {
  const j = jobFor('bridge', CONF, 'win32')
  const s = j.stop as { url: string; tokenFile: string }
  assert.deepEqual({ ...s, tokenFile: s.tokenFile.replace(/\\/g, '/') }, { url: 'http://127.0.0.1:4517/stop', tokenFile: '/Users/sam/.bruce/state/token' })
  assert.doesNotMatch(launchdPlist(j), /stop/)
})

test('an hourly job: launchd at that minute; Task Scheduler every hour from that minute and at sign-in, never restarted on failure', () => {
  const j = { label: 'local.x.update', program: ['node', 'cli.ts', 'update', '--auto'], atLoad: true, hourly: { minute: 7 } }
  const p = launchdPlist(j)
  assert.match(p, /<key>StartCalendarInterval<\/key><dict><key>Minute<\/key><integer>7<\/integer><\/dict>/)
  assert.match(p, /<key>RunAtLoad<\/key><true\/>/)
  const x = taskXml(j, { node: 'C:\\n\\node.exe', kitDir: 'C:\\k', jobFile: 'C:\\k\\j.json', user: 'PC\\me' })
  assert.match(x, /<LogonTrigger>.*<\/LogonTrigger><TimeTrigger><Repetition><Interval>PT1H<\/Interval>.*<StartBoundary>2026-01-01T00:07:00<\/StartBoundary>/)
  assert.ok(!x.includes('RestartOnFailure'), 'a job that runs once is not restarted when it fails')
  assert.ok(taskXml({ ...j, hourly: undefined, keepAlive: true }, { node: 'n', kitDir: 'k', jobFile: 'j', user: 'u' }).includes('RestartOnFailure'))
})

test('the hourly update job (both systems): cli.ts update --auto, for this install\'s own folder and labels', () => {
  const j = updateJobFor({ ...CONF, APP_DIR: '/tmp/sandbox/.bruce', LABEL_PREFIX: 'test.bruce' }, { BRUCE_RELEASES: 'dir:/tmp/rel', BRUCE_SANDBOX: '/tmp/sandbox' })
  assert.equal(j.label, 'test.bruce.update')
  assert.deepEqual(j.program.slice(2).map(s => s.replace(/\\/g, '/')), ['update', '--auto'])
  assert.match(j.program[1]!.replace(/\\/g, '/'), /\/tmp\/sandbox\/\.bruce\/current\/bin\/cli\.ts$/)
  assert.equal(j.env?.BRUCE_HOME, '/tmp/sandbox/.bruce', 'never the usual ~/.bruce')
  assert.equal(j.env?.BRUCE_LABEL_PREFIX, 'test.bruce')
  assert.equal(j.env?.BRUCE_RELEASES, 'dir:/tmp/rel')
  assert.equal(j.env?.BRUCE_SANDBOX, '/tmp/sandbox')
  assert.equal(j.env?.CLAUDE_WA_SERVICE, undefined, 'not a service that restarts itself')
  assert.ok(j.atLoad && j.hourly)
})
