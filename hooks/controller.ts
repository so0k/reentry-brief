// The driver: hooks only push actions here; one long-lived loop does the work.
// Every function that takes `$` is a top-level declaration (validate follows `$`).
import { atom, read, update } from 'claude-code'
import type { Child, EngineInterface } from 'claude-code'

import type { Briefing, Dialog, QA, Status, View } from '../types'
import { buildDigest, freshnessKey, hasActivitySincePrompt } from './digest'
import {
  SEED_SPEEDS,
  BACKTRACK_S,
  HEARD_DWELL_MS,
  addHeard,
  encodeArgv,
  isActivePhase,
  isUnsupportedPlatform,
  newestAnswer,
  mimeOf,
  MIN_TAIL_S,
  baseClipPath,
  buildBriefing,
  clipPath,
  clipsToPrune,
  compactBriefing,
  isBlockFocused,
  nearestPreset,
  nextIndex,
  nextPresetDown,
  nextPresetUp,
  oldClips,
  parseControl,
  parseHistory,
  parseServerLine,
  parseSynthOutput,
  prevIndex,
  pushHistory,
  readingBriefing,
  serverRequestLine,
  speechParts,
  splitLines,
  stepView,
  stretchArgv,
  synthStdin,
  basePosition,
  tailArgv,
  tailPath,
  tailStart,
  wavSeconds,
} from './player'
import { findRequestId } from './origin'
import { resolveFfmpeg, resolveModels, resolvePython } from './resolve'
import type { Ffmpeg, Models, Python } from './resolve'
import { QA_MAX, askBriefer, briefedToken, pickPrevious, summarize } from './summarize'
import { loadRows } from './transcript'

type Engine = EngineInterface

export const PANE = 'reentry'
/** How the briefing pane opens. */
const PANE_OPTIONS = { id: PANE, title: 'Re-entry briefing', focus: true, closeOnEscape: true } as const

export const briefingA = atom({ plugin: 'reentry-brief', key: 'briefing' } as const, null, {
  shape: 'briefing-3',
})
export const historyA = atom({ plugin: 'reentry-brief', key: 'history' } as const, [], {
  shape: 'history-1',
})
export const viewA = atom(
  { plugin: 'reentry-brief', key: 'view' } as const,
  { viewed: 0, count: 0, newestDialogId: '', isHelp: false } satisfies View,
  { shape: 'view-1' },
)
export const statusA = atom(
  { plugin: 'reentry-brief', key: 'status' } as const,
  { phase: 'idle', index: 0, speed: 1.5, message: '', position: 0 } satisfies Status,
  { shape: 'status-2' },
)
export const pendingA = atom({ plugin: 'reentry-brief', key: 'pending' } as const, null, {
  shape: 'pending-1',
})

export const dialogA = atom({ plugin: 'reentry-brief', key: 'dialog' } as const, null, {
  shape: 'dialog-1',
})

export type Options = {
  model: string
  pythonPath: string
  ffmpegPath: string
  voice: string
  speed: number
  autoPlay: boolean
  autoPlayOnDialog: boolean
  maxDigestChars: number
}
export const DEFAULTS: Options = {
  model: 'haiku',
  pythonPath: '', // '' = auto-detect (see resolve.ts)
  ffmpegPath: '',
  voice: 'am_michael',
  speed: 1.5,
  autoPlay: false,
  autoPlayOnDialog: true,
  maxDigestChars: 300000,
}

export type Action =
  | { type: 'brief' } // recompute, then open the pane and play
  | { type: 'play' } // open the pane and play (compute if none)
  | { type: 'compute'; isOffer: boolean; isDialog: boolean }
  | { type: 'next' | 'prev' | 'replay' | 'toggle' | 'slower' | 'faster' | 'stop' }
  | { type: 'older' | 'newer' | 'help' } // history navigation, help panel
  | { type: 'read' } // `t`: read the question's original message aloud, or stop reading
  | { type: 'dismiss' | 'close' | 'closed' | 'dialog-sync' }
  | { type: 'ask'; question: string } // a follow-up question to the briefer (pane field or /reentry ask)
  | { type: 'ask-dialog' } // `a`, 💬 or a bare /reentry ask: the question in the engine's own dialog
  | { type: 'listen' } // `l`: read the newest answer of the viewed briefing aloud
  | { type: 'viewed'; id: string; index: number } // the pane shows this item now (heard after a dwell)

// ---- module state -------------------------------------------------------------------
// `configure` resets it each time the module registers (see there for what it leaves alone).

// The driver: options, the action queue and its wake-up, whether this load drives at all.
let opts: Options = DEFAULTS
let queue: Action[] = []
let wake: (() => void) | null = null
let isDriving = false
/** Playback needs macOS (afplay); set at session start, true elsewhere. */
let isUnsupported = false

// Focus and the session: away, blurred, Claude busy or waiting, the open dialog.
let isBlurred = false
let wasAway = false
let isBusy = false
let isWaiting = false
let dialogNow: Dialog | null = null
/** The dialog id the strip last asked a recompute for (one per dialog). */
let refreshFor = ''

// Briefing and compute: the compute under way, what was played or offered, what the pane shows.
let briefGen = 0
let computing: Promise<{ briefing: Briefing; isActive: boolean } | null> | null = null
let computingFor = ''
let lastBriefedKey = ''
let pendingKey = ''
/** `${briefing id}#${item}` the pane shows now ('' when closed or on help). */
let viewingKey = ''

// Playback: the play generation and its abort, the rate, the clip now playing, clips being made.
let playGen = 0
let playAbort: AbortController | null = null
let speed = 1.5
/** The clip now playing: the base-clip offset it started at, its rate, and when (ms; null until audio starts). */
let cur: { index: number; offset: number; rate: number; startedAt: number | null } | null = null
/** A clip request that was dropped because nobody needed it any more (not a failure). */
const SUPERSEDED = 'superseded' as const
type Clip = string | null | typeof SUPERSEDED
let inflight = new Map<string, Promise<Clip>>()

// The reading claim (`t`, `l`).
/**
 * The original message being read aloud (`t`): a claim made synchronously when `t` is
 * handled (handlers overlap), so a second `t` or an `n` sees it before the status atom
 * does. null = not reading. `item` is the briefing item whose message it is.
 */
type ReadClaim = { item: number; answerAt?: number }
let reading: ReadClaim | null = null

// The toolchain and the Kokoro server (tts/kokoro_server.py).
type Toolchain = { python: Python; ffmpeg: Ffmpeg; models: Models }
let toolchain: Promise<Toolchain> | null = null
type Server = {
  token: Child
  isAlive: boolean
  buf: string
  pending: Map<string, (reply: { out?: string; error?: string }) => void>
}
let server: Server | null = null
let serverStarting: Promise<Server | null> | null = null
let serverFailures = 0
let serverChain: Promise<unknown> = Promise.resolve()
let reqSeq = 0

// Toasts said once per load (tail: once per module lifetime, see configure).
let hasToastedFallback = false
let hasToastedStretch = false
let hasToastedTail = false
let hasToastedEncode = false

// Ask the briefer.
/** What the ask field holds (drawn back as its value, so a redraw keeps the typing). */
let askDraft = ''
/** Our own $.ui.ask dialog is open: it is not one of Claude's questions to brief. */
let isOwnAsk = false

