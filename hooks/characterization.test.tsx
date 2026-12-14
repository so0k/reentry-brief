// ---- 0.7.0 characterization ----------------------------------------------------------------
// Pins what 0.7.0 does today (heard tracking, previous briefing, ask the briefer, Opus clips,
// queue edges) so a refactor of controller.ts / register.tsx can be checked against it.
// Where today's behaviour looks like a defect, the test says so and pins only what is safe.
import { expect, mock, test } from 'claude-code/testing'

import {
  USAGE,
  askAnswer,
  claudeRow,
  hasText,
  heldDialog,
  mountPane,
  mountStrip,
  paneHides,
  paneShows,
  playingFirst,
  questionBriefing,
  reentry,
  rig,
  seedBriefing,
  seeded,
  settle,
  start,
  userRow,
  waitFor,
} from './testkit'
import type { $T, OnT, Opts, Rig } from './testkit'

const T9 = [userRow('u1', 'hi'), claudeRow('a9', 'yo')].join('\n')
const ANSWERED = { ...seedBriefing(1, 0), qa: [{ question: 'what is opus', answer: 'Opus is an audio codec.', at: 5 }] }
const NOTE = '\n(Briefer, asked "what is opus": Opus is an audio codec.)\n'

type Stored = { id: string; key: string; heard?: number[]; qa?: { question: string; answer: string; at: number; usage?: unknown; isError?: boolean }[] }
const history = (r: Rig): Stored[] => (r.mem['history:sess-1'] ?? []) as Stored[]
const heardOf = (r: Rig, at = 0): number[] | undefined => history(r)[at]?.heard

/**
 * Raises session.state as the engine does. The plugin's hook runs (noteSessionState) and
 * passes it on; nothing in the kit answers beneath, so the call itself rejects.
 */
async function sessionState($: $T, status: string): Promise<void> {
  await ($.session as unknown as { state: (e: unknown) => Promise<unknown> }).state({ status }).catch(() => undefined)
}

// ---- a. heard by dwell --------------------------------------------------------------------

test('heard by dwell: an item shown 5 s (playback not finishing) is stored as heard with the headline', async ($, on) => {
  const { clock, r, ui, at } = await seeded($, on, [seedBriefing(1, 0)], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'next' })
  await waitFor(() => r.played.length === 1, 'item 2 to start', { r, ui })
  await ui.press({ key: 'toggle' })
  await at(/^paused/)
  await at(/item 2\/2/)
  await clock.advance(4999)
  await settle()
  expect(heardOf(r)).toBeUndefined()
  await clock.advance(1)
  await waitFor(() => heardOf(r) !== undefined, 'heard to be stored', { r, ui })
  expect(heardOf(r)).toEqual([0, 1])
  await ui.unmount()
})

// Changed on purpose (0.7.x): 0.7.0 stored [0, 0] here (a duplicate); addHeard dedupes now.
test('heard by dwell on item 1: the headline only, stored once', async ($, on) => {
  const { clock, r, ui } = await seeded($, on, [seedBriefing(1, 0)], { holdPlay: true, transcript: T9 })
  await clock.advance(5000)
  await waitFor(() => heardOf(r) !== undefined, 'heard to be stored', { r, ui })
  expect(heardOf(r)).toEqual([0])
  await ui.unmount()
})

test('heard by dwell: nothing is marked while help covers the briefing', async ($, on) => {
  const { clock, r, ui, at } = await seeded($, on, [seedBriefing(1, 0)], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'help' })
  await at(/click-only/)
  await clock.advance(6000)
  await settle()
  expect(heardOf(r)).toBeUndefined()
  await ui.unmount()
})

