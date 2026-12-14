// ---- 0.7.x: follow-ups in the n/p ring, /reentry show, an honest /reentry, prompt redraws ----
import { expect, mock, test } from 'claude-code/testing'

import { configure } from './controller'
import { speechParts } from './player'
import {
  claudeRow,
  hasText,
  mountPane,
  reentry,
  rig,
  seedBriefing,
  seeded,
  settle,
  start,
  tails,
  userRow,
  waitFor,
} from './testkit'
import type { $T } from './testkit'

const T9 = [userRow('u1', 'hi'), claudeRow('a9', 'yo')].join('\n')
const QA = [
  { question: 'what is opus', answer: 'Opus is an audio codec.', at: 35 },
  { question: 'why m4a', answer: 'afplay plays Opus in MP4 whole.', at: 36 },
]
/** seedBriefing(1): two items (overview, updates), then two follow-ups. */
const TWO = { ...seedBriefing(1, 0), qa: QA }
const NOTE_1 = '\n(Briefer, asked "what is opus": Opus is an audio codec.)\n'

type Stored = { heard?: number[] }
const heardOf = (r: { mem: Record<string, unknown> }): number[] | undefined => ((r.mem['history:sess-1'] ?? []) as Stored[])[0]?.heard
/** Request texts the synth got (the one-shot helper; no server in these tests). */
const synthed = (r: { stdins: string[] }): string[] => r.stdins.flatMap(l => {
  try {
    const t = (JSON.parse(l) as { text?: unknown }).text
    return typeof t === 'string' ? [t] : []
  } catch {
    return []
  }
})

// ---- the ring ---------------------------------------------------------------------------

test('n goes from the last item to follow-up 1, on to follow-up 2, then wraps to item 1; while playing each is read', async ($, on) => {
  const { r, ui, at } = await seeded($, on, [TWO], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'next' }) // item 2 plays (an item always plays)
  await waitFor(() => r.played.length === 1, 'item 2 to play', { r, ui })
  await at(/· item 2\/2$/)
  await ui.press({ key: 'next' })
  await waitFor(() => r.played.length === 2, 'follow-up 1 to be read', { r, ui })
  await at(/· follow-up 1\/2$/)
  await at(/^Follow-up 1\/2$/)
  await at(/^Q: what is opus$/)
  await at(/^Opus is an audio codec\.$/)
  await at(/^> Q1\. what is opus$/)
  await at(/^  Q2\. why m4a$/)
  expect(synthed(r)).toContain('Opus is an audio codec.')
  await ui.press({ key: 'next' })
  await waitFor(() => r.played.length === 3, 'follow-up 2 to be read', { r, ui })
  await at(/· follow-up 2\/2$/)
  await at(/^afplay plays Opus in MP4 whole\.$/)
  await ui.press({ key: 'next' }) // wraps
  await waitFor(() => r.played.length === 4, 'item 1 to play', { r, ui })
  await at(/· item 1\/2$/)
  expect(await hasText(ui, /^Q: /)).toBe(false)
  await ui.unmount()
})

test('p from item 1 goes to the last follow-up and from follow-up 1 to the last item; ready, a follow-up is only selected', async ($, on) => {
  const { r, ui, at } = await seeded($, on, [TWO], { holdPlay: true, transcript: T9 })
  await at(/^ready|^idle/)
  await ui.press({ key: 'prev' })
  await at(/· follow-up 2\/2$/)
  await at(/^why m4a$|^Q: why m4a$/)
  await ui.press({ key: 'prev' })
  await at(/· follow-up 1\/2$/)
  await settle()
  expect(r.played.length).toBe(0) // selected, not read
  await ui.press({ key: 'prev' }) // to the last item: an item plays
  await waitFor(() => r.played.length === 1, 'the last item to play', { r, ui })
  await at(/· item 2\/2$/)
  await ui.unmount()
})