export function configure(raw: Partial<Options>): Options {
  // driver
  opts = { ...DEFAULTS, ...raw }
  queue = []
  wake = null
  isDriving = false
  isUnsupported = false
  // focus and session
  isBlurred = false
  wasAway = false
  isBusy = false
  isWaiting = false
  dialogNow = null
  refreshFor = ''
  // briefing and compute
  briefGen = 0
  computing = null
  computingFor = ''
  lastBriefedKey = ''
  pendingKey = ''
  viewingKey = ''
  // playback
  playGen = 0
  playAbort = null
  speed = nearestPreset(Number(opts.speed))
  inflight = new Map()
  // reading claim
  reading = null
  // toolchain and server: the old server (if any) is ended by the reload itself; a fresh one starts lazily.
  toolchain = null
  server = null
  serverStarting = null
  serverFailures = 0
  serverChain = Promise.resolve()
  // toasts
  hasToastedFallback = false
  hasToastedStretch = false
  hasToastedEncode = false
  // ask
  askDraft = ''
  isOwnAsk = false
  // Deliberately left as they are across a re-register (current behaviour): hasToastedTail,
  // cur, reqSeq, and takeSeq (the control file's claim counter, declared with startControl).
  return opts
}

export const currentOptions = (): Options => opts

/** Interpreter, ffmpeg and model folder, resolved once per load (a setup done later needs a reload). */
function tools($: Engine): Promise<Toolchain> {
  if (toolchain === null) {
    const p = (async () => ({
      python: await resolvePython($, opts.pythonPath),
      ffmpeg: await resolveFfmpeg($, opts.ffmpegPath),
      models: await resolveModels($),
    }))()
    toolchain = p
    // An incomplete setup is looked at again next time (setup.sh may have run since).
    void p.then(t => {
      if (!(t.models.isPresent && t.python.source !== 'path' && t.ffmpeg.isFound) && toolchain === p) toolchain = null
    }, () => { if (toolchain === p) toolchain = null })
  }
  return toolchain
}

/** The env for the python helpers: the hook environment plus where the models are. */
async function helperEnv($: Engine): Promise<Record<string, string>> {
  const t = await tools($)
  return { ...(await $.process.hookEnv()), REENTRY_MODELS_DIR: t.models.dir }
}

export function push(a: Action): void {
  if (isUnsupported) return
  queue.push(a)
  const w = wake
  wake = null
  if (w) w()
}

export function noteSessionState(status: string): void {
  isBusy = status === 'busy'
  isWaiting = status === 'waiting'
  if (!isBusy && wasAway) {
    push({ type: 'compute', isOffer: !isBlurred, isDialog: dialogNow !== null && isWaiting })
  }
}

export function noteHumanPrompt(): void {
  wasAway = false
}

export function onFocus(isFocused: boolean): void {
  if (!isFocused) {
    isBlurred = true
    wasAway = true
    return
  }
  const wasBlurred = isBlurred
  isBlurred = false
  if (wasBlurred && wasAway && !isBusy) {
    push({ type: 'compute', isOffer: true, isDialog: dialogNow !== null && isWaiting })
  }
}

const asText = (v: unknown): string => (typeof v === 'string' ? v : '')

/** AskUserQuestion's `questions` input -> the shapes the summarizer prompt and strip use. */
export function parseDialogQuestions(raw: unknown): Dialog['questions'] {
  if (!Array.isArray(raw)) return []
  const out: Dialog['questions'] = []
  for (const q of raw.slice(0, 8) as unknown[]) {
    if (typeof q !== 'object' || q === null) continue
    const r = q as { header?: unknown; question?: unknown; options?: unknown }
    const options = Array.isArray(r.options)
      ? (r.options as unknown[])
          .map(o => (typeof o === 'object' && o !== null ? asText((o as { label?: unknown }).label) : asText(o)))
          .filter(o => o !== '')
          .slice(0, 6)
      : []
    const question = asText(r.question).slice(0, 600)
    if (question === '') continue
    out.push({ header: asText(r.header).slice(0, 40), question, options })
  }
  return out
}

/** tool.call on AskUserQuestion: records the dialog (sync, never throws); the driver mirrors it. */
export function noteDialogOpen(toolUseId: string, rawQuestions: unknown): void {
  if (isOwnAsk) return // the ask-the-briefer dialog
  try {
    dialogNow = { toolUseId, questions: parseDialogQuestions(rawQuestions) }
    push({ type: 'dialog-sync' })
  } catch {
    // recording is best effort; the dialog itself must still open
  }
}

/**
 * The strip saw a dialog the cached briefing was not built for: push one recompute
 * per dialog id (renders repeat; the push must not).
 */
export function requestRefresh(toolUseId: string): void {
  if (toolUseId === '' || refreshFor === toolUseId) return
  refreshFor = toolUseId
  push({ type: 'compute', isOffer: false, isDialog: false })
}

export function noteDialogClose(toolUseId: string): void {
  if (dialogNow !== null && dialogNow.toolUseId === toolUseId) {
    dialogNow = null
    push({ type: 'dialog-sync' })
  }
}

/**
 * The pane drew item `index` of briefing `id` as its current item (id '' = nothing to
 * count, e.g. help is shown). Called on every render: only a change pushes.
 */
export function noteViewing(id: string, index: number): void {
  const key = id === '' ? '' : `${id}#${index}`
  if (key === viewingKey) return
  viewingKey = key
  if (key !== '') push({ type: 'viewed', id, index })
}

export const askDraftNow = (): string => askDraft
export const isOwnAskOpen = (): boolean => isOwnAsk
export function noteAskDraft(text: string): void {
  askDraft = text
}

/** Closing the pane by any route (key, mouse, Escape, our own close) stops playback. */
export function noteClosed(id: string): void {
  if (id === PANE) push({ type: 'closed' })
}

function setStatus($: Engine, patch: Partial<Status>): Promise<Status> {
  return update($, statusA, s => ({ ...s, speed, ...patch }))
}

async function markBriefed($: Engine, key: string): Promise<void> {
  lastBriefedKey = key
  wasAway = false
  pendingKey = ''
  await update($, pendingA, () => null)
  try {
    await $.store.set(`briefed:${await $.session.id()}`, key)
  } catch {
    // the in-memory key still holds
  }
}

// ---- history of briefings (last 10, kept in $.store per session) ---------------------

async function historyKey($: Engine): Promise<string> {
  return `history:${await $.session.id()}`
}

/** Writes the list (compact: no audio, capped excerpts); if the store refuses, keeps fewer. */
async function persistHistory($: Engine, list: Briefing[]): Promise<void> {
  try {
    const key = await historyKey($)
    let keep = list.map(compactBriefing)
    for (;;) {
      try {
        await $.store.set(key, keep)
        return
      } catch (err) {
        if (keep.length <= 1) throw err
        keep = keep.slice(Math.ceil(keep.length / 2))
      }
    }
  } catch {
    // the in-memory history still holds
  }
}

/** Deletes the clip files (base and x<rate>) of briefings that left the history. */
async function pruneClips($: Engine, dropped: Briefing[]): Promise<void> {
  if (dropped.length === 0) return
  const ids = dropped.map(d => d.id)
  // `${id}-t<item>` / `${id}-a<time>`: briefings derived to read a message or an answer aloud (clips start with `${id}-` too).
  for (const k of [...inflight.keys()]) if (ids.some(id => k.startsWith(`${id}:`) || k.startsWith(`${id}-`))) inflight.delete(k)
  try {
    const dir = `${await clipDir($)}/clips`
    const entries = await $.fs.list(dir)
    for (const name of clipsToPrune(entries.map(e => e.name), ids)) {
      await $.fs.remove(`${dir}/${name}`).catch(() => undefined)
    }
  } catch {
    // no clips dir yet, or not listable: nothing to prune
  }
}

/**
 * Deletes clips (and parts of unfinished ones) written over CLIP_MAX_AGE_MS ago, of every
 * session: the history cap only prunes a session that goes on, so one never opened again
 * would keep its audio for good. The briefing text stays; replaying one renders it again.
 */
