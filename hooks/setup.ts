import type { EngineInterface } from 'claude-code'

import { MODEL_FILES, resolveFfmpeg, resolveModels, resolvePython } from './resolve'

type Engine = EngineInterface

type Row = { what: string; ok: boolean; detail: string }

const README = 'https://github.com/so0k/reentry-brief#set-it-up'

async function sizeOf($: Engine, path: string): Promise<number | null> {
  try {
    return (await $.fs.stat(path)).size
  } catch {
    return null
  }
}

/** `/reentry setup`: checks the voice setup and says what is missing. Plain text, never throws. */
export async function setupReport($: Engine, configured: { pythonPath: string; ffmpegPath: string }): Promise<string> {
  const rows: Row[] = []
  const env = await $.process.hookEnv()
  const py = await resolvePython($, configured.pythonPath)

  // python + kokoro_onnx, numpy, onnxruntime importable
  let pyOk = false
  let pyDetail = `${py.path} (${py.source}): not found`
  try {
    const done = await $.process.run(
      [py.path, '-c', 'import sys, kokoro_onnx, numpy, onnxruntime; print(sys.version.split()[0])'],
      { env, timeoutMs: 60000 },
    )
    if (done.exitCode === 0) {
      pyOk = true
      pyDetail = `${py.path} (${py.source}), Python ${done.stdout.trim()}, kokoro_onnx importable`
    } else {
      const err = (done.stderr ?? '').trim().split('\n').pop() ?? ''
      pyDetail = `${py.path} (${py.source}): kokoro_onnx is not importable${err !== '' ? ` (${err})` : ''}`
    }
  } catch {
    // the interpreter could not be started: keep the "not found" detail
  }
  rows.push({ what: 'Python + kokoro_onnx', ok: pyOk, detail: pyDetail })

  // model files
  const models = await resolveModels($)
  for (const f of MODEL_FILES) {
    const size = await sizeOf($, `${models.dir}/${f.name}`)
    const ok = size === f.bytes
    const detail =
      size === null
        ? `${models.dir}/${f.name}: missing`
        : ok
          ? `${models.dir}/${f.name} (${size} bytes)`
          : `${models.dir}/${f.name}: ${size} bytes, expected ${f.bytes} (incomplete download?)`
    rows.push({ what: f.name, ok, detail })
  }

  // ffmpeg (optional: without it playback stays at 1x)
  const ff = await resolveFfmpeg($, configured.ffmpegPath)
  rows.push({
    what: 'ffmpeg (optional)',
    ok: ff.isFound,
    detail: ff.isFound ? ff.path : 'not found: speed presets above 1x are unavailable (playback stays at 1x)',
  })

  const lines = rows.map(r => `${r.ok ? 'OK     ' : 'MISSING'}  ${r.what}: ${r.detail}`)
  const required = rows.filter(r => !r.what.includes('optional'))
  const missing = required.filter(r => !r.ok)
  const out = ['Re-entry briefing voice setup', '', ...lines, '']
  if (missing.length === 0) {
    out.push(
      ff.isFound
        ? 'Everything is in place. Run /reentry to try it.'
        : 'The voice is ready (1x only). Run /reentry to try it; install ffmpeg (brew install ffmpeg) for the speed presets.',
    )
  } else {
    out.push(
      `Missing: ${missing.map(m => m.what).join(', ')}.`,
      `Run \`sh setup.sh\` from the plugin repository (or follow the README section "Set it up with Claude Code" / "Manual setup"): ${README}`,
      'Until then /reentry falls back to the macOS system voice.',
    )
  }
  return out.join('\n')
}
