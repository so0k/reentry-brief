// Pure helpers for the player: items, speed, clip names, synth protocol.
import type { Briefing, Item, Phase, QA, Status, View } from '../types'
import { excerptOf, fingerprint } from './digest'
import type { Digest } from './digest'
import type { Summary } from './summarize'

/** Playback rates: Kokoro renders once at 1x, ffmpeg time-stretches to the others. */
export const PRESETS: readonly number[] = [1, 1.25, 1.5, 1.75, 2]
export const SEED_SPEED = 1.5
/** Speeds an untouched status atom held in earlier versions (1.4) or holds now (1.5). */
export const SEED_SPEEDS: readonly number[] = [1.5, 1.4]

/** The preset nearest to `n` (1.4 -> 1.5, 1.6 -> 1.5, 5 -> 2, junk -> 1.5). */
export function nearestPreset(n: number): number {
  if (!Number.isFinite(n)) return SEED_SPEED
  let best = PRESETS[0] as number
  for (const p of PRESETS) if (Math.abs(p - n) < Math.abs(best - n)) best = p
  return best
}

/** `=`: the next faster preset; past the fastest it wraps back to 1x. */
export function nextPresetUp(speed: number): number {
  const at = PRESETS.indexOf(nearestPreset(speed))
  return PRESETS[(at + 1) % PRESETS.length] as number
}

/** `-`: the next slower preset; it stops at 1x. */
export function nextPresetDown(speed: number): number {
  const at = PRESETS.indexOf(nearestPreset(speed))
  return PRESETS[Math.max(0, at - 1)] as number
}

/** Audio is under way: a clip is being made or played. */
export const isActivePhase = (p: Phase): boolean => p === 'playing' || p === 'synthesizing'

/** "1.5×", "1×", "1.25×". */
export const formatRate = (speed: number): string => `${nearestPreset(speed)}\u00d7`

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/** "first raised three check-ins ago" style age of an open question. */
export function ageText(checkIns: number): string {
  if (checkIns <= 0) return 'raised since your last prompt'
  return `first raised ${plural(checkIns, 'check-in')} ago`
}

/** Dialog questions first, then the oldest carry-overs, then newer ones. */
export function orderQuestions(questions: Summary['questions']): Summary['questions'] {
  return questions
    .map((q, i) => ({ q, i }))
    .sort(
      (a, b) =>
        Number(b.q.isInDialog) - Number(a.q.isInDialog) ||
        a.q.firstRow - b.q.firstRow ||
        a.i - b.i,
    )
    .map(x => x.q)
}

/** Items: headline with counts, each question (dialog, oldest, newer), then the catch-up. */
export function buildItems(summary: Summary, digest: Digest): Item[] {
  const questions = orderQuestions(summary.questions)
  const n = questions.length
  // The headline is told not to count; if it does anyway, don't say the count twice.
  const headlineCounts = /\b(waiting|pending|open)\b/i.test(summary.headline) && /\b(\d+|one|two|three|four|five|six|no|nothing)\b/i.test(summary.headline)
  const counts = headlineCounts
    ? ''
    : n === 0
      ? 'Nothing is waiting on you.'
      : `${plural(n, 'question')} waiting on you.`
  const blank = { checkInsWaiting: 0, isInDialog: false, originUuid: '', originPrint: '' }
  const items: Item[] = [
    {
      kind: 'headline',
      title: 'Overview',
      script: [summary.headline, counts].filter(s => s !== '').join(' '),
      excerpt: '',
      firstRow: 0,
      ...blank,
    },
  ]
  questions.forEach((q, i) => {
    const origin = digest.rows[q.firstRow - 1]
    items.push({
      kind: 'question',
      title: `${i + 1}. ${q.label}`,
      script: `Question ${i + 1} of ${n}. ${q.script}`,
      excerpt: excerptOf(digest, q.firstRow),
      firstRow: q.firstRow,
      checkInsWaiting: q.checkInsWaiting,
      isInDialog: q.isInDialog,
      originUuid: origin?.uuid ?? '',
      originPrint: origin === undefined ? '' : fingerprint(origin.text),
    })
  })
  if (summary.updates !== '') {
    items.push({
      kind: 'updates',
      title: 'What happened meanwhile',
      script: `Meanwhile. ${summary.updates}`,
      excerpt: '',
      firstRow: 0,
      ...blank,
    })
  }
  return items
}

export function buildBriefing(
  id: string,
  key: string,
  summary: Summary,
  digest: Digest,
  isFallback: boolean,
  dialogId = '',
  createdAt = 0,
): Briefing {
  return {
    id,
    createdAt,
    key,
    dialogId,
    headline: summary.headline,
    items: buildItems(summary, digest),
    questionCount: summary.questions.length,
    hasUpdates: summary.updates !== '',
    isFallback,
  }
}

/** A short stable hash for clip names (script text changes -> new clip). */
export function hashText(text: string): string {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0
  return h.toString(36)
}

const safeVoiceOf = (voice: string): string => voice.replace(/[^A-Za-z0-9_-]/g, '')

/**
 * Clips are Opus in an MP4 container (`.m4a`): about a tenth of the WAV Kokoro writes,
 * and afplay plays it whole (Opus in Ogg it cuts short). WAV stays the fallback when
 * ffmpeg cannot encode.
 */
