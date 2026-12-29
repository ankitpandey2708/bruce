import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isInside, lastPart, tilde, trimSep } from '../src/platform/pathText.ts'

test('trailing separators go, roots stay', () => {
  assert.equal(trimSep('/Users/sam/kit/', 'darwin'), '/Users/sam/kit')
  assert.equal(trimSep('/', 'darwin'), '/')
  assert.equal(trimSep('C:\\Users\\sam\\kit\\', 'win32'), 'C:\\Users\\sam\\kit')
  assert.equal(trimSep('C:\\', 'win32'), 'C:\\')
  assert.equal(trimSep('/a\\', 'darwin'), '/a\\') // on macOS a backslash is a character in a name
})

test('inside a folder: separator- and case-blind on Windows, exact on macOS, never a sibling with a longer name', () => {
  assert.equal(isInside('C:\\Users\\Sam\\x\\y.txt', 'c:/users/sam', 'win32'), true)
  assert.equal(isInside('C:\\Users\\Samuel\\y.txt', 'C:\\Users\\Sam', 'win32'), false)
  assert.equal(isInside('C:\\Users\\Sam', 'C:\\Users\\Sam\\', 'win32'), false)
  assert.equal(isInside('/Users/sam/a', '/Users/sam/', 'darwin'), true)
  assert.equal(isInside('/Users/Sam/a', '/Users/sam', 'darwin'), false)
  assert.equal(isInside('/Users/samuel/a', '/Users/sam', 'darwin'), false)
})

test('~ for paths under home, on each system', () => {
  assert.equal(tilde('/Users/sam/Documents', '/Users/sam', 'darwin'), '~/Documents')
  assert.equal(tilde('/Users/sam', '/Users/sam', 'darwin'), '~')
  assert.equal(tilde('/opt/x', '/Users/sam', 'darwin'), '/opt/x')
  assert.equal(tilde('C:\\Users\\Sam\\Documents', 'C:\\Users\\sam', 'win32'), '~\\Documents')
  assert.equal(tilde('D:\\x', 'C:\\Users\\sam', 'win32'), 'D:\\x')
  assert.equal(lastPart('C:\\addons\\my-addon\\', 'win32'), 'my-addon')
  assert.equal(lastPart('/addons/my-addon', 'darwin'), 'my-addon')
})
