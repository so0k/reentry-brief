import { expect, test } from 'claude-code/testing'
import { buildDigest } from './digest'
import { buildBriefing, buildItems } from './player'
import { SUMMARY_SCHEMA, SYSTEM, askBriefer, buildAskPrompt, buildPrompt, failureLogLine, failureText, fallbackSummary, heardItems, looksCutOff, parseSummary, pickPrevious, previousSection, summarize, usageText } from './summarize'

const rows = [
  { role: 'user' as const, text: 'Add caching', uuid: 'u1' },
  { role: 'assistant' as const, text: 'Choose D1 (redis) or D2 (memory). I recommend D2.', uuid: 'a1' },
]
const digest = buildDigest(rows, 10000)

const GOOD = JSON.stringify({
  headline: 'One decision is waiting.',
  questions: [{ label: 'Cache', firstRow: 2, latestRow: 2, script: 'Pick redis or in-memory.' }],
  updates: 'Nothing else changed.',
})

test('parseSummary accepts fenced json and clamps rows', async () => {
  const s = parseSummary('```json\n' + GOOD + '\n```', 2)
  expect(s?.questions.length).toBe(1)
  const wild = parseSummary(
    JSON.stringify({ headline: 'h', updates: '', questions: [{ label: '', firstRow: 99, latestRow: -4, script: 's' }] }),
    2,
  )
  expect(wild?.questions[0]?.firstRow).toBe(2)
  expect(wild?.questions[0]?.latestRow).toBe(2)
  expect(wild?.questions[0]?.label).toBe('Question 1')
})

test('parseSummary rejects unusable replies', async () => {
  expect(parseSummary('nope', 2)).toBeNull()
  expect(parseSummary('{"headline":"h"}', 2)).toBeNull()
  expect(parseSummary('{"headline":"","updates":"","questions":[]}', 2)).toBeNull()
  expect(parseSummary('{"headline":"h","updates":"","questions":[{"script":"  "}]}', 2)?.questions).toEqual([])
})

// The test `$` carries no model noun of its own; summarize takes just `{ model }`,
// so a stand-in answers here (the full flow is stubbed with on(...) in flow.test.tsx).
test('summarize uses a stubbed model', async () => {
  let sent = ''
  const fake = {
    model: {
      complete: async (req: { prompt: string | readonly { text: string }[] }) => {
        sent = typeof req.prompt === 'string' ? req.prompt : req.prompt.map(p => p.text).join('')
        return { isAnswered: true as const, text: GOOD }
      },
    },
  }
  const ok = await summarize(fake, digest, 'haiku')
  expect(ok.isFallback).toBe(false)
  expect(sent).toContain('[#2 CLAUDE]')
  expect(buildPrompt(digest)).toContain('[#2 CLAUDE]')
  const items = buildItems(ok.summary, digest)
  expect(items.map(i => i.kind)).toEqual(['headline', 'question', 'updates'])
  expect(items[1]?.excerpt).toContain('D2 (memory)')
  expect(items[0]?.script).toBe('One decision is waiting.')
})

test('summarize falls back to the last Claude message', async () => {
  const failing = { model: { complete: async () => ({ isAnswered: false as const, reason: 'api-error' }) } }
  const throwing = { model: { complete: async () => { throw new Error('refused') } } }
  for (const fake of [failing, throwing]) {
    const out = await summarize(fake, digest, 'haiku')
    expect(out.isFallback).toBe(true)
    expect(out.summary.updates).toContain('I recommend D2')
  }
  expect(fallbackSummary(digest).questions).toEqual([])
})

const carryRows = [
  { role: 'user' as const, text: 'Add caching and logging', uuid: 'u1' },
  { role: 'assistant' as const, text: 'A: redis or memory? B: log level?', uuid: 'a1' },
  { role: 'user' as const, text: 'B: info', uuid: 'u2' },
  { role: 'assistant' as const, text: 'Still need A.', uuid: 'a2' },
  { role: 'user' as const, text: 'rename the util file', uuid: 'u3' },
  { role: 'assistant' as const, text: 'Renamed.', uuid: 'a3' },
]
const carryRoles = carryRows.map(r => r.role)