async function pruneOldClips($: Engine): Promise<void> {
  const dir = `${await clipDir($)}/clips`
  const entries = await $.fs.list(dir)
  for (const name of oldClips(entries, await $.clock.now())) {
    await $.fs.remove(`${dir}/${name}`).catch(() => undefined)
  }
}

/** Points the view at history[viewed] (mirrors it into briefingA; the item index restarts). */
async function showViewed($: Engine, list: Briefing[], viewed: number, isHelp = false): Promise<void> {
  const at = Math.max(0, Math.min(viewed, list.length - 1))
  const b = list[at] ?? null
  await update($, briefingA, () => b)
  await update($, viewA, () => ({
    viewed: at,
    count: list.length,
    newestDialogId: list[list.length - 1]?.dialogId ?? '',
    isHelp,
  }))
}

/** A newly computed briefing: into the history (deduped, capped), persisted, viewed. */
async function commitBriefing($: Engine, briefing: Briefing): Promise<void> {
  const { list, dropped } = pushHistory(await read($, historyA), briefing)
  await update($, historyA, () => list)
  await showViewed($, list, list.length - 1)
  await persistHistory($, list)
  await pruneClips($, dropped)
}

/** Reads answer `at` of the viewed briefing aloud (stops what plays). */
async function readAnswer($: Engine, index: number, at: number): Promise<void> {
  const claim: ReadClaim = { item: index, answerAt: at }
  reading = claim
  await setStatus($, { message: '' })
  await readFrom($, claim, 0)
}

/** Rewrites briefing `id` in the history (and the viewed mirror), then persists. */
async function editBriefing($: Engine, id: string, edit: (list: Briefing[]) => Briefing[]): Promise<void> {
  const before = await read($, historyA)
  const list = await update($, historyA, l => edit(l))
  if (list === before) return
  const b = list.find(x => x.id === id)
  if (b !== undefined) await update($, briefingA, cur => (cur !== null && cur.id === id ? b : cur))
  await persistHistory($, list)
}

/** Items of briefing `id` the user took in (played to the end, or read in the pane). */
function markHeard($: Engine, id: string, indexes: number[]): Promise<void> {
  return editBriefing($, id, l => addHeard(l, id, indexes))
}

/** A follow-up answer kept on its briefing (the newest QA_MAX). */
function addQA($: Engine, id: string, qa: QA): Promise<void> {
  return editBriefing($, id, l => l.map(b => (b.id === id ? { ...b, qa: [...(b.qa ?? []), qa].slice(-QA_MAX) } : b)))
}

/** Switch the view to the newest briefing. */
async function viewNewest($: Engine): Promise<void> {
  const list = await read($, historyA)
  const view = await read($, viewA)
  if (list.length > 0 && view.viewed !== list.length - 1) {
    await readyAtStart($)
    await showViewed($, list, list.length - 1)
  }
}

/** On start: the history survives a hot reload in its atom, a restart in $.store. */
async function restoreHistory($: Engine): Promise<void> {
  let list = await read($, historyA)
  if (list.length === 0) {
    try {
      list = parseHistory(await $.store.get(await historyKey($)))
    } catch {
      list = []
    }
    if (list.length > 0) {
      await update($, historyA, () => list)
      await showViewed($, list, list.length - 1)
    }
  }
}

// ---- briefing -------------------------------------------------------------

function compute(
  $: Engine,
  isForced: boolean,
): Promise<{ briefing: Briefing; isActive: boolean } | null> {
  const dialogId = dialogNow?.toolUseId ?? ''
  if (!isForced && computing !== null && computingFor === dialogId) return computing
  const p = computeOnce($, isForced).finally(() => {
    if (computing === p) computing = null
  })
  computing = p
  computingFor = dialogId
  return p
}

async function computeOnce(
  $: Engine,
  isForced: boolean,
): Promise<{ briefing: Briefing; isActive: boolean } | null> {
  const gen = ++briefGen
  const dialog = dialogNow
  const dialogId = dialog?.toolUseId ?? ''
  const rows = await loadRows($)
  const key = freshnessKey(rows)
  const isActive = hasActivitySincePrompt(rows)
  const history = await read($, historyA)
  const cached = history[history.length - 1] ?? null
  if (!isForced && cached !== null && cached.key === key && cached.dialogId === dialogId) {
    return { briefing: cached, isActive }
  }
  if (key === '') {
    await setStatus($, { phase: 'error', message: 'Nothing to brief yet.' })
    return null
  }
  endReading()
  await setStatus($, { phase: 'summarizing', message: 'Writing the briefing...', reading: null })
  const digest = buildDigest(rows, opts.maxDigestChars)
  // What the user took in of the last real briefing of an earlier point: the new one skips it.
  const previous = pickPrevious(history, key, lastBriefedKey)
  const { summary, isFallback, usage } = await summarize($, digest, opts.model, undefined, dialog, previous, lastBriefedKey)
  if (gen !== briefGen) return null
  const now = await $.clock.now()
  const id = `${key.slice(0, 8)}${now.toString(36)}`
  const built = buildBriefing(id, key, summary, digest, isFallback, dialogId, now)
  const briefing: Briefing = usage === undefined ? built : { ...built, usage }
  endReading() // `t` may have been pressed while the summary was being written
  await commitBriefing($, briefing)
  await setStatus($, { phase: 'ready', index: 0, message: '', reading: null })
  return { briefing, isActive }
}

async function offer($: Engine, briefing: Briefing, isDialog: boolean): Promise<void> {
  const token = briefedToken(briefing)
  if (token === lastBriefedKey || token === pendingKey) return
  pendingKey = token
  await update($, pendingA, () => ({
    key: token,
    questions: briefing.questionCount,
    hasUpdates: briefing.hasUpdates,
  }))
  if (opts.autoPlay || (isDialog && opts.autoPlayOnDialog)) {
    push({ type: 'play' })
  } else {
    $.ui.toast(
      `Re-entry briefing ready: ${briefing.questionCount} waiting on you. ctrl+x v to play.`,
    )
  }
}

// ---- speech ---------------------------------------------------------------

async function clipDir($: Engine): Promise<string> {
  const env = await $.process.hookEnv()
  return env.CLAUDE_PLUGIN_DATA ?? `${$.plugin.root}/data`
}

// ---- the persistent Kokoro server (tts/kokoro_server.py) ------------------------
// One child held open with $.process.open: JSON request lines go in with
// $.process.send, one JSON reply line per request comes out of $.process.read.

function failPending(s: Server, error: string): void {
  const waiting = [...s.pending.values()]
  s.pending.clear()
  for (const done of waiting) done({ error })
}

/** Reads the server's pipes until it exits; routes reply lines to their request by id. */
async function pump($: Engine, s: Server): Promise<void> {
  try {
    for (;;) {
      const piece = await $.process.read({ token: s.token })
      if ('exit' in piece) break
      if (!('text' in piece) || piece.stream !== 'stdout') continue // stderr is drained, not kept
      s.buf += piece.text
      const { lines, rest } = splitLines(s.buf)
      s.buf = rest
      for (const line of lines) {
        const reply = parseServerLine(line)
        const done = reply === null ? undefined : s.pending.get(reply.id)
        if (reply !== null && done !== undefined) {
          s.pending.delete(reply.id)
          done(reply)
        }
      }
    }
  } catch {
    // the stream failed or the module unloaded: treat as a dead server
  } finally {
    s.isAlive = false
    if (server === s) server = null
    failPending(s, 'server exited')
  }
}

