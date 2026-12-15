import { expect, test } from 'claude-code/testing'
import { buildDigest } from './digest'
import type { Briefing } from '../types'
import {
  CARD_PAD,
  CONTROLS,
  CONTROL_GAP,
  CONTROL_MAX_COLUMNS,
  HELP_LINES,
  HISTORY_MAX,
  STRIP_MAX_ROWS,
  addHeard,
  ageText,
  answerBriefing,
  baseClipPath,
  basePosition,
  buildBriefing,
  buildItems,
  cellWidth,
  clipPath,
  clipsToPrune,
  compactBriefing,
  controlsWidth,
  encodeArgv,
  formatClock,
  followUpAt,
  formatRate,
  headerText,
  isBlockFocused,
  mimeOf,
  nearestPreset,
  nextPresetDown,
  nextPresetUp,
  orderQuestions,
  originLabel,
  parseControl,
  parseHistory,
  parseServerLine,
  parseSynthOutput,
  plainText,
  promptRows,
  planLayoutRows,
  planRows,
  pushHistory,
  ringNext,
  ringPrev,
  rowWidth,
  splitLines,
  stepView,
  stretchArgv,
  stripPlan,
  tailArgv,
  tailPath,
  tailStart,
  wavSeconds,
} from './player'

// ---- speed, clips, ffmpeg, helper protocols, rex -------------------------------------------

test('speed presets: nearest snaps, up wraps 2 to 1, down stops at 1; the rate reads 1.5×', () => {
  expect([5, 0.1, 1.4, 1.6, 1.7, NaN].map(nearestPreset)).toEqual([2, 1, 1.5, 1.5, 1.75, 1.5])
  expect(nextPresetUp(1.5)).toBe(1.75)
  expect(nextPresetUp(2)).toBe(1) // wraps
  expect(nextPresetDown(1.25)).toBe(1)
  expect(nextPresetDown(1)).toBe(1) // stops at 1x
  expect(formatRate(1.5)).toBe('1.5×')
})

test('clip paths: base and x<rate> names per briefing, item and text; .m4a unless .wav is asked', () => {
  expect(clipPath('/d', 'b1', 2, 1.25, 'am_michael', 'hi')).toMatch(/^\/d\/clips\/b1-2-x1\.25-am_michael-[a-z0-9]+\.m4a$/)
  expect(clipPath('/d', 'b1', 2, 1.25, 'am_michael', 'hi', 'wav')).toMatch(/\.wav$/)
  expect(baseClipPath('/d', 'b1', 2, 'v', 'a', 'wav')).toBe(baseClipPath('/d', 'b1', 2, 'v', 'a').replace(/\.m4a$/, '.wav'))
  expect(clipPath('/d', 'b1', 2, 1, 'v', 'a')).toBe(baseClipPath('/d', 'b1', 2, 'v', 'a'))
  expect(baseClipPath('/d', 'b1', 2, 'v', 'a')).toMatch(/b1-2-base-v-/)
  expect(clipPath('/d', 'b1', 2, 1.5, 'v', 'a')).not.toBe(clipPath('/d', 'b1', 2, 1.5, 'v', 'b'))
})

test('ffmpeg argv: stretch and encode write Opus in MP4 (WAV on request); mime follows the extension', () => {
  expect(stretchArgv('ff', 'in.wav', 1.5, 'o.part', 'wav')).toEqual(['ff', '-loglevel', 'error', '-y', '-i', 'in.wav', '-filter:a', 'atempo=1.5', '-f', 'wav', 'o.part'])
  expect(stretchArgv('ff', 'in.m4a', 1.5, 'o.part')).toEqual(['ff', '-loglevel', 'error', '-y', '-i', 'in.m4a', '-filter:a', 'atempo=1.5', '-c:a', 'libopus', '-b:a', '32k', '-f', 'mp4', 'o.part'])
  expect(encodeArgv('ff', 'in.wav', 'o.part')).toEqual(['ff', '-loglevel', 'error', '-y', '-i', 'in.wav', '-c:a', 'libopus', '-b:a', '32k', '-f', 'mp4', 'o.part'])
  expect(mimeOf('/d/x.m4a')).toBe('audio/mp4')
  expect(mimeOf('/d/x.wav')).toBe('audio/wav')
})