test('checkInsWaiting is clamped to the prompts that came after the question; new fields default', async () => {
  const mk = (q: Record<string, unknown>) =>
    JSON.stringify({ headline: 'h', updates: '', questions: [{ label: 'L', firstRow: 2, latestRow: 4, script: 's', ...q }] })
  const two = parseSummary(mk({ checkInsWaiting: 2, isInDialog: true }), 6, carryRoles)
  expect(two?.questions[0]?.checkInsWaiting).toBe(2)
  expect(two?.questions[0]?.isInDialog).toBe(true)
  expect(parseSummary(mk({ checkInsWaiting: 9 }), 6, carryRoles)?.questions[0]?.checkInsWaiting).toBe(2)
  const bad = parseSummary(mk({ checkInsWaiting: 'many', isInDialog: 'yes' }), 6, carryRoles)
  expect(bad?.questions[0]?.checkInsWaiting).toBe(0)
  expect(bad?.questions[0]?.isInDialog).toBe(false)
  expect(parseSummary(mk({ checkInsWaiting: -3 }), 6, carryRoles)?.questions[0]?.checkInsWaiting).toBe(0)
})

test('schema has additionalProperties:false on every object and requires the new fields', async () => {
  const objects: Record<string, unknown>[] = []
  const walk = (n: unknown): void => {
    if (typeof n !== 'object' || n === null) return
    const o = n as Record<string, unknown>
    if (o.type === 'object') objects.push(o)
    Object.values(o).forEach(walk)
  }
  walk(SUMMARY_SCHEMA)
  expect(objects.length).toBe(2)
  for (const o of objects) expect(o.additionalProperties).toBe(false)
  const item = (SUMMARY_SCHEMA.properties.questions.items.required as readonly string[])
  expect(item).toContain('checkInsWaiting')
  expect(item).toContain('isInDialog')
})

test('buildPrompt carries the open dialog only when one is given', async () => {
  const d = buildDigest(carryRows, 10000)
  const dialog = { toolUseId: 't1', questions: [{ header: 'Log', question: 'Which level?', options: ['info', 'debug'] }] }
  expect(buildPrompt(d, dialog)).toContain('Open dialog')
  expect(buildPrompt(d, dialog)).toContain('info | debug')
  expect(buildPrompt(d)).not.toContain('Open dialog')
})

test('isInDialog is forced false when no dialog was supplied', async () => {
  const reply = JSON.stringify({
    headline: 'h',
    updates: '',
    questions: [{ label: 'Q', firstRow: 2, latestRow: 2, checkInsWaiting: 0, isInDialog: true, script: 'Pick one.' }],
  })
  const fake = { model: { complete: async () => ({ isAnswered: true as const, text: reply }) } }
  const none = await summarize(fake, digest, 'haiku')
  expect(none.summary.questions[0]?.isInDialog).toBe(false)
  const withDialog = await summarize(fake, digest, 'haiku', undefined, {
    toolUseId: 't',
    questions: [{ header: 'H', question: 'Which?', options: ['a'] }],
  })
  expect(withDialog.summary.questions[0]?.isInDialog).toBe(true)
  expect(parseSummary(reply, 6, undefined, false)?.questions[0]?.isInDialog).toBe(false)
})

test('previousSection gives what was heard of the last briefing and where it stopped', async () => {
  const more = [...rows, { role: 'user' as const, text: 'Go with D2', uuid: 'u2' }, { role: 'assistant' as const, text: 'Done.', uuid: 'a2' }]
  const d = buildDigest(more, 10000)
  const summary = parseSummary(GOOD, 2)
  if (summary === null) throw new Error('no summary')
  const built = buildBriefing('p1', 'a1', summary, digest, false)
  // nothing heard (and not the legacy last-played one): nothing to skip
  expect(previousSection(built, d)).toBe('')
  const prev = { ...built, heard: [0, 1, 2] }
  const section = previousSection(prev, d)
  expect(section).toContain('Previous briefing')
  expect(section).toContain('up to row #2')
  expect(section).toContain('Question "Cache": Pick redis or in-memory.')
  expect(section).toContain('Updates: Nothing else changed.')
  expect(section).not.toContain('Question 1 of 1')
  expect(section).not.toContain('Meanwhile.')
  expect(buildPrompt(d, null, prev)).toContain('Previous briefing')
  expect(buildPrompt(d)).not.toContain('Previous briefing')
  expect(previousSection({ ...prev, isFallback: true }, d)).toBe('')
  expect(previousSection({ ...prev, key: 'gone' }, d)).toContain('not known')
  // only the heard items: the question was skipped
  const partial = previousSection({ ...built, heard: [0, 2] }, d)
  expect(partial).toContain('Headline:')
  expect(partial).toContain('Updates:')
  expect(partial).not.toContain('Cache')
  // a briefing stored before 0.7.0 counts as heard when it is the one last played
  expect(heardItems(built, 'a1|')).toEqual([0, 1, 2])
  expect(heardItems(built, 'other|')).toEqual([])
  // follow-ups asked about it count as said too
  expect(previousSection({ ...prev, qa: [{ question: 'Why D2?', answer: 'No server to run.', at: 1 }] }, d)).toContain('The user asked: Why D2?')
})

