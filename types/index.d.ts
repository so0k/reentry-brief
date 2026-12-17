export type ItemKind = 'headline' | 'question' | 'updates'

export type Item = {
  kind: ItemKind
  title: string
  /** What is spoken. */
  script: string
  /** The original first statement, so the expansion can be verified. */
  excerpt: string
  /** Digest row the item was first stated in (0 when not applicable). */
  firstRow: number
  /** Questions: human prompts since firstRow that did not resolve it. */
  checkInsWaiting: number
  /** Questions: matches a currently open AskUserQuestion dialog. */
  isInDialog: boolean
  /** Uuid of the transcript row of firstRow ('' when unknown). */
  originUuid: string
  /** Normalised start of that row's text, to match it to an on-screen message. */
  originPrint: string
}

export type Briefing = {
  id: string
  /** Epoch milliseconds the briefing was computed (the header shows it as local HH:MM). */
  createdAt: number
  /** Freshness key: uuid of the last assistant entry it covers. */
  key: string
  /** tool_use_id of the AskUserQuestion dialog the briefing covers ('' when none). */
  dialogId: string
  headline: string
  items: Item[]
  questionCount: number
  hasUpdates: boolean
  isFallback: boolean
  /**
   * Item indexes the user took in: played to the end, or shown as the pane's current
   * item for HEARD_DWELL_MS. Absent on briefings stored before 0.7.0.
   */
  heard?: number[]
  /** Tokens the summarizer call used (absent on a fallback and before 0.7.0). */
  usage?: Usage
  /** Follow-up questions asked about this briefing, oldest first. */
  qa?: QA[]
  /** Why the summary was unavailable (only on a fallback; absent on briefings stored before it was kept). */
  failure?: SummaryFailure
}

/**
 * How the summarizer call failed. `api-error`, `empty-reply` and `aborted` are the
 * model call's own reasons (`other` keeps an unknown one in `reason`); `threw` the call
 * rejected; `unparsable` the reply is not JSON; `unusable` it parsed but held nothing.
 */
export type SummaryFailureKind = 'api-error' | 'empty-reply' | 'aborted' | 'other' | 'threw' | 'unparsable' | 'unusable'

/** What is known of a failed summarizer call. No conversation text but a capped `tail`. */
export type SummaryFailure = {
  kind: SummaryFailureKind
  /** api-error: the HTTP status (null: no response arrived). */
  status?: number | null
  /** api-error: Claude Code's class of it (overloaded, rate_limit, ...). */
  error?: string
  /** other: the call's reason as given. */
  reason?: string
  /** threw: the error, capped. */
  message?: string
  usage?: Usage
  /** Whether the answered request carried the schema. */
  isSchemaApplied?: boolean
  /** The model id the request resolved to. */
  model?: string
  /** maxTokens sent. */
  maxTokens: number
  /** The effort level sent (the `effort` option); absent when none was sent (`default`). */
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  /** How long the call took, in milliseconds (set by the controller). */
  ms?: number
  /** Characters in the reply text (answered calls). */
  replyChars?: number
  /** Characters of the digest sent. */
  digestChars: number
  /** unparsable: the reply opens a JSON object that never closes (a guess: there is no stop reason). */
  looksCutOff?: boolean
  /** unparsable: the reply's last ~200 characters (kept only in the local store). */
  tail?: string
}

/** Token counts of one model call (the API's four counts). */
export type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

/** One follow-up question to the briefer and its answer. */
export type QA = {
  question: string
  answer: string
  /** Epoch ms the answer arrived. */
  at: number
  usage?: Usage
  /** The model gave no usable answer: `answer` says why. */
  isError?: boolean
}

export type Phase =
  | 'idle'
  | 'summarizing'
  | 'ready'
  | 'synthesizing'
  | 'playing'
  | 'paused'
  | 'error'

export type Status = {
  phase: Phase
  /**
   * The current position: 0..items-1 a brief item, items..items+qa-1 a follow-up answer
   * (b.qa, oldest first). n/p go round both (see ringNext in hooks/player.ts).
   */
  index: number
  /** Playback rate: one of the presets 1, 1.25, 1.5, 1.75, 2. */
  speed: number
  message: string
  /** Base-clip seconds into the current item where a pause stopped it (0 otherwise). */
  position: number
  /**
   * Set while the original message of the current question is read aloud (`t`):
   * the part being read (1-based) and how many there are. `index` stays at the
   * question. Absent or null otherwise.
   */
  reading?: { part: number; parts: number } | null
  /**
   * The part (0-based) playing or paused in, where a resume starts: of a follow-up answer
   * (played in parts; n/p never step through them), or the sentence of a brief item
   * Kokoro plays sentence by sentence. Set when the part is started, before its audio
   * is ready. Absent or null otherwise.
   */
  part?: number | null
  /**
   * The sentence of brief item `index` whose audio has started (the pane highlights it
   * while playing). Null while an item's first sentence is made, and when items play whole.
   */
  spoken?: { index: number; part: number } | null
  /** The follow-up question being answered right now ('' or absent when none). */
  asking?: string | null
}

export type DialogQuestion = {
  header: string
  question: string
  options: string[]
}

/** The AskUserQuestion dialog that is open right now. */
export type Dialog = {
  toolUseId: string
  questions: DialogQuestion[]
}

/**
 * Which briefing of the history the pane views. The history itself (up to 10
 * briefings, oldest first) lives in `history` and in $.store under
 * `history:<session id>`; `briefing` mirrors the viewed entry.
 */
export type View = {
  /** Index into `history` of the viewed briefing. */
  viewed: number
  /** Length of `history`. */
  count: number
  /** dialogId of the newest briefing (the strip refreshes when a dialog differs). */
  newestDialogId: string
  /** The pane shows the help panel instead of the briefing body. */
  isHelp: boolean
}

/** An unheard briefing the band offers. */
export type Pending = { key: string; questions: number; hasUpdates: boolean }

declare module 'claude-code' {
  interface PluginState {
    'reentry-brief': {
      /** The viewed briefing (a mirror of history[view.viewed]). */
      briefing: Shaped<Briefing | null>
      history: Shaped<Briefing[]>
      view: Shaped<View>
      status: Shaped<Status>
      pending: Shaped<Pending | null>
    }
  }
}
