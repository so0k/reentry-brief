import { promptsAfter } from './digest'
import type { Digest, Role } from './digest'
import type { Briefing, Dialog, QA, SummaryFailure, Usage } from '../types'

export type Question = {
  label: string
  firstRow: number
  latestRow: number
  /** Human prompts after firstRow that did not resolve it. */
  checkInsWaiting: number
  /** Matches a currently open AskUserQuestion dialog. */
  isInDialog: boolean
  script: string
}
export type Summary = { headline: string; questions: Question[]; updates: string }

export const SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'questions', 'updates'],
  properties: {
    headline: { type: 'string' },
    questions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label', 'firstRow', 'latestRow', 'checkInsWaiting', 'isInDialog', 'script'],
        properties: {
          label: { type: 'string' },
          firstRow: { type: 'integer' },
          latestRow: { type: 'integer' },
          checkInsWaiting: { type: 'integer' },
          isInDialog: { type: 'boolean' },
          script: { type: 'string' },
        },
      },
    },
    updates: { type: 'string' },
  },
} as const

export const SYSTEM = `You write a spoken re-entry briefing for a developer who stepped away from a long coding session with Claude and has lost the thread.
Rows are numbered "[#n USER]" or "[#n CLAUDE]". Output JSON only, matching the schema.
Rules:
- Scan the WHOLE conversation, not just the end, for every question, decision or approval Claude put to the user. Keep the ones still open at the very end. A question is resolved only if a LATER human prompt addressed it (even one prompt answering several at once, or answering a different question and leaving this one) or Claude later reported it settled, dropped or superseded. A human prompt that ignores it does not resolve it: the question carries over.
- For each open question: firstRow is the row where it was FIRST stated in full; latestRow is the row where it was last restated; checkInsWaiting is how many human prompts after firstRow did not resolve it (0 when none came after it); isInDialog is true only when it matches a question in the "Open dialog" section of the input (false when there is no such section).
- If an open dialog question has no earlier statement in the rows, use the last CLAUDE row before it as firstRow.
- script is what will be read aloud: 3 to 6 plain sentences, no markdown, no lists, no symbols. Expand shorthand (like "D2" or "option B") into what it actually is. Give the options and Claude's recommendation if one exists, then end with the choice itself, framed as the options (for example "whether to keep the toasts or drop them"). Do not say what form the answer takes: never "needs a yes or no", "needs your approval" or "needs a decision". The user answers in their own words with their reasoning. Never mention how long a question has waited or how many check-ins ago it was raised: the player shows that. For a question on the open dialog say it is on the screen now.
- updates is a short spoken catch-up (2 to 5 sentences) of what was done since the latest human prompt.
- headline is one spoken sentence on where the work stands (what was achieved or is in progress). Do NOT mention how many questions are waiting or that anything is waiting on the user: the player announces the count right after it.
- If nothing is waiting on the user, questions is an empty array.
- When the input has a "Previous briefing" section, the user already heard that briefing. Do not repeat it:
  - updates covers only what happened after BOTH the latest human prompt and the row the previous briefing covered (whichever is later). Never restate work it already reported. If nothing new happened since, updates is an empty string.
  - headline says what changed since the previous briefing. If nothing meaningful changed, say so in a few words instead of restating its headline.
  - Still list EVERY question that is open now, including ones the previous briefing already read out (the player counts them). For a question it already covered that has not changed, the script is 1 sentence: name the decision and its options in a few words. Do not say it is still open, carried over, or from a previous briefing, and do not say what form the answer takes. Do not repeat the full background again. Give the full 3 to 6 sentence script only for new questions or ones whose options or context changed.
  - Do not bring back a question from the previous briefing unless it is still open in the rows.`

/** The open dialog as a prompt section; '' when none. */
export function dialogSection(dialog: Dialog | null | undefined): string {
  if (dialog === null || dialog === undefined || dialog.questions.length === 0) return ''
  const lines = dialog.questions.map((q, i) => {
    const opts = q.options.length > 0 ? ` Options: ${q.options.join(' | ')}.` : ''
    return `${i + 1}. [${q.header}] ${q.question}${opts}`
  })
  return `\n\nOpen dialog (an AskUserQuestion is on the user's screen right now):\n${lines.join('\n')}`
}

const PREVIOUS_CAP = 4000

/** The token a played or dismissed briefing is recorded under (`briefed:<session id>`, the band's pending key). */
export const briefedToken = (b: { key: string; dialogId: string }): string => `${b.key}|${b.dialogId}`