test('with no follow-ups the old rules hold: n on the last item replays it, p on item 1 stays', async ($, on) => {
  const { r, ui, at } = await seeded($, on, [seedBriefing(1, 0)], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'prev' })
  await waitFor(() => r.played.length === 1, 'item 1 to play', { r, ui })
  await at(/· item 1\/2$/)
  await ui.press({ key: 'next' })
  await waitFor(() => r.played.length === 2, 'item 2 to play', { r, ui })
  await ui.press({ key: 'next' })
  await waitFor(() => r.played.length === 3, 'item 2 again', { r, ui })
  await at(/· item 2\/2$/)
  await ui.unmount()
})

test('s, r and resume work on a follow-up; a long answer plays in parts but n moves on through the ring', async ($, on) => {
  const long = Array.from({ length: 3 }, (_, n) => `Paragraph ${n + 1}. ${'Words of the answer go on here. '.repeat(14)}`).join('\n\n')
  expect(speechParts(long).length).toBe(3)
  const b = { ...seedBriefing(1, 0), qa: [{ question: 'long one', answer: long, at: 35 }] }
  const { clock, r, ui, at } = await seeded($, on, [b], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'prev' }) // follow-up 1, selected
  await at(/· follow-up 1\/1$/)
  await ui.press({ key: 'toggle' })
  await waitFor(() => r.played.length === 1, 'part 1 to play', { r, ui })
  await at(/^playing/)
  // no part stepping on the header
  expect(await hasText(ui, /reading|part/)).toBe(false)
  r.releases[0]?.()
  await waitFor(() => r.played.length === 2, 'part 2 to play', { r, ui })
  await clock.advance(2000)
  await ui.press({ key: 'toggle' })
  await at(/^paused/)
  await ui.press({ key: 'toggle' }) // resume inside part 2
  await waitFor(() => tails(r).length === 1, 'a tail of part 2', { r, ui })
  const argv = tails(r)[0] as string[]
  expect(argv[argv.indexOf('-i') + 1]).toMatch(/\/seed1-az-1-base-am_michael-/)
  await waitFor(() => r.played.length === 3, 'the resumed tail to play', { r, ui })
  await ui.press({ key: 'replay' }) // from its start
  await waitFor(() => r.played.length === 4, 'the replay', { r, ui })
  await at(/· follow-up 1\/1$/)
  await ui.press({ key: 'next' }) // the ring, not part 3
  await waitFor(() => r.played.length === 5, 'item 1 to play', { r, ui })
  await at(/· item 1\/2$/)
  await ui.unmount()
})

test('a speed change on a follow-up carries on in the same part at the new rate', async ($, on) => {
  const { clock, r, ui, at } = await seeded($, on, [TWO], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'prev' })
  await at(/· follow-up 2\/2$/)
  await ui.press({ key: 'toggle' })
  await waitFor(() => r.played.length === 1, 'the answer to play', { r, ui })
  await clock.advance(2000)
  await ui.press({ key: 'faster' })
  await waitFor(() => tails(r).length === 1, 'a tail', { r, ui })
  expect(tails(r)[0]).toContain('atempo=1.75')
  await waitFor(() => r.played.length === 2, 'the tail to play', { r, ui })
  await at(/· follow-up 2\/2$/)
  await ui.unmount()
})

// ---- heard ------------------------------------------------------------------------------

test('a follow-up position never counts as heard: not by dwell, not played to its end', async ($, on) => {
  const { clock, r, ui, at } = await seeded($, on, [TWO], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'prev' })
  await at(/· follow-up 2\/2$/)
  await clock.advance(6000)
  await settle()
  expect(heardOf(r)).toBeUndefined()
  await ui.press({ key: 'toggle' })
  await waitFor(() => r.played.length === 1, 'the answer to play', { r, ui })
  r.releases[0]?.()
  await at(/^ready/)
  await settle()
  expect(heardOf(r)).toBeUndefined()
  await ui.unmount()
})

