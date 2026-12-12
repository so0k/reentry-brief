import { expect, test } from 'claude-code/testing'
import { buildDigest } from './digest'
import type { Briefing } from '../types'
import { CARD_PAD, CONTROLS, CONTROL_GAP, CONTROL_MAX_COLUMNS, HELP_LINES, controlsWidth, originLabel, plainText, HISTORY_MAX, STRIP_MAX_ROWS, ageText, baseClipPath, buildItems, cellWidth, clipPath, clipsToPrune, compactBriefing, formatClock, formatRate, headerText, parseHistory, pushHistory, rowWidth, stepView, isBlockFocused, nearestPreset, nextPresetDown, nextPresetUp, orderQuestions, parseControl, parseServerLine, parseSynthOutput, planLayoutRows, planRows, splitLines, stretchArgv, stripPlan, basePosition, tailArgv, tailStart, wavSeconds } from './player'
import { findRequestId, noteSeen, resetSeen } from './origin'
import { SUMMARY_SCHEMA, buildPrompt, fallbackSummary, parseSummary, summarize } from './summarize'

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
      complete: async (req: { prompt: string }) => {
        sent = req.prompt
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

test('player helpers: speed clamp, clip names, synth output, rex focus', async () => {
  expect([5, 0.1, 1.4, 1.6, 1.7, NaN].map(nearestPreset)).toEqual([2, 1, 1.5, 1.5, 1.75, 1.5])
  expect(nextPresetUp(1.5)).toBe(1.75)
  expect(nextPresetUp(2)).toBe(1) // wraps
  expect(nextPresetDown(1.25)).toBe(1)
  expect(nextPresetDown(1)).toBe(1) // stops at 1x
  expect(formatRate(1.5)).toBe('1.5\u00d7')
  expect(clipPath('/d', 'b1', 2, 1.25, 'am_michael', 'hi')).toMatch(/^\/d\/clips\/b1-2-x1\.25-am_michael-[a-z0-9]+\.wav$/)
  expect(clipPath('/d', 'b1', 2, 1, 'v', 'a')).toBe(baseClipPath('/d', 'b1', 2, 'v', 'a'))
  expect(baseClipPath('/d', 'b1', 2, 'v', 'a')).toMatch(/b1-2-base-v-/)
  expect(clipPath('/d', 'b1', 2, 1.5, 'v', 'a')).not.toBe(clipPath('/d', 'b1', 2, 1.5, 'v', 'b'))
  expect(stretchArgv('ff', 'in.wav', 1.5, 'o.part')).toEqual(['ff', '-loglevel', 'error', '-y', '-i', 'in.wav', '-filter:a', 'atempo=1.5', '-f', 'wav', 'o.part'])
  expect(splitLines('a\nb\nc')).toEqual({ lines: ['a', 'b'], rest: 'c' })
  expect(parseServerLine('{"id":"r1","out":"/x","seconds":2}')).toMatchObject({ id: 'r1', out: '/x' })
  expect(parseServerLine('{"id":"r1","error":"no"}')?.error).toBe('no')
  expect(parseServerLine('warning: x')).toBeNull()
  expect(parseSynthOutput('log\n{"out":"/x.wav","seconds":2.5}\n')).toEqual({ out: '/x.wav', seconds: 2.5 })
  expect(parseSynthOutput('{"error":"boom"}')).toBeNull()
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

test('prompt carries the open dialog; fallback has no questions; order is dialog, oldest, newer', async () => {
  const d = buildDigest(carryRows, 10000)
  const dialog = { toolUseId: 't1', questions: [{ header: 'Log', question: 'Which level?', options: ['info', 'debug'] }] }
  expect(buildPrompt(d, dialog)).toContain('Open dialog')
  expect(buildPrompt(d, dialog)).toContain('info | debug')
  expect(buildPrompt(d)).not.toContain('Open dialog')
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

test('control files: known commands only, in order', async () => {
  expect(parseControl('next\nBOGUS\n  Faster \n\nstop\n')).toEqual(['next', 'faster', 'stop'])
  expect(parseControl('rm -rf /')).toEqual([])
})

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
  expect(plan.status).toContain('1.5\u00d7')
})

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

test('clipsToPrune matches base and x<rate> clips of dropped ids only', () => {
  const names = ['abc1-0-base-v-h.wav', 'abc1-2-x1.5-v-h.wav', 'abc10-0-base-v-h.wav', 'xyz-0-base-v-h.wav', 'abc1-0-x2-v-h.wav.part']
  expect(clipsToPrune(names, ['abc1'])).toEqual(['abc1-0-base-v-h.wav', 'abc1-2-x1.5-v-h.wav'])
  expect(clipsToPrune(names, [])).toEqual([])
})

test('stepView stays inside the history; headerText reads Briefing n/m · HH:MM · item i/j · rate', () => {
  expect(stepView(0, 5, 'older')).toBe(0)
  expect(stepView(4, 5, 'newer')).toBe(4)
  expect(stepView(2, 5, 'older')).toBe(1)
  expect(stepView(2, 5, 'newer')).toBe(3)
  const at = new Date(2026, 3, 2, 14, 32).getTime()
  expect(formatClock(at)).toBe('14:32')
  expect(headerText({ viewed: 1, count: 5, createdAt: at, index: 2, items: 6, speed: 1.5 })).toBe('Briefing 2/5 \u00b7 14:32 \u00b7 item 3/6')
  expect(formatClock(new Date(2026, 3, 2, 9, 5).getTime())).toBe('09:05')
  expect(headerText({ viewed: 1, count: 5, createdAt: at, index: 2, items: 6, speed: 1.5, reading: { part: 2, parts: 7 } })).toBe('Briefing 2/5 \u00b7 14:32 \u00b7 item 3/6 \u00b7 reading 2/7')
  expect(headerText({ viewed: 1, count: 5, createdAt: at, index: 2, items: 6, speed: 1.5, reading: null })).toBe('Briefing 2/5 \u00b7 14:32 \u00b7 item 3/6')
})

test('help lists every key with its icon, the presets, the click-only strip and /reentry', () => {
  const help = HELP_LINES.join('\n')
  for (const k of ['[', ']', 'p', 'n', 's', 'r', '-', '=', 'o', 't', 'q', '?']) expect(help).toContain(`${k} `)
  for (const icon of ['\u23ee', '\u23ed', '\u25c0', '\u25b6', '\u23ef', '\u{1f501}', '\u{1f53d}', '\u{1f53c}', '\u{1f4cd}', '\u{1f50a}', '\u2716']) expect(help).toContain(icon)
  expect(help).toMatch(/stops at 1\u00d7/)
  expect(help).toMatch(/wraps to 1\u00d7/)
  expect(help).toMatch(/click-only/)
  expect(help).toMatch(/\/reentry or ctrl\+x v/)
  expect(cellWidth('\u{1f53d}')).toBe(2)
  expect(cellWidth('\u25c0')).toBe(1)
})

test('pane controls: real chrome (1 column per card) puts the whole row, rate included, under 60 columns', () => {
  expect(CARD_PAD).toBe(1)
  expect(rowWidth([{ label: '\u{1f53d}' }], CARD_PAD)).toBe(3)
  expect(rowWidth([{ label: '\u{1f53d}' }])).toBe(6) // a `[ label ]` Button is 4 columns of chrome
  expect(CONTROLS.map(c => c.hotkey)).toEqual(['[', ']', 'p', 'n', 's', 'r', '-', '=', 'o', 't', 'q', '?'])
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
