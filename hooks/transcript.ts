import type { EngineInterface } from 'claude-code'
import { dropPartialFirstLine, parseTranscript } from './digest'
import type { Row } from './digest'

const TAIL_BYTES = 8 * 1024 * 1024
const CHUNK = 3 * 1024 * 1024
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Byte index of the last 0x0A in a base64 payload, -1 when none (no atob here). */
export function lastNewlineByte(base64: string): number {
  const clean = base64.replace(/=+$/, '')
  const total = Math.floor((clean.length * 3) / 4)
  for (let i = total - 1; i >= 0; i--) {
    const g = Math.floor(i / 3) * 4
    const k = i % 3
    const a = B64.indexOf(clean[g + k] ?? 'A')
    const b = B64.indexOf(clean[g + k + 1] ?? 'A')
    const byte = k === 0 ? ((a << 2) | (b >> 4)) & 255 : k === 1 ? ((a << 4) | (b >> 2)) & 255 : ((a << 6) | b) & 255
    if (byte === 10) return i
  }
  return -1
}

/** Rows from the transcript jsonl tail (survives compaction); null if unreadable. */
export async function rowsFromTranscript($: EngineInterface): Promise<Row[] | null> {
  try {
    const { transcriptPath } = await $.session.info()
    if (!transcriptPath) return null
    const { size } = await $.fs.stat(transcriptPath)
    const start = Math.max(0, size - TAIL_BYTES)
    let text = ''
    let offset = start
    while (offset < size) {
      const length = Math.min(CHUNK, size - offset)
      let take = length
      if (offset + length < size) {
        // Cut at the last newline so no multibyte character is split.
        const { base64 } = await $.fs.read(transcriptPath, { offset, length, as: 'bytes' })
        const nl = lastNewlineByte(base64)
        if (nl >= 0) take = nl + 1
      }
      text += await $.fs.read(transcriptPath, { offset, length: take })
      offset += take
    }
    return parseTranscript(dropPartialFirstLine(text, start === 0))
  } catch {
    return null
  }
}

/** Fallback: the engine's own message rows (tool-result rows are not prompts). */
export async function rowsFromMessages($: EngineInterface): Promise<Row[]> {
  const messages = await $.session.messages()
  const rows: Row[] = []
  for (const m of messages) {
    const text = (m.text ?? '').trim()
    if (text === '') continue
    if (m.role === 'user') {
      if ((m.toolResults?.length ?? 0) > 0 || text.startsWith('<')) continue
      rows.push({ role: 'user', text, uuid: m.uuid ?? '' })
      continue
    }
    const last = rows[rows.length - 1]
    if (last !== undefined && last.role === 'assistant') {
      last.text = `${last.text}\n\n${text}`
      if (m.uuid) last.uuid = m.uuid
    } else {
      rows.push({ role: 'assistant', text, uuid: m.uuid ?? '' })
    }
  }
  return rows
}

export async function loadRows($: EngineInterface): Promise<Row[]> {
  const fromFile = await rowsFromTranscript($)
  if (fromFile !== null && fromFile.length > 0) return fromFile
  try {
    return await rowsFromMessages($)
  } catch {
    return []
  }
}
