// Pure helpers: transcript jsonl -> rows -> numbered digest. No `$` here.

export type Role = 'user' | 'assistant'
export type Row = { role: Role; text: string; uuid: string }
export type Digest = {
  /** The text sent to the summarizer. */
  text: string
  /** Rows kept, in digest order; row number n is rows[n - 1]. */
  rows: Row[]
  /** 1-based number of the last human prompt, 0 when there is none. */
  lastHumanRow: number
  /** True when older rows were dropped to fit the cap. */
  isTruncated: boolean
}

type Block = { type?: string; text?: unknown }
type Entry = {
  type?: string
  uuid?: string
  isMeta?: boolean
  isSidechain?: boolean
  isCompactSummary?: boolean
  toolUseResult?: unknown
  message?: { role?: string; content?: unknown }
  attachment?: {
    type?: string
    prompt?: unknown
    commandMode?: string
    origin?: { kind?: string }
  }
}

const WRAPPER_TAGS = [
  'command-name',
  'command-message',
  'command-args',
  'local-command-stdout',
  'local-command-stderr',
  'local-command-caveat',
  'task-notification',
  'system-reminder',
  'agent-message',
  'user-prompt-submit-hook',
  'bash-stdout',
  'bash-stderr',
]

/** The prompt text, or null when empty or a known wrapper (tag deny list). */
function cleanPrompt(raw: string): string | null {
  let text = raw.trim()
  if (text === '') return null
  const m = /^<([A-Za-z][\w-]*)/.exec(text)
  if (m !== null && WRAPPER_TAGS.includes((m[1] as string).toLowerCase())) return null
  // Unwrap pasted content markers, keep the pasted words.
  text = text.replace(/<\/?pasted_content\b[^>]*>/g, ' ').replace(/[ \t]+/g, ' ').trim()
  return text === '' ? null : text
}

const blocksOf = (content: unknown): Block[] =>
  Array.isArray(content) ? (content as Block[]) : []

/** The human's words when `entry` is a real human prompt, else null. */
export function humanPromptText(entry: Entry): string | null {
  // Prompts typed while Claude is busy are stored as queued_command attachments.
  const att = entry.attachment
  if (entry.type === 'attachment' && att?.type === 'queued_command') {
    if (att.origin?.kind !== 'human' || typeof att.prompt !== 'string') return null
    if (att.commandMode !== undefined && att.commandMode !== 'prompt') return null
    return cleanPrompt(att.prompt)
  }
  if (entry.type !== 'user' || entry.isMeta || entry.isSidechain) return null
  if (entry.isCompactSummary || entry.toolUseResult !== undefined) return null
  const content = entry.message?.content
  let text = ''
  if (typeof content === 'string') {
    text = content
  } else {
    const blocks = blocksOf(content)
    if (blocks.some(b => b?.type === 'tool_result')) return null
    text = blocks
      .filter(b => b?.type === 'text' && typeof b.text === 'string')
      .map(b => b.text as string)
      .join('\n')
  }
  return cleanPrompt(text)
}

/** Assistant prose (text blocks only) of an assistant entry, else null. */
export function assistantProse(entry: Entry): string | null {
  if (entry.type !== 'assistant' || entry.isSidechain) return null
  const text = blocksOf(entry.message?.content)
    .filter(b => b?.type === 'text' && typeof b.text === 'string')
    .map(b => (b.text as string).trim())
    .filter(t => t !== '')
    .join('\n\n')
  return text === '' ? null : text
}

/**
 * Parses jsonl text into conversation rows. Consecutive assistant prose is
 * merged into one row (the uuid is the last entry's). Bad lines are skipped.
 */
export function parseTranscript(raw: string): Row[] {
  const rows: Row[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed[0] !== '{') continue
    let entry: Entry
    try {
      entry = JSON.parse(trimmed) as Entry
    } catch {
      continue
    }
    const uuid = typeof entry.uuid === 'string' ? entry.uuid : ''
    const human = humanPromptText(entry)
    if (human !== null) {
      rows.push({ role: 'user', text: human, uuid })
      continue
    }
    const prose = assistantProse(entry)
    if (prose === null) continue
    const last = rows[rows.length - 1]
    if (last !== undefined && last.role === 'assistant') {
      last.text = `${last.text}\n\n${prose}`
      if (uuid !== '') last.uuid = uuid
    } else {
      rows.push({ role: 'assistant', text: prose, uuid })
    }
  }
  return rows
}

/** Drops the first (possibly partial) line when text was read from mid-file. */
export function dropPartialFirstLine(text: string, isFromStart: boolean): string {
  if (isFromStart) return text
  const nl = text.indexOf('\n')
  return nl === -1 ? '' : text.slice(nl + 1)
}

/** Keeps the head and tail of a long text, marking the cut. */
export function clip(text: string, cap: number): string {
  if (text.length <= cap) return text
  const head = Math.floor(cap * 0.4)
  const tail = cap - head
  return `${text.slice(0, head)}\n[... cut ...]\n${text.slice(text.length - tail)}`
}

const rowLabel = (n: number, role: Role): string =>
  `[#${n} ${role === 'user' ? 'USER' : 'CLAUDE'}]`

/**
 * Builds the numbered digest. The newest rows that fit `maxChars` are kept;
 * each row's text is cut to `rowCap` for the digest (full text stays in rows).
 */
export function buildDigest(rows: Row[], maxChars: number, rowCap = 6000): Digest {
  const budget = Math.max(1000, maxChars)
  let used = 0
  let start = rows.length
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i] as Row
    const cost = Math.min(row.text.length, rowCap) + 24
    if (used + cost > budget && start < rows.length) break
    used += cost
    start = i
  }
  const kept = rows.slice(start)
  let lastHumanRow = 0
  kept.forEach((row, i) => {
    if (row.role === 'user') lastHumanRow = i + 1
  })
  const lines = kept.map((row, i) => {
    const mark = i + 1 === lastHumanRow ? ' (latest human prompt)' : ''
    return `${rowLabel(i + 1, row.role)}${mark}\n${clip(row.text, rowCap)}`
  })
  return {
    text: lines.join('\n\n'),
    rows: kept,
    lastHumanRow,
    isTruncated: start > 0,
  }
}

/** Freshness key: uuid of the last assistant row, '' when none. */
export function freshnessKey(rows: Row[]): string {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i] as Row
    if (row.role === 'assistant') return row.uuid !== '' ? row.uuid : `n${i}`
  }
  return ''
}

/** True when Claude said something after the last human prompt. */
export function hasActivitySincePrompt(rows: Row[]): boolean {
  const last = rows[rows.length - 1]
  return last !== undefined && last.role === 'assistant'
}

/** A short excerpt of a row for the pane. */
export function excerptOf(digest: Digest, row: number, cap = 1200): string {
  const found = digest.rows[row - 1]
  return found === undefined ? '' : clip(found.text, cap)
}

/** Normalised start of a text (lowercase, single spaces): matches a row to an on-screen message. */
export function fingerprint(text: string, cap = 200): string {
  return text.slice(0, cap * 3).toLowerCase().replace(/\s+/g, ' ').trim().slice(0, cap)
}

/** Human prompts after digest row `row` (1-based): the most check-ins a question can have waited. */
export function promptsAfter(roles: readonly Role[], row: number): number {
  let n = 0
  for (let i = Math.max(row, 0); i < roles.length; i++) if (roles[i] === 'user') n++
  return n
}