// ---- l and y on the current follow-up ----------------------------------------------------

test('l on a follow-up reads that one (not the newest); y adds that one', async ($, on) => {
  const { r, ui, at } = await seeded($, on, [TWO], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'prev' })
  await ui.press({ key: 'prev' })
  await at(/· follow-up 1\/2$/)
  await ui.press({ key: 'qa-listen' })
  await waitFor(() => r.played.length === 1, 'follow-up 1 to be read', { r, ui })
  expect(synthed(r)).toEqual(['Opus is an audio codec.'])
  await at(/· follow-up 1\/2$/)
  await ui.press({ key: 'qa-note' })
  await waitFor(() => r.fills.length === 1, 'the prompt to be filled', { r, ui })
  expect(r.fills[0]).toEqual({ text: NOTE_1, mode: 'append' })
  await ui.unmount()
})

test('l on an item goes to the newest follow-up and reads it', async ($, on) => {
  const { r, ui, at } = await seeded($, on, [TWO], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'qa-listen' })
  await waitFor(() => r.played.length === 1, 'the newest to be read', { r, ui })
  await at(/· follow-up 2\/2$/)
  expect(synthed(r)).toEqual(['afplay plays Opus in MP4 whole.'])
  await ui.unmount()
})

test('a position survives a reload: still on the follow-up after configure + start', async ($, on) => {
  const { ui, at } = await seeded($, on, [TWO], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'prev' })
  await at(/· follow-up 2\/2$/)
  configure({})
  await start($)
  await settle()
  await at(/· follow-up 2\/2$/)
  await at(/^Q: why m4a$/)
  await ui.unmount()
})

test('asking is cleared even when the ask fails part way', async ($, on) => {
  // The only call in the ask that can throw is the clock (loadRows and askBriefer catch):
  // a clock of the test's own instead of mock.clock, broken during the ask.
  let isBroken = false
  on('clock.now', () => (isBroken ? { deny: 'clock broke' } : { value: 0 }) as never)
  rig(on, { transcript: T9, summary: 'An answer.', seed: { 'history:sess-1': [seedBriefing(1, 0)] } })
  await start($)
  const ui = await mountPane($)
  const at = (re: RegExp) => waitFor(() => hasText(ui, re), `the pane to show ${re}`, { ui })
  await at(/Seed headline 1/)
  isBroken = true
  await reentry($, 'ask what is opus')
  await at(/clock broke/)
  isBroken = false
  await settle()
  expect(await hasText(ui, /^Asking: /)).toBe(false)
  await ui.unmount()
})

// ---- /reentry show and an honest /reentry ----------------------------------------------------

test('/reentry show with nothing stored says so, and opens nothing', async ($, on) => {
  mock.clock(on)
  const r = rig(on, { transcript: T9 })
  const opened = r.opened
  await start($)
  const ran = await reentry($, 'show')
  expect(JSON.stringify(ran)).toContain('No briefing yet: run /reentry.')
  await settle()
  expect(opened.length).toBe(0)
  expect(r.prompts.length).toBe(0)
})

test('/reentry show (and open) opens the pane on the newest stored briefing, ready, no model call and no playback', async ($, on) => {
  const at = new Date(2026, 0, 5, 9, 7).getTime()
  mock.clock(on)
  const r = rig(on, { transcript: T9, seed: { 'history:sess-1': [seedBriefing(1, 0), seedBriefing(2, at)] } })
  const opened = r.opened
  await start($)
  const ran = await reentry($, 'show')
  expect(JSON.stringify(ran)).toContain('Showing the 09:07 briefing')
  await waitFor(() => opened.length === 1, 'the pane to open', { r })
  const ui = await mountPane($)
  await waitFor(() => hasText(ui, /^ready/), 'ready', { r, ui })
  expect(await hasText(ui, /Seed headline 2/)).toBe(true)
  expect(await hasText(ui, /^Briefing 2\/2 · 09:07 · item 1\/2$/)).toBe(true)
  const again = await reentry($, 'open')
  expect(JSON.stringify(again)).toContain('Showing the 09:07 briefing')
  await settle()
  expect(r.prompts.length).toBe(0)
  expect(r.played.length).toBe(0)
  await ui.unmount()
})

