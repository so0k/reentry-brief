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
  answerBriefing,
  encodeArgv,
  followUpAt,
  followUpPosition,
  formatClock,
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
  nextPresetDown,
  nextPresetUp,
  oldClips,
  parseControl,
  parseHistory,
  parseServerLine,
  parseSynthOutput,
  promptRows,
  pushHistory,
  ringNext,
  ringPrev,
  readingBriefing,
  serverRequestLine,
  clipSeconds,
  placeIndex,
  sentenceBriefing,
  sentences,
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
import type { Place } from './player'
import { findRequestId } from './origin'
import { FISH_ARGV, FISH_KEYCHAIN_ITEM, FISH_TIMEOUT_S, fishConfig, fishProblem, fishVoiceTag, isFishModel, isVoiceEngine } from './fish'
import type { VoiceEngine } from './fish'
import { resolveFfmpeg, resolveModels, resolvePython } from './resolve'
import type { Ffmpeg, Models, Python } from './resolve'
import { QA_MAX, askBriefer, briefedToken, effortOf, failureLogLine, pickPrevious, summarize } from './summarize'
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

export type Options = {
  model: string
  /** `default` (none sent: the model's own) or a level; anything else counts as `default`. */
  effort: string
  pythonPath: string
  ffmpegPath: string
  voice: string
  voiceEngine: string
  fishApiKey: string
  fishVoice: string
  fishModel: string
  speed: number
  autoPlay: boolean
  autoPlayOnDialog: boolean
  maxDigestChars: number
}
export const DEFAULTS: Options = {
  model: 'haiku',
  effort: 'default',
  pythonPath: '', // '' = auto-detect (see resolve.ts)
  ffmpegPath: '',
  voice: 'am_michael',
  voiceEngine: 'kokoro',
  fishApiKey: '', // '' = the Keychain item FISH_KEYCHAIN_ITEM
  fishVoice: '933563129e564b19a115bedd57b7406a',
  fishModel: 's3-pro-free',
  speed: 1.5,
  autoPlay: false,
  autoPlayOnDialog: true,
  maxDigestChars: 300000,
}

export type Action =
  | { type: 'brief'; isForced: boolean } // compute (forced: a new one even if nothing moved on), then open the pane and play
  | { type: 'show' } // open the pane on the newest stored briefing, ready (no compute, no playback)
  | { type: 'play' } // open the pane and play (compute if none)
  | { type: 'compute'; isOffer: boolean; isDialog: boolean }
  | { type: 'next' | 'prev' | 'replay' | 'toggle' | 'slower' | 'faster' | 'stop' }
  | { type: 'older' | 'newer' | 'help' } // history navigation, help panel
  | { type: 'read' } // `t`: read the question's original message aloud, or stop reading
  | { type: 'dismiss' | 'close' | 'closed' }
  | { type: 'ask'; question: string } // a follow-up question to the briefer (/reentry ask or the ask dialog)
  | { type: 'ask-dialog' } // `a`, 💬 or a bare /reentry ask: the question in the engine's own dialog
  | { type: 'listen' } // `l`: go to (and read) the current follow-up, else the newest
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

// The reading claim (`t`).
/**
 * The original message being read aloud (`t`): a claim made synchronously when `t` is
 * handled (handlers overlap), so a second `t` or an `n` sees it before the status atom
 * does. null = not reading. `item` is the briefing item whose message it is. Follow-up
 * answers are not readings: they are positions of the n/p ring (see ringNext).
 */
type ReadClaim = { item: number }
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

// The voice: `/reentry voice` overrides the option (kept in $.store).
let engineNow: VoiceEngine | null = null
/** The Fish model `/reentry voice fish <model>` chose (kept in $.store); null = the option. */
let fishModelNow: string | null = null
/** The Fish key once found; never logged, shown or stored by the mod. */
let fishKey: string | null = null
/** Fish failures in a row: after two, Kokoro is used until a reload or `/reentry voice fish`. */
let fishFailures = 0
/** What the last render of each engine took, for `/reentry voice`. */
let lastRender: Partial<Record<VoiceEngine, { ms: number; chars: number }>> = {}

// Toasts said once per load.
let hasToastedFish = false
let hasToastedFallback = false
let hasToastedStretch = false
let hasToastedTail = false
let hasToastedEncode = false

// Ask the briefer.
/** Our own $.ui.ask dialog is open: it is not one of Claude's questions to brief. */
let isOwnAsk = false

