// Matches a briefing row to the requestId of the message drawn on screen, so
// the pane can scroll the transcript to where a question was first stated.
// Pure: the ui.render hooks only call noteSeen (sync, no `$`).
import { fingerprint } from './digest'

const MAX_SEEN = 800
const MIN_MATCH = 12

const seen = new Map<string, string>()

export function resetSeen(): void {
  seen.clear()
}

/** Called from passthrough ui.render hooks on message rows. Cheap and sync. */
export function noteSeen(requestId: string, text: string): void {
  if (requestId === '') return
  const fp = fingerprint(text)
  if (fp === '') return
  seen.delete(requestId)
  seen.set(requestId, fp)
  if (seen.size > MAX_SEEN) {
    const oldest = seen.keys().next().value
    if (oldest !== undefined) seen.delete(oldest)
  }
}

/** The on-screen requestId of a row: its uuid when drawn under that id, else a text match. */
export function findRequestId(uuid: string, print: string): string | null {
  if (uuid !== '' && seen.has(uuid)) return uuid
  if (print.length < MIN_MATCH) return null
  let found: string | null = null
  for (const [id, fp] of seen) {
    if (fp.length < MIN_MATCH) continue
    if (fp.startsWith(print) || print.startsWith(fp)) found = id // newest match wins
  }
  return found
}