test('heard by dwell: an item left before 5 s is not marked; the next one counts from when it was shown', async ($, on) => {
  const { clock, r, ui, at } = await seeded($, on, [seedBriefing(1, 0)], { holdPlay: true, transcript: T9 })
  await clock.advance(3000)
  await ui.press({ key: 'next' })
  await at(/item 2\/2/)
  await clock.advance(2500) // 5.5 s after item 1 was shown, 2.5 s after item 2
  await settle()
  expect(heardOf(r)).toBeUndefined()
  await clock.advance(2500) // 5 s after item 2 was shown
  await waitFor(() => heardOf(r) !== undefined, 'heard to be stored', { r, ui })
  expect(heardOf(r)).toEqual([0, 1])
  await ui.unmount()
})

// The engine's focus (state.set engine/focus) cannot be raised from the kit ($.state is
// not on the test's $), so the terminal is blurred through the rex fallback: busy (so rex
// is polled), then `rex session inspect` says another block is focused.
async function dwellWithRex($: $T, on: OnT, isFocused: boolean): Promise<Rig> {
  let focused = true
  const { clock, r, ui } = await seeded($, on, [seedBriefing(1, 0)], { holdPlay: true, transcript: T9, rexFocused: () => focused })
  await sessionState($, 'busy')
  focused = isFocused
  await clock.advance(1500) // one rex poll
  await clock.advance(4000)
  await settle()
  await ui.unmount()
  return r
}

test('heard by dwell: nothing is marked while the terminal is blurred (rex focus)', async ($, on) => {
  const r = await dwellWithRex($, on, false)
  expect(heardOf(r)).toBeUndefined()
})

test('heard by dwell: the same steps with the terminal focused do mark (control for the blurred case)', async ($, on) => {
  const r = await dwellWithRex($, on, true)
  expect(heardOf(r)).toEqual([0])
})

// ---- b. heard by playing --------------------------------------------------------------------

test('heard by playing: a full /reentry playthrough stores every item as heard', async ($, on) => {
  mock.clock(on)
  const r = rig(on)
  await start($)
  await reentry($)
  await waitFor(() => r.played.length === 3, 'three clips to play', { r })
  await waitFor(() => heardOf(r)?.length === 3, 'three items heard', { r })
  expect(heardOf(r)).toEqual([0, 1, 2])
})

test('heard by playing: a paused item is not marked', async ($, on) => {
  const { r, ui } = await playingFirst($, on)
  await ui.press({ key: 'toggle' })
  await paneShows(ui, /^paused\b/, r)
  for (const rel of r.releases) rel()
  await settle()
  expect(heardOf(r)).toBeUndefined()
  await ui.unmount()
})

test('heard by playing: a skipped item is not marked; the next one played to its end is', async ($, on) => {
  const { r, ui } = await playingFirst($, on)
  await ui.press({ key: 'next' })
  await waitFor(() => r.played.length === 2, 'item 2 to start', { r, ui })
  r.releases[0]?.() // item 1's play ends after the skip
  await settle()
  expect(heardOf(r)).toBeUndefined()
  r.releases[1]?.() // item 2 plays to its end
  await waitFor(() => heardOf(r) !== undefined, 'item 2 heard', { r, ui })
  expect(heardOf(r)).toEqual([1])
  await ui.unmount()
})

test('heard by playing: reading a question\'s message (t) marks nothing; the read card is lit meanwhile', async ($, on) => {
  const { r, ui, at } = await seeded($, on, [questionBriefing('a9', 'x')], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'read' })
  await at(/reading 1\/1/)
  const lit = await ui.find({ type: 'Text', text: /^\u{1f50a}$/u })
  expect(lit?.props.bold).toBe(true)
  expect(lit?.props.color).toBe('cyan')
  r.releases[0]?.()
  await paneHides(ui, /reading/, r)
  await settle()
  expect(heardOf(r)).toBeUndefined()
  await ui.unmount()
})

