// Fish Audio (api.fish.audio) as the voice instead of local Kokoro: pure helpers, no `$`.
// curl makes the request: it writes the audio straight to a file, and takes its whole
// config on stdin, so neither the API key nor the text is ever in a process's arguments.

export type VoiceEngine = 'kokoro' | 'fish'
export const isVoiceEngine = (v: unknown): v is VoiceEngine => v === 'kokoro' || v === 'fish'

export const isFishModel = (v: unknown): v is string => v === 's3-pro-free' || v === 's3-pro'

/** The macOS Keychain item looked up when the `fishApiKey` option is empty. */
export const FISH_KEYCHAIN_ITEM = 'fish-api-key'
export const FISH_TIMEOUT_S = 60

/** The voice name clips are cached under, so clips of the two engines never mix. */
export const fishVoiceTag = (model: string, voice: string): string => `fish-${model}-${voice}`

/** A value inside double quotes in a curl config file. */
const quoted = (s: string): string =>
  `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`

export type FishRequest = { key: string; model: string; voice: string; text: string; out: string }

/** curl's argv: everything that matters is in the config on stdin. */
export const FISH_ARGV: string[] = ['/usr/bin/curl', '-q', '-K', '-']

/** The curl config (stdin). Prints the HTTP status; the audio (WAV) goes to `out`. */
export function fishConfig(r: FishRequest): string {
  const body = JSON.stringify({ text: r.text, reference_id: r.voice, format: 'wav', latency: 'balanced' })
  return [
    'silent',
    `max-time = ${FISH_TIMEOUT_S}`,
    `url = ${quoted('https://api.fish.audio/v1/tts')}`,
    `header = ${quoted(`Authorization: Bearer ${r.key}`)}`,
    `header = ${quoted('Content-Type: application/json')}`,
    `header = ${quoted(`model: ${r.model}`)}`,
    `data-raw = ${quoted(body)}`,
    `output = ${quoted(r.out)}`,
    `write-out = ${quoted('%{http_code}')}`,
    '',
  ].join('\n')
}

/** Why a request failed, for the toast (never the response body: it is not ours to show). */
export function fishProblem(status: string): string {
  if (status === '401' || status === '403') return 'the API key was refused'
  if (status === '402') return 'out of credit'
  if (status === '429') return 'rate limited'
  return /^[1-5]\d\d$/.test(status) ? `HTTP ${status}` : 'no answer'
}