export type ClipExt = 'm4a' | 'wav'

/** Kokoro's 1x render of an item (shared by every rate). `ext` wav: Kokoro's own output, or the fallback. */
export function baseClipPath(dir: string, briefingId: string, index: number, voice: string, script: string, ext: ClipExt = 'm4a'): string {
  return `${dir}/clips/${briefingId}-${index}-base-${safeVoiceOf(voice)}-${hashText(script)}.${ext}`
}

/** The MIME type to play a clip file with. */
export const mimeOf = (path: string): string => (path.endsWith('.m4a') ? 'audio/mp4' : 'audio/wav')

/** ffmpeg output options for a clip: Opus at 32 kb/s in MP4, or WAV. */
const outArgs = (ext: ClipExt): string[] =>
  ext === 'm4a' ? ['-c:a', 'libopus', '-b:a', '32k', '-f', 'mp4'] : ['-f', 'wav']

/** ffmpeg argv that encodes Kokoro's WAV `input` to an Opus `.m4a` at `out` (format forced: `out` may end in .part). */
export const encodeArgv = (ffmpeg: string, input: string, out: string): string[] => [
  ffmpeg, '-loglevel', 'error', '-y', '-i', input, ...outArgs('m4a'), out,
]

/** The time-stretched clip for a preset (rate 1 is the base clip itself). */
export function clipPath(
  dir: string,
  briefingId: string,
  index: number,
  rate: number,
  voice: string,
  script: string,
  ext: ClipExt = 'm4a',
): string {
  if (rate === 1) return baseClipPath(dir, briefingId, index, voice, script, ext)
  return `${dir}/clips/${briefingId}-${index}-x${rate}-${safeVoiceOf(voice)}-${hashText(script)}.${ext}`
}

/** ffmpeg argv that stretches `input` to `rate` into `out` (format forced: `out` may end in .part). */
export const stretchArgv = (ffmpeg: string, input: string, rate: number, out: string, ext: ClipExt = 'm4a'): string[] => [
  ffmpeg, '-loglevel', 'error', '-y', '-i', input, '-filter:a', `atempo=${rate}`, ...outArgs(ext), out,
]

/** Seconds to rewind on a speed change or resume, so no word is lost. */
export const BACKTRACK_S = 0.25
/** A tail clip shorter than this means the position was already at the end. */
export const MIN_TAIL_S = 0.05

/** Base-clip position (seconds) of a clip started at base offset `offset` at `startedAt` (ms), playing at `rate`. */
export const basePosition = (offset: number, startedAt: number, now: number, rate: number): number =>
  offset + Math.max(0, now - startedAt) / 1000 * rate

/** Where a tail starts: the position minus the backtrack, never below 0 (rounded to ms). */
export const tailStart = (position: number): number =>
  Math.round(Math.max(0, position - BACKTRACK_S) * 1000) / 1000

/**
 * ffmpeg argv: the base clip from `start` seconds on, stretched to `rate` (rate 1: no filter),
 * as WAV (format forced for `.part`): its length is read from the WAV header, and it is then
 * encoded to Opus like a full clip (encodeArgv).
 */
export const tailArgv = (ffmpeg: string, base: string, start: number, rate: number, out: string): string[] => [
  ffmpeg, '-loglevel', 'error', '-y', '-ss', String(start), '-i', base,
  ...(rate === 1 ? [] : ['-filter:a', `atempo=${rate}`]),
  '-f', 'wav', out,
]

/** Where the tail of item `i` is written (overwritten by each speed change): WAV first, then Opus `.m4a`. */
export const tailPath = (dir: string, briefingId: string, index: number, ext: ClipExt = 'wav'): string =>
  `${dir}/clips/${briefingId}-${index}-tail.${ext}`

/** Seconds of audio in a base64 WAV (header only); null when it does not parse. */
export function wavSeconds(base64: string): number | null {
  try {
    const bin = atob(base64.slice(0, 1024))
    if (bin.slice(0, 4) !== 'RIFF') return null
    const u32 = (at: number): number =>
      (bin.charCodeAt(at) | (bin.charCodeAt(at + 1) << 8) | (bin.charCodeAt(at + 2) << 16) | (bin.charCodeAt(at + 3) << 24)) >>> 0
    const byteRate = u32(28)
    const at = bin.indexOf('data')
    if (byteRate === 0 || at < 0) return null
    return u32(at + 4) / byteRate
  } catch {
    return null
  }
}

export type SynthRequest = {
  text: string
  voice: string
  speed: number
  lang: string
  out: string
}

export const synthStdin = (req: SynthRequest): string => JSON.stringify(req)

export type ServerReply = { id: string; out?: string; seconds?: number; error?: string }

/** One request line for tts/kokoro_server.py (always 1x; newline-terminated). */
export const serverRequestLine = (id: string, text: string, voice: string, out: string): string =>
  `${JSON.stringify({ id, text, voice, lang: 'en-us', out })}\n`

/** Splits buffered stdout into whole lines and the unfinished rest. */
export function splitLines(buf: string): { lines: string[]; rest: string } {
  const parts = buf.split('\n')
  const rest = parts.pop() ?? ''
  return { lines: parts.map(l => l.trim()).filter(l => l !== ''), rest }
}