// Changed on purpose (0.7.x): an answer is a follow-up position (header "follow-up 1/1"), not a reading ("answer 1/1").
test('heard by playing: reading an answer (l) marks nothing', async ($, on) => {
  const { r, ui, at } = await seeded($, on, [ANSWERED], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'qa-listen' })
  await at(/follow-up 1\/1$/)
  await at(/^playing/)
  r.releases[0]?.()
  await at(/^ready/)
  await settle()
  expect(heardOf(r)).toBeUndefined()
  // it ends on the follow-up, not on to item 1
  expect(await hasText(ui, /follow-up 1\/1$/)).toBe(true)
  await ui.unmount()
})

// ---- c. the previous briefing in the summarizer prompt ------------------------------------------

const FOUR_ROWS = [userRow('u1', 'Add caching'), claudeRow('a1', 'Redis or memory?'), userRow('u2', 'memory'), claudeRow('a2', 'Done with memory.')].join('\n')

/** /reentry over FOUR_ROWS with `prev` stored as an earlier briefing (key a1); the summarizer prompt. */
async function promptWithPrevious($: $T, on: OnT, prev: unknown, seed: Record<string, unknown> = {}): Promise<string> {
  mock.clock(on)
  const r = rig(on, { transcript: FOUR_ROWS, seed: { 'history:sess-1': [prev], ...seed } })
  await start($)
  await reentry($)
  await waitFor(() => r.prompts.length === 1, 'the summarizer call', { r })
  await waitFor(() => r.played.length === 3, 'the briefing to play', { r })
  return r.prompts[0] ?? ''
}

const earlier = { ...seedBriefing(1, 0), key: 'a1' }

test('previous briefing: what was heard of the last one, and where it stopped, goes into the prompt', async ($, on) => {
  const prompt = await promptWithPrevious($, on, { ...earlier, heard: [0, 1] })
  expect(prompt).toContain('Previous briefing')
  expect(prompt).toContain('up to row #2')
  expect(prompt).toContain('Headline: Seed headline 1')
  expect(prompt).toContain('Updates: Seed 1 updates.')
})

test('previous briefing: none heard and no briefed key stored: no section', async ($, on) => {
  const prompt = await promptWithPrevious($, on, earlier)
  expect(prompt).not.toContain('Previous briefing')
})

test('previous briefing: none heard but it is the one last played (briefed:<session>, pre-0.7.0 rule): the section is there', async ($, on) => {
  const prompt = await promptWithPrevious($, on, earlier, { 'briefed:sess-1': 'a1|' })
  expect(prompt).toContain('Previous briefing')
  expect(prompt).toContain('Headline: Seed headline 1')
})

test('previous briefing: a fallback briefing is skipped', async ($, on) => {
  const prompt = await promptWithPrevious($, on, { ...earlier, heard: [0, 1], isFallback: true })
  expect(prompt).not.toContain('Previous briefing')
})

test('previous briefing: its follow-up questions are told as asked', async ($, on) => {
  const prompt = await promptWithPrevious($, on, { ...earlier, heard: [0, 1], qa: ANSWERED.qa })
  expect(prompt).toContain('The user asked: what is opus')
  expect(prompt).toContain('Answered: Opus is an audio codec.')
})

// ---- d-g. ask the briefer -------------------------------------------------------------------

test('ask, idle: one call with conversation, briefing and question; the QA is stored with usage and read aloud', async ($, on) => {
  const { r, ui, at } = await seeded($, on, [questionBriefing('a9', 'x')], { holdPlay: true, transcript: T9, summary: 'Opus is an audio codec.' })
  const ran = await reentry($, 'ask what is opus')
  expect(JSON.stringify(ran)).toContain('Asking the briefer...')
  await waitFor(() => r.played.length === 1, 'the answer to be read aloud', { r, ui })
  expect(r.prompts.length).toBe(1)
  expect(r.prompts[0]).toContain('[#2 CLAUDE]')
  expect(r.prompts[0]).toContain('The briefing the user heard:')
  expect(r.prompts[0]).toContain("The user's question: what is opus")
  const qa = history(r)[0]?.qa ?? []
  expect(qa.length).toBe(1)
  expect(qa[0]).toMatchObject({ question: 'what is opus', answer: 'Opus is an audio codec.', usage: USAGE })
  expect(qa[0]?.isError).toBeUndefined()
  // Changed on purpose (0.7.x): the answer is follow-up position 1 (after the three items),
  // moved to and read; 0.7.0 read it in reading mode on item 1 ("item 1/3 · answer 1/1").
  await at(/· follow-up 1\/1$/)
  await at(/^Opus is an audio codec\.$/)
  await at(/^> Q1\. what is opus$/)
  // the read card (🔊) is for a question's own message: a follow-up position has none
  expect(await ui.find({ type: 'Text', text: /^\u{1f50a}$/u })).toBeUndefined()
  await ui.unmount()
})

