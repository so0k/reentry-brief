// Kokoro plays sentence by sentence: the split, the overlap that hides the player's own
// delay, and what must not change for the listener (items, heard, pause, n).
import { expect, test } from 'claude-code/testing'

import { clipSeconds, placeIndex, sentenceBriefing, sentenceSpans, sentences, spokenSentence } from './player'
import type { Status } from '../types'
import { seedBriefing, seeded, settle, waitFor } from './testkit'

const S1 = 'The gate is broken and needs a look.'
const S2 = 'You can repair the hinge or replace the gate.'
const S3 = 'The recommendation is to repair the hinge.'
/** Two items: the first of three sentences, the second of one. */
const LONG = (() => {
  const b = seedBriefing(1, 0)
  ;(b.items[0] as { script: string }).script = `${S1} ${S2} ${S3}`
  return b
})()

/** A WAV header that says `secs` seconds. */
const wavOf = (secs: number): string => {
  const u32 = (n: number): string => String.fromCharCode(n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255)
  return btoa(`RIFF${u32(0)}WAVEfmt ${u32(16)}\x01\x00\x01\x00${u32(24000)}${u32(48000)}\x02\x00\x10\x00data${u32(48000 * secs)}`)
}
const texts = (r: { stdins: string[] }): string[] => r.stdins.flatMap(l => {
  try {
    const t = (JSON.parse(l) as { text?: unknown }).text
    return typeof t === 'string' ? [t] : []
  } catch {
    return []
  }
})
const heard = (r: { mem: Record<string, unknown> }): number[] => ((r.mem['history:sess-1'] as { heard?: number[] }[])[0]?.heard ?? [])

test('sentences: cut where a sentence clearly starts, short ones joined, no word lost', () => {
  expect(sentences(`${S1} ${S2} ${S3}`)).toEqual([S1, S2, S3])
  expect(sentences('Meanwhile. The refactor of version 0.7.0 is merged, e.g. the pane.')).toEqual([
    'Meanwhile. The refactor of version 0.7.0 is merged, e.g. the pane.',
  ])
  expect(sentences(`${S1} Done.`)).toEqual([`${S1} Done.`])
  expect(sentences('  ')).toEqual([])
  expect(sentences(`${S1}\n"Is it open?" she asked. 3 tests failed in the last run.`).join(' ')).toBe(`${S1} "Is it open?" she asked. 3 tests failed in the last run.`)
})

test('sentenceBriefing keeps where each sentence is from, also when every item is one sentence', () => {
  const s = sentenceBriefing(LONG as never)
  expect(s.b.id).toBe('seed1-s')
  expect(s.b.items.map(i => i.script)).toEqual([S1, S2, S3, 'Seed 1 updates.'])
  expect(s.places.map(p => [p.item, p.part, p.isLast])).toEqual([[0, 0, false], [0, 1, false], [0, 2, true], [1, 0, true]])
  expect([placeIndex(s.places, 0, 2), placeIndex(s.places, 0, 9), placeIndex(s.places, 1, 0)]).toEqual([2, 2, 3])
  // Nothing to split: still a sentence run, one sentence per item.
  const one = sentenceBriefing(seedBriefing(1, 0) as never)
  expect(one.b.id).toBe('seed1-s')
  expect(one.b.items.map(i => i.script)).toEqual(['Seed 1 overview.', 'Seed 1 updates.'])
  expect(one.places.map(p => [p.item, p.part, p.isLast])).toEqual([[0, 0, true], [1, 0, true]])
  // An item with no script stays an item of its own (it is not lost, n/p still land on it).
  const blank = seedBriefing(1, 0)
  ;(blank.items[0] as { script: string }).script = ''
  const b = sentenceBriefing(blank as never)
  expect(b.b.items.map(i => i.script)).toEqual(['', 'Seed 1 updates.'])
  expect(b.places.map(p => [p.item, p.part, p.isLast])).toEqual([[0, 0, true], [1, 0, true]])
  expect(placeIndex(b.places, 1, 0)).toBe(1)
  // No items: an empty run.
  const none = sentenceBriefing({ ...seedBriefing(1, 0), items: [] } as never)
  expect([none.b.items.length, none.places.length, placeIndex(none.places, 0, 0)]).toEqual([0, 0, 0])
})

