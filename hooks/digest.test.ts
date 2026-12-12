import { expect, test } from 'claude-code/testing'
import {
  buildDigest,
  dropPartialFirstLine,
  freshnessKey,
  hasActivitySincePrompt,
  parseTranscript,
} from './digest'

const line = (o: unknown): string => JSON.stringify(o)
const human = (uuid: string, text: string) =>
  line({ type: 'user', uuid, message: { role: 'user', content: text } })
const claude = (uuid: string, ...texts: string[]) =>
  line({
    type: 'assistant',
    uuid,
    message: { content: [...texts.map(text => ({ type: 'text', text })), { type: 'tool_use', id: 't' }] },
  })

const RAW = [
  human('u1', 'Please add caching'),
  claude('a1', 'Looking at it.'),
  line({ type: 'user', uuid: 'r1', message: { content: [{ type: 'tool_result', content: 'big output' }] } }),
  claude('a2', 'Which cache do you want, D1 or D2?'),
  line({ type: 'user', uuid: 'm1', isMeta: true, message: { content: 'meta' } }),
  line({ type: 'user', uuid: 'c1', message: { content: '<command-name>/x</command-name>' } }),
  'not json',
  human('u2', 'D2 please'),
  claude('a3', 'Done with D2.'),
].join('\n')

test('parseTranscript keeps only human prompts and assistant prose, merging consecutive prose', async () => {
  const rows = parseTranscript(RAW)
  expect(rows.map(r => `${r.role}:${r.uuid}`)).toEqual(['user:u1', 'assistant:a2', 'user:u2', 'assistant:a3'])
  expect(rows[1]?.text).toBe('Looking at it.\n\nWhich cache do you want, D1 or D2?')
  expect(JSON.stringify(rows)).not.toContain('big output')
})

test('buildDigest numbers rows, marks the latest human prompt and keeps the newest under the cap', async () => {
  const rows = parseTranscript(RAW)
  const d = buildDigest(rows, 100000)
  expect(d.rows.length).toBe(4)
  expect(d.lastHumanRow).toBe(3)
  expect(d.text).toContain('[#3 USER] (latest human prompt)')
  expect(d.text).toContain('[#4 CLAUDE]')
  expect(d.isTruncated).toBe(false)

  const long = Array.from({ length: 50 }, (_, i) => ({ role: 'user' as const, text: 'x'.repeat(500), uuid: `u${i}` }))
  const small = buildDigest(long, 3000)
  expect(small.isTruncated).toBe(true)
  expect(small.rows.length).toBeLessThan(50)
  expect(small.rows[small.rows.length - 1]?.uuid).toBe('u49')
  expect(small.text.startsWith('[#1 USER]')).toBe(true)
})

test('freshness key, activity flag and partial-line handling', async () => {
  const rows = parseTranscript(RAW)
  expect(freshnessKey(rows)).toBe('a3')
  expect(hasActivitySincePrompt(rows)).toBe(true)
  expect(hasActivitySincePrompt(rows.slice(0, 3))).toBe(false)
  expect(freshnessKey([])).toBe('')
  expect(dropPartialFirstLine('half\nwhole\n', false)).toBe('whole\n')
  expect(dropPartialFirstLine('whole\n', true)).toBe('whole\n')
})

test('queued human prompts and pasted-content prompts are kept; wrappers dropped', () => {
  const queued = (uuid: string, prompt: string, kind = 'human') =>
    line({
      type: 'attachment',
      uuid,
      attachment: { type: 'queued_command', prompt, origin: { kind }, commandMode: 'prompt' },
    })
  const rows = parseTranscript(
    [
      claude('a1', 'Shall I keep the caffeinate process?'),
      queued('q1', 'caffeinate process already runs, go on'),
      queued('q2', '<task-notification>done</task-notification>', 'task-notification'),
      queued('q3', '<task-notification>done</task-notification>'),
      human('u2', '  <pasted_content id="308d"> git clone https://x/demo-repo'),
      human('u3', '<div>fix this html</div>'),
      human('u4', '<system-reminder>x</system-reminder>'),
    ].join('\n'),
  )
  expect(rows.map(r => r.role)).toEqual(['assistant', 'user', 'user', 'user'])
  expect(rows[1]?.text).toBe('caffeinate process already runs, go on')
  expect(rows[2]?.text).toContain('git clone https://x/demo-repo')
  expect(rows[3]?.text).toBe('<div>fix this html</div>')
})