test('/reentry ask with nothing typed opens the ask dialog', async ($, on) => {
  const dialog = heldDialog(on)
  const { r } = await seeded($, on, [seedBriefing(1, 0)], { transcript: T9 })
  const ran = await reentry($, 'ask')
  expect(JSON.stringify(ran)).toContain('Opening the ask dialog...')
  await waitFor(dialog.opened, 'the ask dialog to open', { r })
  expect(JSON.stringify(dialog.calls[0])).toContain('What do you want to ask the briefer about this session?')
  dialog.release(askAnswer('Cancel'))
  await settle()
  expect(r.prompts.length).toBe(0)
})

test('ask while playing: the answer is shown, not read; playback goes on untouched', async ($, on) => {
  const { r, ui, at } = await seeded($, on, [seedBriefing(1, 0)], { holdPlay: true, transcript: T9, summary: 'Opus is an audio codec.' })
  await ui.press({ key: 'toggle' })
  await waitFor(() => r.played.length === 1, 'item 1 to play', { r, ui })
  await at(/^playing/)
  // Changed on purpose (0.7.x): the pane's text box is gone (asked with /reentry ask), and
  // an answer that arrives while something plays is listed as Q1, its text shown once you go there.
  await reentry($, 'ask what is opus')
  await at(/^Answer ready: l reads it aloud\.$/)
  await at(/^  Q1\. what is opus$/)
  await settle()
  expect(await hasText(ui, /^Opus is an audio codec\.$/)).toBe(false)
  expect(r.played.length).toBe(1)
  expect(await hasText(ui, /^Briefing 1\/1 · \d\d:\d\d · item 1\/2$/)).toBe(true)
  expect(await hasText(ui, /^playing/)).toBe(true)
  await ui.unmount()
})

test('ask with no briefing: a toast, and no model call', async ($, on) => {
  mock.clock(on)
  const r = rig(on, { transcript: T9 })
  await start($)
  await reentry($, 'ask something')
  await waitFor(() => r.toasts.length > 0, 'a toast', { r })
  expect(r.toasts).toEqual(['No briefing to ask about yet: run /reentry first.'])
  expect(r.prompts.length).toBe(0)
})

test('ask error: stored with isError, shown, not read aloud; no listen or note buttons', async ($, on) => {
  const { r, ui, at } = await seeded($, on, [seedBriefing(1, 0)], {
    holdPlay: true,
    transcript: T9,
    complete: () => ({ isAnswered: false, reason: 'api-error' }),
  })
  await reentry($, 'ask what is opus')
  await waitFor(() => (history(r)[0]?.qa ?? []).length === 1, 'the QA to be stored', { r, ui })
  expect(history(r)[0]?.qa?.[0]).toMatchObject({ question: 'what is opus', answer: 'No answer (api-error).', isError: true })
  await at(/^No answer \(api-error\)\.$/)
  await settle()
  expect(r.played.length).toBe(0)
  const keys = (await ui.findAll({ type: 'Button' })).map(b => b.key)
  expect(keys).not.toContain('qa-listen')
  expect(keys).not.toContain('qa-note')
  await ui.unmount()
})

// ---- h. the l and y buttons ----------------------------------------------------------------
// A live bug report had `l`, pressed while an answer was read, append the answer to the
// prompt. The kit presses by key only (no hotkey path), so these pin the plugin side: what
// each Button does, and that the keys and hotkeys drawn are unique.