/**
 * The items of `b` the user took in. A briefing stored before `heard` existed counts
 * as wholly heard when it is the one the user last played (`legacyToken`).
 */
export function heardItems(b: Briefing, legacyToken = ''): number[] {
  if (Array.isArray(b.heard)) return b.heard.filter(i => Number.isInteger(i) && i >= 0 && i < b.items.length)
  return legacyToken !== '' && briefedToken(b) === legacyToken ? b.items.map((_, i) => i) : []
}

/**
 * The briefing the next one should not repeat: the newest real one of an earlier point
 * in the conversation (`key` differs) that the user took in at least in part.
 */
export function pickPrevious(history: readonly Briefing[], key: string, legacyToken = ''): Briefing | null {
  for (let i = history.length - 1; i >= 0; i--) {
    const b = history[i] as Briefing
    if (b.key === key || b.isFallback) continue
    if (heardItems(b, legacyToken).length > 0) return b
  }
  return null
}

/**
 * What the user took in of the last briefing, as a prompt section ('' when nothing), so
 * the new one can skip it. Its key (last Claude row it covered) is located in the digest.
 */
export function previousSection(prev: Briefing | null | undefined, digest: Digest, legacyToken = ''): string {
  if (prev === null || prev === undefined || prev.isFallback) return ''
  const heard = new Set(heardItems(prev, legacyToken))
  if (heard.size === 0) return ''
  const at = digest.rows.findIndex(r => r.uuid !== '' && r.uuid === prev.key) + 1
  const covered =
    at > 0
      ? `It covered the conversation up to row #${at}; rows after #${at} are new since then.`
      : digest.isTruncated
        ? 'It covered rows older than this digest; every row here may be new.'
        : 'Where it stopped is not known.'
  const lines: string[] = []
  prev.items.forEach((it, i) => {
    if (!heard.has(i)) return
    if (it.kind === 'headline' && prev.headline !== '') lines.push(`Headline: ${prev.headline}`)
    else if (it.kind === 'question') {
      lines.push(`Question "${it.title.replace(/^\d+\.\s*/, '')}": ${it.script.replace(/^Question \d+ of \d+\.\s*/, '')}`)
    } else if (it.kind === 'updates') lines.push(`Updates: ${it.script.replace(/^Meanwhile\.\s*/, '')}`)
  })
  for (const qa of prev.qa ?? []) {
    if (!qa.isError) lines.push(`The user asked: ${qa.question}\nAnswered: ${qa.answer}`)
  }
  if (lines.length === 0) return ''
  let body = lines.join('\n')
  if (body.length > PREVIOUS_CAP) body = `${body.slice(0, PREVIOUS_CAP)} [...]`
  return `\n\nPrevious briefing: what the user already heard or read of it (do not repeat it; parts they skipped are left out). ${covered}\n${body}`
}

export function buildPrompt(digest: Digest, dialog?: Dialog | null, previous?: Briefing | null, legacyToken = ''): string {
  const marker =
    digest.lastHumanRow > 0
      ? `The latest human prompt is row #${digest.lastHumanRow}.`
      : 'There is no human prompt in this digest.'
  const cut = digest.isTruncated ? ' Older rows were dropped.' : ''
  return `${marker}${cut}\n\nConversation (${digest.rows.length} rows):\n\n${digest.text}${dialogSection(dialog)}${previousSection(previous, digest, legacyToken)}`
}

const clean = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** Pulls the JSON object out of a model reply (fences and chatter tolerated). */
export function extractJson(text: string): unknown {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
}

/** Validates a parsed summary; rows are clamped to 1..rowCount. Null if unusable. */
export function validateSummary(
  value: unknown,
  rowCount: number,
  roles?: readonly Role[],
  hasDialog = true,
): Summary | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  const headline = clean(v.headline)
  const updates = clean(v.updates)
  if (!Array.isArray(v.questions)) return null
  const clamp = (n: unknown): number => {
    const x = typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0
    return Math.min(Math.max(x, 0), rowCount)
  }
  const questions: Question[] = []
  for (const raw of v.questions as unknown[]) {
    if (typeof raw !== 'object' || raw === null) continue
    const q = raw as Record<string, unknown>
    const script = clean(q.script)
    if (script === '') continue
    let first = clamp(q.firstRow)
    let latest = clamp(q.latestRow)
    if (first === 0) first = latest
    if (latest === 0) latest = first
    if (first > latest) [first, latest] = [latest, first]
    // A question cannot have waited through more prompts than came after it.
    const most = roles === undefined ? Number.POSITIVE_INFINITY : promptsAfter(roles, first)
    const waited = typeof q.checkInsWaiting === 'number' && Number.isFinite(q.checkInsWaiting) ? Math.round(q.checkInsWaiting) : 0
    questions.push({
      label: clean(q.label) || `Question ${questions.length + 1}`,
      firstRow: first,
      latestRow: latest,
      checkInsWaiting: Math.min(Math.max(waited, 0), most),
      isInDialog: hasDialog && q.isInDialog === true,
      script,
    })
  }
  if (headline === '' && updates === '' && questions.length === 0) return null
  return { headline, questions, updates }
}