test('server and synth protocol: lines split with the rest kept; reply lines and synth output parsed', () => {
  expect(splitLines('a\nb\nc')).toEqual({ lines: ['a', 'b'], rest: 'c' })
  expect(parseServerLine('{"id":"r1","out":"/x","seconds":2}')).toMatchObject({ id: 'r1', out: '/x' })
  expect(parseServerLine('{"id":"r1","error":"no"}')?.error).toBe('no')
  expect(parseServerLine('warning: x')).toBeNull()
  expect(parseSynthOutput('log\n{"out":"/x.wav","seconds":2.5}\n')).toEqual({ out: '/x.wav', seconds: 2.5 })
  expect(parseSynthOutput('{"error":"boom"}')).toBeNull()
})

test('rex focus: a block is focused when it is the focused block of the active window', () => {
  const inspect = {
    active_window_id: 'w1',
    windows: [
      { window_id: 'w1', focused_block_id: 'block:a', layers: [{ blocks: [{ block_id: 'block:a' }, { block_id: 'block:me' }] }] },
      { window_id: 'w2', focused_block_id: 'block:z', layers: [{ blocks: [{ block_id: 'block:z' }] }] },
    ],
  }
  expect(isBlockFocused(inspect, 'block:me')).toBe(false)
  expect(isBlockFocused(inspect, 'block:a')).toBe(true)
  expect(isBlockFocused(inspect, 'block:z')).toBe(false)
  expect(isBlockFocused(inspect, 'block:none')).toBeNull()
})

test('control files: known commands only, in order', async () => {
  expect(parseControl('next\nBOGUS\n  Faster \n\nstop\n')).toEqual(['next', 'faster', 'stop'])
  expect(parseControl('rm -rf /')).toEqual([])
})

// ---- items --------------------------------------------------------------------------------

const carryRows = [
  { role: 'user' as const, text: 'Add caching and logging', uuid: 'u1' },
  { role: 'assistant' as const, text: 'A: redis or memory? B: log level?', uuid: 'a1' },
  { role: 'user' as const, text: 'B: info', uuid: 'u2' },
  { role: 'assistant' as const, text: 'Still need A.', uuid: 'a2' },
  { role: 'user' as const, text: 'rename the util file', uuid: 'u3' },
  { role: 'assistant' as const, text: 'Renamed.', uuid: 'a3' },
]

test('orderQuestions: dialog first, then oldest, then newer; buildItems keeps that order; ageText', () => {
  const d = buildDigest(carryRows, 10000)
  const q = (label: string, firstRow: number, isInDialog: boolean) => ({
    label, firstRow, latestRow: firstRow, checkInsWaiting: 0, isInDialog, script: label,
  })
  const ordered = orderQuestions([q('newer', 4, false), q('dialog', 4, true), q('oldest', 2, false)])
  expect(ordered.map(x => x.label)).toEqual(['dialog', 'oldest', 'newer'])
  const items = buildItems({ headline: 'h', updates: '', questions: ordered }, d)
  expect(items.map(i => i.kind)).toEqual(['headline', 'question', 'question', 'question'])
  expect(items[2]?.originUuid).toBe('a1')
  expect(ageText(3)).toBe('first raised 3 check-ins ago')
  expect(ageText(1)).toBe('first raised 1 check-in ago')
})

// ---- the dialog strip and the pane's controls ----------------------------------------------

test('the dialog strip plan stays within its hard row budget, with the rate on the status line', async () => {
  const long = 'x'.repeat(300)
  for (const hasOrigin of [true, false]) {
    for (const speed of [1, 1.25, 1.5, 1.75, 2]) {
      const plan = stripPlan({ phase: 'synthesizing', index: 3, count: 12, speed, title: long, isQuestion: true, hasOrigin, age: long })
      expect(planRows(plan)).toBeLessThanOrEqual(STRIP_MAX_ROWS) // every Button counted as a row
      expect(planLayoutRows(plan)).toBeLessThanOrEqual(2)
      expect(plan.status.length).toBeLessThanOrEqual(30)
      expect(plan.rows[0]?.length).toBe(5) // all transport buttons on one row
      expect(rowWidth(plan.rows[0] ?? [])).toBeLessThanOrEqual(30) // emoji count 2 columns
    }
  }
  const plan = stripPlan({ phase: 'playing', index: 0, count: 3, speed: 1.5, title: 'Overview', isQuestion: false, hasOrigin: false, age: '' })
  expect(plan.status).toContain('1.5×')
})