async function startServer($: Engine): Promise<Server | null> {
  if (server !== null && server.isAlive) return server
  if (serverStarting !== null) return serverStarting
  // Two crashes in a row without one good reply: give up for this load (one-shot path).
  if (serverFailures >= 2) return null
  const p = (async (): Promise<Server | null> => {
    try {
      const env = await helperEnv($)
      const { token } = await $.process.open({
        argv: [(await tools($)).python.path, `${$.plugin.root}/tts/kokoro_server.py`],
        env,
      })
      const s: Server = { token, isAlive: true, buf: '', pending: new Map() }
      server = s
      void pump($, s)
      return s
    } catch {
      serverFailures++
      return null
    }
  })().finally(() => {
    if (serverStarting === p) serverStarting = null
  })
  serverStarting = p
  return p
}

/**
 * One Kokoro render at 1x through the server. Requests go out one at a time (a chain),
 * and `isWanted` is asked right before each is sent, so work nobody needs any more
 * (the briefing moved on, stopped, or was replaced) is never started.
 */
function serverRender($: Engine, text: string, out: string, isWanted: () => boolean): Promise<boolean | null> {
  const run = async (): Promise<boolean | null> => {
    if (!isWanted()) return null
    const s = await startServer($)
    if (s === null) return false
    if (!isWanted()) return null
    const id = `r${++reqSeq}`
    const reply = new Promise<{ out?: string; error?: string }>(resolve => {
      s.pending.set(id, resolve)
    })
    try {
      await $.process.send({ token: s.token, text: serverRequestLine(id, text, opts.voice, out) })
    } catch {
      s.pending.delete(id)
      return false
    }
    const abort = new AbortController()
    const timeout = $.clock
      .sleep(120000, { signal: abort.signal })
      .then(() => ({ error: 'timeout' }) as { out?: string; error?: string })
      .catch(() => reply)
    const got = await Promise.race([reply, timeout])
    abort.abort()
    if (got.error !== undefined || got.out === undefined) {
      s.pending.delete(id)
      if (got.error === 'timeout') {
        // a wedged server: end it so the next request starts a fresh one
        s.isAlive = false
        if (server === s) server = null
        void $.process.close({ token: s.token }).catch(() => undefined)
      }
      serverFailures++
      return false
    }
    serverFailures = 0
    return true
  }
  const p = serverChain.then(run, run)
  serverChain = p.catch(() => undefined)
  return p
}

async function exists($: Engine, path: string): Promise<boolean> {
  try {
    await $.fs.stat(path)
    return true
  } catch {
    return false
  }
}

/** Kokoro's 1x clip of item `i`: the server first, the one-shot synth.py as fallback. */
async function synthesizeBase($: Engine, b: Briefing, i: number, isWanted: () => boolean): Promise<Clip> {
  const item = b.items[i]
  if (item === undefined) return null
  const dir = await clipDir($)
  const out = baseClipPath(dir, b.id, i, opts.voice, item.script)
  if (await exists($, out)) return out
  // Kokoro writes WAV; it is encoded to Opus. A WAV left by an earlier version (same name) is reused.
  const wav = baseClipPath(dir, b.id, i, opts.voice, item.script, 'wav')
  if (!(await exists($, wav))) {
    const viaServer = await serverRender($, item.script, wav, isWanted)
    if (viaServer === null) return SUPERSEDED // dropped before it started
    if (!(viaServer && (await exists($, wav)))) {
      if (!isWanted()) return SUPERSEDED
      const done = await $.process.run([(await tools($)).python.path, `${$.plugin.root}/tts/synth.py`], {
        stdin: synthStdin({ text: item.script, voice: opts.voice, speed: 1, lang: 'en-us', out: wav }),
        env: await helperEnv($),
        timeoutMs: 120000,
      })
      if (done.exitCode !== 0 || parseSynthOutput(done.stdout) === null) return null
    }
  }
  return encodeBase($, wav, out)
}

/** Runs one ffmpeg argv (it writes a `.part` file); throws with ffmpeg's stderr when it fails. */
async function runFfmpeg($: Engine, argv: string[]): Promise<void> {
  const done = await $.process.run(argv, {
    env: await $.process.hookEnv(),
    timeoutMs: 60000,
  })
  if (done.exitCode !== 0) throw new Error(done.stderr)
}

/** Kokoro's WAV as Opus `.m4a` (the WAV is then deleted); the WAV itself when ffmpeg cannot. */
async function encodeBase($: Engine, wav: string, out: string): Promise<string> {
  const part = `${out}.part`
  try {
    await runFfmpeg($, encodeArgv((await tools($)).ffmpeg.path, wav, part))
    await $.fs.rename(part, out)
    await $.fs.remove(wav).catch(() => undefined)
    return out
  } catch {
    await $.fs.remove(part).catch(() => undefined)
    if (!hasToastedEncode) {
      hasToastedEncode = true
      $.ui.toast('ffmpeg could not encode Opus (libopus); keeping clips as WAV, which take about ten times the space.')
    }
    return wav
  }
}

/** The preset clip: ffmpeg atempo of the base clip. Falls back to the base clip. */
async function stretchClip($: Engine, b: Briefing, i: number, base: string, rate: number): Promise<string> {
  const item = b.items[i] as Briefing['items'][number]
  const dir = await clipDir($)
  // A WAV base (ffmpeg could not encode) is stretched to WAV.
  const ext = base.endsWith('.wav') ? 'wav' : 'm4a'
  const out = clipPath(dir, b.id, i, rate, opts.voice, item.script, ext)
  if (await exists($, out)) return out
  const part = `${out}.part`
  try {
    const ffmpeg = (await tools($)).ffmpeg.path
    await runFfmpeg($, stretchArgv(ffmpeg, base, rate, part, ext))
    await $.fs.rename(part, out)
    return out
  } catch {
    // A failed encode already said ffmpeg is broken: one toast is enough.
    if (!hasToastedStretch && !hasToastedEncode) {
      hasToastedStretch = true
      $.ui.toast(`ffmpeg could not change the speed (${(await tools($)).ffmpeg.path}); playing at 1x. Install ffmpeg or set its path in the plugin options.`)
    }
    return base
  }
}

/**
 * The file to play for item `i` at `rate` (the base clip for 1x, or when the stretch
 * failed); null when Kokoro failed or the work was superseded. Shared by key.
 */
/**
 * Work under way for `key` is shared: a second ask while it runs gets the same promise.
 * Only work under way is shared. The file on disk is the cache: the next ask looks
 * there, so a clip deleted since (by age) or one that failed is rendered again.
 */
function shareInflight(key: string, start: () => Promise<Clip>): Promise<Clip> {
  const have = inflight.get(key)
  if (have !== undefined) return have
  const p = start()
  inflight.set(key, p)
  void p.then(() => {
    if (inflight.get(key) === p) inflight.delete(key)
  })
  return p
}

function ensureClip($: Engine, b: Briefing, i: number, rate: number, gen: number): Promise<Clip> {
  const isWanted = (): boolean => gen === playGen
  return shareInflight(`${b.id}:${i}:${rate}`, () =>
    (async (): Promise<Clip> => {
      const base = await ensureBase($, b, i, isWanted)
      if (base === null || base === SUPERSEDED) return base
      if (rate === 1) return base
      if (!isWanted()) return SUPERSEDED
      return stretchClip($, b, i, base, rate)
    })().catch((): Clip => null),
  )
}

function ensureBase($: Engine, b: Briefing, i: number, isWanted: () => boolean): Promise<Clip> {
  return shareInflight(`${b.id}:${i}:base`, () => synthesizeBase($, b, i, isWanted).catch((): Clip => null))
}

async function clipBase64($: Engine, path: string): Promise<string | null> {
  try {
    const { base64 } = await $.fs.read(path, { as: 'bytes' })
    return base64
  } catch {
    return null
  }
}