// The prompt box under the docked pane: when it grows or shrinks the pane is resized, but
// the engine does not draw the pane again for that, so its pinned controls row can end up
// cut off. A change of the prompt's estimated row count redraws it (see notePromptText).
/** Terminal columns the pane last drew at (the prompt is about as wide). */
let promptColumns = 80
/** The prompt's estimated rows when last looked at. */
let promptRowsNow = 1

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
  cur = null // nothing plays after a reload
  inflight = new Map()
  // reading claim
  reading = null
  // toolchain and server: the old server (if any) is ended by the reload itself; a fresh one starts lazily.
  toolchain = null
  server = null
  serverStarting = null
  serverFailures = 0
  serverChain = Promise.resolve()
  reqSeq = 0 // request ids are per server process, and the old one ends with the reload
  // the control file's claim counter (declared with startControl): the old load's timers
  // die with it, so its claim names are not reused while it still works on one
  takeSeq = 0
  // the voice
  engineNow = null
  fishModelNow = null
  fishKey = null
  fishFailures = 0
  lastRender = {}
  // toasts
  hasToastedFish = false
  hasToastedFallback = false
  hasToastedStretch = false
  hasToastedTail = false
  hasToastedEncode = false
  // ask
  isOwnAsk = false
  // the prompt and the pane
  promptColumns = 80
  promptRowsNow = 1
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
  if (dialogNow !== null && dialogNow.toolUseId === toolUseId) dialogNow = null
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

export const isOwnAskOpen = (): boolean => isOwnAsk

/** Closing the pane by any route (key, mouse, Escape, our own close) stops playback. */
export function noteClosed(id: string): void {
  if (id === PANE) push({ type: 'closed' })
}

/** The pane was drawn, `columns` wide (the terminal's columns; the prompt is about as wide). */
export function notePaneDrawn(columns: number | undefined): void {
  if (columns !== undefined && Number.isFinite(columns) && columns > 0) promptColumns = columns
}

/**
 * The main prompt box holds `text` now (an edit, a clear, a submit, a recall). When its
 * estimated row count changed while the pane is open, the pane is drawn again: the engine
 * shrinks the docked pane as the prompt grows but does not redraw it, so the pinned
 * controls row would stay cut off until the next redraw. Same row count: nothing happens,
 * so typing within a line costs nothing. Never throws (the prompt hooks pass on regardless).
 */
export function notePromptText($: Engine, text: string): void {
  try {
    const rows = promptRows(text, promptColumns)
    if (rows === promptRowsNow) return
    promptRowsNow = rows
    void redrawPaneIfOpen($)
  } catch {
    // a redraw is best effort
  }
}

/** Draws the pane again if it is open (one $.ui.panes() per prompt row change, not per key). */
async function redrawPaneIfOpen($: Engine): Promise<void> {
  try {
    if ((await $.ui.panes()).some(p => p.id === PANE)) $.ui.invalidate('ui.render')
  } catch {
    // a redraw is best effort
  }
}