test('/reentry says whether it writes a new briefing or reopens the unchanged one (no model call then)', async ($, on) => {
  mock.clock(on)
  const r = rig(on, { transcript: T9 })
  await start($)
  const first = await reentry($)
  expect(JSON.stringify(first)).toContain('Writing a new briefing...')
  await waitFor(() => r.played.length === 3, 'the briefing to play', { r })
  const second = await reentry($)
  expect(JSON.stringify(second)).toMatch(/Reopening the \d\d:\d\d briefing \(nothing new since\)\./)
  await waitFor(() => r.played.length === 6, 'the briefing to play again', { r })
  expect(r.prompts.length).toBe(1)
})

test('/reentry writes a new briefing when the stored one is a fallback, even with nothing new', async ($, on) => {
  mock.clock(on)
  const r = rig(on, { transcript: T9, complete: () => ({ isAnswered: false, reason: 'api-error' }) })
  await start($)
  await reentry($)
  await waitFor(() => r.prompts.length >= 1 && r.played.length >= 1, 'a fallback briefing', { r })
  await settle()
  const before = r.prompts.length
  const again = await reentry($)
  expect(JSON.stringify(again)).toContain('Writing a new briefing...')
  await waitFor(() => r.prompts.length > before, 'a second summarizer call', { r })
})

// ---- the prompt growing under the pane -------------------------------------------------

/** Raises prompt.change as the engine does (nothing answers beneath: the call rejects). */
const promptChange = ($: $T, text: string) =>
  ($.prompt as unknown as { change: (e: unknown) => Promise<unknown> }).change({ text, cursor: text.length, origin: { kind: 'engine' } }).catch(() => undefined)
/** Raises prompt.edit (typing `inputText` at the end of `text`); the test answers beneath. */
const promptEdit = ($: $T, text: string, inputText: string) =>
  ($.prompt as unknown as { edit: (e: unknown) => Promise<unknown> }).edit({ origin: { kind: 'person' }, text, cursor: text.length, start: text.length, end: text.length, inputText }).catch(() => undefined)

test('a prompt whose row count changes redraws the open pane (once per change, not per key)', async ($, on) => {
  const invalidated: string[] = []
  on('ui.invalidate', (_, e) => {
    invalidated.push(String((e as { event?: unknown }).event))
    return { value: undefined }
  })
  on('prompt.edit', (_, e) => ({ text: `${e.text}${e.inputText}`, cursor: e.text.length + e.inputText.length }))
  const { r, ui } = await seeded($, on, [seedBriefing(1, 0)], { transcript: T9 })
  await reentry($, 'show') // the pane is open
  await waitFor(() => r.opened.length === 1, 'the pane to open', { r, ui })
  await promptChange($, 'one line')
  await settle(20)
  expect(invalidated).toEqual([])
  await promptEdit($, 'one line', ' more') // same row count: nothing
  await settle(20)
  expect(invalidated).toEqual([])
  await promptEdit($, 'one line', '\n') // a second row
  await settle(20)
  expect(invalidated).toEqual(['ui.render'])
  await promptEdit($, 'one line\n', 'x') // still two rows
  await settle(20)
  expect(invalidated).toEqual(['ui.render'])
  await promptChange($, '') // submitted or cleared: back to one row
  await settle(20)
  expect(invalidated).toEqual(['ui.render', 'ui.render'])
  await ui.press({ key: 'close' })
  await settle()
  await promptChange($, 'a\nb\nc') // the pane is closed: no redraw
  await settle(20)
  expect(invalidated).toEqual(['ui.render', 'ui.render'])
  await ui.unmount()
})
