import { promptsAfter } from './digest'
import type { Digest, Role } from './digest'
import type { Dialog } from '../types'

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
- script is what will be read aloud: 3 to 6 plain sentences, no markdown, no lists, no symbols. Expand shorthand (like "D2" or "option B") into what it actually is. Give the options, Claude's recommendation if one exists, and exactly what answer is needed. When checkInsWaiting is above 0, say how old it is, for example "first raised three check-ins ago, still unanswered". For a question on the open dialog say it is on the screen now.
- updates is a short spoken catch-up (2 to 5 sentences) of what was done since the latest human prompt.
- headline is one spoken sentence on where the work stands (what was achieved or is in progress). Do NOT mention how many questions are waiting or that anything is waiting on the user: the player announces the count right after it.
- If nothing is waiting on the user, questions is an empty array.`

/** The open dialog as a prompt section; '' when none. */
export function dialogSection(dialog: Dialog | null | undefined): string {
  if (dialog === null || dialog === undefined || dialog.questions.length === 0) return ''
  const lines = dialog.questions.map((q, i) => {
    const opts = q.options.length > 0 ? ` Options: ${q.options.join(' | ')}.` : ''
    return `${i + 1}. [${q.header}] ${q.question}${opts}`
  })
  return `\n\nOpen dialog (an AskUserQuestion is on the user's screen right now):\n${lines.join('\n')}`
}

export function buildPrompt(digest: Digest, dialog?: Dialog | null): string {
  const marker =
    digest.lastHumanRow > 0
      ? `The latest human prompt is row #${digest.lastHumanRow}.`
      : 'There is no human prompt in this digest.'
  const cut = digest.isTruncated ? ' Older rows were dropped.' : ''
  return `${marker}${cut}\n\nConversation (${digest.rows.length} rows):\n\n${digest.text}${dialogSection(dialog)}`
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
  | { isAnswered: true; text: string }
  | { isAnswered: false; reason: string }

type ModelCaller = {
  model: {
    complete: (
      args: {
        model: string
        prompt: string
        system?: string
        maxTokens?: number
        schema?: Record<string, unknown>
        timeoutMs?: number
      },
      opts?: { signal?: AbortSignal },
    ) => Promise<CompleteResult>
  }
}

/** One cheap model call; never throws. Falls back to the last Claude message. */
export async function summarize(
  $: ModelCaller,
  digest: Digest,
  model: string,
  signal?: AbortSignal,
  dialog?: Dialog | null,
): Promise<{ summary: Summary; isFallback: boolean }> {
  try {
    const out = await $.model.complete(
      {
        model,
        system: SYSTEM,
        prompt: buildPrompt(digest, dialog),
        maxTokens: 8000,
        schema: SUMMARY_SCHEMA,
        timeoutMs: 120000,
      },
      { signal },
    )
    if (out.isAnswered) {
      const summary = parseSummary(
        out.text,
        digest.rows.length,
        digest.rows.map(r => r.role),
        dialogSection(dialog) !== '',
      )
      if (summary !== null) return { summary, isFallback: false }
    }
  } catch {
    // fall through to the fallback
  }
  return { summary: fallbackSummary(digest), isFallback: true }
}