function setStatus($: Engine, patch: Partial<Status>): Promise<Status> {
  return update($, statusA, s => {
    // 0.7.0's `readingWhat` ('origin' | 'answer', never cleared) is dropped: answers are no readings any more.
    const { readingWhat: _old, ...rest } = s as Status & { readingWhat?: unknown }
    return { ...rest, speed, ...patch }
  })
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
  // Work under way is keyed `${id}:<item>:<rate>`, or `${id}-t<item>:...` / `${id}-a<time>:...`
  // for the briefings derived to read a message (`t`) or a follow-up answer aloud; their clip
  // files (base, x<rate>, tail) are named `${id}-...` too, so one prefix test covers them all.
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
  const askedAt = await $.clock.now()
  const { summary, isFallback, usage, failure: failed } = await summarize($, digest, opts.model, undefined, dialog, previous, lastBriefedKey, effortOf(opts.effort))
  const now = await $.clock.now()
  // Why the summary is unavailable: kept on the briefing (pane, stored history) and one
  // debug-log line (`to: 'debug'` never reaches the transcript).
  const failure = failed === undefined ? undefined : { ...failed, ms: now - askedAt }
  if (failure !== undefined) $.ui.log(failureLogLine(failure), { to: 'debug' })
  if (gen !== briefGen) return null
  const id = `${key.slice(0, 8)}${now.toString(36)}`
  const built = buildBriefing(id, key, summary, digest, isFallback, dialogId, now)
  const briefing: Briefing = {
    ...built,
    ...(usage !== undefined ? { usage } : {}),
    ...(failure !== undefined ? { failure } : {}),
  }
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

/** The engine in use: what `/reentry voice` chose, else the option. */
async function voiceEngine($: Engine): Promise<VoiceEngine> {
  if (engineNow === null) {
    const saved = await $.store.get('voiceEngine').catch(() => undefined)
    const model = await $.store.get('fishModel').catch(() => undefined)
    if (isFishModel(model)) fishModelNow = model
    engineNow ??= isVoiceEngine(saved) ? saved : isVoiceEngine(opts.voiceEngine) ? opts.voiceEngine : 'kokoro'
  }
  return engineNow
}

/** The Fish model in use: what `/reentry voice` chose, else the option (read voiceEngine first). */
function fishModel(): string {
  return fishModelNow ?? opts.fishModel
}

/** The Fish API key: the option, else the Keychain item; '' when there is none. */
async function fishApiKey($: Engine): Promise<string> {
  if (opts.fishApiKey !== '') return opts.fishApiKey
  if (fishKey !== null) return fishKey
  try {
    const done = await $.process.run(['/usr/bin/security', 'find-generic-password', '-s', FISH_KEYCHAIN_ITEM, '-w'], { timeoutMs: 60000 })
    const key = done.exitCode === 0 ? done.stdout.trim() : ''
    if (key !== '') fishKey = key // a missing key is looked up again: it may be added later
    return key
  } catch {
    return ''
  }
}

/** Renders `text` with Fish Audio to the WAV `out`; null when done, else why not. */
async function fishRender($: Engine, text: string, out: string): Promise<string | null> {
  const key = await fishApiKey($)
  if (key === '') return 'no API key'
  const part = `${out}.part`
  const began = await $.clock.now()
  let problem = 'no answer'
  try {
    const done = await $.process.run(FISH_ARGV, {
      stdin: fishConfig({ key, model: fishModel(), voice: opts.fishVoice, text, out: part }),
      timeoutMs: (FISH_TIMEOUT_S + 5) * 1000,
    })
    const status = done.stdout.trim()
    if (done.exitCode === 0 && status === '200') {
      await $.fs.rename(part, out)
      lastRender.fish = { ms: (await $.clock.now()) - began, chars: text.length }
      return null
    }
    // A cut transfer still reports 200: it is curl's exit code that says so.
    problem = status === '200' ? 'the download was cut short' : fishProblem(status)
  } catch {
    // curl could not run, or the file could not be renamed
  }
  await $.fs.remove(part).catch(() => undefined)
  return problem
}

/** Fish Audio's 1x clip of item `i`; null when it failed (Kokoro then renders the item). */
async function fishBase($: Engine, b: Briefing, i: number, script: string): Promise<string | null> {
  const dir = await clipDir($)
  const voice = fishVoiceTag(fishModel(), opts.fishVoice)
  const out = baseClipPath(dir, b.id, i, voice, script)
  if (await exists($, out)) return out
  const wav = baseClipPath(dir, b.id, i, voice, script, 'wav')
  if (!(await exists($, wav))) {
    if (fishFailures >= 2) return null
    // curl does not make the folder (Kokoro's helper does)
    await $.process.run(['/bin/mkdir', '-p', `${dir}/clips`], { timeoutMs: 10000 })
    const problem = await fishRender($, script, wav)
    if (problem !== null) {
      fishFailures++
      if (!hasToastedFish) {
        hasToastedFish = true
        $.ui.toast(`Fish Audio failed (${problem}); using Kokoro.`)
      }
      return null
    }
    fishFailures = 0
  }
  return encodeOpus($, wav, out)
}

const renderText = (e: VoiceEngine): string => {
  const r = lastRender[e]
  return r === undefined ? '' : ` Last ${e === 'fish' ? 'Fish' : 'Kokoro'} clip: ${(r.ms / 1000).toFixed(1)} s for ${r.chars} characters.`
}

const VOICE_USAGE = 'use /reentry voice kokoro, /reentry voice fish (free model) or /reentry voice fish s3-pro (billed).'

/** What `/reentry` takes after its name (the typeahead hint, and the answer to a word it does not know). */
export const REENTRY_ARGS = '[show|stop|setup|voice [kokoro|fish [s3-pro]]|ask [question]]'

/** `/reentry voice [kokoro|fish [model]]`: switches the voice (kept across sessions), or says which is in use. */
export async function voiceCommand($: Engine, args: string): Promise<string> {
  const [arg = '', model, ...more] = args.toLowerCase().split(/\s+/)
  const timings = renderText('fish') + renderText('kokoro')
  if (arg === '') {
    const now = await voiceEngine($)
    return `Voice: ${now}${now === 'fish' ? ` (${fishModel()})` : ''}. To switch, ${VOICE_USAGE}${timings}`
  }
  if (!isVoiceEngine(arg) || more.length > 0 || (model !== undefined && (arg !== 'fish' || !isFishModel(model)))) return `Unknown voice: ${VOICE_USAGE}`
  if (arg === 'fish' && (await fishApiKey($)) === '') {
    return `No Fish Audio API key. Set the fishApiKey option, or run: security add-generic-password -a "$USER" -s ${FISH_KEYCHAIN_ITEM} -w`
  }
  const before = await voiceEngine($)
  // A bare `fish` is the configured model (the free one by default): the billed one has to be named or configured.
  const want = arg === 'fish' ? (model ?? (isFishModel(opts.fishModel) ? opts.fishModel : 's3-pro-free')) : fishModel()
  const isChange = before !== arg || want !== fishModel()
  if (arg === 'fish') fishModelNow = want
  engineNow = arg
  fishFailures = 0
  hasToastedFish = false
  await $.store.set('voiceEngine', arg)
  if (arg === 'fish') await $.store.set('fishModel', want)
  if (isChange) {
    // The other voice's clips differ in length: a position in one means nothing in the other.
    inflight = new Map()
    const st = await read($, statusA)
    const isActive = isActivePhase(st.phase) || st.phase === 'paused'
    reading = null
    stopPlayback()
    if (isActive) await setStatus($, { phase: 'ready', position: 0, message: '', reading: null, part: null })
  }
  return arg === 'fish'
    ? `Voice: Fish Audio (${fishModel()}). Briefing texts, answers and messages read aloud are now sent to api.fish.audio.`
    : 'Voice: Kokoro, rendered on this Mac.'
}

/** The 1x clip of item `i`: Fish Audio when chosen, else (or when it failed) Kokoro. */
async function synthesizeBase($: Engine, b: Briefing, i: number, isWanted: () => boolean): Promise<Clip> {
  const item = b.items[i]
  if (item === undefined) return null
  if ((await voiceEngine($)) === 'fish') {
    if (!isWanted()) return SUPERSEDED
    const clip = await fishBase($, b, i, item.script).catch(() => null)
    if (clip !== null) return clip
    if (!isWanted()) return SUPERSEDED
  }
  return kokoroBase($, b, i, isWanted)
}

/** Kokoro's 1x clip of item `i`: the server first, the one-shot synth.py as fallback. */
async function kokoroBase($: Engine, b: Briefing, i: number, isWanted: () => boolean): Promise<Clip> {
  const item = b.items[i]
  if (item === undefined) return null
  const dir = await clipDir($)
  const out = baseClipPath(dir, b.id, i, opts.voice, item.script)
  if (await exists($, out)) return out
  // Kokoro writes WAV; it is encoded to Opus. A WAV left by an earlier version (same name) is reused.
  const wav = baseClipPath(dir, b.id, i, opts.voice, item.script, 'wav')
  if (!(await exists($, wav))) {
    const began = await $.clock.now()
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
    lastRender.kokoro = { ms: (await $.clock.now()) - began, chars: item.script.length }
  }
  return encodeOpus($, wav, out)
}

/** Runs one ffmpeg argv (it writes a `.part` file); throws with ffmpeg's stderr when it fails. */
async function runFfmpeg($: Engine, argv: string[]): Promise<void> {
  const done = await $.process.run(argv, {
    env: await $.process.hookEnv(),
    timeoutMs: 60000,
  })
  if (done.exitCode !== 0) throw new Error(done.stderr)
}

/**
 * A WAV (Kokoro's, or a tail) as Opus `.m4a` at `out` (the WAV is then deleted); the WAV
 * itself when ffmpeg cannot, with one toast per load saying so.
 */
async function encodeOpus($: Engine, wav: string, out: string): Promise<string> {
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
  // Named after the voice the base was rendered with (Kokoro stands in when Fish fails).
  const fish = fishVoiceTag(fishModel(), opts.fishVoice)
  const isFish = base === baseClipPath(dir, b.id, i, fish, item.script, ext)
  const out = clipPath(dir, b.id, i, rate, isFish ? fish : opts.voice, item.script, ext)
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
  const wav = tailPath(dir, b.id, i)
  const part = `${wav}.${gen}.part`
  try {
    // Cut as WAV first: its header tells how much is left.
    await runFfmpeg($, tailArgv((await tools($)).ffmpeg.path, base, start, rate, part))
    if (gen !== playGen) {
      await $.fs.remove(part).catch(() => undefined)
      return SUPERSEDED
    }
    await $.fs.rename(part, wav)
    const head = await clipBase64($, wav)
    if (head === null) throw new Error('tail unreadable')
    const secs = wavSeconds(head)
    // Position within 0.3 s of the clip's end (it was backtracked by BACKTRACK_S): move on.
    if (secs !== null && (secs < MIN_TAIL_S || secs * rate < BACKTRACK_S + 0.3)) return TAIL_DONE
    // Then Opus like a full clip (a tenth of the size), unless the base itself is WAV (no libopus).
    const out = base.endsWith('.wav') ? wav : await encodeOpus($, wav, tailPath(dir, b.id, i, 'm4a'))
    if (gen !== playGen) return SUPERSEDED
    const base64 = out === wav ? head : await clipBase64($, out)
    if (base64 === null) throw new Error('tail unreadable')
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
async function playFrom($: Engine, from: number, offset = 0, part = 0): Promise<void> {
  reading = null
  const { gen, abort } = beginPlay()
  const b = await read($, briefingA)
  if (b === null) return
  await markBriefed($, briefedToken(b))
  // Kokoro plays a sentence run, also of one-sentence items, so the pane can highlight each.
  const isSplit = await isBySentence($)
  if (gen !== playGen) return
  if (!isSplit) await playLoop($, { b, gen, abort, from, offset, hold: null })
  else {
    const split = sentenceBriefing(b)
    const at = placeIndex(split.places, Math.max(0, Math.min(from, b.items.length - 1)), part)
    await playLoop($, { b: split.b, gen, abort, from: at, offset, hold: null, sentences: { id: b.id, places: split.places } })
  }
}

/** Kokoro renders and plays sentence by sentence; Fish Audio (a request per clip) whole items. */
async function isBySentence($: Engine): Promise<boolean> {
  return (await voiceEngine($)) === 'kokoro'
}

/** The text of a question's original message as the pane shows it: the transcript row, else the stored excerpt. */
async function readableText($: Engine, item: Briefing['items'][number]): Promise<string> {
  const full = await originText($, item.originUuid)
  return full !== '' ? full : item.excerpt
}

/** What a claim reads: the item's original message. */
async function claimText($: Engine, b: Briefing | null, claim: ReadClaim): Promise<string> {
  const item = b?.items[claim.item]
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
  const derived = readingBriefing(b, claim.item, parts)
  await playLoop($, { b: derived, gen, abort, from: part, offset, hold: { index: claim.item, isReading: true } })
}

/**
 * Plays follow-up position `index` of the viewed briefing: its answer, from part `part`
 * (`offset`: base-clip seconds into that part, for a resume). The same loop as a briefing,
 * run over a briefing derived from the answer (answerBriefing), so clips, cache, prefetch,
 * stretch, tails and the system-voice fallback work unchanged. Not a reading: n/p move on
 * through the ring, and the parts are only how a long answer is played.
 */
async function playAnswer($: Engine, index: number, part = 0, offset = 0): Promise<void> {
  reading = null
  const { gen, abort } = beginPlay()
  const b = await read($, briefingA)
  const qa = followUpAt(b, index)
  const isSplit = await isBySentence($)
  const whole = qa === undefined ? [] : speechParts(qa.answer)
  const parts = isSplit ? whole.flatMap(sentences) : whole
  if (gen !== playGen) return
  if (b === null || qa === undefined || parts.length === 0) {
    await setStatus($, { phase: 'ready', index, message: '', position: 0, reading: null, part: null })
    return
  }
  const from = Math.max(0, Math.min(part, parts.length - 1))
  await playLoop($, { b: answerBriefing(b, qa, parts), gen, abort, from, offset, hold: { index, isReading: false }, ...(isSplit ? { sentences: { id: b.id, places: null } } : {}) })
}

/** Plays position `index` of `b`: a brief item (and on from there), or a follow-up answer from part `part`. */
function playPosition($: Engine, b: Briefing, index: number, offset = 0, part = 0): Promise<void> {
  return followUpAt(b, index) !== undefined ? playAnswer($, index, part, offset) : playFrom($, index, offset, part)
}

/** One run of the play loop: the briefing (or one derived to read a message or an answer), its gen and abort. */
type PlayRun = {
  b: Briefing
  gen: number
  abort: AbortController
  /** First item to play, and base-clip seconds into it (already backtracked) for a resume. */
  from: number
  offset: number
  /**
   * Set when `b` is derived from position `index`: the message of that item (`t`,
   * `isReading`) or a follow-up answer. See playLoop.
   */
  hold: { index: number; isReading: boolean } | null
  /**
   * Set when `b` holds one item per sentence: the next ones are rendered ahead and each
   * starts as the one before ends (see playClip). `id` is the real briefing's; `places`
   * says which item each sentence is from (null for an answer: `hold` says it).
   */
  sentences?: { id: string; places: Place[] | null }
}

/** Sentences rendered ahead of the one playing: a short one can be over before a long one is ready. */
const SENTENCES_AHEAD = 2
/** The pause between two items of a sentence run, on top of the silence in the clips. */
const ITEM_PAUSE_S = 0.35

/** Starts the clips after item `i`, so they are ready in time. */
function prefetch($: Engine, b: Briefing, i: number, rate: number, gen: number, ahead: number): void {
  for (let n = i + 1; n <= i + ahead && n < b.items.length; n++) void ensureClip($, b, n, rate, gen)
}

/** What is played for one item: a clip or a tail as base64, or null for the system voice. */
type ItemAudio = { base64: string | null; mime: string; playRate: number; playOffset: number }
/** A newer play took over ('stop'), or almost nothing was left of the item ('skip'). */
type AudioSignal = 'stop' | 'skip'

/** A resume mid-item: the tail of the base clip from `startOff`; null when there is none (play the whole clip). */
async function tailAudio($: Engine, b: Briefing, i: number, startOff: number, rate: number, gen: number, ahead: number): Promise<ItemAudio | AudioSignal | null> {
  let audio: ItemAudio | null = null
  const base = await ensureBase($, b, i, () => gen === playGen)
  if (gen !== playGen) return 'stop'
  if (base !== null && base !== SUPERSEDED) {
    const tail = await makeTail($, b, i, base, startOff, rate, gen)
    if (gen !== playGen || tail === SUPERSEDED) return 'stop'
    if (tail === TAIL_DONE) return 'skip'
    // Opus `.m4a`, or WAV when ffmpeg cannot encode Opus.
    if (tail !== null) audio = { base64: tail.base64, mime: mimeOf(tail.path), playRate: rate, playOffset: startOff }
  }
  prefetch($, b, i, rate, gen, ahead)
  return audio
}

/** The whole clip of item `i` at `rate` (the base clip when the stretch failed); base64 null when there is none. */
async function clipAudio($: Engine, b: Briefing, i: number, rate: number, gen: number, ahead: number): Promise<ItemAudio | AudioSignal> {
  cur = { index: i, offset: 0, rate, startedAt: null }
  // A shared request begun for an earlier play may have been dropped as superseded: ask again.
  let path = await ensureClip($, b, i, rate, gen)
  if (path === SUPERSEDED && gen === playGen) path = await ensureClip($, b, i, rate, gen)
  if (gen !== playGen) return 'stop'
  // Prefetch the next item: its base clip and its clip at the current rate.
  prefetch($, b, i, rate, gen, ahead)
  if (path === null || path === SUPERSEDED) return { base64: null, mime: 'audio/wav', playRate: rate, playOffset: 0 }
  // A failed stretch plays the base clip: that is 1x whatever was asked.
  const playRate = path.includes('-base-') ? 1 : rate
  return { base64: await clipBase64($, path), mime: mimeOf(path), playRate, playOffset: 0 }
}

/** The audio for item `i`: a tail when resuming mid-item (`startOff` > 0), else the whole clip. */
async function audioFor($: Engine, b: Briefing, i: number, startOff: number, rate: number, gen: number, ahead: number): Promise<ItemAudio | AudioSignal> {
  if (startOff > 0) {
    const tail = await tailAudio($, b, i, startOff, rate, gen, ahead)
    if (tail !== null) return tail
  }
  return clipAudio($, b, i, rate, gen, ahead)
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
 * Plays a sentence that another follows: resolves when the next should start, not when the
 * player is done. afplay takes about 0.9 s more than the clip lasts, the same for every
 * clip, so starting them one clip length apart plays them back to back (clips may overlap).
 * A clip of unknown length (or the system voice) is waited for.
 */
async function playClip($: Engine, audio: ItemAudio, script: string, signal: AbortSignal, pause: number): Promise<void> {
  const secs = audio.base64 === null ? null : clipSeconds(audio.base64)
  const played = playOrSpeak($, audio, script, signal)
  if (secs === null) return played
  const timer = new AbortController()
  const next = $.clock.sleep((secs + pause) * 1000, { signal: timer.signal }).catch(() => undefined)
  try {
    // A clip that cannot play rejects at once. An abort ends it early: the loop sees the new gen.
    await Promise.race([played.then(() => next), next])
  } finally {
    timer.abort()
    played.catch(() => undefined)
  }
}

/**
 * The play loop over `b.items` from `from`. When `hold` is set, `b` is derived from position
 * `hold.index` (an item's message for `t`, or a follow-up answer): the status keeps showing
 * that position (`part` says which part of an answer plays; `reading` which part of a
 * message is read), nothing counts as heard, and the loop ends at ready on that position.
 */
async function playLoop($: Engine, run: PlayRun): Promise<void> {
  const { b, gen, abort, hold } = run
  let i = Math.max(0, Math.min(run.from, b.items.length - 1))
  let off = run.offset
  const places = run.sentences?.places ?? null
  let shownBefore = -1
  while (gen === playGen && i < b.items.length) {
    const item = b.items[i] as Briefing['items'][number]
    const place = places?.[i]
    const shown = hold?.index ?? place?.item ?? i
    const part = hold?.isReading === true ? { part: i + 1, parts: b.items.length } : null
    const answerPart = hold !== null && !hold.isReading ? i : (place?.part ?? null)
    // The next sentence of the same text: still playing, the pane does not flicker.
    const isGoingOn = run.sentences !== undefined && shown === shownBefore
    shownBefore = shown
    // `part` is where a resume starts; `spoken` (the highlight) moves when the audio starts.
    await setStatus($, {
      phase: isGoingOn ? 'playing' : 'synthesizing',
      index: shown,
      message: '',
      position: 0,
      reading: part,
      part: answerPart,
      ...(isGoingOn ? {} : { spoken: null }),
    })
    const rate = speed
    const startOff = off
    off = 0
    cur = { index: i, offset: startOff, rate, startedAt: null }
    const audio = await audioFor($, b, i, startOff, rate, gen, run.sentences === undefined ? 1 : SENTENCES_AHEAD)
    if (audio === 'stop') return
    if (audio === 'skip') {
      i++
      continue
    }
    if (gen !== playGen) return
    const spoken = hold === null && place !== undefined ? { index: shown, part: place.part } : null
    if (!isGoingOn || spoken !== null) await setStatus($, { phase: 'playing', index: shown, reading: part, spoken })
    cur = { index: i, offset: audio.playOffset, rate: audio.playRate, startedAt: await $.clock.now() }
    try {
      if (run.sentences !== undefined && i + 1 < b.items.length) {
        await playClip($, audio, item.script, abort.signal, place?.isLast === true ? ITEM_PAUSE_S : 0)
      } else await playOrSpeak($, audio, item.script, abort.signal)
    } catch (err) {
      if (hold?.isReading === true) reading = null
      await setStatus($, { phase: 'error', message: `Playback failed: ${String(err)}`, reading: null })
      return
    }
    if (gen !== playGen) return
    // Played to its end (a pause or skip bumps playGen first): the user heard it. Only
    // brief items count (heard indexes items; a message or an answer is not one).
    if (hold === null && place?.isLast !== false) void markHeard($, run.sentences?.id ?? b.id, [shown]).catch(() => undefined)
    i++
  }
  if (gen === playGen) {
    cur = null
    if (hold !== null) {
      // Read to its end: back at the same position, not on to the next.
      if (hold.isReading) reading = null
      await setStatus($, { phase: 'ready', index: hold.index, message: '', position: 0, reading: null, part: null })
    } else {
      await setStatus($, { phase: 'ready', index: places?.[places.length - 1]?.item ?? Math.max(0, b.items.length - 1), message: 'Done.', reading: null, part: null })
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
      await onBrief($, a.isForced)
      return
    case 'show':
      await onShow($)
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
  return setStatus($, { phase: 'ready', index: 0, message: '', reading: null, part: null })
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

/** `/reentry`: a new briefing when the session moved on (`isForced`, see briefPlan), else the newest again. */
async function onBrief($: Engine, isForced: boolean): Promise<void> {
  stopPlayback()
  // A setup done since the last briefing counts from now on.
  toolchain = null
  serverFailures = 0
  await openPane($)
  await computeAndPlay($, isForced)
}

/** `/reentry show`: the pane on the newest stored briefing, ready where it was; no model call, no playback. */
async function onShow($: Engine): Promise<void> {
  const list = await read($, historyA)
  if (list.length === 0) return
  const view = await read($, viewA)
  if (view.viewed !== list.length - 1) {
    await readyAtStart($)
    await showViewed($, list, list.length - 1)
  } else {
    const b = list[list.length - 1] as Briefing
    await update($, statusA, (s): Status => {
      // A stored position past the end (fewer follow-ups now) goes back to the start.
      const index = s.index < b.items.length + (b.qa?.length ?? 0) ? s.index : 0
      // After a reload the phase is idle; a pause is kept, so s resumes it.
      const phase = s.phase === 'idle' || s.phase === 'error' ? 'ready' : s.phase
      return { ...s, speed, index, phase }
    })
  }
  await openPane($)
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
  // Step from the stored position (survives a reload) around the ring of items, then
  // follow-ups; the functional write makes a double tap advance twice even though
  // handlers overlap. An item always plays; a follow-up plays only if audio was under
  // way, else it is just selected.
  const items = b.items.length
  const qas = b.qa?.length ?? 0
  const moved = await update($, statusA, (s): Status => {
    const index = dir === 'next' ? ringNext(s.index, items, qas) : ringPrev(s.index, items, qas)
    if (followUpAt(b, index) === undefined || isActivePhase(s.phase)) return { ...s, speed, index }
    return { ...s, speed, index, phase: s.phase === 'paused' ? 'ready' : s.phase, message: '', position: 0, part: null }
  })
  if (followUpAt(b, moved.index) !== undefined && !isActivePhase(moved.phase)) return
  await playPosition($, b, moved.index)
}

async function onReplay($: Engine, st: Status, b: Briefing | null): Promise<void> {
  if (reading !== null) {
    // Replays the part being read (nothing yet while the text is still arriving).
    if (st.reading) await readFrom($, reading, st.reading.part - 1)
    return
  }
  // An item, or a follow-up answer from its start.
  if (b !== null) await playPosition($, b, st.index)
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
    // Resume from where the pause stopped it (a little before, so no word is lost); on a
    // follow-up, in the part of the answer it stopped in.
    const isPaused = st.phase === 'paused'
    await playPosition($, b, st.index, isPaused ? tailStart(st.position ?? 0) : 0, isPaused ? (st.part ?? 0) : 0)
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
      await playPosition($, b, st.index, tailStart(at ?? 0), st.part ?? 0)
    }
  }
}

async function onViewed($: Engine, a: ActionOf<'viewed'>): Promise<void> {
  // Heard indexes brief items only: a follow-up position never counts.
  const b = (await read($, historyA)).find(x => x.id === a.id)
  if (b === undefined || a.index >= b.items.length) return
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
  let qa: QA
  try {
    const digest = buildDigest(await loadRows($), opts.maxDigestChars)
    const got = await askBriefer($, digest, opts.model, asked, question, undefined, effortOf(opts.effort))
    qa = { question, answer: got.answer, at: await $.clock.now(), ...(got.usage ? { usage: got.usage } : {}), ...(got.isError ? { isError: true } : {}) }
    await addQA($, asked.id, qa)
  } finally {
    // A throw above must not leave "Asking: ..." up for good.
    await setStatus($, { asking: null })
  }
  // The answer is a new follow-up position of its briefing. Idle on that briefing: go
  // there and read it (an error is only selected, so its text shows). Otherwise say so.
  const now = await read($, statusA)
  const viewed = await read($, briefingA)
  const n = viewed?.id === asked.id ? (viewed.qa ?? []).findIndex(q => q.at === qa.at) : -1
  const isIdle = reading === null && !isActivePhase(now.phase)
  if (viewed !== null && n >= 0 && isIdle) {
    const index = followUpPosition(viewed, n)
    if (qa.isError) await setStatus($, { phase: now.phase === 'paused' ? 'ready' : now.phase, index, message: '', position: 0, part: null })
    else await playAnswer($, index)
  } else if (!qa.isError) {
    await setStatus($, { message: 'Answer ready: l reads it aloud.' })
  }
}

/** `l`: the follow-up you are on, else the newest answered one: go there and read it aloud. */
async function onListen($: Engine, st: Status, b: Briefing | null): Promise<void> {
  const qas = b?.qa ?? []
  const newest = newestAnswer(b)
  const n = followUpAt(b, st.index) !== undefined ? st.index - (b as Briefing).items.length : newest === undefined ? -1 : qas.lastIndexOf(newest)
  if (b === null || n < 0) {
    $.ui.toast('No answer to read yet: press a to ask the briefer.')
    return
  }
  await playAnswer($, followUpPosition(b, n))
}

async function onAskDialog($: Engine, st: Status, b: Briefing | null): Promise<void> {
  if (isOwnAsk || b === null) {
    if (b === null) $.ui.toast('No briefing to ask about yet: run /reentry first.')
    return
  }
  // The current item's script, or on a follow-up position its answer.
  const subject = b.items[st.index]?.script ?? followUpAt(b, st.index)?.answer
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
  const question = answer === more && subject !== undefined ? `Explain this part of the briefing in more detail: ${subject}` : answer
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
    description: 'Spoken re-entry briefing of what is waiting on you ("show" reopens the pane without a new briefing, "stop" to stop, "setup" to check the voice setup, "voice" to switch between Kokoro and Fish Audio, "ask [question]" to ask the briefer)',
    argumentHint: REENTRY_ARGS,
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

/** `y`: the follow-up you are on (else the newest answer) of the viewed briefing, appended to the prompt draft as a note. */
export async function appendAnswerToPrompt($: Engine): Promise<void> {
  const b = await read($, briefingA)
  const here = followUpAt(b, (await read($, statusA)).index)
  const qa = here !== undefined && here.isError !== true ? here : newestAnswer(b)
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

/** The newest stored briefing of this session (null when there is none). */
export async function newestBriefing($: Engine): Promise<Briefing | null> {
  const list = await read($, historyA)
  return list[list.length - 1] ?? null
}

/**
 * What `/reentry` will do, decided as compute does (freshness key and open dialog): reopen
 * the newest briefing (`reuse`: nothing new since, and not a fallback) or write a new one.
 * `key` '' = nothing to brief yet. Reads the transcript; no model call.
 */
export async function briefPlan($: Engine): Promise<{ reuse: Briefing | null; key: string }> {
  const key = freshnessKey(await loadRows($))
  const last = await newestBriefing($)
  const dialogId = dialogNow?.toolUseId ?? ''
  const isSame = last !== null && key !== '' && last.key === key && last.dialogId === dialogId && !last.isFallback
  return { reuse: isSame ? last : null, key }
}

/** The command's answer for a plan: "Reopening the 14:32 briefing (nothing new since)." or "Writing a new briefing...". */
export function briefPlanText(plan: { reuse: Briefing | null; key: string }): string {
  if (plan.key === '') return 'Nothing to brief yet.'
  if (plan.reuse !== null) return `Reopening the ${formatClock(plan.reuse.createdAt)} briefing (nothing new since).`
  return 'Writing a new briefing...'
}