test('l reads the newest answer (again while it plays), never fills the prompt', async ($, on) => {
  const { r, ui, at } = await seeded($, on, [ANSWERED], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'qa-listen' })
  await waitFor(() => r.played.length === 1, 'the answer to play', { r, ui })
  // Changed on purpose (0.7.x): l goes to the follow-up position ("follow-up 1/1"), not reading mode on item 1.
  await at(/· follow-up 1\/1$/)
  expect(r.presses).toEqual(['qa-listen'])
  await ui.press({ key: 'qa-listen' })
  await waitFor(() => r.played.length === 2, 'the answer to play again', { r, ui })
  await at(/follow-up 1\/1$/)
  await settle()
  expect(r.fills).toEqual([])
  expect(r.presses).toEqual(['qa-listen', 'qa-listen'])
  await ui.unmount()
})

test('y appends exactly the newest answer to the prompt as a note; playback is untouched', async ($, on) => {
  const { r, ui } = await seeded($, on, [ANSWERED], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'qa-listen' })
  await waitFor(() => r.played.length === 1, 'the answer to play', { r, ui })
  await ui.press({ key: 'qa-note' })
  await waitFor(() => r.fills.length > 0, 'the prompt to be filled', { r, ui })
  await settle()
  expect(r.fills).toEqual([{ text: NOTE, mode: 'append' }])
  expect(r.toasts).toEqual(['Answer added to your prompt.'])
  expect(r.played.length).toBe(1)
  expect(await hasText(ui, /follow-up 1\/1$/)).toBe(true)
  await ui.unmount()
})

test('the pane draws unique Button keys and hotkeys; l is qa-listen and y is qa-note', async ($, on) => {
  const { ui } = await seeded($, on, [{ ...questionBriefing('a9', 'x'), qa: ANSWERED.qa }], { transcript: T9 })
  const buttons = await ui.findAll({ type: 'Button' })
  const keys = buttons.map(b => b.key)
  expect(new Set(keys).size).toBe(keys.length)
  const hotkeys = buttons.map(b => b.props.hotkey).filter(h => h !== undefined)
  expect(new Set(hotkeys).size).toBe(hotkeys.length)
  expect(buttons.find(b => b.key === 'qa-listen')?.props.hotkey).toBe('l')
  expect(buttons.find(b => b.key === 'qa-note')?.props.hotkey).toBe('y')
  await ui.unmount()
})

// ---- i. the plugin's own ask dialog is not briefed -------------------------------------------

/** Presses `a` with the dialog held; a strip for another dialog is mounted meanwhile. */
async function ownAsk($: $T, on: OnT) {
  const dialog = heldDialog(on)
  const s = await seeded($, on, [seedBriefing(1, 0)], { transcript: T9, summary: 'An answer.' })
  await s.ui.press({ key: 'ask' })
  await waitFor(dialog.opened, 'the ask dialog to open', s)
  return { ...s, dialog }
}

test('own ask dialog: another dialog drawn meanwhile gets no strip and no recompute', async ($, on) => {
  const { r, ui, dialog } = await ownAsk($, on)
  const strip = await mountStrip($, 'toolu_other', [{ question: 'Which?', header: 'H', multiSelect: false, options: [{ label: 'a', description: 'b' }] }])
  expect(await strip.keepsBeneath()).toBe(true)
  expect((await strip.findAll({ type: 'Button' })).filter(b => (b.key ?? '').startsWith('strip-'))).toEqual([])
  expect(await strip.find({ type: 'Text', text: /Briefing not updated/ })).toBeUndefined()
  await settle()
  expect(r.prompts.length).toBe(0)
  await strip.unmount()
  dialog.release(askAnswer('Explain the current item in more detail'))
  await waitFor(() => r.prompts.length === 1, 'the question to be asked', { r, ui })
  expect(r.prompts[0]).toContain("The user's question: Explain this part of the briefing in more detail: Seed 1 overview.")
  await ui.unmount()
})