/** A server stdout line as a reply; null for anything else (library noise). */
export function parseServerLine(line: string): ServerReply | null {
  if (line[0] !== '{') return null
  try {
    const v = JSON.parse(line) as { id?: unknown; out?: unknown; seconds?: unknown; error?: unknown }
    if (typeof v.id !== 'string') return null
    return {
      id: v.id,
      out: typeof v.out === 'string' ? v.out : undefined,
      seconds: typeof v.seconds === 'number' ? v.seconds : undefined,
      error: typeof v.error === 'string' ? v.error : undefined,
    }
  } catch {
    return null
  }
}

/** Parses synth.py's stdout line `{out, seconds}`; null when it is not that. */
export function parseSynthOutput(stdout: string): { out: string; seconds: number } | null {
  const lines = stdout.trim().split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = (lines[i] ?? '').trim()
    if (line[0] !== '{') continue
    try {
      const v = JSON.parse(line) as { out?: unknown; seconds?: unknown; error?: unknown }
      if (typeof v.out === 'string' && typeof v.seconds === 'number') {
        return { out: v.out, seconds: v.seconds }
      }
    } catch {
      return null
    }
  }
  return null
}

export const nextIndex = (index: number, count: number): number =>
  Math.min(Math.max(index + 1, 0), count)

export const prevIndex = (index: number): number => Math.max(index - 1, 0)

// ---- the n/p ring: brief items, then follow-ups ----------------------------------------
//
// A position is status.index: 0..items-1 are the brief's items, items..items+qas-1 its
// follow-up answers (b.qa, oldest first). Stored as a plain index, it survives a reload
// like an item index does. With no follow-ups the old rules hold (n stays on the last
// item, p on the first); with follow-ups the positions form one ring.

/** `n`: the position after `index` in a brief of `items` items and `qas` follow-ups. */
export function ringNext(index: number, items: number, qas: number): number {
  const last = Math.max(0, items - 1)
  if (qas <= 0) return nextIndex(Math.min(index, last), last)
  return (Math.max(0, index) + 1) % (items + qas)
}

/** `p`: the position before `index` (item 0 goes to the last follow-up when there is one). */
export function ringPrev(index: number, items: number, qas: number): number {
  const last = Math.max(0, items - 1)
  if (qas <= 0) return prevIndex(Math.min(index, last))
  const total = items + qas
  return (Math.min(Math.max(0, index), total - 1) - 1 + total) % total
}

/** The follow-up at position `index` of `b` (undefined on an item, or past the end). */
export const followUpAt = (b: Briefing | null, index: number): QA | undefined =>
  b === null || index < b.items.length ? undefined : b.qa?.[index - b.items.length]

/** The position of follow-up `n` (0-based) of `b`. */
export const followUpPosition = (b: Briefing, n: number): number => b.items.length + n

/**
 * The briefing the player runs to read follow-up `qa` of `b` aloud: one item per part of
 * the answer, an id of its own (`<id>-a<time>`, so its clips start with `<id>-` and are
 * pruned with the brief). Parts are only for playback; n/p never step through them.
 */
export function answerBriefing(b: Briefing, qa: QA, parts: readonly string[]): Briefing {
  const blank = { excerpt: '', firstRow: 0, checkInsWaiting: 0, isInDialog: false, originUuid: '', originPrint: '' }
  return {
    ...b,
    id: `${b.id}-a${qa.at.toString(36)}`,
    items: parts.map((script, n) => ({ ...blank, kind: 'updates', title: `Follow-up (part ${n + 1})`, script })),
  }
}

/**
 * Rows the main prompt box takes for `text` at `columns` terminal columns (a rough
 * estimate: 4 columns of chrome, each line wrapped). Only its changes matter: the docked
 * pane shrinks when the prompt grows and must be drawn again.
 */
export function promptRows(text: string, columns: number): number {
  const width = Math.max(10, columns - 4)
  return text.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(cellWidth(line) / width)), 0)
}

/** Playback is afplay: macOS only. An unknown or unreported platform is given the benefit of the doubt. */
export const isUnsupportedPlatform = (platform: string | undefined): boolean =>
  platform !== undefined && platform !== 'macos' && platform !== 'unknown'

/** Rex: is `blockId` the focused block of the active window in `rex session inspect --json`? */
export function isBlockFocused(inspect: unknown, blockId: string): boolean | null {
  if (typeof inspect !== 'object' || inspect === null) return null
  const v = inspect as {
    active_window_id?: string
    windows?: { window_id?: string; focused_block_id?: string; layers?: unknown }[]
  }
  if (!Array.isArray(v.windows)) return null
  const mine = v.windows.find(w => JSON.stringify(w.layers ?? '').includes(blockId))
  if (mine === undefined) return null
  return mine.window_id === v.active_window_id && mine.focused_block_id === blockId
}

export type ControlCommand = 'play' | 'next' | 'prev' | 'replay' | 'faster' | 'slower' | 'stop' | 'toggle'
const CONTROL_COMMANDS: readonly string[] = [
  'play',
  'next',
  'prev',
  'replay',
  'faster',
  'slower',
  'stop',
  'toggle',
]