test('help lists every key with its icon, the presets, the click-only strip and /reentry', () => {
  const help = HELP_LINES.join('\n')
  for (const k of ['[', ']', 'p', 'n', 's', 'r', '-', '=', 'o', 't', 'a', 'l', 'y', 'q', '?']) expect(help).toContain(`${k} `)
  expect(help).toMatch(/follow-up/)
  expect(help).toMatch(/\/reentry show/)
  expect(help).not.toMatch(/Tab/)
  for (const icon of ['⏮', '⏭', '◀', '▶', '⏯', '\u{1f501}', '\u{1f53d}', '\u{1f53c}', '\u{1f4cd}', '\u{1f50a}', '✖']) expect(help).toContain(icon)
  expect(help).toMatch(/stops at 1×/)
  expect(help).toMatch(/wraps to 1×/)
  expect(help).toMatch(/click-only/)
  expect(help).toMatch(/\/reentry or ctrl\+x v/)
  expect(help).toMatch(/\/reentry voice/)
  expect(cellWidth('\u{1f53d}')).toBe(2)
  expect(cellWidth('◀')).toBe(1)
})

test('pane controls: real chrome (1 column per card) puts the whole row, rate included, under 60 columns', () => {
  expect(CARD_PAD).toBe(1)
  expect(rowWidth([{ label: '\u{1f53d}' }], CARD_PAD)).toBe(3)
  expect(rowWidth([{ label: '\u{1f53d}' }])).toBe(6) // a `[ label ]` Button is 4 columns of chrome
  expect(CONTROLS.map(c => c.hotkey)).toEqual(['[', ']', 'p', 'n', 's', 'r', '-', '=', 'o', 't', 'a', 'q', '?'])
  for (const speed of [1, 1.25, 1.5, 1.75, 2]) expect(controlsWidth(speed)).toBeLessThanOrEqual(CONTROL_MAX_COLUMNS)
  expect(controlsWidth(1.5)).toBe(rowWidth(CONTROLS, CARD_PAD) + 4 + CONTROLS.length * CONTROL_GAP)
})

test('plainText strips markdown markers; originLabel names row and age', () => {
  expect(plainText('**How `o` works now:** see [docs](https://x.y)\n\n\n\n# Title\n* one\n> quote')).toBe('How o works now: see docs\n\nTitle\n- one\nquote')
  expect(plainText('snake_case_name and 2*3*4')).toBe('snake_case_name and 2*3*4')
  expect(originLabel(40, 3)).toBe('First asked (row 40, 3 check-ins ago):')
  expect(originLabel(2, 1)).toBe('First asked (row 2, 1 check-in ago):')
  expect(originLabel(2, 0)).toBe('First asked (row 2, since your last prompt):')
})

// ---- history ----------------------------------------------------------------------------------

const B = (key: string, id = key): Briefing => ({
  id, createdAt: 1, key, dialogId: '', headline: key, items: [], questionCount: 0, hasUpdates: false, isFallback: false,
})

test('pushHistory caps at 10, drops the oldest, and replaces a same-key newest instead of duplicating', () => {
  let list: Briefing[] = []
  const dropped: string[] = []
  for (let n = 1; n <= 12; n++) {
    const out = pushHistory(list, B(`k${n}`))
    list = out.list
    dropped.push(...out.dropped.map(d => d.id))
  }
  expect(HISTORY_MAX).toBe(10)
  expect(list.map(b => b.key)).toEqual(['k3', 'k4', 'k5', 'k6', 'k7', 'k8', 'k9', 'k10', 'k11', 'k12'])
  expect(dropped).toEqual(['k1', 'k2'])
  const same = pushHistory(list, B('k12', 'k12-new'))
  expect(same.list.length).toBe(10)
  expect(same.list[9]?.id).toBe('k12-new')
  expect(same.dropped.map(d => d.id)).toEqual(['k12'])
  expect(pushHistory(list, B('k12')).dropped).toEqual([]) // identical id: nothing to delete
})

test('stored history is compact and parses back; junk is dropped', () => {
  const big = { ...B('k'), items: [{ kind: 'headline', title: 't', script: 's', excerpt: 'x'.repeat(5000), firstRow: 0, checkInsWaiting: 0, isInDialog: false, originUuid: '', originPrint: '' }] } as never
  const c = compactBriefing(big)
  expect(c.items[0]?.excerpt.length).toBe(600)
  expect(parseHistory(JSON.parse(JSON.stringify([c, 5, null, { id: 1 }]))).length).toBe(1)
  expect(parseHistory('nope')).toEqual([])
})