export function parseSummary(
  text: string,
  rowCount: number,
  roles?: readonly Role[],
  hasDialog = true,
): Summary | null {
  return validateSummary(extractJson(text), rowCount, roles, hasDialog)
}

/** Used when the model gives nothing usable: read the last Claude message. */
export function fallbackSummary(digest: Digest): Summary {
  let last = ''
  for (let i = digest.rows.length - 1; i >= 0; i--) {
    const row = digest.rows[i]
    if (row !== undefined && row.role === 'assistant') {
      last = row.text
      break
    }
  }
  return {
    headline: 'I could not summarise this session, so here is the last thing Claude said.',
    questions: [],
    updates: last.length > 1500 ? last.slice(-1500) : last,
  }
}

export type CompleteResult =
  | { isAnswered: true; text: string; usage?: Usage; model?: string; isSchemaApplied?: boolean }
  | { isAnswered: false; reason: string; usage?: Usage; model?: string; status?: number | null; error?: string }

/** The four counts, or undefined when the reply carried none. */
export function usageOf(v: unknown): Usage | undefined {
  if (typeof v !== 'object' || v === null) return undefined
  const u = v as Record<string, unknown>
  const n = (k: string): number => (typeof u[k] === 'number' && Number.isFinite(u[k]) ? (u[k] as number) : 0)
  return {
    input_tokens: n('input_tokens'),
    output_tokens: n('output_tokens'),
    cache_read_input_tokens: n('cache_read_input_tokens'),
    cache_creation_input_tokens: n('cache_creation_input_tokens'),
  }
}

/** All input tokens the model read: uncached, cache-read and cache-written. */
export const contextTokens = (u: Usage): number =>
  u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens

const kTokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n))

/** "context 52k tokens (48k cached) · 640 out" */
export function usageText(u: Usage): string {
  const cached = u.cache_read_input_tokens
  return `context ${kTokens(contextTokens(u))} tokens${cached > 0 ? ` (${kTokens(cached)} cached)` : ''} \u00b7 ${kTokens(u.output_tokens)} out`
}

type ModelCaller = {
  model: {
    complete: (
      args: {
        model: string
        prompt: string | readonly { text: string; cache?: true }[]
        system?: string
        maxTokens?: number
        effort?: Effort
        schema?: Record<string, unknown>
        timeoutMs?: number
      },
      opts?: { signal?: AbortSignal },
    ) => Promise<CompleteResult>
  }
}

/** A reasoning effort level, as `$.model.complete` takes it. */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
const EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max']

/** The `effort` option as sent: one of the five levels, else undefined (`default` or unknown: none sent). */
export function effortOf(v: unknown): Effort | undefined {
  return typeof v === 'string' && EFFORTS.includes(v) ? (v as Effort) : undefined
}

/**
 * maxTokens and timeoutMs of both calls (the briefing and a follow-up). The cap is a
 * ceiling the model is not told about and thinking spends from it: a high one costs
 * nothing unless used, and haiku and sonnet both take it, so it is no option. xhigh and
 * max think longest: the most $.model.complete takes, and nine minutes, under the ten
 * after which a provider ends such a request.
 */
export function callLimits(effort: Effort | undefined): { maxTokens: number; timeoutMs: number } {
  return effort === 'xhigh' || effort === 'max' ? { maxTokens: 64000, timeoutMs: 540000 } : { maxTokens: 32000, timeoutMs: 240000 }
}

/** The reply's last characters kept on an unparsable reply, so a cut-off is recognisable. */
export const FAILURE_TAIL_CHARS = 200
const FAILURE_MESSAGE_CHARS = 300

/**
 * The reply opens a JSON object (a ```json fence allowed) and never closes it. There is
 * no stop reason to read, so this is a guess that a reply ran out of tokens; a closed
 * object that fails to parse, or prose, is never called cut off.
 */
