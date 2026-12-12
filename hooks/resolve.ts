import type { EngineInterface } from 'claude-code'

type Engine = EngineInterface

/** Kokoro model files the voice needs, with the sizes setup.sh pins. */
export const MODEL_FILES = [
  { name: 'kokoro-v1.0.onnx', bytes: 325532387 },
  { name: 'voices-v1.0.bin', bytes: 28214398 },
] as const

export type PythonSource = 'configured' | 'venv' | 'path'
export type Python = { path: string; source: PythonSource }
export type Ffmpeg = { path: string; isFound: boolean }
export type Models = { dir: string; isPresent: boolean }

async function exists($: Engine, path: string): Promise<boolean> {
  try {
    await $.fs.stat(path)
    return true
  } catch {
    return false
  }
}

export async function homeDir($: Engine): Promise<string> {
  return (await $.env.get('HOME')) ?? ''
}

/** `~/.cache/reentry-brief`, where setup.sh puts the venv and the models. */
export async function dataRoot($: Engine): Promise<string> {
  const home = await homeDir($)
  return home === '' ? '' : `${home}/.cache/reentry-brief`
}

/** The configured interpreter; else the setup.sh venv when it exists; else `python3`. */
export async function resolvePython($: Engine, configured: string): Promise<Python> {
  if (configured.trim() !== '') return { path: configured.trim(), source: 'configured' }
  const root = await dataRoot($)
  if (root !== '') {
    const venv = `${root}/venv/bin/python`
    if (await exists($, venv)) return { path: venv, source: 'venv' }
  }
  return { path: 'python3', source: 'path' }
}

/** The configured binary; else `ffmpeg` on PATH (the hook environment's), then the Homebrew prefixes. */
export async function resolveFfmpeg($: Engine, configured: string): Promise<Ffmpeg> {
  if (configured.trim() !== '') return { path: configured.trim(), isFound: true }
  const env = await $.process.hookEnv()
  for (const dir of (env.PATH ?? '').split(':')) {
    if (dir !== '' && (await exists($, `${dir}/ffmpeg`))) return { path: `${dir}/ffmpeg`, isFound: true }
  }
  for (const p of ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg']) {
    if (await exists($, p)) return { path: p, isFound: true }
  }
  return { path: 'ffmpeg', isFound: false }
}

/** `~/.cache/reentry-brief/models`, else the older `~/.cache/kokoro-onnx` when only that holds the models. */
export async function resolveModels($: Engine): Promise<Models> {
  const home = await homeDir($)
  const primary = `${home}/.cache/reentry-brief/models`
  const legacy = `${home}/.cache/kokoro-onnx`
  const has = async (dir: string): Promise<boolean> => {
    for (const f of MODEL_FILES) if (!(await exists($, `${dir}/${f.name}`))) return false
    return true
  }
  if (await has(primary)) return { dir: primary, isPresent: true }
  if (await has(legacy)) return { dir: legacy, isPresent: true }
  return { dir: primary, isPresent: false }
}