/** Base-clip seconds of the current item the listener has reached (null when nothing is playing). */
async function positionNow($: Engine): Promise<number | null> {
  if (cur === null) return null
  if (cur.startedAt === null) return cur.offset
  return basePosition(cur.offset, cur.startedAt, await $.clock.now(), cur.rate)
}

const TAIL_DONE = Symbol('tail-done')

/**
 * One-off clip of the base clip from `start` seconds at `rate`. null when ffmpeg failed,
 * SUPERSEDED when a newer play began meanwhile, TAIL_DONE when (almost) nothing is left.
 */
async function makeTail(
  $: Engine,
  b: Briefing,
  i: number,
  base: string,
  start: number,
  rate: number,
  gen: number,
): Promise<{ path: string; base64: string } | null | typeof SUPERSEDED | typeof TAIL_DONE> {
  const dir = await clipDir($)
  const out = tailPath(dir, b.id, i)
  const part = `${out}.${gen}.part`
  try {
    await runFfmpeg($, tailArgv((await tools($)).ffmpeg.path, base, start, rate, part))
    if (gen !== playGen) {
      await $.fs.remove(part).catch(() => undefined)
      return SUPERSEDED
    }
    await $.fs.rename(part, out)
    const base64 = await clipBase64($, out)
    if (base64 === null) throw new Error('tail unreadable')
    const secs = wavSeconds(base64)
    // Position within 0.3 s of the clip's end (it was backtracked by BACKTRACK_S): move on.
    if (secs !== null && (secs < MIN_TAIL_S || secs * rate < BACKTRACK_S + 0.3)) return TAIL_DONE
    return { path: out, base64 }
  } catch {
    await $.fs.remove(part).catch(() => undefined)
    if (!hasToastedTail) {
      hasToastedTail = true
      $.ui.toast('ffmpeg could not resume mid-item; restarting the item at the new speed.')
    }
    return null
  }
}

function stopPlayback(): void {
  playGen++
  playAbort?.abort()
  playAbort = null
}

/** Ends what plays and starts a new play: its gen (stale once playGen moves on) and its abort. */
function beginPlay(): { gen: number; abort: AbortController } {
  stopPlayback()
  const gen = playGen
  const abort = new AbortController()
  playAbort = abort
  return { gen, abort }
}

/** A new briefing replaces the one whose message is being read: end the audio with the claim. */
function endReading(): void {
  if (reading === null) return
  reading = null
  stopPlayback()
}

/** Plays from item `from`; `offset` (base-clip seconds, already backtracked) starts the first item mid-way. */
async function playFrom($: Engine, from: number, offset = 0): Promise<void> {
  reading = null
  const { gen, abort } = beginPlay()
  const b = await read($, briefingA)
  if (b === null) return
  await markBriefed($, briefedToken(b))
  await playLoop($, { b, gen, abort, from, offset, readItem: null })
}

/** The text of a question's original message as the pane shows it: the transcript row, else the stored excerpt. */
async function readableText($: Engine, item: Briefing['items'][number]): Promise<string> {
  const full = await originText($, item.originUuid)
  return full !== '' ? full : item.excerpt
}

/** What a claim reads: a briefer answer (by its time) or the item's original message. */
async function claimText($: Engine, b: Briefing | null, claim: ReadClaim): Promise<string> {
  if (b === null) return ''
  if (claim.answerAt !== undefined) return b.qa?.find(q => q.at === claim.answerAt)?.answer ?? ''
  const item = b.items[claim.item]
  return item === undefined ? '' : readableText($, item)
}

/**
 * Reads the claimed item's message aloud from part index `part` (`offset`: base-clip
 * seconds into that part, for a resume). It is the same loop as a briefing, run over a
 * briefing derived from the message, so caching, prefetch, stretch, pause and the
 * system-voice fallback work unchanged. Parts are rebuilt from the text every time.
 * Playback stops first and the gen is rechecked after the text arrives: a handler that
 * overtook this one (q, another t, n) leaves nothing playing and nothing marked reading.
 */
async function readFrom($: Engine, claim: ReadClaim, part: number, offset = 0): Promise<void> {
  const { gen, abort } = beginPlay()
  const b = await read($, briefingA)
  const parts = b?.items[claim.item] === undefined ? [] : speechParts(await claimText($, b, claim))
  if (gen !== playGen || reading !== claim) return
  if (b === null || parts.length === 0) {
    await readyAfterReading($)
    return
  }
  const isAnswer = claim.answerAt !== undefined
  await setStatus($, { readingWhat: isAnswer ? 'answer' : 'origin' })
  const derived = readingBriefing(b, claim.item, parts, isAnswer ? `a${(claim.answerAt as number).toString(36)}` : undefined)
  await playLoop($, { b: derived, gen, abort, from: part, offset, readItem: claim.item })
}

/** One run of the play loop: the briefing (or the one derived to read a message), its gen and abort. */
type PlayRun = {
  b: Briefing
  gen: number
  abort: AbortController
  /** First item to play, and base-clip seconds into it (already backtracked) for a resume. */
  from: number
  offset: number
  /** Set when `b` is derived to read this item's message (see playLoop). */
  readItem: number | null
}

/** What is played for one item: a clip or a tail as base64, or null for the system voice. */
type ItemAudio = { base64: string | null; mime: string; playRate: number; playOffset: number }
/** A newer play took over ('stop'), or almost nothing was left of the item ('skip'). */
type AudioSignal = 'stop' | 'skip'

/** A resume mid-item: the tail of the base clip from `startOff`; null when there is none (play the whole clip). */
async function tailAudio($: Engine, b: Briefing, i: number, startOff: number, rate: number, gen: number): Promise<ItemAudio | AudioSignal | null> {
  let audio: ItemAudio | null = null
  const base = await ensureBase($, b, i, () => gen === playGen)
  if (gen !== playGen) return 'stop'
  if (base !== null && base !== SUPERSEDED) {
    const tail = await makeTail($, b, i, base, startOff, rate, gen)
    if (gen !== playGen || tail === SUPERSEDED) return 'stop'
    if (tail === TAIL_DONE) return 'skip'
    // Tails are WAV.
    if (tail !== null) audio = { base64: tail.base64, mime: 'audio/wav', playRate: rate, playOffset: startOff }
  }
  if (i + 1 < b.items.length) void ensureClip($, b, i + 1, rate, gen)
  return audio
}

/** The whole clip of item `i` at `rate` (the base clip when the stretch failed); base64 null when there is none. */
async function clipAudio($: Engine, b: Briefing, i: number, rate: number, gen: number): Promise<ItemAudio | AudioSignal> {
  cur = { index: i, offset: 0, rate, startedAt: null }
  // A shared request begun for an earlier play may have been dropped as superseded: ask again.
  let path = await ensureClip($, b, i, rate, gen)
  if (path === SUPERSEDED && gen === playGen) path = await ensureClip($, b, i, rate, gen)
  if (gen !== playGen) return 'stop'
  // Prefetch the next item: its base clip and its clip at the current rate.
  if (i + 1 < b.items.length) void ensureClip($, b, i + 1, rate, gen)
  if (path === null || path === SUPERSEDED) return { base64: null, mime: 'audio/wav', playRate: rate, playOffset: 0 }
  // A failed stretch plays the base clip: that is 1x whatever was asked.
  const playRate = path.includes('-base-') ? 1 : rate
  return { base64: await clipBase64($, path), mime: mimeOf(path), playRate, playOffset: 0 }
}

