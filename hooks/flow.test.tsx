import { expect, mock, test } from 'claude-code/testing'

import { configure } from './controller'
import { CONTROLS, CONTROL_MAX_COLUMNS, controlsWidth, speechParts } from './player'

// The test environment has timers; the declaration kit does not type them.
declare function setTimeout(fn: () => void, ms: number): unknown

const PANE = {
  plugin: 'reentry-brief',
  component: 'Pane',
  requestId: 'reentry',
  surface: 'terminal',
  props: {
    title: 'Re-entry briefing',
    isFocused: true,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const entry = (o: unknown): string => JSON.stringify(o)
const userRow = (uuid: string, text: string): string =>
  entry({ type: 'user', uuid, message: { role: 'user', content: text } })
const claudeRow = (uuid: string, text: string): string =>
  entry({ type: 'assistant', uuid, message: { content: [{ type: 'text', text }] } })

const TRANSCRIPT = [
  userRow('u1', 'Add caching'),
  claudeRow('a1', 'Choose D1 (redis) or D2 (memory). I recommend D2.'),
].join('\n')

const SUMMARY = JSON.stringify({
  headline: 'One decision is waiting.',
  questions: [
    {
      label: 'Cache choice',
      firstRow: 2,
      latestRow: 2,
      checkInsWaiting: 0,
      isInDialog: false,
      script: 'Pick redis or in-memory. I recommend in-memory.',
    },
  ],
  updates: 'Nothing else changed.',
})
const USAGE = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
const DONE = { exitCode: 0, stderr: '', isStdoutTruncated: false, isStderrTruncated: false }

type Rig = {
  prompts: string[]
  stdins: string[]
  played: string[]
  argvs: string[][]
  envs: Record<string, string>[]
  speaks: string[]
  removed: string[]
  renamed: string[][]
  toasts: string[]
  /** Request lines the fake Kokoro server received. */
  serverLines: string[]
  /** Pending plays: resolve one to let that clip end. */
  releases: (() => void)[]
  /** The in-memory $.store. */
  mem: Record<string, unknown>
  /** File names the clips dir lists. */
  listing: string[]
  /** Clip files that exist on disk: clear it to delete them. */
  written: Set<string>
}

type Opts = { /** Clips on disk at start: name -> mtimeMs. */ clips?: Record<string, number>; run?: (argv: string[]) => { exitCode?: number; stdout?: string; stderr?: string }; stat?: (path: string) => number | null; bare?: boolean; platform?: string; server?: boolean; ffmpegFails?: boolean; transcript?: string; summary?: string; holdPlay?: boolean; seed?: Record<string, unknown>; control?: () => string | null }

// Stubs everything beneath the plugin; returns what the stubs saw.
function rig(on: Parameters<NonNullable<Parameters<typeof test>[2]>>[1], o: Opts = {}): Rig {
  const r: Rig = { prompts: [], stdins: [], played: [], argvs: [], envs: [], speaks: [], removed: [], renamed: [], toasts: [], serverLines: [], releases: [], mem: { ...(o.seed ?? {}) }, listing: Object.keys(o.clips ?? {}), written: new Set() }
  const cur = (): string => o.transcript ?? TRANSCRIPT
  on('command.register', () => ({ value: { command: 'reentry' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.panes', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'sess-1' }))
  on('session.info', () => ({
    value: { transcriptPath: '/t/session.jsonl', state: { status: 'idle' }, platform: (o.platform ?? 'macos') as never },
  }))
  const written = r.written
  on('fs.stat', (_, e) => {
    if (e.path.endsWith('.jsonl')) return { value: { size: cur().length } as never }
    const sized = o.stat?.(e.path)
    if (sized !== undefined) return sized === null ? { deny: 'ENOENT' } : { value: { size: sized } as never }
    if (written.has(e.path)) return { value: { size: 1 } as never }
    // A finished voice setup (setup.sh): the venv and both model files. `bare` is a machine without it.
    if (!o.bare) {
      if (e.path === '/home/me/.cache/reentry-brief/venv/bin/python') return { value: { size: 1 } as never }
      if (e.path === '/home/me/.cache/reentry-brief/models/kokoro-v1.0.onnx') return { value: { size: 325532387 } as never }
      if (e.path === '/home/me/.cache/reentry-brief/models/voices-v1.0.bin') return { value: { size: 28214398 } as never }
    }
    return { deny: 'ENOENT' }
  })
  on('store.get', (_, e) => ({ value: r.mem[(e as { key: string }).key] }))
  on('store.set', (_, e) => {
    const a = e as { key: string; value: unknown }
    r.mem[a.key] = JSON.parse(JSON.stringify(a.value))
    return { value: undefined }
  })
  on('fs.list', () => ({
    value: r.listing.map(name => ({ name, kind: 'file', size: 1, mtimeMs: o.clips?.[name] ?? 0, isLink: false })) as never,
  }))
  on('fs.exists', (_, e) => ({ value: e.path.includes('/control/') && o.control?.() != null }))
  let taken = ''
  on('fs.rename', (_, e) => {
    const a = e as { from?: string; to?: string }
    if (a.from?.endsWith('.part')) {
      r.renamed.push([a.from, a.to ?? ''])
      written.add(a.to ?? '')
      return { value: undefined }
    }
    if (!a.from?.includes('/control/') || o.control?.() == null) return { deny: 'ENOENT' }
    taken = o.control() ?? ''
    r.renamed.push([a.from, a.to ?? ''])
    return { value: undefined }
  })
  on('fs.remove', (_, e) => {
    r.removed.push(e.path)
    return { value: undefined }
  })
  on('fs.read', (_, e) => {
    const args = e as { as?: string; path?: string }
    if (args.path?.endsWith('.taking')) return { value: taken }
    if (args.path?.includes('/control/')) return { value: o.control?.() ?? '' }
    return args.as === 'bytes' ? { value: { base64: 'UklGRg==' } } : { value: cur() }
  })
  on('env.get', (_, e) => ({ value: (e as { name?: string }).name === 'HOME' ? '/home/me' : undefined }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data' } }))
  on('model.complete', (_, e) => {
    r.prompts.push(String((e as { prompt?: string }).prompt))
    return { value: { isAnswered: true, text: o.summary ?? SUMMARY, usage: USAGE } }
  })
  on('process.run', (_, e) => {
    const args = e as { argv?: string[]; init?: { stdin?: string; env?: Record<string, string> } }
    if (args.argv?.[0] === 'rex') {
      // Engine focus is unknown in tests, so the mod falls back to polling rex.
      return { value: { ...DONE, stdout: '{"block_id":"block:me"}' } }
    }
    r.argvs.push(args.argv ?? [])
    r.envs.push((args.init as { env?: Record<string, string> } | undefined)?.env ?? {})
    if (o.run) return { value: { ...DONE, stdout: '', ...o.run(args.argv ?? []) } }
    r.stdins.push(args.init?.stdin ?? '')
    if (args.argv?.[0]?.endsWith('ffmpeg') && o.ffmpegFails) return { value: { ...DONE, exitCode: 1, stdout: '', stderr: 'boom' } }
    if (args.argv?.[0]?.endsWith('ffmpeg')) return { value: { ...DONE, stdout: '' } }
    try {
      written.add((JSON.parse(args.init?.stdin ?? '{}') as { out?: string }).out ?? '')
    } catch {
      // not a synth request
    }
    return { value: { ...DONE, stdout: '{"out":"/data/x.wav","seconds":2}' } }
  })
  // The persistent Kokoro server: a fake child that answers each request line.
  const pieces: { stream: 'stdout'; text: string }[] = []
  let waiter: (() => void) | null = null
  if (!o.server) on('process.open', () => ({ deny: 'no server in this test' }))
  else {
    on('process.open', () => ({ value: { token: 'tok' } as never }))
    on('process.send', (_, e) => {
      const line = (e as { text?: string }).text ?? ''
      r.serverLines.push(line)
      const req = JSON.parse(line) as { id: string; out: string }
      written.add(req.out)
      pieces.push({ stream: 'stdout', text: `noise\n${JSON.stringify({ id: req.id, out: req.out, seconds: 2 }).slice(0, 10)}` })
      pieces.push({ stream: 'stdout', text: `${JSON.stringify({ id: req.id, out: req.out, seconds: 2 }).slice(10)}\n` })
      waiter?.()
      return { value: undefined }
    })
    on('process.read', async () => {
      while (pieces.length === 0) await new Promise<void>(res => { waiter = res })
      return { value: pieces.shift() as never }
    })
    on('process.close', () => ({ value: undefined }))
  }
  on('audio.speak', (_, e) => {
    r.speaks.push(String((e as { text?: string }).text))
    return { value: { via: 'system' as const } }
  })
  on('audio.play', () => {
    r.played.push('clip')
    if (!o.holdPlay) return { value: undefined }
    return new Promise<{ value: undefined }>(res => {
      r.releases.push(() => res({ value: undefined }))
    })
  })
  on('ui.toast', (_, e) => {
    r.toasts.push(String((e as { text?: string }).text))
    return { value: undefined }
  })
  return r
}

const until = async (what: () => boolean, tries = 300): Promise<void> => {
  for (let i = 0; i < tries && !what(); i++) await new Promise<void>(r => setTimeout(r, 5))
}

test('/reentry summarizes, synthesizes with the python helper and plays', async ($, on) => {
  mock.clock(on)
  const r = rig(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ran = await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  expect(ran).toBeDefined()

  await until(() => r.played.length >= 3)
  expect(r.prompts.length).toBe(1)
  expect(r.prompts[0]).toContain('D2 (memory)')
  // headline, one question and the catch-up: three clips
  expect(r.played.length).toBe(3)
  // userConfig left empty: the setup.sh venv is auto-detected and the models folder is passed on
  expect(r.argvs[0]?.[0]).toBe('/home/me/.cache/reentry-brief/venv/bin/python')
  expect(r.envs[0]?.REENTRY_MODELS_DIR).toBe('/home/me/.cache/reentry-brief/models')
  expect(r.argvs[0]?.[1]).toMatch(/tts\/synth\.py$/)
  const sent = JSON.parse(r.stdins[0] ?? '{}') as { text: string; voice: string; speed: number }
  expect(sent.voice).toBe('am_michael')
  // Kokoro always renders at 1x; the 1.5x preset is an ffmpeg stretch of that base clip
  expect(sent.speed).toBe(1)
  // Kokoro's WAV is encoded to Opus in MP4 first; the stretch writes Opus too
  const encode = r.argvs.find(a => a[0]?.endsWith('ffmpeg') && !a.some(x => x.startsWith('atempo'))) ?? []
  expect(encode).toContain('libopus')
  expect(encode[encode.indexOf('-i') + 1]).toMatch(/-0-base-am_michael-[a-z0-9]+\.wav$/)
  expect(encode[encode.length - 1]).toMatch(/-0-base-am_michael-[a-z0-9]+\.m4a\.part$/)
  const stretch = r.argvs.find(a => a[0]?.endsWith('ffmpeg') && a.includes('atempo=1.5')) ?? []
  expect(stretch).toContain('libopus')
  expect(stretch[stretch.length - 1]).toMatch(/-x1\.5-am_michael-[a-z0-9]+\.m4a\.part$/)
  expect(sent.text).toContain('One decision is waiting')

  const ui = await $.ui.mount({ ...PANE })
  expect((await ui.find({ type: 'Text', text: /One decision is waiting/ }))?.text).toContain('waiting')
  expect(await ui.find({ type: 'Text', text: /Cache choice/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /What happened meanwhile/ })).toBeDefined()
  // A button only queues an action; the driver applies it.
  await ui.press({ key: 'slower' })
  let slower: unknown
  for (let i = 0; i < 200 && !slower; i++) {
    await new Promise<void>(r => setTimeout(r, 5))
    slower = await ui.find({ type: 'Text', text: /^ 1\.25×$/ })
  }
  expect(slower).toBeDefined()
  await ui.unmount()
})

test('the pane says so when there is no briefing yet', async ($) => {
  const ui = await $.ui.mount({ ...PANE })
  expect(await ui.find({ type: 'Text', text: /No briefing yet/ })).toBeDefined()
  await ui.unmount()
})

// ---- v2 ---------------------------------------------------------------------

// Row numbers in the digest: 1 user, 2 Claude asks A (cache) and B (log level),
// 3 user answers only B, 4 Claude, 5 user moves on, 6 Claude. Question A was first
// stated at row 2 and two prompts since then did not resolve it.
const CARRY = [
  userRow('u1', 'Add caching and set up logging'),
  claudeRow('a1', 'Two questions. A: cache with D1 (redis) or D2 (memory)? I recommend D2. B: log level info or debug?'),
  userRow('u2', 'B: info'),
  claudeRow('a2', 'Logging is set to info. Still need your call on A, the cache.'),
  userRow('u3', 'unrelated: rename the util file'),
  claudeRow('a3', 'Renamed the util file.'),
].join('\n')

const question = (label: string, firstRow: number, checkIns: number, isInDialog: boolean, script: string) => ({
  label,
  firstRow,
  latestRow: firstRow,
  checkInsWaiting: checkIns,
  isInDialog,
  script,
})

test('a carried-over question keeps its age: answered B, A still open two check-ins later', async ($, on) => {
  mock.clock(on)
  const summary = JSON.stringify({
    headline: 'The cache choice is still open.',
    questions: [question('Cache choice', 2, 2, false, 'First raised two check-ins ago, still unanswered: redis or memory.')],
    updates: '',
  })
  const r = rig(on, { transcript: CARRY, summary })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  await until(() => r.played.length >= 2)
  expect(r.prompts[0]).toContain('[#3 USER]')
  expect(r.prompts[0]).not.toContain('Open dialog')
  const ui = await $.ui.mount({ ...PANE })
  const item = await ui.find({ type: 'Text', text: /first raised 2 check-ins ago/ })
  expect(item).toBeDefined()
  // the original first statement is shown for verification
  expect(await ui.find({ type: 'Text', text: /First asked \(row 2, 2 check-ins ago\):/ })).toBeDefined()
  expect(await ui.find({ type: 'Markdown', text: /D2 \(memory\)/ })).toBeDefined()
  await ui.unmount()
})

test('an AskUserQuestion call is recorded, never blocked, and its questions are placed first', async ($, on) => {
  mock.clock(on)
  const summary = JSON.stringify({
    headline: 'Two things are waiting.',
    questions: [
      question('Cache choice', 2, 2, false, 'First raised two check-ins ago, still unanswered: redis or memory.'),
      question('Log level', 4, 0, true, 'The dialog on screen asks about the log level.'),
    ],
    updates: '',
  })
  const r = rig(on, { transcript: CARRY, summary })
  let release: () => void = () => undefined
  const open = new Promise<{ result: Record<string, never> }>(res => {
    release = () => res({ result: {} })
  })
  on('tool.call', () => open)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // The dialog stays open (the call is held) while the briefing is built.
  const call = $.tool.call({
    tool: 'AskUserQuestion',
    tool_use_id: 'toolu_dlg',
    questions: [
      {
        question: 'Which log level should the service use?',
        header: 'Log level',
        multiSelect: false,
        options: [
          { label: 'info', description: 'quiet' },
          { label: 'debug', description: 'chatty' },
        ],
      },
    ],
  } as never)
  await new Promise<void>(res => setTimeout(res, 20))
  await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  await until(() => r.played.length >= 2)
  expect(r.prompts[0]).toContain('Open dialog')
  expect(r.prompts[0]).toContain('Which log level should the service use?')
  expect(r.prompts[0]).toContain('info | debug')
  const ui = await $.ui.mount({ ...PANE })
  // dialog question first although its firstRow (4) is newer than the carry-over (2)
  const items = await ui.findAll({ type: 'Text', text: /^(> |  )\d\. / })
  expect(items.map(i => (i.text ?? '').replace(/^> /, '').trim())).toEqual(['1. Log level', '2. Cache choice'])
  await ui.unmount()
  release()
  expect(await call).toBeDefined()
})

// Rough row count of a drawn tree at 40 columns (the terminal's counting width).
type Node = { type?: string; text?: string; props?: Record<string, unknown>; children?: Node[] }
function rowsOf(n: Node | string | undefined, cols = 40): number {
  if (n === undefined) return 0
  if (typeof n === 'string') return Math.max(1, Math.ceil(n.length / cols))
  const kids = n.children ?? []
  const isRow = n.props?.flexDirection === 'row' || n.type === 'Button' || n.type === 'Text'
  if (n.type === 'Text') {
    const max = typeof n.props?.maxLines === 'number' ? n.props.maxLines : Infinity
    const wrap = n.props?.wrap === 'wrap' || n.props?.wrap === undefined
    const len = (n.text ?? kids.map(k => (typeof k === 'string' ? k : k.text ?? '')).join('')).length
    return Math.min(max, wrap ? Math.max(1, Math.ceil(len / cols)) : 1)
  }
  if (n.type === 'Button') return 1
  const rows = kids.map(k => rowsOf(k as Node, cols))
  if (n.props?.flexDirection === 'column') return rows.reduce((a, b) => a + b, 0)
  return isRow ? Math.max(1, ...rows) : rows.reduce((a, b) => a + b, 0)
}

test('the above-dialog strip is at most 12 rows and has clickable keyed buttons', async ($, on) => {
  mock.clock(on)
  const summary = JSON.stringify({
    headline: 'One decision is waiting.',
    questions: [
      question('Cache choice', 2, 2, true, 'First raised two check-ins ago, still unanswered: redis or memory.'),
    ],
    updates: '',
  })
  const r = rig(on, { transcript: CARRY, summary, holdPlay: true })
  let releaseCall: () => void = () => undefined
  const open = new Promise<{ result: Record<string, never> }>(res => {
    releaseCall = () => res({ result: {} })
  })
  on('tool.call', () => open)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // the briefing is built for this open dialog, so the strip is current
  const call = $.tool.call({ tool: 'AskUserQuestion', tool_use_id: 'toolu_dlg', questions: [{ question: 'Which log level?', header: 'Log', multiSelect: false, options: [{ label: 'info', description: 'quiet' }] }] } as never)
  await new Promise<void>(res => setTimeout(res, 20))
  await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  await until(() => r.played.length >= 1)
  // item 0 (overview) plays first; step to the question
  const pane = await $.ui.mount({ ...PANE })
  await pane.press({ key: 'next' })
  await until(() => r.played.length >= 2)
  await pane.unmount()

  const ui = await $.ui.mount({
    plugin: 'reentry-brief',
    component: 'AskUserQuestion',
    requestId: 'toolu_dlg',
    surface: 'terminal',
    props: { tool: 'AskUserQuestion', questions: [{ question: 'Which log level?', header: 'Log', multiSelect: false, options: [{ label: 'info', description: 'quiet' }, { label: 'debug', description: 'chatty' }] }], tool_use_id: 'toolu_dlg' },
  } as never)
  const buttons = await ui.findAll({ type: 'Button' })
  const keys = buttons.map(b => b.key)
  for (const k of ['strip-prev', 'strip-next', 'strip-slower', 'strip-faster', 'strip-toggle']) {
    expect(keys).toContain(k)
  }
  expect(await ui.find({ type: 'Text', text: /1\.5×/ })).toBeDefined()
  // every Button counted as a row of its own: still well inside the 12 rows
  expect(buttons.length + 1).toBeLessThanOrEqual(6)
  expect(rowsOf((await ui.drawn()) as Node)).toBeLessThanOrEqual(12)
  // a press only queues an action
  await ui.press({ key: 'strip-slower' })
  await ui.unmount()
  for (const rel of r.releases) rel()
  releaseCall()
  await call
})

test('control-file commands are consumed (read, then deleted) and applied', async ($, on) => {
  const clock = mock.clock(on)
  let file: string | null = null
  const r = rig(on, { control: () => file })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  await until(() => r.played.length >= 3)
  file = 'faster\nbogus\nfaster\n'
  await clock.advance(300)
  await until(() => r.removed.some(p => p.includes('/control/')))
  file = null
  expect(r.removed.filter(p => p.includes('/control/block:me')).length).toBeGreaterThan(0)
  // claimed by rename first; only the renamed copy is read and removed
  const [from, to] = r.renamed.find(x => x[0]?.includes('/control/')) ?? ['', '']
  expect(from).toBe('/home/me/.cache/reentry-brief/control/block:me')
  expect(to).toMatch(/block:me\.\d+\.taking$/)
  expect(r.removed).toContain(to)
  expect(r.removed).not.toContain(from)
  const ui = await $.ui.mount({ ...PANE })
  let fast: unknown
  for (let i = 0; i < 200 && !fast; i++) {
    await new Promise<void>(res => setTimeout(res, 5))
    fast = await ui.find({ type: 'Text', text: /^ 2×$/ })
  }
  expect(fast).toBeDefined()
  await ui.unmount()
})

test('closing the pane stops playback; next steps from the stored index', async ($, on) => {
  mock.clock(on)
  const r = rig(on, { holdPlay: true })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  await until(() => r.played.length >= 1)
  const ui = await $.ui.mount({ ...PANE })
  await ui.press({ key: 'next' })
  await until(() => r.played.length >= 2)
  expect(await (async () => {
    for (let i = 0; i < 200; i++) {
      if (await ui.find({ type: 'Text', text: /item 2\/3/ })) return true
      await new Promise<void>(res => setTimeout(res, 5))
    }
    return false
  })()).toBe(true)
  await ui.press({ key: 'close' })
  await new Promise<void>(res => setTimeout(res, 30))
  const before = r.played.length
  for (const rel of r.releases) rel()
  await new Promise<void>(res => setTimeout(res, 60))
  expect(r.played.length).toBe(before)
  await ui.unmount()
})

test('a strip for another dialog says the briefing is stale, with no stale controls, and refreshes once', async ($, on) => {
  mock.clock(on)
  const r = rig(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  await until(() => r.played.length >= 3)
  const mountStrip = () =>
    $.ui.mount({
      plugin: 'reentry-brief',
      component: 'AskUserQuestion',
      requestId: 'toolu_new',
      surface: 'terminal',
      props: { tool: 'AskUserQuestion', questions: [], tool_use_id: 'toolu_new' },
    } as never)
  const ui = await mountStrip()
  expect(await ui.find({ type: 'Text', text: /Briefing not updated for this question yet/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /prev/ })).toBeUndefined()
  await ui.unmount()
  const again = await mountStrip()
  expect(await again.find({ type: 'Text', text: /Briefing not updated/ })).toBeDefined()
  await again.unmount()
  await new Promise<void>(res => setTimeout(res, 50))
  // the recompute is cheap: nothing about the transcript changed, so no second model call
  expect(r.prompts.length).toBe(1)
})

test('a saved speed survives a hot reload (configure + start)', async ($, on) => {
  mock.clock(on)
  const r = rig(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  await until(() => r.played.length >= 3)
  const pane = await $.ui.mount({ ...PANE })
  await pane.press({ key: 'faster' })
  let fast: unknown
  for (let i = 0; i < 200 && !fast; i++) {
    await new Promise<void>(res => setTimeout(res, 5))
    fast = await pane.find({ type: 'Text', text: /^ 1\.75×$/ })
  }
  expect(fast).toBeDefined()
  // what a reload does: the module state is reset from the options, then start runs again
  configure({})
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  let kept: unknown
  for (let i = 0; i < 200 && !kept; i++) {
    await new Promise<void>(res => setTimeout(res, 5))
    kept = await pane.find({ type: 'Text', text: /^ 1\.75×$/ })
  }
  expect(kept).toBeDefined()
  await pane.unmount()
})

test('the strip for a 4-question dialog fits the row budget and shows the rate', async ($, on) => {
  mock.clock(on)
  const four = ['A', 'B', 'C', 'D'].map(h => ({
    question: `Question ${h}? ${'long '.repeat(40)}`,
    header: h,
    multiSelect: false,
    options: [1, 2, 3, 4].map(n => ({ label: `option ${n}`, description: 'x'.repeat(200) })),
  }))
  const summary = JSON.stringify({
    headline: 'Four things are waiting.',
    questions: [question('Cache choice', 2, 2, true, 'Pick one.')],
    updates: '',
  })
  const r = rig(on, { transcript: CARRY, summary, holdPlay: true })
  let releaseCall: () => void = () => undefined
  const open = new Promise<{ result: Record<string, never> }>(res => {
    releaseCall = () => res({ result: {} })
  })
  on('tool.call', () => open)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const call = $.tool.call({ tool: 'AskUserQuestion', tool_use_id: 'toolu_four', questions: four } as never)
  await new Promise<void>(res => setTimeout(res, 20))
  await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  await until(() => r.played.length >= 1)
  const ui = await $.ui.mount({
    plugin: 'reentry-brief',
    component: 'AskUserQuestion',
    requestId: 'toolu_four',
    surface: 'terminal',
    props: { tool: 'AskUserQuestion', questions: four, tool_use_id: 'toolu_four' },
  } as never)
  expect(rowsOf((await ui.drawn()) as Node)).toBeLessThanOrEqual(6) // every Button a row
  expect((await ui.findAll({ type: 'Button' })).length).toBeLessThanOrEqual(5)
  expect(await ui.find({ type: 'Text', text: /1\.5\u00d7/ })).toBeDefined()
  await ui.press({ key: 'strip-faster' })
  let fast: unknown
  for (let i = 0; i < 200 && !fast; i++) {
    await new Promise<void>(res => setTimeout(res, 5))
    fast = await ui.find({ type: 'Text', text: /1\.75\u00d7/ })
  }
  expect(fast).toBeDefined()
  await ui.unmount()
  for (const rel of r.releases) rel()
  releaseCall()
  await call
})

test('the persistent server renders at 1x by id; ffmpeg stretches; no one-shot synth', async ($, on) => {
  mock.clock(on)
  const r = rig(on, { server: true })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  await until(() => r.played.length >= 3)
  expect(r.played.length).toBe(3)
  expect(r.serverLines.length).toBe(3)
  const first = JSON.parse(r.serverLines[0] ?? '{}') as { id: string; voice: string; out: string }
  expect(first.voice).toBe('am_michael')
  expect(first.out).toMatch(/-0-base-am_michael-/)
  expect(r.argvs.some(a => a[1]?.endsWith('synth.py'))).toBe(false)
  // per item: one Opus encode of Kokoro's WAV, one stretch to 1.5x
  expect(r.argvs.filter(a => a[0]?.endsWith('ffmpeg')).length).toBe(6)
})

test('a failing ffmpeg plays the base clip and toasts once', async ($, on) => {
  mock.clock(on)
  const r = rig(on, { ffmpegFails: true })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  await until(() => r.played.length >= 3)
  expect(r.played.length).toBe(3)
  expect(r.toasts.filter(t => /ffmpeg/.test(t)).length).toBe(1)
})

// ---- history, navigation, help, header ---------------------------------------------

const seedBriefing = (n: number, createdAt: number) => ({
  id: `seed${n}`,
  createdAt,
  key: `key${n}`,
  dialogId: '',
  headline: `Seed headline ${n}`,
  items: [
    { kind: 'headline', title: 'Overview', script: `Seed ${n} overview.`, excerpt: '', firstRow: 0, checkInsWaiting: 0, isInDialog: false, originUuid: '', originPrint: '' },
    { kind: 'updates', title: 'What happened meanwhile', script: `Seed ${n} updates.`, excerpt: '', firstRow: 0, checkInsWaiting: 0, isInDialog: false, originUuid: '', originPrint: '' },
  ],
  questionCount: 0,
  hasUpdates: true,
  isFallback: false,
})

const waitFor = async (what: () => Promise<boolean>, tries = 300): Promise<void> => {
  for (let i = 0; i < tries && !(await what()); i++) await new Promise<void>(r => setTimeout(r, 5))
}

const hasText = async (ui: { find: (q: { type: 'Text'; text: RegExp }) => Promise<unknown> }, re: RegExp): Promise<boolean> =>
  (await ui.find({ type: 'Text', text: re })) !== undefined

test('history: capped at 10, no duplicate for the same key, kept compact in $.store, old clips pruned', async ($, on) => {
  mock.clock(on)
  const o: Opts = {}
  const r = rig(on, o)
  const stored = async (): Promise<{ id: string; key: string; createdAt: number; items: unknown[] }[]> =>
    (r.mem['history:sess-1'] ?? []) as never
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  let firstId = ''
  for (let n = 1; n <= 11; n++) {
    o.transcript = [userRow('u1', 'Add caching'), claudeRow(`a${n}x`, `Choose D1 or D2, round ${n}.`)].join('\n')
    // the clips dir holds clips of the very first briefing once it is known
    r.listing = [`${firstId}-0-base-am_michael-aaa.wav`, `${firstId}-1-x1.5-am_michael-bbb.wav`, 'zzz-0-base-am_michael-ccc.wav']
    await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
    await waitFor(async () => (await stored()).at(-1)?.key.includes(`a${n}x`) === true)
    if (n === 1) firstId = (await stored())[0]?.id ?? ''
  }
  const list = await stored()
  expect(list.length).toBe(10)
  expect(new Set(list.map(b => b.key)).size).toBe(10)
  expect(list.some(b => b.id === firstId)).toBe(false)
  // compact: no audio bytes, bounded size
  const text = JSON.stringify(list)
  expect(text).not.toContain('base64')
  expect(text.length).toBeLessThan(60000)
  expect(typeof list[0]?.createdAt).toBe('number')
  // the dropped briefing's clips (base and x<rate>) are deleted; others stay
  await waitFor(async () => r.removed.some(p => p.includes('-1-x1.5-')))
  expect(r.removed.some(p => p === `/data/clips/${firstId}-0-base-am_michael-aaa.wav`)).toBe(true)
  expect(r.removed.some(p => p === `/data/clips/${firstId}-1-x1.5-am_michael-bbb.wav`)).toBe(true)
  expect(r.removed.some(p => p.includes('zzz-'))).toBe(false)
  // the same freshness key again: replaced, not duplicated
  await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  await new Promise<void>(res => setTimeout(res, 100))
  const again = await stored()
  expect(again.length).toBe(10)
  expect(new Set(again.map(b => b.key)).size).toBe(10)
})

test('history is restored from $.store, [ and ] move through it, the header says where you are', async ($, on) => {
  mock.clock(on)
  const t1 = new Date(2026, 0, 5, 9, 7).getTime()
  const t2 = new Date(2026, 0, 5, 14, 32).getTime()
  const t3 = new Date(2026, 0, 6, 8, 0).getTime()
  rig(on, { seed: { 'history:sess-1': [seedBriefing(1, t1), seedBriefing(2, t2), seedBriefing(3, t3)] } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE })
  const at = (re: RegExp) => waitFor(() => hasText(ui, re))
  await at(/Briefing 3\/3 · 08:00 · item 1\/2 · 1\.5×/)
  expect(await hasText(ui, /Seed headline 3/)).toBe(true)
  await ui.press({ key: 'older' })
  await at(/Briefing 2\/3 · 14:32 · item 1\/2/)
  expect(await hasText(ui, /Seed headline 2/)).toBe(true)
  await ui.press({ key: 'older' })
  await at(/Briefing 1\/3 · 09:07/)
  await ui.press({ key: 'older' }) // at the oldest: nothing happens
  await new Promise<void>(res => setTimeout(res, 50))
  expect(await hasText(ui, /Briefing 1\/3/)).toBe(true)
  await ui.press({ key: 'newer' })
  await at(/Briefing 2\/3/)
  await ui.press({ key: 'newer' })
  await ui.press({ key: 'newer' }) // at the newest: nothing happens
  await at(/Briefing 3\/3/)
  await ui.unmount()
})

test('? toggles the help panel in the pane', async ($, on) => {
  mock.clock(on)
  rig(on, { seed: { 'history:sess-1': [seedBriefing(1, 0)] } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE })
  await waitFor(() => hasText(ui, /Seed headline 1/))
  expect(await hasText(ui, /click-only/)).toBe(false)
  await ui.press({ key: 'help' })
  await waitFor(() => hasText(ui, /click-only/))
  expect(await hasText(ui, /ctrl\+x v/)).toBe(true)
  expect(await hasText(ui, /Seed headline 1/)).toBe(false)
  await ui.press({ key: 'help' })
  await waitFor(async () => !(await hasText(ui, /click-only/)))
  expect(await hasText(ui, /Seed headline 1/)).toBe(true)
  await ui.unmount()
})

// ---- controls at the bottom, one line, full origin ----------------------------------------

const longOrigin = `**How \`o\` works now:** ${'a long explanation of the scroll. '.repeat(60)}END-OF-ORIGIN`
const questionBriefing = (uuid: string, excerpt: string) => {
  const b = seedBriefing(1, 0)
  b.items.splice(0, 0, { kind: 'question', title: '1. Scroll', script: 'Scroll question.', excerpt, firstRow: 40, checkInsWaiting: 3, isInDialog: false, originUuid: uuid, originPrint: 'how o works now' } as never)
  return b
}

type PaneNode = { type?: string; props?: Record<string, unknown>; children?: unknown[] }

test('the controls are the last children of the pane tree and the button row fits one line', async ($, on) => {
  mock.clock(on)
  rig(on, { seed: { 'history:sess-1': [questionBriefing('a9', 'x')] }, transcript: [userRow('u1', 'hi'), claudeRow('a9', longOrigin)].join('\n') })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE })
  await waitFor(() => hasText(ui, /Seed headline 1/))
  await waitFor(() => hasText(ui, /First asked/))
  const root = (await ui.drawn()) as unknown as PaneNode
  const kids = (root.children ?? []) as PaneNode[]
  const last = kids[kids.length - 1] as PaneNode
  const prev = kids[kids.length - 2] as PaneNode
  // body (the one scrolling Box) first, the controls Box last
  expect(prev.props?.overflowY).toBe('scroll')
  expect(last.props?.key).toBe('controls')
  const lastKids = (last.children ?? []) as PaneNode[]
  // the ask field is the very last; the button row right above it
  expect((lastKids[lastKids.length - 1] as PaneNode).type).toBe('Input')
  expect((lastKids[lastKids.length - 1] as PaneNode).props?.key).toBe('ask')
  const row = lastKids[lastKids.length - 2] as PaneNode
  const buttons = ((row.children ?? []) as PaneNode[]).filter(c => c.type === 'Button')
  expect(buttons.map(b => b.props?.key)).toEqual(CONTROLS.map(c => c.key))
  expect(buttons.map(b => b.props?.hotkey)).toEqual(CONTROLS.map(c => c.hotkey))
  expect(buttons.map(b => b.props?.label)).toEqual(CONTROLS.map(c => c.label))
  // the header sits right above the button row, still inside the bottom block
  expect(await hasText(ui, /^Briefing 1\/1/)).toBe(true)
  expect(controlsWidth(1.25)).toBeLessThanOrEqual(CONTROL_MAX_COLUMNS)
  await ui.unmount()
})

test('a question item shows the full first statement from the transcript as markdown', async ($, on) => {
  mock.clock(on)
  rig(on, { seed: { 'history:sess-1': [questionBriefing('a9', 'short stored excerpt')] }, transcript: [userRow('u1', 'hi'), claudeRow('a9', longOrigin)].join('\n') })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE })
  await waitFor(() => hasText(ui, /Seed headline 1/))
  await waitFor(() => hasText(ui, /First asked \(row 40, 3 check-ins ago\):/))
  const md = await ui.find({ type: 'Markdown', text: /END-OF-ORIGIN/ })
  expect(md).toBeDefined()
  expect(String(md?.props.text ?? md?.text).length).toBeGreaterThan(1200)
  expect(await hasText(ui, /short stored excerpt/)).toBe(false)
  await ui.unmount()
})

test('an origin that cannot be found falls back to the stored excerpt, markdown stripped', async ($, on) => {
  mock.clock(on)
  rig(on, { seed: { 'history:sess-1': [questionBriefing('gone', '**How `o` works now:** see [docs](https://x.y)')] } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE })
  await waitFor(() => hasText(ui, /Seed headline 1/))
  await waitFor(() => hasText(ui, /First asked/))
  expect(await ui.find({ type: 'Markdown', text: /./ })).toBeUndefined()
  expect(await hasText(ui, /^How o works now: see docs$/)).toBe(true)
  await ui.unmount()
})

// ---- position-preserving speed change and resume ---------------------------------

const tails = (r: Rig): string[][] => r.argvs.filter(a => a[0]?.endsWith('ffmpeg') && a.includes('-ss'))

type Body = Extract<Parameters<typeof test>[1], (...a: never[]) => unknown>
async function playingFirst(
  $: Parameters<Body>[0],
  on: Parameters<Body>[1],
  o: Opts = {},
) {
  const clock = mock.clock(on)
  const r = rig(on, { holdPlay: true, ...o })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  await until(() => r.played.length >= 1)
  const ui = await $.ui.mount({ ...PANE })
  return { clock, r, ui }
}

test('a speed change mid-item plays the tail from the current position', async ($, on) => {
  const { clock, r, ui } = await playingFirst($, on)
  expect(r.played.length).toBe(1)
  await clock.advance(2000) // 2 s at 1.5x = 3 s into the base clip
  await ui.press({ key: 'faster' })
  await until(() => r.played.length >= 2)
  expect(r.played.length).toBe(2)
  const t = tails(r)
  expect(t.length).toBe(1)
  const argv = t[0] as string[]
  expect(argv[argv.indexOf('-ss') + 1]).toBe('2.75') // 3.0 - 0.25 backtrack
  expect(argv).toContain('atempo=1.75')
  expect(argv[argv.length - 1]).toMatch(/-0-tail\.wav\.\d+\.part$/)
  expect(r.renamed.some(x => /-0-tail\.wav$/.test(x[1] ?? ''))).toBe(true)
  await ui.unmount()
})

test('resume after pause continues from the paused position', async ($, on) => {
  const { clock, r, ui } = await playingFirst($, on)
  await clock.advance(2000)
  await ui.press({ key: 'toggle' })
  await new Promise<void>(res => setTimeout(res, 50))
  expect(tails(r).length).toBe(0)
  await clock.advance(10000) // paused time does not count
  await ui.press({ key: 'toggle' })
  await until(() => r.played.length >= 2)
  expect(r.played.length).toBe(2)
  const argv = tails(r)[0] as string[]
  expect(argv[argv.indexOf('-ss') + 1]).toBe('2.75')
  expect(argv).toContain('atempo=1.5')
  await ui.unmount()
})

test('a failing tail falls back to restarting the item and toasts once', async ($, on) => {
  const { clock, r, ui } = await playingFirst($, on, { ffmpegFails: true })
  await clock.advance(2000)
  await ui.press({ key: 'faster' })
  await until(() => r.played.length >= 2)
  expect(r.played.length).toBe(2)
  expect(r.toasts.filter(t => /resume mid-item/.test(t)).length).toBe(1)
  await ui.unmount()
})

// ---- portable paths, setup, platform --------------------------------------------------

test('an unset-up machine toasts once why it falls back to the system voice, and still speaks', async ($, on) => {
  mock.clock(on)
  const r = rig(on, { bare: true, run: () => ({ exitCode: 1, stderr: 'no kokoro' }) })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  await until(() => r.speaks.length >= 3)
  expect(r.speaks.length).toBe(3)
  expect(r.played.length).toBe(0)
  expect(r.toasts.filter(t => t === 'Voice not set up: run /reentry setup').length).toBe(1)
  // python3 from PATH, no venv
  expect(r.argvs.some(a => a[0] === 'python3')).toBe(true)
})

test('/reentry setup reports each check and what is missing', async ($, on) => {
  const r = rig(on, { bare: true, run: () => ({ exitCode: 1, stderr: "ModuleNotFoundError: No module named 'kokoro_onnx'" }) })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ran = JSON.stringify(await $.command.run({ command: 'reentry', args: 'setup' } as Parameters<typeof $.command.run>[0]))
  expect(ran).toContain('MISSING')
  expect(ran).toContain('kokoro_onnx is not importable')
  expect(ran).toContain('kokoro-v1.0.onnx')
  expect(ran).toContain('sh setup.sh')
  expect(r.played.length).toBe(0)
})

test('/reentry setup is all OK when the venv, models and ffmpeg are in place', async ($, on) => {
  const present = new Set([
    '/home/me/.cache/reentry-brief/venv/bin/python',
    '/opt/homebrew/bin/ffmpeg',
  ])
  const r = rig(on, {
    run: () => ({ stdout: '3.12.1\n' }),
    stat: p =>
      p.endsWith('/models/kokoro-v1.0.onnx') ? 325532387 : p.endsWith('/models/voices-v1.0.bin') ? 28214398 : present.has(p) ? 1 : null,
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ran = JSON.stringify(await $.command.run({ command: 'reentry', args: 'setup' } as Parameters<typeof $.command.run>[0]))
  expect(ran).not.toContain('MISSING')
  expect(ran).toContain('Python 3.12.1')
  expect(ran).toContain('/opt/homebrew/bin/ffmpeg')
  expect(ran).toContain('Everything is in place')
  expect(r.toasts.length).toBe(0)
})

test('off macOS /reentry explains afplay and starts nothing', async ($, on) => {
  const r = rig(on, { platform: 'linux' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ran = JSON.stringify(await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0]))
  expect(ran).toContain('needs macOS')
  expect(r.prompts.length).toBe(0)
  expect(r.played.length).toBe(0)
  expect(r.toasts.length).toBe(0)
})

test('configured paths win over auto-detection', { options: { pythonPath: '/opt/py/bin/python', ffmpegPath: '/opt/ff/ffmpeg' } }, async ($, on) => {
  mock.clock(on)
  const r = rig(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'reentry', args: '' } as Parameters<typeof $.command.run>[0])
  await until(() => r.played.length >= 3)
  expect(r.argvs[0]?.[0]).toBe('/opt/py/bin/python')
  expect(r.argvs.some(a => a[0] === '/opt/ff/ffmpeg')).toBe(true)
})

// ---- t: read the original message aloud --------------------------------------------------

const para = (n: number): string => `Paragraph ${n} says ${'word '.repeat(60)}end${n}.`
// Three paragraphs of ~300 characters: too long to merge (400), so three parts.
const MESSAGE = [para(1), para(2), para(3)].join('\n\n')
const MESSAGE_PARTS = speechParts(MESSAGE)
const MESSAGE_TRANSCRIPT = [userRow('u1', 'hi'), claudeRow('a9', MESSAGE)].join('\n')

/** The `text` of every request the synth (one-shot python helper) received. */
const synthTexts = (r: Rig): string[] =>
  r.stdins.flatMap(line => {
    try {
      const text = (JSON.parse(line) as { text?: unknown }).text
      return typeof text === 'string' ? [text] : []
    } catch {
      return []
    }
  })

const mountPane = ($: Parameters<Body>[0]) => $.ui.mount({ ...PANE })
type PaneUi = Awaited<ReturnType<typeof mountPane>>

async function reading(
  $: Parameters<Body>[0],
  on: Parameters<Body>[1],
  o: Opts = {},
): Promise<{ clock: ReturnType<typeof mock.clock>; r: Rig; ui: PaneUi; at: (re: RegExp) => Promise<void>; quiet: () => Promise<void> }> {
  const clock = mock.clock(on)
  const r = rig(on, { holdPlay: true, seed: { 'history:sess-1': [questionBriefing('a9', 'short stored excerpt')] }, transcript: MESSAGE_TRANSCRIPT, ...o })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE })
  // the pane renders as a whole (the origin text is awaited inside the render)
  await waitFor(() => hasText(ui, /Seed headline/))
  const at = (re: RegExp) => waitFor(() => hasText(ui, re))
  // lets pending handlers and timers run, then reports nothing more happening
  const quiet = () => new Promise<void>(res => setTimeout(res, 80))
  return { clock, r, ui, at, quiet }
}

test('speechParts of the test message are three parts', () => {
  expect(MESSAGE_PARTS.length).toBe(3)
})

test('t reads the parts in order, then stops at ready on the same item and never plays the next one', async ($, on) => {
  const { r, ui, at, quiet } = await reading($, on)
  expect(await ui.findAll({ type: 'Button' }).then(bs => bs.map(b => b.key))).toContain('read')
  await ui.press({ key: 'read' })
  await at(/item 1\/3 · reading 1\/3/)
  expect(r.played.length).toBe(1)
  r.releases[0]?.()
  await at(/reading 2\/3/)
  expect(r.played.length).toBe(2)
  r.releases[1]?.()
  await at(/reading 3\/3/)
  r.releases[2]?.()
  await waitFor(async () => !(await hasText(ui, /reading/)))
  await quiet()
  expect(await hasText(ui, /item 1\/3/)).toBe(true)
  expect(await hasText(ui, /^ready$/)).toBe(true)
  // exactly the parts were sent to the synth, in order; the overview/updates scripts never were
  expect(synthTexts(r)).toEqual(MESSAGE_PARTS)
  expect(r.played.length).toBe(3)
  // the clips are named after the briefing and the item: pruned together with the briefing
  expect(r.argvs.some(a => a.some(x => /\/clips\/seed1-t0-0-base-am_michael-/.test(x)))).toBe(true)
  await ui.unmount()
})

test('while reading n and p move by part, a double tap moves twice, p on the first restarts, n on the last ends', async ($, on) => {
  const { r, ui, at, quiet } = await reading($, on)
  await ui.press({ key: 'read' })
  await at(/reading 1\/3/)
  await ui.press({ key: 'next' })
  await at(/reading 2\/3/)
  await ui.press({ key: 'prev' })
  await at(/reading 1\/3/)
  const before = r.played.length
  await ui.press({ key: 'prev' }) // first part: restarts it
  await waitFor(async () => r.played.length > before)
  await at(/reading 1\/3/)
  expect(r.played.length).toBe(before + 1)
  await ui.press({ key: 'next' })
  await ui.press({ key: 'next' }) // double tap: two parts
  await at(/reading 3\/3/)
  await quiet()
  expect(await hasText(ui, /reading 3\/3/)).toBe(true)
  await ui.press({ key: 'next' }) // last part: the reading ends
  await waitFor(async () => !(await hasText(ui, /reading/)))
  await quiet()
  expect(await hasText(ui, /^ready$/)).toBe(true)
  expect(await hasText(ui, /item 1\/3/)).toBe(true)
  const done = r.played.length
  for (const rel of r.releases) rel()
  await quiet()
  expect(r.played.length).toBe(done) // nothing went on to another item
  expect(synthTexts(r).every(t => MESSAGE_PARTS.includes(t))).toBe(true)
  await ui.unmount()
})

test('r replays the current part', async ($, on) => {
  const { r, ui, at } = await reading($, on)
  await ui.press({ key: 'read' })
  await at(/reading 1\/3/)
  await ui.press({ key: 'next' })
  await at(/reading 2\/3/)
  const before = r.played.length
  await ui.press({ key: 'replay' })
  await waitFor(async () => r.played.length > before)
  expect(r.played.length).toBe(before + 1)
  expect(await hasText(ui, /reading 2\/3/)).toBe(true)
  await ui.unmount()
})

test('s pauses a reading mid-part and resumes that part from the paused position', async ($, on) => {
  const { clock, r, ui, at, quiet } = await reading($, on)
  await ui.press({ key: 'read' })
  await at(/reading 1\/3/)
  await clock.advance(2000)
  await ui.press({ key: 'toggle' })
  await at(/^paused$/)
  expect(await hasText(ui, /reading 1\/3/)).toBe(true) // paused, still reading
  await quiet()
  expect(tails(r).length).toBe(0)
  await clock.advance(10000) // paused time does not count
  await ui.press({ key: 'toggle' })
  await until(() => r.played.length >= 2)
  expect(r.played.length).toBe(2)
  const argv = tails(r)[0] as string[]
  expect(argv[argv.indexOf('-ss') + 1]).toBe('2.75')
  expect(argv[argv.indexOf('-i') + 1]).toMatch(/seed1-t0-0-base-/) // part 1's clip, not another item's
  expect(await hasText(ui, /reading 1\/3/)).toBe(true)
  await ui.unmount()
})

test('a speed change mid-part carries on from the position at the new rate', async ($, on) => {
  const { clock, r, ui, at } = await reading($, on)
  await ui.press({ key: 'read' })
  await at(/reading 1\/3/)
  await ui.press({ key: 'next' })
  await at(/reading 2\/3/)
  await clock.advance(2000)
  await ui.press({ key: 'faster' })
  await until(() => tails(r).length >= 1)
  const argv = tails(r)[0] as string[]
  expect(argv[argv.indexOf('-ss') + 1]).toBe('2.75')
  expect(argv).toContain('atempo=1.75')
  expect(argv[argv.indexOf('-i') + 1]).toMatch(/seed1-t0-1-base-/)
  await at(/reading 2\/3/)
  await ui.unmount()
})

test('t again stops the reading (playing or paused) and returns to the briefing at the same item', async ($, on) => {
  const { r, ui, at, quiet } = await reading($, on)
  await ui.press({ key: 'read' })
  await at(/reading 1\/3/)
  await ui.press({ key: 'read' })
  await waitFor(async () => !(await hasText(ui, /reading/)))
  await quiet()
  expect(await hasText(ui, /^ready$/)).toBe(true)
  expect(await hasText(ui, /item 1\/3/)).toBe(true)
  const stopped = r.played.length
  for (const rel of r.releases) rel()
  await quiet()
  expect(r.played.length).toBe(stopped)
  // paused, then t
  await ui.press({ key: 'read' })
  await at(/reading 1\/3/)
  await ui.press({ key: 'toggle' })
  await at(/^paused$/)
  await ui.press({ key: 'read' })
  await waitFor(async () => !(await hasText(ui, /reading/)))
  await at(/^ready$/)
  await ui.unmount()
})

test('closing the pane, or moving to another briefing, clears the reading', async ($, on) => {
  const other = { ...seedBriefing(2, 5), id: 'seed2' }
  const { r, ui, at, quiet } = await reading($, on, {
    seed: { 'history:sess-1': [other, questionBriefing('a9', 'x')] },
  })
  await ui.press({ key: 'read' })
  await at(/reading 1\/3/)
  await ui.press({ key: 'older' })
  await waitFor(async () => !(await hasText(ui, /reading/)))
  await at(/Briefing 1\/2/)
  await ui.press({ key: 'newer' })
  await at(/Briefing 2\/2/)
  await ui.press({ key: 'read' })
  await at(/reading 1\/3/)
  await ui.press({ key: 'close' })
  await waitFor(async () => !(await hasText(ui, /reading/)))
  await quiet()
  expect(await hasText(ui, /^ready$/)).toBe(true)
  const n = r.played.length
  for (const rel of r.releases) rel()
  await quiet()
  expect(r.played.length).toBe(n)
  await ui.unmount()
})

test('with no transcript row the stored excerpt is read, markdown stripped', async ($, on) => {
  const { r, ui, at } = await reading($, on, {
    seed: { 'history:sess-1': [questionBriefing('gone', 'Use **redis** [docs](https://x.y) or see https://x.y/z')] },
    transcript: TRANSCRIPT,
  })
  await ui.press({ key: 'read' })
  await at(/reading 1\/1/)
  expect(synthTexts(r)).toEqual(['Use redis docs or see link'])
  await ui.unmount()
})

test('nothing to read: no button without text; text of only symbols gives a toast and no audio', async ($, on) => {
  const none = await reading($, on, {
    seed: { 'history:sess-1': [questionBriefing('gone', '')] },
    transcript: TRANSCRIPT,
  })
  expect(await hasText(none.ui, /First asked/)).toBe(false) // no origin text to show either
  expect((await none.ui.findAll({ type: 'Button' })).map(b => b.key)).not.toContain('read')
  await none.ui.unmount()
})

test('a message of only symbols: the button is there, t toasts and plays nothing', async ($, on) => {
  const { r, ui, quiet } = await reading($, on, {
    seed: { 'history:sess-1': [questionBriefing('gone', '---\n\n***')] },
    transcript: TRANSCRIPT,
  })
  await ui.press({ key: 'read' })
  await waitFor(async () => r.toasts.length > 0)
  expect(r.toasts).toEqual(['Nothing to read for this question.'])
  await quiet()
  expect(r.played.length).toBe(0)
  expect(await hasText(ui, /reading/)).toBe(false)
  await ui.unmount()
})

test('the read button is absent for an item that is not a question', async ($, on) => {
  const { ui } = await reading($, on, { seed: { 'history:sess-1': [seedBriefing(1, 0)] } })
  await waitFor(() => hasText(ui, /Seed headline 1/))
  expect((await ui.findAll({ type: 'Button' })).map(b => b.key)).not.toContain('read')
  await ui.unmount()
})

test('quick t, t: the second t cancels the first; nothing plays and nothing stays marked reading', async ($, on) => {
  const { r, ui, quiet } = await reading($, on)
  await ui.press({ key: 'read' })
  await ui.press({ key: 'read' })
  await quiet()
  // the first may already have started a clip when the second arrived; it is stopped
  expect(await hasText(ui, /reading/)).toBe(false)
  expect(await hasText(ui, /^ready$/)).toBe(true)
  const n = r.played.length
  expect(n).toBeLessThanOrEqual(1)
  for (const rel of r.releases) rel()
  await quiet()
  expect(r.played.length).toBe(n)
  await ui.unmount()
})

test('quick t, n and t, q leave neither stale audio nor a stale reading', async ($, on) => {
  const { r, ui, at, quiet } = await reading($, on)
  await ui.press({ key: 'read' })
  await ui.press({ key: 'next' })
  await quiet()
  // n found nothing to move yet, or moved one part: either way one reading, on the same item
  expect(await hasText(ui, /item 1\/3 · reading [12]\/3/)).toBe(true)
  await ui.press({ key: 'close' })
  await waitFor(async () => !(await hasText(ui, /reading/)))
  await quiet()
  const n = r.played.length
  for (const rel of r.releases) rel()
  await quiet()
  expect(r.played.length).toBe(n)
  expect(await hasText(ui, /reading/)).toBe(false)
  // t then q straight away
  await ui.press({ key: 'read' })
  await ui.press({ key: 'close' })
  await quiet()
  expect(await hasText(ui, /reading/)).toBe(false)
  const m = r.played.length
  for (const rel of r.releases) rel()
  await quiet()
  expect(r.played.length).toBe(m)
  await at(/^ready$/)
  await ui.unmount()
})

test('a new briefing computed during a reading ends its audio too', async ($, on) => {
  const { r, ui, at, quiet } = await reading($, on)
  await ui.press({ key: 'read' })
  await at(/reading 1\/3/)
  await waitFor(async () => r.played.length === 1)
  // a dialog the briefing does not cover is drawn: its strip asks for a new briefing
  const strip = await $.ui.mount({
    plugin: 'reentry-brief',
    component: 'AskUserQuestion',
    requestId: 'toolu_new',
    surface: 'terminal',
    props: { tool: 'AskUserQuestion', questions: [], tool_use_id: 'toolu_new' },
  } as never)
  await at(/Briefing 2\/2/)
  await quiet()
  expect(r.prompts.length).toBe(1)
  expect(await hasText(ui, /reading/)).toBe(false)
  for (const rel of r.releases) rel()
  await quiet()
  expect(r.played.length).toBe(1) // part 2 never started
  await strip.unmount()
  await ui.unmount()
})

// ---- clip age, tables in the pane ---------------------------------------------------------

test('session start deletes clips older than 7 days, of any session, and keeps the rest', async ($, on) => {
  const now = new Date(2026, 5, 20).getTime()
  const day = 24 * 60 * 60 * 1000
  mock.clock(on, { now })
  const r = rig(on, { clips: { 'other-0-base-x.wav': now - 8 * day, 'other-1-base-x.wav': now - 6 * day, 'notes.txt': now - 30 * day } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await until(() => r.removed.length > 0)
  await new Promise<void>(res => setTimeout(res, 50))
  expect(r.removed.filter(p => p.includes('/clips/'))).toEqual(['/data/clips/other-0-base-x.wav'])
})

test('a clip deleted while the session runs is rendered again, not replaced by the system voice', async ($, on) => {
  const { r, ui, at } = await reading($, on)
  await ui.press({ key: 'read' })
  await at(/reading 1\/3/)
  await waitFor(async () => r.played.length === 1)
  await waitFor(async () => synthTexts(r).length === 2) // part 2 is prefetched
  r.written.clear()
  await ui.press({ key: 'replay' })
  await waitFor(async () => r.played.length === 2)
  expect(synthTexts(r).filter(t => t === MESSAGE_PARTS[0]).length).toBe(2)
  expect(r.speaks.length).toBe(0)
  await ui.unmount()
})

test('a table wider than the pane is drawn as a list, one that fits stays a table', async ($, on) => {
  const wide = `| | Text |\n| --- | --- |\n| **Kept** | ${'long cell '.repeat(10)}end |`
  const small = '| a | b |\n| --- | --- |\n| 1 | 2 |'
  const { ui } = await reading($, on, { transcript: [userRow('u1', 'hi'), claudeRow('a9', `${wide}\n\n${small}`)].join('\n') })
  const md = await ui.find({ type: 'Markdown', text: /long cell/ })
  const text = String(md?.props.text ?? md?.text)
  expect(text).toContain('**Kept**  \n**Text:** long cell')
  expect(text).not.toContain('| **Kept** |')
  expect(text).toContain(small)
  await ui.unmount()
})

test('an asked question is answered, kept on the briefing and read aloud', async ($, on) => {
  mock.clock(on)
  const r = rig(on, { seed: { 'history:sess-1': [questionBriefing('a9', 'x')] }, transcript: [userRow('u1', 'hi'), claudeRow('a9', 'yo')].join('\n'), summary: 'Opus is an audio codec.' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'reentry', args: 'ask what is opus' } as Parameters<typeof $.command.run>[0])
  await until(() => r.played.length + r.speaks.length >= 1)
  const ui = await $.ui.mount({ ...PANE })
  await waitFor(() => hasText(ui, /Q: what is opus/))
  expect(await hasText(ui, /Opus is an audio codec\./)).toBe(true)
  expect(((r.mem['history:sess-1'] as { qa?: { question: string }[] }[])[0]?.qa ?? [])[0]?.question).toBe('what is opus')
  await ui.unmount()
})

test('a opens the ask dialog; the typed question is answered; l reads the answer again', async ($, on) => {
  mock.clock(on)
  const r = rig(on, { seed: { 'history:sess-1': [questionBriefing('a9', 'x')] }, transcript: [userRow('u1', 'hi'), claudeRow('a9', 'yo')].join('\n'), summary: 'Opus is an audio codec.' })
  const asked: string[] = []
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    asked.push(JSON.stringify(e).slice(0, 200))
    return { result: { answers: { 'What do you want to ask the briefer about this session?': 'what is opus' } } } as never
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE })
  await waitFor(() => hasText(ui, /Seed headline 1/))
  await ui.press({ key: 'ask' })
  await waitFor(() => hasText(ui, /Q: what is opus/))
  expect(asked.length).toBe(1)
  await until(() => r.played.length + r.speaks.length >= 1)
  const before = r.played.length + r.speaks.length
  await ui.press({ key: 'qa-listen' })
  await until(() => r.played.length + r.speaks.length > before)
  expect(r.played.length + r.speaks.length).toBeGreaterThan(before)
  await ui.unmount()
})