test('clipSeconds reads a WAV and an MP4 header; junk is null', () => {
  expect(clipSeconds(wavOf(2))).toBe(2)
  // mvhd, version and flags, created, modified, timescale 1000, duration 1500
  expect(clipSeconds(btoa(`xxxxmvhd${'\0'.repeat(12)}\0\0\x03\xe8\0\0\x05\xdc`))).toBe(1.5)
  expect(clipSeconds(btoa('nothing here'))).toBe(null)
})

test('the next sentence starts one clip length after the one before, while the player is still finishing', async ($, on) => {
  const { clock, r, ui } = await seeded($, on, [LONG], { holdPlay: true, clip: wavOf(2) })
  await ui.press({ key: 'replay' })
  await waitFor(() => r.played.length === 1, 'sentence 1 to play', { r, ui })
  await clock.advance(1900)
  await settle()
  expect(r.played.length).toBe(1)
  await clock.advance(200)
  await waitFor(() => r.played.length === 2, 'sentence 2 to start', { r, ui })
  expect(r.releases.length).toBe(2) // nothing released: the first play has not resolved
  expect(heard(r)).not.toContain(0)
})

test('an item counts as heard after its last sentence; pause and resume stay in the sentence; n goes to the next item', async ($, on) => {
  const { clock, r, ui, at } = await seeded($, on, [LONG], { holdPlay: true, clip: wavOf(2) })
  await ui.press({ key: 'replay' })
  await waitFor(() => r.played.length === 1, 'sentence 1', { r, ui })
  await clock.advance(2100)
  await waitFor(() => r.played.length === 2, 'sentence 2', { r, ui })
  await at(/· item 1\/2$/)
  await ui.press({ key: 'toggle' })
  await at(/^paused/)
  await ui.press({ key: 'toggle' })
  await waitFor(() => r.played.length === 3, 'sentence 2 again', { r, ui })
  await clock.advance(2100)
  await waitFor(() => r.played.length === 4, 'sentence 3', { r, ui })
  expect(heard(r)).not.toContain(0)
  await clock.advance(2500) // sentence 3 and the pause between items
  await waitFor(() => r.played.length === 5, 'item 2', { r, ui })
  await waitFor(() => heard(r).includes(0), 'item 1 heard', { r, ui })
  await at(/· item 2\/2$/)
  // Each sentence was rendered once: the resume reused its clip.
  expect(texts(r).sort()).toEqual([S1, S2, S3, 'Seed 1 updates.'].sort())
  await ui.press({ key: 'prev' })
  await waitFor(() => r.played.length === 6, 'item 1 again', { r, ui })
  await ui.press({ key: 'next' })
  await waitFor(() => r.played.length === 7, 'item 2 again', { r, ui })
  await at(/· item 2\/2$/)
})

test('sentenceSpans: the spans join back to the exact text; only the current sentence is marked', () => {
  const text = `  ${S1}  ${S2}\n${S3} `
  for (const cur of [null, 0, 1, 2, 7]) {
    const spans = sentenceSpans(text, cur)
    expect(spans.map(s => s.text).join('')).toBe(text)
    expect(spans.filter(s => s.isCurrent).map(s => s.text)).toEqual(cur === 0 ? [S1] : cur === 1 ? [S2] : cur === 2 ? [S3] : [])
  }
  // The same spans whatever is marked: the pane's text and wrapping do not move.
  expect(sentenceSpans(text, 0).map(s => s.text)).toEqual(sentenceSpans(text, 2).map(s => s.text))
  // One sentence (short ones joined) is marked too when it is the one spoken.
  expect(sentenceSpans(`${S1} Done.`, 0)).toEqual([{ text: `${S1} Done.`, isCurrent: true }])
  expect(sentenceSpans(` ${S1} `, 0)).toEqual([{ text: ' ', isCurrent: false }, { text: S1, isCurrent: true }, { text: ' ', isCurrent: false }])
  expect(sentenceSpans(`${S1} Done.`, null)).toEqual([{ text: `${S1} Done.`, isCurrent: false }])
  expect(sentenceSpans(`${S1} Done.`, 1)).toEqual([{ text: `${S1} Done.`, isCurrent: false }])
  expect(sentenceSpans('', 0)).toEqual([])
})