/** The audio for item `i`: a tail when resuming mid-item (`startOff` > 0), else the whole clip. */
async function audioFor($: Engine, b: Briefing, i: number, startOff: number, rate: number, gen: number): Promise<ItemAudio | AudioSignal> {
  if (startOff > 0) {
    const tail = await tailAudio($, b, i, startOff, rate, gen)
    if (tail !== null) return tail
  }
  return clipAudio($, b, i, rate, gen)
}

/** Plays the clip, or speaks `script` with the system voice when there is none (a toast says why, once). */
async function playOrSpeak($: Engine, audio: ItemAudio, script: string, signal: AbortSignal): Promise<void> {
  if (audio.base64 !== null) {
    await $.audio.play({ base64: audio.base64, mime: audio.mime }, { signal })
    return
  }
  if (!hasToastedFallback) {
    hasToastedFallback = true
    const t = await tools($)
    const isNotSetUp = !t.models.isPresent || t.python.source === 'path'
    $.ui.toast(isNotSetUp ? 'Voice not set up: run /reentry setup' : 'Kokoro failed; using the system voice.')
  }
  await $.audio.speak(script, { signal })
}

/**
 * The play loop over `b.items` from `from`. When `readItem` is set, `b` is the briefing
 * derived to read that item's message: the status then keeps showing the item and says
 * which part is being read, and the loop ends at ready on the item (not on the next one).
 */
async function playLoop($: Engine, run: PlayRun): Promise<void> {
  const { b, gen, abort, readItem } = run
  let i = Math.max(0, Math.min(run.from, b.items.length - 1))
  let off = run.offset
  while (gen === playGen && i < b.items.length) {
    const item = b.items[i] as Briefing['items'][number]
    const shown = readItem ?? i
    const part = readItem === null ? null : { part: i + 1, parts: b.items.length }
    await setStatus($, { phase: 'synthesizing', index: shown, message: '', position: 0, reading: part })
    const rate = speed
    const startOff = off
    off = 0
    cur = { index: i, offset: startOff, rate, startedAt: null }
    const audio = await audioFor($, b, i, startOff, rate, gen)
    if (audio === 'stop') return
    if (audio === 'skip') {
      i++
      continue
    }
    if (gen !== playGen) return
    await setStatus($, { phase: 'playing', index: shown, reading: part })
    cur = { index: i, offset: audio.playOffset, rate: audio.playRate, startedAt: await $.clock.now() }
    try {
      await playOrSpeak($, audio, item.script, abort.signal)
    } catch (err) {
      if (readItem !== null) reading = null
      await setStatus($, { phase: 'error', message: `Playback failed: ${String(err)}`, reading: null })
      return
    }
    if (gen !== playGen) return
    // Played to its end (a pause or skip bumps playGen first): the user heard it.
    if (readItem === null) void markHeard($, b.id, [i]).catch(() => undefined)
    i++
  }
  if (gen === playGen) {
    cur = null
    if (readItem !== null) {
      // The message is read to its end: back to the briefing at the same item, not on to the next.
      reading = null
      await setStatus($, { phase: 'ready', index: readItem, message: '', position: 0, reading: null })
    } else {
      await setStatus($, { phase: 'ready', index: Math.max(0, b.items.length - 1), message: 'Done.', reading: null })
    }
  }
}

async function openPane($: Engine): Promise<void> {
  const open = await $.ui.panes()
  if (open.some(p => p.id === PANE)) return
  await $.ui.open(PANE_OPTIONS)
}

// ---- actions --------------------------------------------------------------
// `handle` reads the status and the briefing once, before the switch, and each case gets
// those snapshots. Handlers overlap (the driver does not wait), so every synchronous
// claim (`reading = claim`, `stopPlayback()`) stays where it is relative to the awaits.

type ActionOf<T extends Action['type']> = Extract<Action, { type: T }>

async function handle($: Engine, a: Action): Promise<void> {
  const st = await read($, statusA)
  const b = await read($, briefingA)
  switch (a.type) {
    case 'compute':
      await onCompute($, a)
      return
    case 'brief':
      await onBrief($)
      return
    case 'play':
      await onPlay($)
      return
    case 'older':
    case 'newer':
      await onStepView($, a.type)
      return
    case 'help':
      await update($, viewA, v => ({ ...v, isHelp: !v.isHelp }))
      return
    case 'read':
      await onRead($, st)
      return
    case 'next':
    case 'prev':
      await onStep($, a.type, b)
      return
    case 'replay':
      await onReplay($, st, b)
      return
    case 'toggle':
      await onToggle($, st, b)
      return
    case 'slower':
    case 'faster':
      await onSpeed($, a.type, st, b)
      return
    case 'stop':
      await pause($, st)
      return
    case 'dismiss':
      if (b !== null) await markBriefed($, briefedToken(b))
      return
    case 'dialog-sync':
      await update($, dialogA, () => dialogNow)
      return
    case 'viewed':
      await onViewed($, a)
      return
    case 'ask':
      await onAsk($, a.question)
      return
    case 'listen':
      await onListen($, st, b)
      return
    case 'ask-dialog':
      await onAskDialog($, st, b)
      return
    case 'closed':
      await onClosed($, st)
      return
    case 'close':
      await onClose($)
      return
  }
}

/** Back to ready on the first item: playback and any reading end. */
function readyAtStart($: Engine): Promise<Status> {
  stopPlayback()
  reading = null
  return setStatus($, { phase: 'ready', index: 0, message: '', reading: null })
}

/** The reading claim is dropped: ready on the same item, position cleared. */
function readyAfterReading($: Engine): Promise<Status> {
  reading = null
  return setStatus($, { phase: 'ready', message: '', position: 0, reading: null })
}

async function onCompute($: Engine, a: ActionOf<'compute'>): Promise<void> {
  const got = await compute($, false)
  if (got !== null && a.isOffer && (got.isActive || a.isDialog) && !isBlurred) {
    await offer($, got.briefing, a.isDialog)
  }
}

/** Computes (forced or not), then views the newest briefing and plays it from the top. */
async function computeAndPlay($: Engine, isForced: boolean): Promise<void> {
  const got = await compute($, isForced)
  if (got !== null) {
    await viewNewest($)
    await playFrom($, 0)
  }
}

async function onBrief($: Engine): Promise<void> {
  stopPlayback()
  // A setup done since the last briefing counts from now on.
  toolchain = null
  serverFailures = 0
  await openPane($)
  await computeAndPlay($, true)
}

async function onPlay($: Engine): Promise<void> {
  await openPane($)
  // Cheap when the freshness key (and open dialog) still match the cached briefing.
  await computeAndPlay($, false)
}

async function onStepView($: Engine, dir: 'older' | 'newer'): Promise<void> {
  const list = await read($, historyA)
  const view = await read($, viewA)
  const to = stepView(view.viewed, list.length, dir)
  if (to === view.viewed) return
  // Another briefing: playback of this one ends; its clips stay on disk for later.
  await readyAtStart($)
  await showViewed($, list, to, view.isHelp)
}

async function onRead($: Engine, st: Status): Promise<void> {
  if (reading !== null) {
    // Reading (playing, paused, or the text still arriving): t again gives the briefing back at this item.
    reading = null
    stopPlayback()
    await setStatus($, { phase: 'ready', message: '', position: 0, reading: null })
    return
  }
  // Claim before the first await: a quick second t (or n) sees it, the atom is not written yet.
  const claim: ReadClaim = { item: st.index }
  reading = claim
  // The snapshot above may predate another handler: take the item and briefing again.
  claim.item = (await read($, statusA)).index
  const now = await read($, briefingA)
  const item = now?.items[claim.item]
  if (item === undefined || item.kind !== 'question') {
    if (reading === claim) reading = null
    return
  }
  // Find out whether there is anything to read before stopping what plays now.
  const parts = speechParts(await readableText($, item))
  if (reading !== claim) return
  if (parts.length === 0) {
    reading = null
    $.ui.toast('Nothing to read for this question.')
    return
  }
  await readFrom($, claim, 0)
}

