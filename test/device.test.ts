import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MIN_WINDOWS_BUILD, deviceWord, macosVersion, windowsBuild } from '../src/platform/device.ts'

test('the computer is a Mac on macOS and a PC on Windows', () => {
  assert.equal(deviceWord('darwin'), 'Mac')
  assert.equal(deviceWord('win32'), 'PC')
})

test('the Windows build is read from the system release, and is 0 elsewhere', () => {
  assert.equal(windowsBuild('win32', '10.0.26300'), 26300)
  assert.equal(windowsBuild('win32', 'garbage'), 0)
  assert.equal(windowsBuild('darwin', '25.0.0'), 0)
  if (process.platform === 'win32') assert.ok(windowsBuild() >= MIN_WINDOWS_BUILD)
})

test('the macOS version reads on a Mac and is empty elsewhere', () => {
  assert.equal(macosVersion('win32'), '')
  if (process.platform === 'darwin') assert.match(macosVersion(), /^\d{1,2}(\.\d{1,2}){0,2}$/)
})