/** The commands in a control file, one per line; unknown words are dropped. */
export function parseControl(text: string): ControlCommand[] {
  const out: ControlCommand[] = []
  for (const line of text.split('\n')) {
    const word = line.trim().toLowerCase()
    if (CONTROL_COMMANDS.includes(word)) out.push(word as ControlCommand)
  }
  return out.slice(0, 20)
}

// ---- the AskUserQuestion strip's row budget -----------------------------------
//
// The engine skips a tree for AskUserQuestion of more than 12 rows (terminal,
// counted at 40 columns, its own node inside). It fired live even for a 1-question
// dialog with 4 options, and in the test kit each extra Button (and the origin line)
// tipped it: a Button is counted as a row of its own, whatever Box holds it. So the
// strip is held to a HARD budget, whatever the dialog: one status line plus at most
// five single-glyph icon buttons (28 columns, flush) on one Box row, nothing optional. The origin
// button and replay live in the pane. Pessimistic rows = 1 + buttons <= 6, layout
// rows = 2; the node gets the other 6.

export const DIALOG_COLS = 40
export const STRIP_MAX_ROWS = 6
export const BUTTON_PAD = 4
export const STATUS_CHARS = 30

export type StripButton = { key: string; label: string; action: ControlCommand }
export type StripPlan = { status: string; rows: StripButton[][] }

export const cut = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1)}\u2026` : t)

/** Terminal columns a label takes: emoji and the media glyphs (U+23E9..23FA, U+1F000+) are 2 wide. */
export function cellWidth(text: string): number {
  let w = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) as number
    w += cp >= 0x1f000 || (cp >= 0x23e9 && cp <= 0x23fa) ? 2 : 1
  }
  return w
}

/**
 * Columns a button row takes (flush: gap 0). The strip's `[ label ]` Buttons carry
 * BUTTON_PAD (4) columns of chrome each; the pane's card Buttons carry CARD_PAD (1).
 */
export const rowWidth = (row: readonly { label: string }[], pad = BUTTON_PAD): number =>
  row.reduce((w, b) => w + cellWidth(b.label) + pad, 0)

// ---- the pane's control row ------------------------------------------------------
//
// A Button draws `[ label ]` (4 columns of chrome); `plain` draws `k: label` (3, and
// shows the hotkey). A Button holding a Box among its children is a "card": the
// terminal draws no brackets and keeps ONE column at its left (where the focus or
// pointer draws a bar). The pane's controls are cards, so the row is 35 columns of
// glyphs-and-chrome plus the rate and gaps: 52 columns at 1.5× with every control
// present (controlsWidth), one line well under 60 columns.

export const CARD_PAD = 1
export const CONTROL_GAP = 1
/** The row must fit this many columns (a pane is ~60-80 wide); the rate sits between slower and faster. */
export const CONTROL_MAX_COLUMNS = 60
/** Every control of the pane, in order: key, hotkey, glyph (origin and read only for questions). */
export const CONTROLS: readonly { key: string; hotkey: string; label: string }[] = [
  { key: 'older', hotkey: '[', label: '\u23ee' },
  { key: 'newer', hotkey: ']', label: '\u23ed' },
  { key: 'prev', hotkey: 'p', label: '\u25c0' },
  { key: 'next', hotkey: 'n', label: '\u25b6' },
  { key: 'toggle', hotkey: 's', label: '\u23ef' },
  { key: 'replay', hotkey: 'r', label: '\u{1f501}' },
  { key: 'slower', hotkey: '-', label: '\u{1f53d}' },
  { key: 'faster', hotkey: '=', label: '\u{1f53c}' },
  { key: 'origin', hotkey: 'o', label: '\u{1f4cd}' },
  { key: 'read', hotkey: 't', label: '\u{1f50a}' },
  { key: 'ask', hotkey: 'a', label: '\u{1f4ac}' },
  { key: 'close', hotkey: 'q', label: '\u2716' },
  { key: 'help', hotkey: '?', label: '?' },
]

/** Columns of the pane's control row with every control present: cards, the rate, the gaps. */
export function controlsWidth(speed: number): number {
  const items = CONTROLS.length + 1 // the rate text
  return rowWidth(CONTROLS, CARD_PAD) + cellWidth(formatRate(speed)) + (items - 1) * CONTROL_GAP
}

/** Markdown as plain text: markers stripped, links reduced to their text, fences unwrapped. */
export function plainText(md: string): string {
  return md
    .replace(/```[^\n]*\n?/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^ {0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^ {0,3}>[ \t]?/gm, '')
    .replace(/^([ \t]*)[*+-][ \t]+/gm, '$1- ')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])\*([^*\n]+)\*(?![\w*])/g, '$1$2')
    .replace(/(^|[^\w])_([^_\n]+)_(?![\w])/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// ---- reading the original message aloud (`t`) ---------------------------------------

export const CODE_NOTICE = 'Code block skipped.'
export const TABLE_NOTICE = 'Table skipped.'
/** Parts are merged up to about this many characters ... */
export const PART_TARGET = 400
/** ... and anything longer than this is split (sentences first, then whitespace). */
export const PART_MAX = 600

const isDelimiterRow = (line: string): boolean =>
  line.includes('|') && /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/.test(line)

/** Markdown with each fenced block and table (given as its lines) replaced by what the callbacks return. */
function mapBlocks(md: string, onFence: (lines: string[]) => string[], onTable: (lines: string[]) => string[]): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string
    // A fence may be indented (inside a list) and carry an info string; an unclosed one runs to the end.
    const open = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line)
    if (open !== null && !(open[1]?.[0] === '`' && (open[2] ?? '').includes('`'))) {
      const mark = open[1] as string
      let end = i + 1
      while (end < lines.length) {
        const t = (lines[end] as string).trim()
        if (t.length >= mark.length && t.split('').every(c => c === mark[0])) break
        end++
      }
      out.push(...onFence(lines.slice(i, end + 1)))
      i = end // the closing fence line too (end === lines.length when unclosed)
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && isDelimiterRow(lines[i + 1] as string)) {
      let end = i + 2
      while (end < lines.length && (lines[end] as string).includes('|') && (lines[end] as string).trim() !== '') end++
      out.push(...onTable(lines.slice(i, end)))
      i = end - 1
      continue
    }
    out.push(line)
  }
  return out.join('\n')
}

