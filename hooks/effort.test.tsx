// The `effort` option: sent to both model calls (the briefing and a follow-up) only when
// one is named, with the call limits it implies, and kept in a fallback's failure record.
import { expect, mock, test } from 'claude-code/testing'

import { callLimits, effortOf } from './summarize'
import { claudeRow, reentry, rig, seedBriefing, seeded, start, synthTexts, userRow, waitFor } from './testkit'
import type { $T, OnT, Opts, Rig } from './testkit'
import type { Briefing } from '../types'

const TWO_ROWS = [userRow('u1', 'hi'), claudeRow('a9', 'yo')].join('\n')
const history = (r: Rig): Briefing[] => (r.mem['history:sess-1'] ?? []) as Briefing[]

/** A briefing, then one follow-up: both model.complete requests, in order. */
async function bothCalls($: $T, on: OnT, o: Opts = {}): Promise<{ r: Rig; brief: Record<string, unknown>; ask: Record<string, unknown> }> {
  mock.clock(on)
  const r = rig(on, o)
  await start($)
  await reentry($)
  await waitFor(() => history(r).length === 1, 'the briefing to be stored', { r })
  await reentry($, 'ask what is opus')
  await waitFor(() => (history(r)[0]?.qa ?? []).length === 1, 'the answer to be stored', { r })
  expect(r.requests.length).toBe(2)
  return { r, brief: r.requests[0] ?? {}, ask: r.requests[1] ?? {} }
}

test('limits: 32000 tokens and 4 minutes, 64000 and 9 minutes for xhigh and max', () => {
  const normal = { maxTokens: 32000, timeoutMs: 240000 }
  const deep = { maxTokens: 64000, timeoutMs: 540000 }
  expect(callLimits(undefined)).toEqual(normal)
  for (const e of ['low', 'medium', 'high'] as const) expect(callLimits(e)).toEqual(normal)
  for (const e of ['xhigh', 'max'] as const) expect(callLimits(e)).toEqual(deep)
  // Under the provider's ten minutes, and within what $.model.complete takes.
  expect(deep.timeoutMs).toBeLessThan(600000)
  expect(deep.maxTokens).toBeLessThanOrEqual(64000)
})

test('effortOf: the five levels pass, default and anything else is none', () => {
  for (const e of ['low', 'medium', 'high', 'xhigh', 'max']) expect(effortOf(e)).toBe(e)
  for (const v of ['default', '', 'turbo', 'MAX', undefined, null, 3]) expect(effortOf(v)).toBeUndefined()
})

test('default effort: neither call carries an effort key; both use the normal limits', async ($, on) => {
  const { brief, ask } = await bothCalls($, on)
  expect('effort' in brief).toBe(false)
  expect('effort' in ask).toBe(false)
  expect(brief).toMatchObject({ model: 'haiku', maxTokens: 32000, timeoutMs: 240000 })
  expect(ask).toMatchObject({ model: 'haiku', maxTokens: 32000, timeoutMs: 240000 })
})

test('an explicit default is no effort too', { options: { effort: 'default' } }, async ($, on) => {
  const { brief, ask } = await bothCalls($, on)
  expect('effort' in brief).toBe(false)
  expect('effort' in ask).toBe(false)
})

test('an unknown effort value acts as default', { options: { effort: 'turbo' } }, async ($, on) => {
  const { brief, ask } = await bothCalls($, on)
  expect('effort' in brief).toBe(false)
  expect('effort' in ask).toBe(false)
  expect(brief).toMatchObject({ maxTokens: 32000, timeoutMs: 240000 })
  expect(ask).toMatchObject({ maxTokens: 32000, timeoutMs: 240000 })
})

for (const [effort, maxTokens, timeoutMs] of [
  ['low', 32000, 240000],
  ['medium', 32000, 240000],
  ['high', 32000, 240000],
  ['xhigh', 64000, 540000],
  ['max', 64000, 540000],
] as const) {
  test(`effort ${effort} reaches the briefing and the follow-up, with its limits`, { options: { effort, model: 'sonnet' } }, async ($, on) => {
    const { brief, ask } = await bothCalls($, on)
    expect(brief).toMatchObject({ model: 'sonnet', effort, maxTokens, timeoutMs })
    expect(ask).toMatchObject({ model: 'sonnet', effort, maxTokens, timeoutMs })
  })
}

test('a fallback records the effort asked for and the maxTokens sent, in the store and the log line', { options: { effort: 'xhigh' } }, async ($, on) => {
  mock.clock(on)
  const logs: string[] = []
  on('ui.log', (_, e) => {
    logs.push((e as { text: string }).text)
    return { value: undefined }
  })
  const r = rig(on, { complete: () => ({ isAnswered: false, reason: 'aborted' }) })
  await start($)
  await reentry($)
  await waitFor(() => history(r).length === 1, 'the fallback to be stored', { r })
  const sent = r.requests[0]
  expect(sent).toMatchObject({ effort: 'xhigh', maxTokens: 64000 })
  expect(history(r)[0]?.failure).toMatchObject({ kind: 'aborted', effort: 'xhigh', maxTokens: sent?.maxTokens })
  expect(logs.length).toBe(1)
  expect(logs[0]).toContain('effort=xhigh')
  expect(logs[0]).toContain('maxTokens=64000')
})

test('a fallback with the default effort records none', async ($, on) => {
  mock.clock(on)
  const logs: string[] = []
  on('ui.log', (_, e) => {
    logs.push((e as { text: string }).text)
    return { value: undefined }
  })
  const r = rig(on, { complete: () => ({ isAnswered: false, reason: 'aborted' }) })
  await start($)
  await reentry($)
  await waitFor(() => history(r).length === 1, 'the fallback to be stored', { r })
  const failure = history(r)[0]?.failure
  expect(failure).toMatchObject({ kind: 'aborted', maxTokens: 32000 })
  expect(failure !== undefined && 'effort' in failure).toBe(false)
  expect(logs[0]).not.toContain('effort=')
})

test('a follow-up answer longer than the stored 3000 characters is shown and read whole; the store keeps 3000', async ($, on) => {
  const answer = Array.from({ length: 80 }, (_, i) => `Sentence ${i + 1} explains one more part of the answer in plain words.`).join(' ')
  expect(answer.length).toBeGreaterThan(5000)
  const { r, ui, at } = await seeded($, on, [seedBriefing(1, 0)], { transcript: TWO_ROWS, summary: answer })
  await reentry($, 'ask explain it all')
  await waitFor(() => synthTexts(r).some(t => t.includes('Sentence 80 ')), 'the last sentence to be read', { r, ui })
  // Every sentence is read once, in order, none cut.
  const read = synthTexts(r).join(' ')
  for (let i = 1; i <= 80; i++) expect(read).toContain(`Sentence ${i} explains one more part of the answer in plain words.`)
  await at(/Sentence 80 explains/)
  // The store keeps the first 3000 characters (a reload reads that, ending mid-sentence).
  const stored = (history(r)[0]?.qa ?? [])[0]?.answer ?? ''
  expect(stored).toBe(answer.slice(0, 3000))
  await ui.unmount()
})
