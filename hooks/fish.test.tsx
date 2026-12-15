// The Fish Audio voice: the curl config, the switch, the fallback to Kokoro, the key's handling.
import { expect, test } from 'claude-code/testing'

import { FISH_ARGV, fishConfig, fishProblem, isVoiceEngine } from './fish'
import { seedBriefing, seeded, settle, waitFor } from './testkit'
import type { Opts } from './testkit'

const KEY = 'sk-fish-secret'
const ONE = seedBriefing(1, 0)

/** Answers `security` with the key and curl with `status`; anything else succeeds. */
const fishRun = (status: string, key = KEY, exitCode = 0): NonNullable<Opts['run']> => argv => {
  if (argv[0] === '/usr/bin/security') return key === '' ? { exitCode: 44 } : { stdout: `${key}\n` }
  if (argv[0] === '/usr/bin/curl') return { stdout: status, exitCode }
  return { stdout: '{"out":"/data/x.wav","seconds":2}' }
}
const ranCurl = (r: { argvs: string[][] }): number => r.argvs.filter(a => a[0] === '/usr/bin/curl').length
const ranSynth = (r: { argvs: string[][] }): number => r.argvs.filter(a => a[1]?.endsWith('synth.py')).length

test('fishConfig escapes the text for curl and JSON, and asks for WAV', () => {
  const c = fishConfig({ key: KEY, model: 'm', voice: 'v', text: 'Say "hi" \\ there\nnow', out: '/o.part' })
  const line = c.split('\n').find(l => l.startsWith('data-raw = ')) ?? ''
  const value = line.slice('data-raw = "'.length, -1).replace(/\\(.)/g, '$1')
  expect(JSON.parse(value)).toEqual({ text: 'Say "hi" \\ there\nnow', reference_id: 'v', format: 'wav', latency: 'balanced' })
  expect(c).toContain(`header = "Authorization: Bearer ${KEY}"`)
  expect(c).toContain('header = "model: m"')
})

test('fishProblem names the usual failures; isVoiceEngine takes only the two engines', () => {
  expect(['401', '402', '429', '500', '000', ''].map(fishProblem)).toEqual([
    'the API key was refused', 'out of credit', 'rate limited', 'HTTP 500', 'no answer', 'no answer',
  ])
  expect([isVoiceEngine('fish'), isVoiceEngine('kokoro'), isVoiceEngine('other')]).toEqual([true, true, false])
})

test('with the fish voice a clip comes from curl, not Kokoro, and the key is in no argument or store', async ($, on) => {
  const { r, ui } = await seeded($, on, [ONE], { run: fishRun('200'), seed: { voiceEngine: 'fish' } })
  await ui.press({ key: 'next' })
  await waitFor(() => r.played.length > 0, 'the clip to play', { r, ui })
  expect(ranCurl(r)).toBeGreaterThan(0)
  expect(ranSynth(r)).toBe(0)
  expect(r.argvs.find(a => a[0] === '/usr/bin/curl')).toEqual(FISH_ARGV)
  expect(r.renamed.some(([, to]) => /-base-fish-s3-pro-free-[0-9a-f]+-.*\.wav$/.test(to ?? ''))).toBe(true)
  expect(JSON.stringify([r.argvs, r.mem, r.toasts])).not.toContain(KEY)
})

test('when Fish fails Kokoro renders the item, with one toast; after two failures Fish is not asked again', async ($, on) => {
  const { r, ui } = await seeded($, on, [ONE], { run: fishRun('402'), seed: { voiceEngine: 'fish' } })
  await ui.press({ key: 'prev' })
  await waitFor(() => r.played.length > 0 || r.speaks.length > 0, 'audio', { r, ui })
  await ui.press({ key: 'next' })
  await settle()
  expect(ranSynth(r)).toBeGreaterThan(0)
  expect(ranCurl(r)).toBeLessThanOrEqual(2)
  expect(r.toasts.filter(t => t.startsWith('Fish Audio failed'))).toEqual(['Fish Audio failed (out of credit); using Kokoro.'])
})

test('a transfer curl reports as cut short is not used, even with status 200', async ($, on) => {
  const { r, ui } = await seeded($, on, [ONE], { run: fishRun('200', KEY, 18), seed: { voiceEngine: 'fish' } })
  await ui.press({ key: 'next' })
  await waitFor(() => ranSynth(r) > 0, 'Kokoro to render', { r, ui })
  expect(r.toasts).toContain('Fish Audio failed (the download was cut short); using Kokoro.')
})

test('/reentry voice: says the engine, switches and stores it, refuses fish without a key', async ($, on) => {
  let key = ''
  const { r } = await seeded($, on, [ONE], { run: argv => fishRun('200', key)(argv) })
  const say = async (args: string): Promise<string> => JSON.stringify(await $.command.run({ command: 'reentry', args } as never))
  expect(await say('voice')).toContain('Voice: kokoro')
  expect(await say('voice fish')).toContain('No Fish Audio API key')
  expect(r.mem.voiceEngine).toBeUndefined()
  key = KEY
  expect(await say('voice fish')).toContain('now sent to api.fish.audio')
  expect(r.mem.voiceEngine).toBe('fish')
  expect(await say('voice kokoro')).toContain('rendered on this Mac')
  expect(r.mem.voiceEngine).toBe('kokoro')
  expect(await say('voice nope')).toContain('Unknown voice')
  // The billed model has to be named; a bare fish is the free one again.
  expect(await say('voice fish s3-pro')).toContain('(s3-pro)')
  expect(r.mem.fishModel).toBe('s3-pro')
  expect(await say('voice')).toContain('fish (s3-pro)')
  expect(await say('voice fish')).toContain('(s3-pro-free)')
  expect(await say('voice fish s9')).toContain('Unknown voice')
  expect(await say('voice kokoro s3-pro')).toContain('Unknown voice')
})

test('a bare /reentry voice fish takes the configured model', { options: { fishModel: 's3-pro' } }, async ($, on) => {
  await seeded($, on, [ONE], { run: fishRun('200') })
  const say = async (args: string): Promise<string> => JSON.stringify(await $.command.run({ command: 'reentry', args } as never))
  expect(await say('voice fish')).toContain('(s3-pro)')
  expect(await say('voice fish s3-pro-free')).toContain('(s3-pro-free)')
  expect(await say('voice fish')).toContain('(s3-pro)')
})

test('a stored model is used until a bare fish goes back to the configured one', async ($, on) => {
  const { r } = await seeded($, on, [ONE], { run: fishRun('200'), seed: { voiceEngine: 'fish', fishModel: 's3-pro' } })
  const say = async (args: string): Promise<string> => JSON.stringify(await $.command.run({ command: 'reentry', args } as never))
  expect(await say('voice')).toContain('fish (s3-pro)')
  expect(await say('voice fish')).toContain('(s3-pro-free)')
  expect(r.mem.fishModel).toBe('s3-pro-free')
})
