import { expect, test } from 'claude-code/testing'
import { findRequestId, noteSeen, resetSeen } from './origin'

test('origin: a row is matched to its on-screen requestId by uuid, then by text', async () => {
  resetSeen()
  noteSeen('msg-1', 'A: redis or memory?   B: log level?')
  noteSeen('msg-2', 'something else entirely, long enough to count')
  expect(findRequestId('msg-2', '')).toBe('msg-2')
  expect(findRequestId('a1', 'a: redis or memory? b: log level?')).toBe('msg-1')
  // a merged row starts with the screen block's text
  expect(findRequestId('x', 'a: redis or memory? b: log level? and more text after')).toBe('msg-1')
  expect(findRequestId('x', 'nothing like it at all')).toBeNull()
  expect(findRequestId('', 'short')).toBeNull()
})