test('spokenSentence: the heard sentence while playing, the resume point while paused, none otherwise', () => {
  const st = (o: Partial<Status>): Status => ({ phase: 'playing', index: 0, speed: 1.5, message: '', position: 0, ...o })
  expect(spokenSentence(st({ spoken: { index: 0, part: 1 }, part: 2 }), 2)).toBe(1)
  expect(spokenSentence(st({ spoken: { index: 1, part: 1 } }), 2)).toBe(null) // another item's
  expect(spokenSentence(st({ phase: 'synthesizing', spoken: { index: 0, part: 1 } }), 2)).toBe(null)
  expect(spokenSentence(st({ phase: 'paused', part: 2, spoken: { index: 0, part: 1 } }), 2)).toBe(2)
  expect(spokenSentence(st({ phase: 'ready', part: 2, spoken: { index: 0, part: 1 } }), 2)).toBe(null)
  expect(spokenSentence(st({ phase: 'paused', index: 2, part: 1 }), 2)).toBe(null) // a follow-up answer
  expect(spokenSentence(st({ phase: 'paused', part: 1, reading: { part: 1, parts: 3 } }), 2)).toBe(null)
  // A whole item (Fish Audio) has no part: nothing to mark, playing or paused.
  expect(spokenSentence(st({ phase: 'paused', part: null }), 2)).toBe(null)
  expect(spokenSentence(st({ spoken: null }), 2)).toBe(null)
})

/** The pane's Texts that are exactly one of the sentences, and whether each is highlighted. */
const lit = async (ui: { findAll: (q: { type: 'Text' }) => Promise<{ text: string; props: Record<string, unknown> }[]> }): Promise<string[]> =>
  (await ui.findAll({ type: 'Text' })).filter(t => t.props.color === 'suggestion' && [S1, S2, S3].includes(t.text)).map(t => t.text)

test('the pane highlights the sentence whose audio has started, keeps it on pause, clears it when done', async ($, on) => {
  const { clock, r, ui } = await seeded($, on, [LONG], { holdPlay: true, clip: wavOf(2) })
  expect(await lit(ui)).toEqual([])
  await ui.press({ key: 'replay' })
  await waitFor(() => r.played.length === 1, 'sentence 1', { r, ui })
  await waitFor(async () => (await lit(ui)).join() === S1, 'sentence 1 lit', { r, ui })
  await clock.advance(2100)
  await waitFor(() => r.played.length === 2, 'sentence 2', { r, ui })
  await waitFor(async () => (await lit(ui)).join() === S2, 'sentence 2 lit', { r, ui })
  await ui.press({ key: 'toggle' })
  await waitFor(async () => (await ui.find({ type: 'Text', text: /^paused/ })) !== undefined, 'paused', { r, ui })
  expect(await lit(ui)).toEqual([S2])
  await ui.press({ key: 'toggle' })
  await waitFor(() => r.played.length === 3, 'sentence 2 again', { r, ui })
  await waitFor(async () => (await lit(ui)).join() === S2, 'sentence 2 lit again', { r, ui })
  await clock.advance(2100)
  await waitFor(() => r.played.length === 4, 'sentence 3', { r, ui })
  await waitFor(async () => (await lit(ui)).join() === S3, 'sentence 3 lit', { r, ui })
  // The last item is one sentence (lit too, though not one of S1-S3); when it ends the pane is done and nothing is lit.
  await clock.advance(2500)
  await waitFor(() => r.played.length === 5, 'item 2', { r, ui })
  for (const release of r.releases) release()
  await waitFor(async () => (await ui.find({ type: 'Text', text: /^ready/ })) !== undefined, 'done', { r, ui })
  expect(await lit(ui)).toEqual([])
  await ui.press({ key: 'prev' })
  await waitFor(() => r.played.length === 6, 'item 1 again', { r, ui })
  await waitFor(async () => (await lit(ui)).join() === S1, 'item 1 lit from its first sentence', { r, ui })
})

