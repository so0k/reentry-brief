// Shared rig and helpers for the flow tests (flow.test.tsx, characterization.test.tsx).
// Test-only: controller.ts and register.tsx never import this file.
import { mock } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

// The test environment has timers; the declaration kit does not type them.
declare function setTimeout(fn: () => void, ms: number): unknown

export type $T = Engine
export type OnT = On

// ---- fixtures ---------------------------------------------------------------------------

export const PANE = {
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
export const userRow = (uuid: string, text: string): string =>
  entry({ type: 'user', uuid, message: { role: 'user', content: text } })
export const claudeRow = (uuid: string, text: string): string =>
  entry({ type: 'assistant', uuid, message: { content: [{ type: 'text', text }] } })

export const TRANSCRIPT = [
  userRow('u1', 'Add caching'),
  claudeRow('a1', 'Choose D1 (redis) or D2 (memory). I recommend D2.'),
].join('\n')

export const SUMMARY = JSON.stringify({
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
export const USAGE = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
const DONE = { exitCode: 0, stderr: '', isStdoutTruncated: false, isStderrTruncated: false }

// Row numbers in the digest: 1 user, 2 Claude asks A (cache) and B (log level),
// 3 user answers only B, 4 Claude, 5 user moves on, 6 Claude. Question A was first
// stated at row 2 and two prompts since then did not resolve it.
export const CARRY = [
  userRow('u1', 'Add caching and set up logging'),
  claudeRow('a1', 'Two questions. A: cache with D1 (redis) or D2 (memory)? I recommend D2. B: log level info or debug?'),
  userRow('u2', 'B: info'),
  claudeRow('a2', 'Logging is set to info. Still need your call on A, the cache.'),
  userRow('u3', 'unrelated: rename the util file'),
  claudeRow('a3', 'Renamed the util file.'),
].join('\n')

export const question = (label: string, firstRow: number, checkIns: number, isInDialog: boolean, script: string) => ({
  label,
  firstRow,
  latestRow: firstRow,
  checkInsWaiting: checkIns,
  isInDialog,
  script,
})

/** A stored briefing of two items: overview and updates. */
export const seedBriefing = (n: number, createdAt: number) => ({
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

/** seedBriefing(1) with a question item first, its origin the transcript row `uuid`. */
export const questionBriefing = (uuid: string, excerpt: string) => {
  const b = seedBriefing(1, 0)
  b.items.splice(0, 0, { kind: 'question', title: '1. Scroll', script: 'Scroll question.', excerpt, firstRow: 40, checkInsWaiting: 3, isInDialog: false, originUuid: uuid, originPrint: 'how o works now' } as never)
  return b
}

// ---- the rig ----------------------------------------------------------------------------

export type Rig = {
  /** Each model.complete prompt, as String(prompt). */
  prompts: string[]
  /** Each model.complete request without its prompt and system (model, maxTokens, effort, ...). */
  requests: Record<string, unknown>[]
  /** stdin of each process.run (not with `Opts.run`). */
  stdins: string[]
  /** One entry per audio.play. */
  played: string[]
  /** The mime of each audio.play, in order. */
  mimes: string[]
  /** argv of each process.run (rex excluded). */
  argvs: string[][]
  /** env of each process.run, same index as argvs. */
  envs: Record<string, string>[]
  /** Text of each audio.speak (the system voice). */
  speaks: string[]
  /** Paths fs.remove was asked to delete. */
  removed: string[]
  /** [from, to] of each fs.rename that succeeded. */
  renamed: string[][]
  /** Text of each ui.toast. */
  toasts: string[]
  /** Each ui.open the plugin made (its args). */
  opened: unknown[]
  /** Each prompt.fill the plugin made. */
  fills: { text: string; mode: string }[]
  /** `e.element` of each ui.press on a plugin's element (the chain passes through). */
  presses: string[]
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

export type Opts = {
  /** Clips on disk at start: name -> mtimeMs. */
  clips?: Record<string, number>
  /** Answers every process.run but rex (stdin is then not recorded). */
  run?: (argv: string[]) => { exitCode?: number; stdout?: string; stderr?: string }
  /** Awaited before a process.run is answered (a slow render); undefined = answer at once. */
  gate?: (argv: string[], stdin: string) => Promise<void> | undefined
  /** fs.stat size for a path; null = ENOENT; undefined = the default rules. */
  stat?: (path: string) => number | null | undefined
  /** No voice setup (venv, models) on this machine. */
  bare?: boolean
  /** What session.info reports as the platform (default macos). */
  platform?: string
  /** A persistent Kokoro server answers process.open (default: open is denied). */
  server?: boolean
  /** Every ffmpeg run exits 1. */
  ffmpegFails?: boolean
  /** The session transcript (default TRANSCRIPT). */
  transcript?: string
  /** What model.complete answers as text (default SUMMARY). */
  summary?: string
  /** Replaces model.complete's whole answer (e.g. `{ isAnswered: false, reason: 'api-error' }`). */
  complete?: (prompt: string) => unknown
  /** audio.play stays pending until its entry in `releases` is called. */
  holdPlay?: boolean
  /** What reading a clip file gives, base64 (default: a stub with no readable length). */
  clip?: string
  /** audio.play is denied with this reason (the plugin's call rejects). */
  playFails?: string
  /** What $.store holds at start. */
  seed?: Record<string, unknown>
  /** Contents of the control file (null = no file). */
  control?: () => string | null
  /** What `rex session inspect` says of this session's block: focused or not (undefined = unknown). */
  rexFocused?: () => boolean | undefined
}

/** Stubs everything beneath the plugin; returns what the stubs saw. */
export function rig(on: On, o: Opts = {}): Rig {
  const r: Rig = { prompts: [], requests: [], stdins: [], played: [], mimes: [], argvs: [], envs: [], speaks: [], removed: [], renamed: [], toasts: [], opened: [], fills: [], presses: [], serverLines: [], releases: [], mem: { ...(o.seed ?? {}) }, listing: Object.keys(o.clips ?? {}), written: new Set() }
  const cur = (): string => o.transcript ?? TRANSCRIPT
  on('command.register', () => ({ value: { command: 'reentry' } }))
  // The open panes: ui.open adds one, ui.close (the plugin's own close) removes it.
  const panes = new Set<string>()
  on('ui.open', (_, e) => {
    r.opened.push(e)
    panes.add(String((e as { id?: unknown }).id))
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    panes.delete(String((e as { id?: unknown }).id))
    return { value: undefined }
  })
  on('ui.panes', () => ({ value: [...panes].map(id => ({ id })) as never }))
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
    return args.as === 'bytes' ? { value: { base64: o.clip ?? 'UklGRg==' } } : { value: cur() }
  })
  on('env.get', (_, e) => ({ value: (e as { name?: string }).name === 'HOME' ? '/home/me' : undefined }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data' } }))
  on('model.complete', (_, e) => {
    const prompt = String((e as { prompt?: string }).prompt)
    r.prompts.push(prompt)
    const request = { ...(e as Record<string, unknown>) }
    delete request.prompt
    delete request.system
    r.requests.push(request)
    if (o.complete) return { value: o.complete(prompt) as never }
    return { value: { isAnswered: true, text: o.summary ?? SUMMARY, usage: USAGE } }
  })
  on('process.run', async (_, e) => {
    const args = e as { argv?: string[]; init?: { stdin?: string; env?: Record<string, string> } }
    if (args.argv?.[0] === 'rex') {
      // Engine focus is unknown in tests, so the mod falls back to polling rex.
      const focused = args.argv[1] === 'session' ? o.rexFocused?.() : undefined
      if (focused !== undefined) {
        const inspect = {
          active_window_id: 'w1',
          windows: [{ window_id: 'w1', focused_block_id: focused ? 'block:me' : 'block:other', layers: [{ blocks: [{ block_id: 'block:me' }, { block_id: 'block:other' }] }] }],
        }
        return { value: { ...DONE, stdout: JSON.stringify(inspect) } }
      }
      return { value: { ...DONE, stdout: '{"block_id":"block:me"}' } }
    }
    r.argvs.push(args.argv ?? [])
    r.envs.push((args.init as { env?: Record<string, string> } | undefined)?.env ?? {})
    await o.gate?.(args.argv ?? [], args.init?.stdin ?? '')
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
  on('audio.play', (_, e) => {
    r.played.push('clip')
    r.mimes.push(String((e as { clip?: { mime?: string } }).clip?.mime))
    if (o.playFails !== undefined) return { deny: o.playFails }
    if (!o.holdPlay) return { value: undefined }
    return new Promise<{ value: undefined }>(res => {
      r.releases.push(() => res({ value: undefined }))
    })
  })
  on('ui.toast', (_, e) => {
    r.toasts.push(String((e as { text?: string }).text))
    return { value: undefined }
  })
  on('prompt.fill', (_, e) => {
    r.fills.push({ text: e.text, mode: e.mode })
    return { isFilled: true }
  })
  on('ui.press', { plugin: '*' }, (_, e, next) => {
    r.presses.push(e.element)
    return next(e)
  })
  return r
}

// ---- waits ------------------------------------------------------------------------------

type Findable = {
  find: (q: { type: 'Text'; text: RegExp }) => Promise<unknown>
  findAll: (q: { type: 'Text' }) => Promise<{ text: string }[]>
}

/** Every Text the pane shows, joined (for a timeout message). */
async function paneText(ui: Findable | undefined): Promise<string> {
  if (ui === undefined) return '(no pane)'
  try {
    return (await ui.findAll({ type: 'Text' })).map(t => t.text).join(' | ')
  } catch (err) {
    return `(pane unreadable: ${String(err)})`
  }
}

/**
 * Polls `what` (sync or async) every 5 ms until it is true; throws on timeout with
 * `label`, the toasts and the pane's text, so a wait that never happened fails here.
 */
export async function waitFor(
  what: () => boolean | Promise<boolean>,
  label: string,
  ctx: { r?: Rig; ui?: Findable } = {},
  tries = 300,
): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await what()) return
    await new Promise<void>(res => setTimeout(res, 5))
  }
  if (await what()) return
  const toasts = ctx.r === undefined ? '' : `; toasts: ${JSON.stringify(ctx.r.toasts)}`
  const pane = ctx.ui === undefined ? '' : `; pane: ${await paneText(ctx.ui)}`
  throw new Error(`timed out waiting for ${label}${toasts}${pane}`)
}

export const hasText = async (ui: { find: (q: { type: 'Text'; text: RegExp }) => Promise<unknown> }, re: RegExp): Promise<boolean> =>
  (await ui.find({ type: 'Text', text: re })) !== undefined

/** Waits until the pane draws a Text matching `re`. */
export const paneShows = (ui: Findable, re: RegExp, r?: Rig): Promise<void> =>
  waitFor(() => hasText(ui, re), `the pane to show ${re}`, { ui, r })

/** Waits until the pane draws no Text matching `re`. */
export const paneHides = (ui: Findable, re: RegExp, r?: Rig): Promise<void> =>
  waitFor(async () => !(await hasText(ui, re)), `the pane to stop showing ${re}`, { ui, r })

/**
 * Lets pending handlers and timers run for a fixed time. Only for asserting that
 * nothing (more) happens; to wait for something, use waitFor.
 */
export const settle = (ms = 80): Promise<void> => new Promise<void>(res => setTimeout(res, ms))

// ---- setup shorthands -------------------------------------------------------------------

export const start = ($: $T) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

/** `/reentry <args>`; resolves to what the command returned. */
export const reentry = ($: $T, args = '') => $.command.run({ command: 'reentry', args } as Parameters<$T['command']['run']>[0])

export const mountPane = ($: $T) => $.ui.mount({ ...PANE })
export type PaneUi = Awaited<ReturnType<typeof mountPane>>

/** The plugin's strip above an AskUserQuestion dialog `toolUseId`. */
export const mountStrip = ($: $T, toolUseId: string, questions: unknown[] = []) =>
  $.ui.mount({
    plugin: 'reentry-brief',
    component: 'AskUserQuestion',
    requestId: toolUseId,
    surface: 'terminal',
    props: { tool: 'AskUserQuestion', questions, tool_use_id: toolUseId },
  } as never)

/**
 * Every tool.call (a dialog: Claude's AskUserQuestion, or the plugin's own $.ui.ask) is
 * held open until `release(result)` answers it or `reject()` fails it. `calls` holds
 * each call's event; `opened()` says one reached the engine.
 */
export function heldDialog(on: On): {
  calls: unknown[]
  opened: () => boolean
  release: (result?: Record<string, unknown>) => void
  reject: (reason?: string) => void
} {
  let answer: (v: { result: Record<string, unknown> }) => void = () => undefined
  let fail: (err: Error) => void = () => undefined
  const calls: unknown[] = []
  const open = new Promise<{ result: Record<string, unknown> }>((res, rej) => {
    answer = res
    fail = rej
  })
  on('tool.call', (_, e) => {
    calls.push(e)
    return open as never
  })
  return {
    calls,
    opened: () => calls.length > 0,
    release: (result = {}) => answer({ result }),
    reject: (reason = 'dismissed') => fail(new Error(reason)),
  }
}

/** The AskUserQuestion answer that the plugin's own ask dialog reads. */
export const askAnswer = (text: string) => ({ answers: { 'What do you want to ask the briefer about this session?': text } })

/** ffmpeg runs that seek (the tails of a resume or a speed change). */
export const tails = (r: Rig): string[][] => r.argvs.filter(a => a[0]?.endsWith('ffmpeg') && a.includes('-ss'))

/** The `text` of every request the synth (one-shot python helper) received. */
export const synthTexts = (r: Rig): string[] =>
  r.stdins.flatMap(line => {
    try {
      const text = (JSON.parse(line) as { text?: unknown }).text
      return typeof text === 'string' ? [text] : []
    } catch {
      return []
    }
  })

/** A full `/reentry` with plays held: the first clip is playing, the pane is mounted. */
export async function playingFirst($: $T, on: On, o: Opts = {}) {
  const clock = mock.clock(on)
  const r = rig(on, { holdPlay: true, ...o })
  await start($)
  await reentry($)
  await waitFor(() => r.played.length >= 1, 'the first clip to play', { r })
  const ui = await mountPane($)
  return { clock, r, ui }
}

/**
 * A rig with a stored history (`history`, newest last), started, the pane mounted and
 * its headline drawn. `at` waits for a Text in the pane.
 */
export async function seeded(
  $: $T,
  on: On,
  history: unknown[],
  o: Opts = {},
): Promise<{ clock: ReturnType<typeof mock.clock>; r: Rig; ui: PaneUi; at: (re: RegExp) => Promise<void> }> {
  const clock = mock.clock(on)
  const r = rig(on, { ...o, seed: { 'history:sess-1': history, ...(o.seed ?? {}) } })
  await start($)
  const ui = await mountPane($)
  // the pane renders as a whole (the origin text is awaited inside the render)
  await paneShows(ui, /Seed headline/, r)
  return { clock, r, ui, at: (re: RegExp) => paneShows(ui, re, r) }
}