async function onStep($: Engine, dir: 'next' | 'prev', b: Briefing | null): Promise<void> {
  if (b === null) return
  const claim = reading
  if (claim !== null) {
    // Reading: n and p move by part. Decided inside the functional write, so a double tap
    // moves twice and a tap after the end finds nothing to move.
    let isEnd = false
    const moved = await update($, statusA, (s): Status => {
      const r = s.reading
      if (r === null || r === undefined) return s // the text has not arrived yet: nothing to move
      const part = dir === 'next' ? r.part + 1 : Math.max(1, r.part - 1)
      if (part > r.parts) {
        isEnd = true
        return { ...s, speed, phase: 'ready', message: '', position: 0, reading: null }
      }
      return { ...s, speed, reading: { part, parts: r.parts } }
    })
    if (isEnd) {
      if (reading === claim) reading = null
      stopPlayback()
      return
    }
    if (moved.reading !== null && moved.reading !== undefined) await readFrom($, claim, moved.reading.part - 1)
    return
  }
  // Step from the stored index (survives a reload); the functional write makes
  // a double tap advance twice even though handlers overlap.
  const last = b.items.length - 1
  const moved = await update($, statusA, s => ({
    ...s,
    speed,
    index:
      dir === 'next'
        ? nextIndex(Math.min(s.index, last), last)
        : prevIndex(Math.min(s.index, last)),
  }))
  await playFrom($, moved.index)
}

async function onReplay($: Engine, st: Status, b: Briefing | null): Promise<void> {
  if (reading !== null) {
    // Replays the part being read (nothing yet while the text is still arriving).
    if (st.reading) await readFrom($, reading, st.reading.part - 1)
    return
  }
  if (b !== null) await playFrom($, st.index)
}

/** `stop`, and `toggle` while audio is under way: pause where the listener is. */
async function pause($: Engine, st: Status): Promise<void> {
  const at = (await positionNow($)) ?? 0
  stopPlayback()
  // Paused before the text of a just-pressed `t` arrived: that reading must not start
  // (a claim whose text had not arrived yet has no status to come back to).
  if (reading !== null && !st.reading) reading = null
  await setStatus($, { phase: 'paused', position: at })
}

async function onToggle($: Engine, st: Status, b: Briefing | null): Promise<void> {
  if (isActivePhase(st.phase)) {
    await pause($, st)
  } else if (reading !== null) {
    // Paused mid-part: resume that part, a little before where it stopped.
    if (st.reading && st.phase === 'paused') {
      await readFrom($, reading, st.reading.part - 1, tailStart(st.position ?? 0))
    }
  } else if (b !== null) {
    // Resume from where the pause stopped it (a little before, so no word is lost).
    await playFrom($, st.index, st.phase === 'paused' ? tailStart(st.position ?? 0) : 0)
  }
}

async function onSpeed($: Engine, dir: 'slower' | 'faster', st: Status, b: Briefing | null): Promise<void> {
  const at = await positionNow($)
  speed = dir === 'faster' ? nextPresetUp(speed) : nextPresetDown(speed)
  await setStatus($, {})
  if (b !== null && isActivePhase(st.phase)) {
    // Carry on from where the listener is, at the new rate.
    if (reading !== null) {
      if (st.reading) await readFrom($, reading, st.reading.part - 1, tailStart(at ?? 0))
    } else {
      await playFrom($, st.index, tailStart(at ?? 0))
    }
  }
}

async function onViewed($: Engine, a: ActionOf<'viewed'>): Promise<void> {
  const key = `${a.id}#${a.index}`
  await $.clock.sleep(HEARD_DWELL_MS)
  // Still on screen after the dwell: read. The headline sits at the top of the pane all along.
  // Not while the terminal is blurred: an open pane nobody looks at is not read.
  if (viewingKey === key && !isBlurred) await markHeard($, a.id, [0, a.index])
}

async function onAsk($: Engine, raw: string): Promise<void> {
  const question = raw.trim()
  if (question === '') return
  await openPane($)
  const asked = await read($, briefingA)
  if (asked === null) {
    $.ui.toast('No briefing to ask about yet: run /reentry first.')
    return
  }
  await setStatus($, { asking: question, message: '' })
  const digest = buildDigest(await loadRows($), opts.maxDigestChars)
  const got = await askBriefer($, digest, opts.model, asked, question)
  const qa: QA = { question, answer: got.answer, at: await $.clock.now(), ...(got.usage ? { usage: got.usage } : {}), ...(got.isError ? { isError: true } : {}) }
  await addQA($, asked.id, qa)
  await setStatus($, { asking: null })
  if (got.isError) return
  // Read the answer aloud unless something else plays now, or another briefing is viewed.
  const now = await read($, statusA)
  const viewed = await read($, briefingA)
  const isIdle = reading === null && !isActivePhase(now.phase)
  if (isIdle && viewed?.id === asked.id) await readAnswer($, now.index, qa.at)
  else await setStatus($, { message: 'Answer ready: l reads it aloud.' })
}

async function onListen($: Engine, st: Status, b: Briefing | null): Promise<void> {
  const qa = newestAnswer(b)
  if (b === null || qa === undefined) {
    $.ui.toast('No answer to read yet: press a to ask the briefer.')
    return
  }
  await readAnswer($, st.index, qa.at)
}

async function onAskDialog($: Engine, st: Status, b: Briefing | null): Promise<void> {
  if (isOwnAsk || b === null) {
    if (b === null) $.ui.toast('No briefing to ask about yet: run /reentry first.')
    return
  }
  const item = b.items[st.index]
  const more = 'Explain the current item in more detail'
  const changed = 'What changed since my last prompt?'
  let answer = ''
  isOwnAsk = true
  try {
    // Free text goes under "Other"; the two presets are the common asks.
    answer = await $.ui.ask('What do you want to ask the briefer about this session?', {
      header: 'Briefer',
      options: [more, changed, 'Cancel'],
    })
  } catch {
    return // dismissed
  } finally {
    isOwnAsk = false
  }
  if (answer === 'Cancel' || answer.trim() === '') return
  const question = answer === more && item !== undefined ? `Explain this part of the briefing in more detail: ${item.script}` : answer
  push({ type: 'ask', question })
}

/** The pane is gone by some route (Escape, mouse, q, our own close): stop talking. */
async function onClosed($: Engine, st: Status): Promise<void> {
  viewingKey = ''
  stopPlayback()
  await update($, viewA, v => ({ ...v, isHelp: false }))
  if (isActivePhase(st.phase) || reading !== null || st.reading) {
    await readyAfterReading($)
  }
}

/**
 * Our own $.ui.close is not heard by our ui.close hook (that one catches the person's
 * close: Escape, the close mark, a mouse click), so stop here too. Unlike `closed`, it
 * keeps `message` and `position`.
 */
async function onClose($: Engine): Promise<void> {
  viewingKey = ''
  stopPlayback()
  reading = null
  await setStatus($, { phase: 'ready', reading: null })
  await update($, viewA, v => ({ ...v, isHelp: false }))
  await $.ui.close({ id: PANE })
}

async function safeHandle($: Engine, a: Action): Promise<void> {
  try {
    await handle($, a)
  } catch (err) {
    await setStatus($, { phase: 'error', message: String(err) }).catch(() => undefined)
  }
}

async function driver($: Engine): Promise<void> {
  for (;;) {
    if (queue.length === 0) {
      await new Promise<void>(resolve => {
        wake = resolve
      })
    }
    while (queue.length > 0) {
      void safeHandle($, queue.shift() as Action)
    }
  }
}