test('addHeard adds new in-range indexes, sorted; nothing new returns the same list', () => {
  const rows = [
    { role: 'user' as const, text: 'Add caching', uuid: 'u1' },
    { role: 'assistant' as const, text: 'Choose D1 (redis) or D2 (memory). I recommend D2.', uuid: 'a1' },
  ]
  const digest = buildDigest(rows, 10000)
  const summary = { headline: 'One decision is waiting.', questions: [{ label: 'Cache', firstRow: 2, latestRow: 2, checkInsWaiting: 0, isInDialog: false, script: 'Pick redis or in-memory.' }], updates: 'Nothing else changed.' }
  const b = (id: string, key: string) => buildBriefing(id, key, summary, digest, false)
  const list = [{ ...b('x1', 'k1'), heard: [0] }, b('x2', 'k2'), { ...b('x3', 'k3'), heard: [1] }]
  const once = addHeard(list, 'x2', [2, 0, 9])
  expect(once[1]?.heard).toEqual([0, 2])
  expect(addHeard(once, 'x2', [0])).toBe(once)
  // the dwell marks [0, index]: on item 0 that is [0, 0], stored once
  expect(addHeard(list, 'x2', [0, 0])[1]?.heard).toEqual([0])
})

test('clipsToPrune matches base and x<rate> clips (.m4a and .wav) of dropped ids only', () => {
  const names = [
    'abc1-0-base-v-h.wav', 'abc1-2-x1.5-v-h.wav', 'abc10-0-base-v-h.wav', 'xyz-0-base-v-h.wav', 'abc1-0-x2-v-h.wav.part',
    'abc1-1-base-v-h.m4a', 'abc1-3-x1.75-v-h.m4a', 'abc10-1-base-v-h.m4a', 'abc1-1-x2-v-h.m4a.part',
  ]
  expect(clipsToPrune(names, ['abc1'])).toEqual(['abc1-0-base-v-h.wav', 'abc1-2-x1.5-v-h.wav', 'abc1-1-base-v-h.m4a', 'abc1-3-x1.75-v-h.m4a'])
  expect(clipsToPrune(names, [])).toEqual([])
  // tails (WAV, and Opus since 0.7.x) and the clips of an answer read aloud (<id>-a<time>) go with their brief
  expect(clipsToPrune(['abc1-0-tail.wav', 'abc1-0-tail.m4a', 'abc1-ax1-0-base-v-h.m4a', 'abc10-0-tail.m4a'], ['abc1'])).toEqual(['abc1-0-tail.wav', 'abc1-0-tail.m4a', 'abc1-ax1-0-base-v-h.m4a'])
})

test('stepView stays inside the history; headerText reads Briefing n/m · HH:MM · item i/j, then the part read', () => {
  expect(stepView(0, 5, 'older')).toBe(0)
  expect(stepView(4, 5, 'newer')).toBe(4)
  expect(stepView(2, 5, 'older')).toBe(1)
  expect(stepView(2, 5, 'newer')).toBe(3)
  const at = new Date(2026, 3, 2, 14, 32).getTime()
  expect(formatClock(at)).toBe('14:32')
  expect(headerText({ viewed: 1, count: 5, createdAt: at, index: 2, items: 6, speed: 1.5 })).toBe('Briefing 2/5 · 14:32 · item 3/6')
  expect(formatClock(new Date(2026, 3, 2, 9, 5).getTime())).toBe('09:05')
  expect(headerText({ viewed: 1, count: 5, createdAt: at, index: 2, items: 6, speed: 1.5, reading: { part: 2, parts: 7 } })).toBe('Briefing 2/5 · 14:32 · item 3/6 · reading 2/7')
  expect(headerText({ viewed: 1, count: 5, createdAt: at, index: 2, items: 6, speed: 1.5, reading: null })).toBe('Briefing 2/5 · 14:32 · item 3/6')
  // a follow-up position: past the items
  expect(headerText({ viewed: 0, count: 1, createdAt: at, index: 6, items: 6, qas: 2, speed: 1.5 })).toBe('Briefing 1/1 · 14:32 · follow-up 1/2')
  expect(headerText({ viewed: 0, count: 1, createdAt: at, index: 7, items: 6, qas: 2, speed: 1.5 })).toBe('Briefing 1/1 · 14:32 · follow-up 2/2')
})

