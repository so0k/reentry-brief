// Why a summary was unavailable: recorded on the briefing, shown in the pane, kept in the
// stored history after later briefings, and one debug-log line (never the transcript).
import { expect, mock, test } from 'claude-code/testing'

import { parseHistory } from './player'
import { pickPrevious } from './summarize'
import { PANE, SUMMARY, USAGE, claudeRow, mountPane, paneShows, reentry, rig, seedBriefing, seeded, settle, start, synthTexts, userRow, waitFor } from './testkit'
import type { Opts, Rig } from './testkit'
import type { Briefing } from '../types'

const history = (r: Rig): Briefing[] => (r.mem['history:sess-1'] ?? []) as Briefing[]
const SECOND = [userRow('u1', 'Add caching'), claudeRow('a1', 'Choose D1 or D2.'), userRow('u2', 'D2'), claudeRow('a2', 'Done with D2.')].join('\n')

test('a fallback stores its failure, shows the reason, logs one debug line, and keeps it after a later briefing', async ($, on) => {
  mock.clock(on)
  const logs: { text: string; to: string }[] = []
  on('ui.log', (_, e) => {
    logs.push(e as { text: string; to: string })
    return { value: undefined }
  })
  let isFailing = true
  const o: Opts = {
    complete: () =>
      isFailing
        ? { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: USAGE, model: 'claude-haiku-x' }
        : { isAnswered: true, text: SUMMARY, usage: USAGE },
  }
  const r = rig(on, o)
  await start($)
  await reentry($)
  await waitFor(() => history(r).length === 1, 'the fallback to be stored', { r })
  const stored = history(r)[0]
  expect(stored?.isFallback).toBe(true)
  expect(stored?.failure).toMatchObject({ kind: 'api-error', status: 529, error: 'overloaded', model: 'claude-haiku-x', maxTokens: 32000 })
  expect(typeof stored?.failure?.ms).toBe('number')
  expect(stored?.usage).toBeUndefined()
  const ui = await mountPane($)
  await paneShows(ui, /summary unavailable: API error 529 \(overloaded\)/, r)
  // One line, to the debug log alone, with no conversation text.
  expect(logs.length).toBe(1)
  expect(logs[0]?.to).toBe('debug')
  expect(logs[0]?.text).toContain('kind=api-error')
  expect(logs[0]?.text).not.toContain('D2')
  // Not spoken.
  await settle()
  expect(synthTexts(r).some(t => t.includes('API error') || t.includes('unavailable'))).toBe(false)

  // A later briefing (the conversation moved on) replaces the view; the stored one keeps its failure.
  isFailing = false
  o.transcript = SECOND
  await reentry($)
  await waitFor(() => history(r).length === 2, 'the second briefing to be stored', { r, ui })
  expect(history(r)[0]?.failure?.kind).toBe('api-error')
  expect(history(r)[1]?.failure).toBeUndefined()
  expect(history(r)[1]?.isFallback).toBe(false)
  expect(logs.length).toBe(1)
  // pickPrevious still skips the fallback.
  expect(pickPrevious(history(r), 'other', '')?.isFallback ?? false).toBe(false)
})

test('an old stored fallback without a failure field still loads and shows', async ($, on) => {
  const old = { ...seedBriefing(1, 0), isFallback: true }
  expect(parseHistory(JSON.parse(JSON.stringify([old])))).toEqual([old as Briefing])
  const { ui, at } = await seeded($, on, [old])
  await at(/summary unavailable$/)
  expect((await ui.findAll({ type: 'Text' })).some(t => /summary unavailable:/.test(t.text))).toBe(false)
})

test('the reason wraps in a narrow pane instead of pushing it wide', async ($, on) => {
  const f = { kind: 'unparsable', looksCutOff: true, usage: { ...USAGE, output_tokens: 9900 }, maxTokens: 8000, digestChars: 10, replyChars: 30000, tail: 'x' }
  const fallback = { ...seedBriefing(1, 0), isFallback: true, failure: f }
  mock.clock(on)
  const r = rig(on, { seed: { 'history:sess-1': [fallback] } })
  await start($)
  const narrow = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 24 } } as never)
  await paneShows(narrow, /summary unavailable: the answer looks cut off \(9,900 tokens out\)/, r)
})