// ---- start / rex fallback ---------------------------------------------------

/** This session's rex block id ('' outside rex). */
async function resolveBlock($: Engine): Promise<string> {
  const env = await $.process.hookEnv()
  const fromEnv = (await $.env.get('REX_BLOCK')) ?? ''
  if (fromEnv !== '') return fromEnv
  try {
    const who = await $.process.run(['rex', 'whoami', '--json'], { env, timeoutMs: 5000 })
    return String((JSON.parse(who.stdout) as { block_id?: string }).block_id ?? '')
  } catch {
    return ''
  }
}

async function startRexPoll($: Engine, knownBlock?: string): Promise<void> {
  const env = await $.process.hookEnv()
  const block = knownBlock ?? (await resolveBlock($))
  if (block === '') return
  let busy = false
  $.clock.every(1500, async () => {
    if (busy) return
    // Poll only while Claude works (the user may leave), they are away, or a briefing waits.
    if (!isBusy && !wasAway && !isBlurred && pendingKey === '') return
    busy = true
    try {
      const out = await $.process.run(['rex', 'session', 'inspect', '--json'], {
        env,
        timeoutMs: 4000,
      })
      const focused = isBlockFocused(JSON.parse(out.stdout), block)
      if (focused !== null && focused === isBlurred) onFocus(focused)
    } catch {
      // rex not reachable: keep the last state
    } finally {
      busy = false
    }
  })
}

// ---- external control (tts/reentry-ctl.sh writes a command, we consume it) --------

export const CONTROL_POLL_MS = 300
let takeSeq = 0

const toAction = (c: ReturnType<typeof parseControl>[number]): Action => ({ type: c })

/**
 * Polls `~/.cache/reentry-brief/control/<rexBlockId | sessionId>`: each line is a
 * command; each tick renames the file aside, then reads and deletes the renamed copy. Timers die with a reload.
 */
async function startControl($: Engine, block: string): Promise<void> {
  const home = (await $.env.get('HOME')) ?? ''
  if (home === '') return
  const id = block !== '' ? block : await $.session.id()
  const path = `${home}/.cache/reentry-brief/control/${id}`
  try {
    // A command written while nothing listened is stale.
    if (await $.fs.exists(path)) await $.fs.remove(path)
  } catch {
    // nothing to clear
  }
  let busy = false
  $.clock.every(CONTROL_POLL_MS, async () => {
    if (busy) return
    busy = true
    try {
      // Claim the file atomically: an append after the rename lands in a fresh file
      // (next tick) instead of being lost between a read and a remove.
      const taking = `${path}.${++takeSeq}.taking`
      try {
        await $.fs.rename(path, taking)
      } catch {
        return // nothing written (missing), or not ours to take this tick
      }
      const text = await $.fs.read(taking)
      await $.fs.remove(taking)
      for (const c of parseControl(text)) push(toAction(c))
    } catch {
      // unreadable this tick; try the next
    } finally {
      busy = false
    }
  })
}

/** Called from session.start: restores state and starts the driver once. */
export async function start($: Engine): Promise<void> {
  await $.command.register({
    name: 'reentry',
    description: 'Spoken re-entry briefing of what is waiting on you ("stop" to stop, "setup" to check the voice setup, "ask [question]" to ask the briefer)',
    argumentHint: '[stop|setup|ask [question]]',
  })
  // Playback is afplay: macOS only. Elsewhere nothing starts (no driver, no polling).
  isUnsupported = isUnsupportedPlatform((await $.session.info()).platform)
  if (isUnsupported) return
  // Keep a speed changed with -/= across hot reloads: a saved speed that is not the
  // atom's untouched default (1.5 now, 1.4 in older versions) wins over the configured
  // initial speed, snapped to the nearest preset.
  const prior = await read($, statusA)
  if (Number.isFinite(prior.speed) && !SEED_SPEEDS.includes(prior.speed)) {
    speed = nearestPreset(prior.speed)
  }
  // A reading is not resumable across a reload (nothing plays any more): clear it.
  await setStatus($, { phase: 'idle', reading: null })
  await restoreHistory($).catch(() => undefined)
  try {
    const saved = await $.store.get(`briefed:${await $.session.id()}`)
    if (typeof saved === 'string') lastBriefedKey = saved
  } catch {
    // first run
  }
  const info = await $.session.info()
  isBusy = info.state?.status === 'busy'
  if (isDriving) return
  isDriving = true
  void driver($)
  void pruneOldClips($).catch(() => undefined) // no clips dir yet: nothing to delete
  isWaiting = info.state?.status === 'waiting'
  const { value } = await $.state.get({ plugin: 'engine', key: 'focus' } as const)
  const isFocusKnown = value !== undefined && value !== 'unknown'
  if (isFocusKnown) onFocus(value !== 'blurred')
  void (async () => {
    const block = await resolveBlock($)
    await startControl($, block)
    if (!isFocusKnown) await startRexPoll($, block)
  })().catch(() => undefined)
}

/**
 * Pane/strip Button press: scroll the transcript to where the question was first
 * stated. Called inside the press handler so it counts as the person's own input.
 */
export async function scrollToOrigin($: Engine, uuid: string, print: string): Promise<void> {
  const requestId = findRequestId(uuid, print)
  if (requestId === null) {
    $.ui.toast('That message is not on screen right now (scroll up once, then try again).')
    return
  }
  try {
    const out = await $.ui.scroll({ to: { requestId }, block: 'center' })
    if (out.deny !== undefined) $.ui.toast(`Could not scroll: ${String(out.deny)}`)
  } catch {
    $.ui.toast('Could not scroll to that message.')
  }
}

// The full text of a question's first statement, read on demand from the transcript
// by the uuid kept on the item ($.store keeps only the 600-character excerpt).
// A module-level cache: the pane renders often. Misses are remembered ('' = not found).
const ORIGIN_CACHE_MAX = 40
const originCache = new Map<string, string>()
const originLoading = new Map<string, Promise<string>>()

export function resetOriginCache(): void {
  originCache.clear()
  originLoading.clear()
}

/** The full text of the transcript row `uuid`, or '' when it cannot be found. */
export async function originText($: Engine, uuid: string): Promise<string> {
  if (uuid === '') return ''
  const hit = originCache.get(uuid)
  if (hit !== undefined) return hit
  const pending = originLoading.get(uuid)
  if (pending !== undefined) return pending
  const p = (async () => {
    let text = ''
    try {
      text = (await loadRows($)).find(r => r.uuid === uuid)?.text ?? ''
    } catch {
      text = ''
    }
    originCache.set(uuid, text)
    if (originCache.size > ORIGIN_CACHE_MAX) {
      const oldest = originCache.keys().next().value
      if (oldest !== undefined) originCache.delete(oldest)
    }
    return text
  })().finally(() => originLoading.delete(uuid))
  originLoading.set(uuid, p)
  return p
}

export async function clearPending($: Engine): Promise<void> {
  await update($, pendingA, () => null)
}

/** `y`: the newest answer of the viewed briefing, appended to the person's prompt draft as a note. */
export async function appendAnswerToPrompt($: Engine): Promise<void> {
  const b = await read($, briefingA)
  const qa = newestAnswer(b)
  if (qa === undefined) {
    $.ui.toast('No answer to add yet: ask the briefer first (a).')
    return
  }
  try {
    await $.prompt.fill({ text: `\n(Briefer, asked "${qa.question}": ${qa.answer})\n`, mode: 'append' })
    $.ui.toast('Answer added to your prompt.')
  } catch {
    $.ui.toast('Could not write to the prompt.')
  }
}