test('the n/p ring: items, then follow-ups, wrapping; with no follow-ups the old rules (stay at the ends)', () => {
  // no follow-ups: n stays on the last item, p on the first (nextIndex/prevIndex)
  expect(ringNext(2, 3, 0)).toBe(2)
  expect(ringNext(0, 3, 0)).toBe(1)
  expect(ringPrev(0, 3, 0)).toBe(0)
  expect(ringPrev(2, 3, 0)).toBe(1)
  // three items and two follow-ups: 0 1 2 | 3 4, then back to 0
  expect(ringNext(2, 3, 2)).toBe(3)
  expect(ringNext(3, 3, 2)).toBe(4)
  expect(ringNext(4, 3, 2)).toBe(0)
  expect(ringPrev(3, 3, 2)).toBe(2)
  expect(ringPrev(0, 3, 2)).toBe(4)
  expect(ringPrev(4, 3, 2)).toBe(3)
  // a stale index past the end is held inside the ring
  expect(ringPrev(9, 3, 2)).toBe(3)
  expect(ringNext(9, 3, 0)).toBe(2)
})

test('followUpAt maps positions past the items to b.qa; answerBriefing derives one item per part', () => {
  const b = { id: 'b1', createdAt: 0, key: 'k', dialogId: '', headline: 'h', questionCount: 0, hasUpdates: false, isFallback: false,
    items: [{ kind: 'headline', title: 'Overview', script: 'o', excerpt: '', firstRow: 0, checkInsWaiting: 0, isInDialog: false, originUuid: '', originPrint: '' }],
    qa: [{ question: 'q1', answer: 'a1', at: 35 }, { question: 'q2', answer: 'a2', at: 36 }] } as Briefing
  expect(followUpAt(b, 0)).toBeUndefined()
  expect(followUpAt(b, 1)?.question).toBe('q1')
  expect(followUpAt(b, 2)?.question).toBe('q2')
  expect(followUpAt(b, 3)).toBeUndefined()
  expect(followUpAt(null, 1)).toBeUndefined()
  const d = answerBriefing(b, b.qa?.[1] as never, ['one.', 'two.'])
  expect(d.id).toBe('b1-a10')
  expect(d.items.map(i => i.script)).toEqual(['one.', 'two.'])
})

test('promptRows: one row per line, long lines wrap at the prompt width', () => {
  expect(promptRows('', 80)).toBe(1)
  expect(promptRows('hello', 80)).toBe(1)
  expect(promptRows('a\nb\nc', 80)).toBe(3)
  expect(promptRows('x'.repeat(76), 80)).toBe(1)
  expect(promptRows('x'.repeat(77), 80)).toBe(2)
})

// ---- resume mid-item -------------------------------------------------------------------------

test('basePosition: offset plus elapsed seconds times the rate', () => {
  expect(basePosition(0, 1000, 3000, 1.5)).toBe(3)
  expect(basePosition(2.75, 10_000, 12_000, 2)).toBe(6.75)
  expect(basePosition(1, 5000, 4000, 2)).toBe(1) // a clock that went back adds nothing
})

test('tailStart backtracks 0.25 s and floors at 0', () => {
  expect(tailStart(3)).toBe(2.75)
  expect(tailStart(0.1)).toBe(0)
})

test('tailArgv seeks the base clip and stretches; rate 1 has no filter', () => {
  expect(tailArgv('ffmpeg', '/b.wav', 2.75, 1.75, '/o.part')).toEqual([
    'ffmpeg', '-loglevel', 'error', '-y', '-ss', '2.75', '-i', '/b.wav', '-filter:a', 'atempo=1.75', '-f', 'wav', '/o.part',
  ])
  expect(tailArgv('ffmpeg', '/b.wav', 2.75, 1, '/o.part')).not.toContain('-filter:a')
  expect(tailPath('/d', 'b1', 2)).toBe('/d/clips/b1-2-tail.wav')
  expect(tailPath('/d', 'b1', 2, 'm4a')).toBe('/d/clips/b1-2-tail.m4a')
})

test('wavSeconds reads the data size over the byte rate; junk is null', () => {
  const h = new Uint8Array(44)
  const put = (at: number, v: number): void => { for (let k = 0; k < 4; k++) h[at + k] = (v >>> (8 * k)) & 255 }
  h.set([82, 73, 70, 70], 0)
  h.set([100, 97, 116, 97], 36)
  put(28, 48000)
  put(40, 96000)
  expect(wavSeconds(btoa(String.fromCharCode(...h)))).toBe(2)
  expect(wavSeconds('UklGRg==')).toBeNull()
})