test('own ask dialog: Cancel asks nothing', async ($, on) => {
  const { r, ui, dialog } = await ownAsk($, on)
  dialog.release(askAnswer('Cancel'))
  await settle()
  expect(r.prompts.length).toBe(0)
  // the dialog is over for the plugin: a opens a new one
  await ui.press({ key: 'ask' })
  await waitFor(() => dialog.calls.length === 2, 'a second ask dialog', { r, ui })
  await ui.unmount()
})

test('own ask dialog: a dismissed (rejected) dialog asks nothing', async ($, on) => {
  const { r, ui, dialog } = await ownAsk($, on)
  dialog.reject()
  await settle()
  expect(r.prompts.length).toBe(0)
  // the dialog is over for the plugin: a opens a new one
  await ui.press({ key: 'ask' })
  await waitFor(() => dialog.calls.length === 2, 'a second ask dialog', { r, ui })
  await ui.unmount()
})

// ---- j. Opus clips and the WAV fallback ----------------------------------------------------

const isBaseWav = (p: string): boolean => /-base-am_michael-[a-z0-9]+\.wav$/.test(p)

test('clips are Opus in MP4: played as audio/mp4, the base WAV removed once encoded', async ($, on) => {
  mock.clock(on)
  const r = rig(on)
  await start($)
  await reentry($)
  await waitFor(() => r.played.length === 3, 'three clips to play', { r })
  expect(r.mimes).toEqual(['audio/mp4', 'audio/mp4', 'audio/mp4'])
  const encodes = r.argvs.filter(a => a.includes('libopus') && !a.some(x => x.startsWith('atempo')))
  expect(encodes.length).toBe(3)
  for (const e of encodes) expect(r.removed).toContain(e[e.indexOf('-i') + 1])
})

test('an existing .wav base with no .m4a is encoded, not synthesized again', async ($, on) => {
  mock.clock(on)
  const r = rig(on, { stat: p => (isBaseWav(p) ? 1 : undefined) })
  await start($)
  await reentry($)
  await waitFor(() => r.played.length === 3, 'three clips to play', { r })
  expect(r.argvs.some(a => a[1]?.endsWith('synth.py'))).toBe(false)
  expect(r.argvs.filter(a => a.includes('libopus') && !a.some(x => x.startsWith('atempo'))).length).toBe(3)
  expect(r.mimes).toEqual(['audio/mp4', 'audio/mp4', 'audio/mp4'])
})

test('ffmpeg without libopus: WAV clips (stretched to WAV), one toast, the WAV kept', async ($, on) => {
  mock.clock(on)
  const opts: Opts = {
    stat: p => (isBaseWav(p) ? 1 : undefined),
    run: argv => (argv.includes('libopus') ? { exitCode: 1, stderr: 'Unknown encoder libopus' } : {}),
  }
  const r = rig(on, opts)
  await start($)
  await reentry($)
  await waitFor(() => r.played.length === 3, 'three clips to play', { r })
  expect(r.mimes).toEqual(['audio/wav', 'audio/wav', 'audio/wav'])
  const stretch = r.argvs.find(a => a.includes('atempo=1.5')) ?? []
  expect(stretch.slice(-3, -1)).toEqual(['-f', 'wav'])
  expect(stretch[stretch.length - 1]).toMatch(/-x1\.5-am_michael-[a-z0-9]+\.wav\.part$/)
  expect(r.toasts).toEqual(['ffmpeg could not encode Opus (libopus); keeping clips as WAV, which take about ten times the space.'])
  expect(r.removed.some(isBaseWav)).toBe(false)
})

// ---- k. queue edges --------------------------------------------------------------------------