test('pickPrevious: the newest heard briefing of an earlier point', async () => {
  const summary = parseSummary(GOOD, 2)
  if (summary === null) throw new Error('no summary')
  const b = (id: string, key: string) => buildBriefing(id, key, summary, digest, false)
  const list = [{ ...b('x1', 'k1'), heard: [0] }, b('x2', 'k2'), { ...b('x3', 'k3'), heard: [1] }]
  expect(pickPrevious(list, 'k4')?.id).toBe('x3')
  expect(pickPrevious(list, 'k3')?.id).toBe('x1') // same point is skipped; x2 was never heard
  expect(pickPrevious([b('x2', 'k2')], 'k4')).toBeNull()
  expect(pickPrevious([{ ...b('x5', 'k5'), heard: [0], isFallback: true }], 'k4')).toBeNull()
})

test('ask: the conversation is a cached block first, then briefing, thread and question; usage is told', async () => {
  const summary = parseSummary(GOOD, 2)
  if (summary === null) throw new Error('no summary')
  const b = { ...buildBriefing('p1', 'a1', summary, digest, false), qa: [{ question: 'First?', answer: 'First answer.', at: 1 }] }
  const blocks = buildAskPrompt(digest, b, ' How does redis help? ')
  expect(blocks[0]?.cache).toBe(true)
  expect(blocks[0]?.text).toContain('[#2 CLAUDE]')
  expect(blocks[1]?.text).toContain('Pick redis or in-memory.')
  expect(blocks[1]?.text).toContain('Q: First?\nA: First answer.')
  expect(blocks[1]?.text).toMatch(/The user's question: How does redis help\?$/)
  const usage = { input_tokens: 200, output_tokens: 150, cache_read_input_tokens: 12000, cache_creation_input_tokens: 0 }
  const fake = { model: { complete: async () => ({ isAnswered: true as const, text: ' It keeps the cache across restarts. ', usage }) } }
  const got = await askBriefer(fake, digest, 'haiku', b, 'Why?')
  expect(got).toEqual({ answer: 'It keeps the cache across restarts.', usage, isError: false })
  expect(usageText(usage)).toBe('context 12k tokens (12k cached) \u00b7 150 out')
  const none = { model: { complete: async () => ({ isAnswered: false as const, reason: 'api-error' }) } }
  expect((await askBriefer(none, digest, 'haiku', b, 'Why?')).isError).toBe(true)
})

test('the briefer prompt forbids the phrases the user found noise: still open, check-in age, yes or no', () => {
  // The prompt may only name these as banned ("never ..."), never ask for them.
  expect(SYSTEM).not.toContain('say it is still open from the last briefing')
  expect(SYSTEM).not.toContain('first raised three check-ins ago, still unanswered')
  expect(SYSTEM).not.toContain('exactly what answer is needed')
  expect(SYSTEM).toContain('Do not say it is still open, carried over, or from a previous briefing')
  expect(SYSTEM).toContain('Never mention how long a question has waited')
  expect(SYSTEM).toContain('never "needs a yes or no"')
})

// ---- the failure record of a fallback (why the summary is unavailable) -------------

const fakeReply = (out: unknown) => ({ model: { complete: async () => out as never } })
const U = (output: number) => ({ input_tokens: 10, output_tokens: output, cache_read_input_tokens: 20, cache_creation_input_tokens: 30 })

test('failure: an API error keeps status, error, usage and model', async () => {
  const out = await summarize(fakeReply({ isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: U(0), model: 'claude-haiku-x' }), digest, 'haiku')
  expect(out.isFallback).toBe(true)
  expect(out.failure).toEqual({
    kind: 'api-error', status: 529, error: 'overloaded', usage: U(0), model: 'claude-haiku-x', maxTokens: 32000, digestChars: digest.text.length,
  })
  expect(failureText(out.failure)).toBe('API error 529 (overloaded)')
  const none = await summarize(fakeReply({ isAnswered: false, reason: 'api-error', status: null, error: 'unknown', usage: U(0) }), digest, 'haiku')
  expect(failureText(none.failure)).toBe('API error, no response (unknown)')
})

test('failure: an empty reply', async () => {
  const out = await summarize(fakeReply({ isAnswered: false, reason: 'empty-reply', usage: U(9919), model: 'm' }), digest, 'haiku')
  expect(out.failure).toMatchObject({ kind: 'empty-reply', usage: U(9919), model: 'm', maxTokens: 32000 })
  expect(failureText(out.failure)).toBe('the reply was empty (9,919 tokens out)')
  // An answered call whose text is blank counts as empty too, with its reply length.
  const blank = await summarize(fakeReply({ isAnswered: true, text: '  ', usage: U(3), isSchemaApplied: true }), digest, 'haiku')
  expect(blank.failure).toMatchObject({ kind: 'empty-reply', replyChars: 2, isSchemaApplied: true })
})

test('failure: an aborted call', async () => {
  const out = await summarize(fakeReply({ isAnswered: false, reason: 'aborted', usage: U(0) }), digest, 'haiku')
  expect(out.failure).toMatchObject({ kind: 'aborted', usage: U(0), maxTokens: 32000 })
  expect(failureText(out.failure)).toBe('the call was aborted (timeout or cancel)')
  expect(failureText(out.failure && { ...out.failure, ms: 120004 })).toBe('the call was aborted after 120 s (timeout or cancel)')
})

test('failure: the call throws; the message is kept, capped', async () => {
  const out = await summarize({ model: { complete: async () => { throw new Error(`refused: ${'x'.repeat(1000)}`) } } }, digest, 'haiku')
  expect(out.failure?.kind).toBe('threw')
  expect(out.failure?.message?.startsWith('Error: refused: xxx')).toBe(true)
  expect((out.failure?.message ?? '').length).toBeLessThanOrEqual(300)
  expect(out.failure?.usage).toBeUndefined()
  expect(failureText(out.failure)).toMatch(/^the call failed: Error: refused: x+\.\.\.$/)
  expect(failureText(out.failure).length).toBeLessThanOrEqual(120)
})

test('failure: an unparsable reply that never closes its object looks cut off; a capped tail is kept', async () => {
  const cut = `{"headline":"Work is going well","questions":[{"label":"Cache","script":"${'word '.repeat(200)}`
  const out = await summarize(fakeReply({ isAnswered: true, text: cut, usage: U(9900), model: 'claude-haiku-x', isSchemaApplied: true }), digest, 'haiku')
  expect(out.failure).toMatchObject({ kind: 'unparsable', looksCutOff: true, replyChars: cut.length, isSchemaApplied: true, usage: U(9900) })
  expect(out.failure?.tail).toBe(cut.slice(-200))
  expect(failureText(out.failure)).toBe('the answer looks cut off (9,900 tokens out)')
  // Prose, or an object that closes but is broken JSON, is not called cut off.
  for (const text of ['Sorry, I cannot do that.', '{"headline": oops}', '```json\n{"a":1,}\n```']) {
    expect(looksCutOff(text)).toBe(false)
    const o = await summarize(fakeReply({ isAnswered: true, text, usage: U(5) }), digest, 'haiku')
    expect(o.failure).toMatchObject({ kind: 'unparsable', looksCutOff: false, replyChars: text.length })
    expect(failureText(o.failure)).toBe(`the answer was not valid JSON (${text.length} chars)`)
  }
  expect(looksCutOff('```json\n{"a":"}{"')).toBe(true)
  expect(looksCutOff('{"a":[1,2')).toBe(true)
  // A high token count alone proves nothing: a complete answer is not called cut off.
  expect(looksCutOff(GOOD)).toBe(false)
})

test('failure: JSON that parses but holds nothing usable; no tail is kept', async () => {
  const text = '{"headline":"","updates":"","questions":[]}'
  const out = await summarize(fakeReply({ isAnswered: true, text, usage: U(12) }), digest, 'haiku')
  expect(out.failure).toMatchObject({ kind: 'unusable', replyChars: text.length })
  expect(out.failure?.tail).toBeUndefined()
  expect(failureText(out.failure)).toBe('the answer had no headline, questions or updates')
})

test('failure: a success records none; the log line holds numbers, not text', async () => {
  const ok = await summarize(fakeReply({ isAnswered: true, text: GOOD, usage: U(40) }), digest, 'haiku')
  expect(ok.isFallback).toBe(false)
  expect(ok.failure).toBeUndefined()
  expect('failure' in ok).toBe(false)
  const cut = '{"headline":"SECRET conversation words'
  const bad = await summarize(fakeReply({ isAnswered: true, text: cut, usage: U(9900), model: 'mm' }), digest, 'haiku')
  const line = failureLogLine({ ...(bad.failure as NonNullable<typeof bad.failure>), ms: 1234 })
  expect(line).toContain('kind=unparsable')
  expect(line).toContain('looksCutOff=true')
  expect(line).toContain('maxTokens=32000')
  expect(line).toContain('ms=1234')
  expect(line).toContain('out=9900')
  expect(line).not.toContain('SECRET')
  expect(failureText(undefined)).toBe('')
})