test('the highlight moves when the sentence starts playing, not while it is still being made', async ($, on) => {
  let letGo = (): void => undefined
  const slow = new Promise<void>(res => (letGo = res))
  const { clock, r, ui } = await seeded($, on, [LONG], {
    holdPlay: true,
    clip: wavOf(2),
    // Sentence 2 (rendered ahead while 1 plays) is slow.
    gate: (_, stdin) => (stdin.includes(S2) ? slow : undefined),
  })
  await ui.press({ key: 'replay' })
  await waitFor(() => r.played.length === 1, 'sentence 1', { r, ui })
  await waitFor(async () => (await lit(ui)).join() === S1, 'sentence 1 lit', { r, ui })
  await clock.advance(2100)
  await settle()
  expect(r.played.length).toBe(1)
  expect(await lit(ui)).toEqual([S1])
  letGo()
  await waitFor(() => r.played.length === 2, 'sentence 2', { r, ui })
  await waitFor(async () => (await lit(ui)).join() === S2, 'sentence 2 lit', { r, ui })
})

/** The pane's Texts that are highlighted. */
const litAll = async (ui: { findAll: (q: { type: 'Text' }) => Promise<{ text: string; props: Record<string, unknown> }[]> }): Promise<string[]> =>
  (await ui.findAll({ type: 'Text' })).filter(t => t.props.color === 'suggestion').map(t => t.text)

test('a briefing of one-sentence items is highlighted too: playing, paused, resumed, the next item; none when done', async ($, on) => {
  const { clock, r, ui, at } = await seeded($, on, [seedBriefing(1, 0)], { holdPlay: true, clip: wavOf(2) })
  expect(await litAll(ui)).toEqual([])
  await ui.press({ key: 'replay' })
  await waitFor(() => r.played.length === 1, 'item 1', { r, ui })
  await waitFor(async () => (await litAll(ui)).join() === 'Seed 1 overview.', 'item 1 lit', { r, ui })
  await ui.press({ key: 'toggle' })
  await at(/^paused/)
  expect(await litAll(ui)).toEqual(['Seed 1 overview.'])
  await ui.press({ key: 'toggle' })
  await waitFor(() => r.played.length === 2, 'item 1 again', { r, ui })
  await waitFor(async () => (await litAll(ui)).join() === 'Seed 1 overview.', 'item 1 lit again', { r, ui })
  await clock.advance(2500) // the clip and the pause between items
  await waitFor(() => r.played.length === 3, 'item 2', { r, ui })
  await waitFor(async () => (await litAll(ui)).join() === 'Seed 1 updates.', 'item 2 lit', { r, ui })
  await waitFor(() => heard(r).includes(0), 'item 1 heard', { r, ui })
  for (const release of r.releases) release()
  await at(/^ready/)
  expect(await litAll(ui)).toEqual([])
  await waitFor(() => heard(r).includes(1), 'item 2 heard', { r, ui })
  // Each item was rendered once, as a sentence clip of the run: the resume reused it.
  expect(texts(r).sort()).toEqual(['Seed 1 overview.', 'Seed 1 updates.'])
  expect(r.renamed.some(([, to]) => /seed1-s-0-/.test(to ?? ''))).toBe(true)
})

/** Answers `security` with a stub key and curl with 200 (a stub Fish Audio); anything else succeeds. */
const fishRun = (argv: string[]): { exitCode?: number; stdout?: string } => {
  if (argv[0] === '/usr/bin/security') return { stdout: 'sk-stub\n' }
  if (argv[0] === '/usr/bin/curl') return { stdout: '200' }
  return { stdout: '{"out":"/data/x.wav","seconds":2}' }
}

test('Fish Audio plays whole items: nothing is highlighted, playing or paused', async ($, on) => {
  const { r, ui, at } = await seeded($, on, [LONG], { holdPlay: true, clip: wavOf(2), run: fishRun, seed: { voiceEngine: 'fish' } })
  await ui.press({ key: 'replay' })
  await waitFor(() => r.played.length === 1, 'item 1', { r, ui })
  await at(/· item 1\/2$/)
  await settle()
  expect(await litAll(ui)).toEqual([])
  await ui.press({ key: 'toggle' })
  await at(/^paused/)
  await settle()
  expect(await litAll(ui)).toEqual([])
})