test('dismiss on the band clears the pending band and stores briefed:<session>', async ($, on) => {
  const clock = mock.clock(on)
  let focused = true
  const r = rig(on, { transcript: T9, rexFocused: () => focused })
  await start($)
  // away and back: blurred (rex poll while busy), focused again, then Claude goes idle
  await sessionState($, 'busy')
  focused = false
  await clock.advance(1500)
  focused = true
  await clock.advance(1500)
  await sessionState($, 'idle')
  await waitFor(() => r.toasts.some(t => /^Re-entry briefing ready/.test(t)), 'the offer toast', { r })
  const band = await $.ui.mount({
    plugin: 'reentry-brief',
    component: 'AbovePrompt',
    surface: 'terminal',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10 },
  } as never)
  await waitFor(() => hasText(band, /waiting on you/), 'the band', { r })
  expect(r.mem['briefed:sess-1']).toBeUndefined()
  await band.press({ key: 'band-dismiss' })
  await waitFor(() => r.mem['briefed:sess-1'] === `${history(r)[0]?.key}|`, 'briefed to be stored', { r })
  await waitFor(async () => !(await hasText(band, /waiting on you/)), 'the band to go', { r })
  expect(r.played.length).toBe(0)
  await band.unmount()
})

test('/reentry stop pauses', async ($, on) => {
  const { r, ui } = await playingFirst($, on)
  const ran = await reentry($, 'stop')
  expect(JSON.stringify(ran)).toContain('Briefing stopped.')
  await paneShows(ui, /^paused\b/, r)
  await ui.unmount()
})

test('outside a reading: next plays the next item and stays on the last; replay replays it; prev steps back', async ($, on) => {
  const { r, ui, at } = await seeded($, on, [seedBriefing(1, 0)], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'next' })
  await waitFor(() => r.played.length === 1, 'item 2 to play', { r, ui })
  await at(/item 2\/2$/)
  await ui.press({ key: 'next' }) // the last item: plays it again from the start
  await waitFor(() => r.played.length === 2, 'item 2 to play again', { r, ui })
  await at(/item 2\/2$/)
  await ui.press({ key: 'replay' })
  await waitFor(() => r.played.length === 3, 'the replay', { r, ui })
  await at(/item 2\/2$/)
  await ui.press({ key: 'prev' })
  await waitFor(() => r.played.length === 4, 'item 1 to play', { r, ui })
  await at(/item 1\/2$/)
  await ui.unmount()
})

test('older while playing stops playback and shows the older briefing at item 1, ready', async ($, on) => {
  const { r, ui, at } = await seeded($, on, [seedBriefing(1, 0), seedBriefing(2, 0)], { holdPlay: true, transcript: T9 })
  await ui.press({ key: 'next' })
  await waitFor(() => r.played.length === 1, 'item 2 to play', { r, ui })
  await at(/^Briefing 2\/2 · \d\d:\d\d · item 2\/2$/)
  await ui.press({ key: 'older' })
  await at(/^Briefing 1\/2 · \d\d:\d\d · item 1\/2$/)
  await at(/^ready$/)
  await at(/Seed headline 1/)
  for (const rel of r.releases) rel()
  await settle()
  expect(r.played.length).toBe(1)
  await ui.unmount()
})

test('playing to the end shows Done.', async ($, on) => {
  mock.clock(on)
  const r = rig(on)
  await start($)
  await reentry($)
  await waitFor(() => r.played.length === 3, 'three clips to play', { r })
  const ui = await mountPane($)
  await paneShows(ui, /^Done\.$/, r)
  await paneShows(ui, /item 3\/3$/, r)
  await ui.unmount()
})

test('a failing $.audio.play shows Playback failed', async ($, on) => {
  mock.clock(on)
  const r = rig(on, { playFails: 'no audio device' })
  await start($)
  await reentry($)
  await waitFor(() => r.played.length === 1, 'the first play', { r })
  const ui = await mountPane($)
  await paneShows(ui, /^Playback failed: .*no audio device/, r)
  await paneShows(ui, /^error/, r)
  await settle()
  expect(r.played.length).toBe(1)
  await ui.unmount()
})