/** The lines with fenced code and tables replaced by a notice of their own (blank lines around it). */
const replaceBlocks = (md: string): string =>
  mapBlocks(md, () => ['', CODE_NOTICE, ''], () => ['', TABLE_NOTICE, ''])

// ---- tables wider than the pane -------------------------------------------------------
//
// The Markdown element lays a table out for the whole terminal, not for the pane it
// stands in, and takes no width: a table that fits the terminal but not the pane wraps
// into rubble. So a table too wide for the pane is rewritten as a list before it is
// drawn, in the form the transcript itself uses when the terminal is narrow.

/** Longest rule drawn between two rows of a table shown as a list. */
const LIST_RULE_MAX = 40

/** A table line's cells: split at unescaped pipes, the outer pipes dropped, `\|` unescaped. */
export function tableCells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  return inner.split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'))
}

/** Text that would open a list, quote or heading at the start of a line, escaped. */
const escapeLineStart = (t: string): string =>
  t.replace(/^([-+#>]|\*(?=\s))/, '\\$1').replace(/^(\d+)([.)]\s)/, '$1\\$2')

/** Every table that needs more than `columns` becomes a list: `**Header:** cell` lines, a rule between rows. */
export function narrowTables(md: string, columns: number): string {
  return mapBlocks(md, lines => lines, lines => {
    const header = tableCells(lines[0] as string)
    const rows = lines.slice(2).map(tableCells)
    const width = header.reduce(
      (w, h, c) => w + 3 + Math.max(...[h, ...rows.map(r => r[c] ?? '')].map(t => cellWidth(plainText(t)))),
      1,
    )
    if (width <= columns || rows.length === 0) return lines
    const out: string[] = []
    rows.forEach((row, n) => {
      if (n > 0) out.push('\u2500'.repeat(Math.max(1, Math.min(columns - 1, LIST_RULE_MAX))))
      header.forEach((h, c) => {
        const cell = row[c] ?? ''
        const label = h.replace(/\*\*|__/g, '')
        if (label !== '') out.push(`**${label}:** ${cell}`.trim())
        else if (cell !== '') out.push(escapeLineStart(cell))
      })
    })
    // Two trailing spaces: a hard line break, so the lines stay one compact paragraph.
    return ['', ...out.map((l, n) => (n < out.length - 1 ? `${l}  ` : l)), '']
  })
}

/** Text -> pieces of at most PART_MAX characters: sentence ends first, else whitespace, else a hard cut. */
function splitLong(text: string): string[] {
  if (text.length <= PART_MAX) return [text]
  const pieces: string[] = []
  for (const sentence of text.split(/(?<=[.!?]["')\]]*)\s+/)) {
    if (sentence.length <= PART_MAX) {
      pieces.push(sentence)
      continue
    }
    let cur = ''
    for (const word of sentence.split(/\s+/)) {
      for (let at = 0; at < word.length || at === 0; at += PART_MAX) {
        const w = word.slice(at, at + PART_MAX)
        if (cur !== '' && cur.length + 1 + w.length > PART_TARGET) {
          pieces.push(cur)
          cur = ''
        }
        cur = cur === '' ? w : `${cur} ${w}`
      }
    }
    if (cur !== '') pieces.push(cur)
  }
  return pieces
}

/**
 * What to read aloud for a markdown message, as parts of roughly PART_TARGET characters.
 * Code blocks and tables are not read (one notice says so), links are spoken as their
 * text (a bare URL as "link"), the rest is the message word for word. No part is empty
 * and none is only symbols; a long paragraph is split without losing a word.
 */
export function speechParts(md: string): string[] {
  const text = replaceBlocks(md)
    .replace(/!?\[([^\]]*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"]*")?\)/g, '$1')
    .replace(/<https?:\/\/[^>\s]*>/g, 'link')
    .replace(/(?:https?:\/\/|www\.)[^\s<>]*[^\s<>.,;:!?'")\]]/g, 'link')
  const paragraphs: string[] = []
  for (const raw of plainText(text).split(/\n{2,}/)) {
    const p = raw.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').trim()
    if (!/[\p{L}\p{N}]/u.test(p)) continue
    // A notice right after the same notice says nothing new.
    if ((p === CODE_NOTICE || p === TABLE_NOTICE) && paragraphs[paragraphs.length - 1] === p) continue
    paragraphs.push(p)
  }
  // Merge short neighbours; the pieces of one long paragraph are joined with a space, paragraphs with a blank line.
  const parts: string[] = []
  let cur = ''
  for (const p of paragraphs) {
    splitLong(p).forEach((piece, n) => {
      const sep = n === 0 ? '\n\n' : ' '
      if (cur !== '' && cur.length + sep.length + piece.length <= PART_TARGET) cur += sep + piece
      else {
        if (cur !== '') parts.push(cur)
        cur = piece
      }
    })
  }
  if (cur !== '') parts.push(cur)
  return parts
}

/** The briefing the player runs to read item `index`: one item per part, an id of its own (clips start with `<id>-`). */
export function readingBriefing(b: Briefing, index: number, parts: readonly string[], suffix = `t${index}`): Briefing {
  const item = b.items[index] as Item
  return {
    ...b,
    id: `${b.id}-${suffix}`,
    items: parts.map((script, n) => ({ ...item, title: `${item.title} (part ${n + 1})`, script, excerpt: '' })),
  }
}

/** A sentence shorter than this is spoken together with the next one (or the one before, at the end). */
export const SENTENCE_MIN = 25

/**
 * `text` in sentences, each rendered and played on its own so the first is heard soon.
 * Cuts only where a new sentence clearly starts (a capital or a digit after the stop), so
 * "e.g. this" and "0.7.0" stay whole. No word is lost.
 */
export function sentences(text: string): string[] {
  const out: string[] = []
  let cur = ''
  for (const s of text.trim().split(/(?<=[.!?]["')\]]*)\s+(?=["'(\[]?[\p{Lu}\p{N}])/u)) {
    cur = cur === '' ? s : `${cur} ${s}`
    if (cur.length >= SENTENCE_MIN) {
      out.push(cur)
      cur = ''
    }
  }
  if (cur !== '') {
    const last = out.pop()
    out.push(last === undefined ? cur : `${last} ${cur}`)
  }
  return out
}

/**
 * `text` as the pane draws it, in spans that join back to exactly `text`: one per sentence
 * (as `sentences` cuts it) and the whitespace between them. `current` marks the sentence
 * being spoken, also when the text is one sentence; none when it is null or out of range.
 */
export function sentenceSpans(text: string, current: number | null): { text: string; isCurrent: boolean }[] {
  const counts = sentences(text).map(s => s.split(/\s+/).length)
  const isMarked = (n: number): boolean => n === current
  // Words with the whitespace after them; leading whitespace is a span of its own.
  const lead = /^\s*/.exec(text)?.[0] ?? ''
  const words = text.slice(lead.length).match(/\S+\s*/g) ?? []
  const spans: { text: string; isCurrent: boolean }[] = lead === '' ? [] : [{ text: lead, isCurrent: false }]
  let w = 0
  counts.forEach((count, n) => {
    const own = words.slice(w, w + count).join('')
    w += count
    const body = own.trimEnd()
    spans.push({ text: body, isCurrent: isMarked(n) })
    if (body.length < own.length) spans.push({ text: own.slice(body.length), isCurrent: false })
  })
  // Nothing is dropped, whatever the split did.
  if (w < words.length) spans.push({ text: words.slice(w).join(''), isCurrent: false })
  return spans
}

/** The sentence of item `index` the pane highlights: the one heard while playing, the one a resume starts in while paused. */
export function spokenSentence(st: Status, items: number): number | null {
  if (st.index >= items || st.reading) return null
  if (st.phase === 'playing') return st.spoken?.index === st.index ? st.spoken.part : null
  if (st.phase === 'paused') return st.part ?? null
  return null
}

/** Where a sentence of a sentence run comes from: the item, which sentence of it, and whether it is its last. */
export type Place = { item: number; part: number; isLast: boolean }

/**
 * `b` with one item per sentence (an id of its own, `<id>-s`; clips start with `<id>-s-`),
 * also when every item is one sentence, so each has a place the pane can highlight. An item
 * with no sentence (an empty script) stays one item of its own, so none is lost.
 */
export function sentenceBriefing(b: Briefing): { b: Briefing; places: Place[] } {
  const places: Place[] = []
  const items: Item[] = []
  b.items.forEach((it, item) => {
    const split = sentences(it.script)
    const parts = split.length > 0 ? split : [it.script]
    parts.forEach((script, part) => {
      items.push({ ...it, script })
      places.push({ item, part, isLast: part === parts.length - 1 })
    })
  })
  return { b: { ...b, id: `${b.id}-s`, items }, places }
}

/** Index in `places` of sentence `part` of item `item` (held inside the item). */
export function placeIndex(places: readonly Place[], item: number, part: number): number {
  const first = places.findIndex(p => p.item === item)
  if (first < 0) return Math.max(0, places.length - 1)
  const count = places.filter(p => p.item === item).length
  return first + Math.max(0, Math.min(part, count - 1))
}

/** Seconds of audio in a base64 clip, WAV or MP4 (the movie header); null when it does not parse. */
export function clipSeconds(base64: string): number | null {
  const wav = wavSeconds(base64)
  if (wav !== null) return wav
  try {
    const bin = atob(base64)
    const at = bin.lastIndexOf('mvhd')
    if (at < 0 || bin.charCodeAt(at + 4) !== 0) return null // version 0: 32-bit times
    const u32 = (o: number): number =>
      ((bin.charCodeAt(o) << 24) | (bin.charCodeAt(o + 1) << 16) | (bin.charCodeAt(o + 2) << 8) | bin.charCodeAt(o + 3)) >>> 0
    const scale = u32(at + 16)
    const secs = u32(at + 20) / scale
    return scale > 0 && secs > 0 && Number.isFinite(secs) ? secs : null
  } catch {
    return null
  }
}

/** "First asked (row 40, 3 check-ins ago):" */
export const originLabel = (firstRow: number, checkIns: number): string =>
  `First asked (row ${firstRow}, ${checkIns <= 0 ? 'since your last prompt' : `${plural(checkIns, 'check-in')} ago`}):`

/** Rows the plan occupies, counted the pessimistic way: every Button is a row, Text wraps at 40. */
export function planRows(plan: StripPlan): number {
  const text = Math.max(1, Math.ceil(plan.status.length / DIALOG_COLS))
  return text + plan.rows.reduce((n, r) => n + r.length, 0)
}

/** Rows the plan occupies when a Box row of buttons is one row (it must also fit 40 columns). */
export function planLayoutRows(plan: StripPlan): number {
  const text = Math.max(1, Math.ceil(plan.status.length / DIALOG_COLS))
  return text + plan.rows.reduce((n, r) => n + Math.max(1, Math.ceil(rowWidth(r) / DIALOG_COLS)), 0)
}

export type StripInput = {
  phase: string
  index: number
  count: number
  speed: number
  title: string
  isQuestion: boolean
  hasOrigin: boolean
  age: string
}

/** The strip as data: one truncated status line (it carries the rate) and one button row. */
export function stripPlan(i: StripInput): StripPlan {
  const rate = formatRate(i.speed)
  const pos = `${i.index + 1}/${i.count}`
  const status =
    i.isQuestion && !i.hasOrigin
      ? `${pos} ${rate}: ${i.age}`
      : `${i.phase} ${pos} ${rate}: ${i.title}`
  return {
    status: cut(status.replace(/\s+/g, ' '), STATUS_CHARS),
    rows: [
      [
        { key: 'strip-prev', label: '\u25c0', action: 'prev' },
        { key: 'strip-next', label: '\u25b6', action: 'next' },
        { key: 'strip-toggle', label: '\u23ef', action: 'toggle' },
        { key: 'strip-slower', label: '\u{1f53d}', action: 'slower' },
        { key: 'strip-faster', label: '\u{1f53c}', action: 'faster' },
      ],
    ],
  }
}

// ---- history of briefings ---------------------------------------------------------

export const HISTORY_MAX = 10
/** Excerpts are capped when a briefing is kept in $.store (the store is shared and capped at 4 MiB). */
export const STORED_EXCERPT_CHARS = 600
/** Follow-up answers are capped too when stored. */
export const STORED_ANSWER_CHARS = 3000

/**
 * Adds `b` as the newest entry (history is oldest first, capped at HISTORY_MAX).
 * A briefing with the newest entry's freshness key replaces it instead of adding a
 * duplicate. `dropped` are the briefings that left the list (their clips go too).
 */
export function pushHistory(list: readonly Briefing[], b: Briefing): { list: Briefing[]; dropped: Briefing[] } {
  const last = list[list.length - 1]
  const kept = last !== undefined && last.key === b.key ? list.slice(0, -1) : [...list]
  const dropped: Briefing[] = last !== undefined && last.key === b.key && last.id !== b.id ? [last] : []
  kept.push(b)
  const over = Math.max(0, kept.length - HISTORY_MAX)
  return { list: kept.slice(over), dropped: [...dropped, ...kept.slice(0, over)] }
}

/** The newest follow-up of `b` that has an answer (not an error); undefined when none. */
export const newestAnswer = (b: Briefing | null): QA | undefined => [...(b?.qa ?? [])].reverse().find(q => !q.isError)

/** An item counts as read once it has been the pane's current item this long. */
export const HEARD_DWELL_MS = 5000

/** The list with `indexes` added to the heard items of briefing `id` (the same list when nothing changes). */
export function addHeard(list: readonly Briefing[], id: string, indexes: readonly number[]): Briefing[] {
  let isChanged = false
  const out = list.map(b => {
    if (b.id !== id) return b
    const have = new Set(b.heard ?? [])
    const add = [...new Set(indexes)].filter(i => Number.isInteger(i) && i >= 0 && i < b.items.length && !have.has(i))
    if (add.length === 0) return b
    isChanged = true
    return { ...b, heard: [...have, ...add].sort((x, y) => x - y) }
  })
  return isChanged ? out : (list as Briefing[])
}

/** Compact form kept in the store: no audio ever, excerpts capped. */
export const compactBriefing = (b: Briefing): Briefing => ({
  ...b,
  items: b.items.map(it => ({ ...it, excerpt: it.excerpt.slice(0, STORED_EXCERPT_CHARS) })),
  ...(b.qa ? { qa: b.qa.map(q => ({ ...q, answer: q.answer.slice(0, STORED_ANSWER_CHARS) })) } : {}),
})

/** A stored value read back as a history list (junk entries dropped, capped). */
export function parseHistory(raw: unknown): Briefing[] {
  if (!Array.isArray(raw)) return []
  const out = (raw as unknown[]).filter((v): v is Briefing => {
    if (typeof v !== 'object' || v === null) return false
    const b = v as Partial<Briefing>
    return typeof b.id === 'string' && typeof b.key === 'string' && Array.isArray(b.items)
  })
  return out.slice(-HISTORY_MAX)
}

/** Files in the clips dir that belong to any of the briefing ids (base and x<rate> variants). */
export function clipsToPrune(names: readonly string[], ids: readonly string[]): string[] {
  return names.filter(n => ids.some(id => id !== '' && n.startsWith(`${id}-`) && /\.(wav|m4a)$/.test(n)))
}

/** Clips older than this are deleted when a session starts, whichever session made them. */
export const CLIP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

/** The clip files (and leftover `.part` files) last written more than CLIP_MAX_AGE_MS before `now`. */
export const oldClips = (
  entries: readonly { name: string; kind: string; mtimeMs: number }[],
  now: number,
): string[] =>
  entries
    .filter(e => e.kind === 'file' && /\.(wav|m4a|part)$/.test(e.name) && now - e.mtimeMs > CLIP_MAX_AGE_MS)
    .map(e => e.name)

/** `[` older / `]` newer: the viewed index after a step, held inside 0..count-1. */
export const stepView = (viewed: number, count: number, dir: 'older' | 'newer'): number =>
  Math.max(0, Math.min(count - 1, viewed + (dir === 'older' ? -1 : 1)))

/** Local HH:MM of an epoch-millisecond time. */
export function formatClock(ms: number): string {
  const d = new Date(ms)
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

export type HeaderInput = {
  viewed: number
  count: number
  createdAt: number
  index: number
  items: number
  speed: number
  /** Follow-up answers of the brief (positions items..items+qas-1). */
  qas?: number
  /** Set while the original message of a question is read aloud (`t`). */
  reading?: { part: number; parts: number } | null
}

/** The pane header's input for the viewed briefing `b` and the status. */
export const paneHeader = (view: View, b: Briefing, st: Status): HeaderInput => ({
  viewed: view.viewed,
  count: Math.max(view.count, view.viewed + 1),
  createdAt: b.createdAt ?? 0,
  index: st.index,
  items: b.items.length,
  qas: b.qa?.length ?? 0,
  speed: st.speed,
  reading: st.reading,
})

/** The item is a question (it has an origin message, and maybe text to read). */
export const isQuestionItem = (item: Item | undefined): item is Item => item !== undefined && item.kind === 'question'

/** A question whose first statement can be scrolled to (📍): it has an on-screen fingerprint. */
export const hasOrigin = (item: Item | undefined): item is Item => isQuestionItem(item) && item.originPrint !== ''

/** A question with text to show and read aloud (🔊): the full origin message, else its excerpt. */
export const hasReadableText = (item: Item | undefined, fullOrigin: string): item is Item =>
  isQuestionItem(item) && (fullOrigin !== '' || item.excerpt !== '')

/**
 * "Briefing 2/5 · 14:32 · item 3/6" (the rate shows once, between 🔽 and 🔼), or
 * "· follow-up 1/2" on a follow-up position; "· reading 2/7" while reading (`t`).
 */
export function headerText(h: HeaderInput): string {
  const qas = h.qas ?? 0
  const where = h.index >= h.items && qas > 0 ? `follow-up ${Math.min(h.index - h.items + 1, qas)}/${qas}` : `item ${h.index + 1}/${h.items}`
  return `Briefing ${h.viewed + 1}/${h.count} \u00b7 ${formatClock(h.createdAt)} \u00b7 ${where}` +
    (h.reading ? ` \u00b7 reading ${h.reading.part}/${h.reading.parts}` : '')
}

/** The help panel, one string per line (kept short: the pane is narrow). */
export const HELP_LINES: readonly string[] = [
  '[ \u23ee older briefing   ] \u23ed newer briefing',
  'p \u25c0 previous item     n \u25b6 next item',
  's \u23ef play / pause      r \u{1f501} replay item',
  '- \u{1f53d} slower (stops at 1\u00d7)',
  '= \u{1f53c} faster (2\u00d7 wraps to 1\u00d7)',
  'o \u{1f4cd} scroll to where it was raised',
  't \u{1f50a} read that message aloud (t again stops)',
  'While reading, n/p move by part, r repeats one.',
  'a \u{1f4ac} ask the briefer (a dialog; type under',
  '  Other). The answer is a new follow-up.',
  'Follow-ups (Q1, Q2...) come after the last item:',
  '  n/p go on to them and wrap back to item 1.',
  'l read this follow-up (else the newest) aloud',
  'y add this follow-up (else the newest) to your prompt',
  'q \u2716 close (Esc closes too)     ? this help',
  'Above a question dialog the strip is click-only.',
  '/reentry or ctrl+x v starts a briefing.',
  '/reentry show reopens the pane, no new briefing.',
  '/reentry voice: Kokoro or Fish Audio.',
]
