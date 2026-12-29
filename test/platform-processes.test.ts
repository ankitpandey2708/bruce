import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { isAlive, listenerPids, parseCim, processCommand, processList, processListAsync } from '../src/platform/processes.ts'

test('parseCim reads the Windows process table, with the image name when the command line is hidden', () => {
  const rows = parseCim(JSON.stringify([
    { ProcessId: 4, ParentProcessId: 0, CommandLine: null, Name: 'System' },
    { ProcessId: 812, ParentProcessId: 640, CommandLine: '"C:\\Program Files\\nodejs\\node.exe" src/bridge.ts', Name: 'node.exe' },
  ]))
  assert.deepEqual(rows, [
    { pid: 4, ppid: 0, command: 'System' },
    { pid: 812, ppid: 640, command: '"C:\\Program Files\\nodejs\\node.exe" src/bridge.ts' },
  ])
})

test('parseCim takes the single object PowerShell prints for a table of one', () => {
  assert.deepEqual(parseCim('{"ProcessId":7,"ParentProcessId":1,"CommandLine":"x.exe","Name":"x.exe"}'), [{ pid: 7, ppid: 1, command: 'x.exe' }])
})

test('parseCim gives nothing for output that is not the table', () => {
  assert.deepEqual(parseCim(''), [])
  assert.deepEqual(parseCim('Get-CimInstance : Access denied'), [])
})

test('processList finds this very process, with its parent and its command line', () => {
  const rows = processList()
  assert.ok(rows, 'the process table could not be read')
  const me = rows.find(r => r.pid === process.pid)
  assert.ok(me, 'this process is not in the table')
  assert.equal(me.ppid, process.ppid)
  assert.match(me.command, /node/i)
})

test('processCommand gives the command line of one process, and null for one that is gone', () => {
  assert.match(processCommand(process.pid) ?? '', /platform-processes\.test\.ts/)
  assert.equal(processCommand(2 ** 22 + 12345), null)
})

test('listenerPids names the process that listens on a port', async () => {
  const srv = createServer().listen(0, '127.0.0.1')
  await new Promise(r => srv.once('listening', r))
  try {
    const port = (srv.address() as { port: number }).port
    assert.deepEqual(listenerPids(port), [process.pid])
  } finally {
    srv.close()
  }
})

test('isAlive is true for this process and false for one that is gone', () => {
  assert.equal(isAlive(process.pid), true)
  assert.equal(isAlive(2 ** 22 + 12345), false)
})

test('processListAsync reads the same table without blocking', async () => {
  const rows = await processListAsync()
  assert.ok(rows?.some(r => r.pid === process.pid && r.ppid === process.ppid))
})