export function looksCutOff(text: string): boolean {
  const t = text.trim().replace(/^```[a-z]*\s*/i, '')
  if (!t.startsWith('{')) return false
  let depth = 0
  let isInString = false
  let isEscaped = false
  for (const ch of t) {
    if (isInString) {
      if (isEscaped) isEscaped = false
      else if (ch === '\\') isEscaped = true
      else if (ch === '"') isInString = false
    } else if (ch === '"') isInString = true
    else if (ch === '{' || ch === '[') depth++
    else if (ch === '}' || ch === ']') {
      depth--
      if (depth <= 0) return false
    }
  }
  return depth > 0
}

const KNOWN_REASONS = new Set(['api-error', 'empty-reply', 'aborted'])

/** One cheap model call; never throws. Falls back to the last Claude message and says why. */
export async function summarize(
  $: ModelCaller,
  digest: Digest,
  model: string,
  signal?: AbortSignal,
  dialog?: Dialog | null,
  previous?: Briefing | null,
  legacyToken = '',
  effort?: Effort,
): Promise<{ summary: Summary; isFallback: boolean; usage?: Usage; failure?: SummaryFailure }> {
  const { maxTokens, timeoutMs } = callLimits(effort)
  // Recorded as sent: the same maxTokens, and the effort only when one went out.
  const asked = effort !== undefined ? { effort } : {}
  const base = { maxTokens, ...asked, digestChars: digest.text.length }
  let failure: SummaryFailure
  try {
    const out = await $.model.complete(
      {
        model,
        system: SYSTEM,
        prompt: buildPrompt(digest, dialog, previous, legacyToken),
        maxTokens,
        ...asked,
        schema: SUMMARY_SCHEMA,
        timeoutMs,
      },
      { signal },
    )
    const usage = usageOf(out.usage)
    const known = {
      ...(usage !== undefined ? { usage } : {}),
      ...(typeof out.model === 'string' ? { model: out.model } : {}),
    }
    if (out.isAnswered) {
      const answered = {
        ...known,
        ...(typeof out.isSchemaApplied === 'boolean' ? { isSchemaApplied: out.isSchemaApplied } : {}),
        replyChars: out.text.length,
        ...base,
      }
      const parsed = extractJson(out.text)
      const summary = validateSummary(parsed, digest.rows.length, digest.rows.map(r => r.role), dialogSection(dialog) !== '')
      if (summary !== null) return { summary, isFallback: false, usage }
      if (out.text.trim() === '') failure = { kind: 'empty-reply', ...answered }
      else if (parsed === null) {
        failure = { kind: 'unparsable', ...answered, looksCutOff: looksCutOff(out.text), tail: out.text.slice(-FAILURE_TAIL_CHARS) }
      } else failure = { kind: 'unusable', ...answered }
    } else if (out.reason === 'api-error') {
      failure = { kind: 'api-error', status: typeof out.status === 'number' ? out.status : null, error: typeof out.error === 'string' ? out.error : 'unknown', ...known, ...base }
    } else if (KNOWN_REASONS.has(out.reason)) {
      failure = { kind: out.reason as 'empty-reply' | 'aborted', ...known, ...base }
    } else failure = { kind: 'other', reason: String(out.reason).slice(0, 60), ...known, ...base }
  } catch (err) {
    failure = { kind: 'threw', message: String(err).slice(0, FAILURE_MESSAGE_CHARS), ...base }
  }
  return { summary: fallbackSummary(digest), isFallback: true, failure }
}

const grouped = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
const capped = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}...` : s)

/** Why the summary is unavailable, in a few plain words for the pane ('' when unknown). */
export function failureText(f: SummaryFailure | undefined): string {
  if (f === undefined) return ''
  const out = f.usage !== undefined ? ` (${grouped(f.usage.output_tokens)} tokens out)` : ''
  switch (f.kind) {
    case 'api-error':
      return typeof f.status === 'number' ? `API error ${f.status} (${f.error ?? 'unknown'})` : `API error, no response (${f.error ?? 'unknown'})`
    case 'empty-reply':
      return `the reply was empty${out}`
    case 'aborted':
      return f.ms !== undefined
        ? `the call was aborted after ${Math.round(f.ms / 1000)} s (timeout or cancel)`
        : 'the call was aborted (timeout or cancel)'
    case 'threw':
      return `the call failed: ${capped(f.message ?? 'unknown error', 80)}`
    case 'unparsable':
      return f.looksCutOff
        ? `the answer looks cut off${out !== '' ? out : ` (${grouped(f.replyChars ?? 0)} chars)`}`
        : `the answer was not valid JSON (${grouped(f.replyChars ?? 0)} chars)`
    case 'unusable':
      return 'the answer had no headline, questions or updates'
    default:
      return `no reply (${f.reason ?? 'unknown'})`
  }
}

/** One debug-log line: the numbers and kinds only, never reply or conversation text. */
export function failureLogLine(f: SummaryFailure): string {
  const u = f.usage
  const parts = [
    `kind=${f.kind}`,
    f.status !== undefined ? `status=${f.status}` : '',
    f.error !== undefined ? `error=${f.error}` : '',
    f.reason !== undefined ? `reason=${f.reason}` : '',
    f.looksCutOff !== undefined ? `looksCutOff=${f.looksCutOff}` : '',
    f.model !== undefined ? `model=${f.model}` : '',
    f.effort !== undefined ? `effort=${f.effort}` : '',
    f.isSchemaApplied !== undefined ? `schema=${f.isSchemaApplied}` : '',
    `maxTokens=${f.maxTokens}`,
    f.ms !== undefined ? `ms=${Math.round(f.ms)}` : '',
    f.replyChars !== undefined ? `replyChars=${f.replyChars}` : '',
    `digestChars=${f.digestChars}`,
    u !== undefined ? `in=${u.input_tokens} out=${u.output_tokens} cacheRead=${u.cache_read_input_tokens} cacheWrite=${u.cache_creation_input_tokens}` : '',
    f.message !== undefined ? `message=${JSON.stringify(capped(f.message, 200))}` : '',
  ]
  return `summary unavailable: ${parts.filter(p => p !== '').join(' ')}`
}

// ---- follow-up questions to the briefer --------------------------------------------

export const ASK_SYSTEM = `You answer a developer's follow-up question about a long coding session with Claude, right after they listened to a spoken briefing of it.
The conversation is given as rows "[#n USER]" and "[#n CLAUDE]": what the user typed and the prose Claude wrote. Tool calls, file contents and command output are NOT included.
Rules:
- Answer from the conversation. Prefer the details Claude already explained there (names, numbers, file paths, reasons, trade-offs); say which row it comes from when that helps ("as Claude explained in row 412").
- If the conversation does not hold the answer, say so plainly in one sentence and say what to ask Claude in the main session instead. Never invent details.
- The answer is read aloud and shown in a narrow pane: plain sentences, no markdown, no lists, no code blocks. Usually 2 to 6 sentences; longer only when the question asks for detail.
- Expand shorthand (like "D2" or "option B") into what it actually is.`

/** Follow-ups kept per briefing (and sent back as the thread). */
export const QA_MAX = 10
const THREAD_CAP = 6000

/**
 * The ask prompt: the conversation first as its own cached block (a later question on
 * the same conversation reads it from the cache), then the briefing, the thread, the question.
 */
export function buildAskPrompt(digest: Digest, b: Briefing | null, question: string): { text: string; cache?: true }[] {
  const head = `Conversation (${digest.rows.length} rows${digest.isTruncated ? ', older rows dropped' : ''}):\n\n${digest.text}`
  const parts: string[] = []
  if (b !== null) {
    const brief = b.items.map(it => it.script).join('\n')
    parts.push(`The briefing the user heard:\n${brief}`)
    let thread = (b.qa ?? [])
      .filter(q => !q.isError)
      .map(q => `Q: ${q.question}\nA: ${q.answer}`)
      .join('\n\n')
    if (thread.length > THREAD_CAP) thread = thread.slice(thread.length - THREAD_CAP)
    if (thread !== '') parts.push(`Earlier follow-ups:\n${thread}`)
  }
  parts.push(`The user's question: ${question.trim()}`)
  return [{ text: head, cache: true }, { text: parts.join('\n\n') }]
}

/** One follow-up answer; never throws. `isError` answers say why there is none. */
export async function askBriefer(
  $: ModelCaller,
  digest: Digest,
  model: string,
  b: Briefing | null,
  question: string,
  signal?: AbortSignal,
  effort?: Effort,
): Promise<{ answer: string; usage?: Usage; isError: boolean }> {
  try {
    const out = await $.model.complete(
      {
        model,
        system: ASK_SYSTEM,
        prompt: buildAskPrompt(digest, b, question),
        ...callLimits(effort),
        ...(effort !== undefined ? { effort } : {}),
      },
      { signal },
    )
    const usage = usageOf(out.usage)
    if (out.isAnswered && out.text.trim() !== '') return { answer: out.text.trim(), usage, isError: false }
    return { answer: `No answer (${out.isAnswered ? 'empty reply' : out.reason}).`, usage, isError: true }
  } catch (err) {
    return { answer: `No answer (${String(err)}).`, isError: true }
  }
}
