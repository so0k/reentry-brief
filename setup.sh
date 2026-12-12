#!/bin/sh
# reentry-brief voice setup (macOS). POSIX sh, idempotent.
#
#   sh setup.sh              install what is missing
#   sh setup.sh --dry-run    print the plan (what, sizes, where) and change nothing
#   sh setup.sh --uninstall  remove ~/.cache/reentry-brief
#
# Installs, under ~/.cache/reentry-brief/ only:
#   venv/    Python venv with kokoro-onnx (and its dependencies), about 150 MB
#   models/  kokoro-v1.0.onnx (325,532,387 bytes) and voices-v1.0.bin (28,214,398 bytes), SHA-256 verified
# ffmpeg is optional (speed presets above 1x); this script only reports it and never installs it.
set -eu

KOKORO_ONNX_VERSION="0.6.1"
MODEL_BASE_URL="https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
ONNX_NAME="kokoro-v1.0.onnx"
ONNX_BYTES=325532387
ONNX_SHA256="7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5"
VOICES_NAME="voices-v1.0.bin"
VOICES_BYTES=28214398
VOICES_SHA256="bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d"

ROOT="${HOME}/.cache/reentry-brief"
VENV="${ROOT}/venv"
MODELS="${ROOT}/models"

mode="install"
for arg in "$@"; do
  case "$arg" in
    --dry-run) mode="dry-run" ;;
    --uninstall) mode="uninstall" ;;
    -h|--help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "setup.sh: unknown option: $arg (try --help)" >&2; exit 2 ;;
  esac
done

say() { printf '%s\n' "$*"; }
die() { printf 'setup.sh: %s\n' "$*" >&2; exit 1; }

if [ "$mode" = "uninstall" ]; then
  if [ -d "$ROOT" ]; then
    rm -rf "$ROOT"
    say "Removed $ROOT"
  else
    say "Nothing to remove: $ROOT does not exist."
  fi
  say "The plugin itself is removed with: /plugin uninstall reentry-brief"
  exit 0
fi

# ---- platform ----------------------------------------------------------------
if [ "$(uname -s)" != "Darwin" ]; then
  if [ "$mode" = "dry-run" ]; then
    say "WARNING: this is not macOS. Playback uses afplay, so the plugin works on macOS only."
  else
    die "macOS only: playback uses afplay. Nothing was changed."
  fi
fi

# ---- python 3.10 to 3.13 -----------------------------------------------------
is_supported_python() {
  "$1" -c 'import sys; sys.exit(0 if (3, 10) <= sys.version_info[:2] <= (3, 13) else 1)' >/dev/null 2>&1
}

find_python() {
  for name in python3.12 python3.11 python3.13 python3.10 python3; do
    for dir in "" /opt/homebrew/bin/ /usr/local/bin/; do
      if [ -z "$dir" ]; then
        cand="$(command -v "$name" 2>/dev/null || true)"
      else
        cand="${dir}${name}"
      fi
      if [ -n "$cand" ] && [ -x "$cand" ] && is_supported_python "$cand"; then
        printf '%s\n' "$cand"
        return 0
      fi
    done
  done
  return 1
}

PY="$(find_python || true)"
if [ -z "$PY" ]; then
  say "No Python 3.10 to 3.13 found (looked for python3.12, 3.11, 3.13, 3.10, python3 on PATH, /opt/homebrew/bin, /usr/local/bin)."
  say "Install one, for example:  brew install python@3.12   (this script never installs it for you)"
  [ "$mode" = "dry-run" ] || exit 1
  PY="(none found)"
fi

# ---- hashing and sizes -------------------------------------------------------
sha256_of() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d ' ' -f 1
  elif command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d ' ' -f 1
  else die "neither shasum nor sha256sum found"; fi
}
size_of() { wc -c < "$1" | tr -d ' '; }

model_ok() { # file bytes sha
  [ -f "$1" ] && [ "$(size_of "$1")" = "$2" ] && [ "$(sha256_of "$1")" = "$3" ]
}

venv_ok() {
  [ -x "$VENV/bin/python" ] && "$VENV/bin/python" -c 'import kokoro_onnx, numpy, onnxruntime' >/dev/null 2>&1
}

ffmpeg_path() {
  command -v ffmpeg 2>/dev/null && return 0
  for p in /opt/homebrew/bin/ffmpeg /usr/local/bin/ffmpeg; do
    [ -x "$p" ] && { printf '%s\n' "$p"; return 0; }
  done
  return 1
}

# ---- the plan ----------------------------------------------------------------
if [ "$mode" = "dry-run" ]; then
  say "reentry-brief setup: DRY RUN (nothing is downloaded or changed)"
  say ""
  say "Data folder:   $ROOT"
  say "Python:        $PY"
  if [ "$PY" != "(none found)" ]; then
    say "                (will create $VENV and pip install kokoro-onnx==$KOKORO_ONNX_VERSION; about 150 MB with onnxruntime, numpy, phonemizer, espeakng-loader)"
  fi
  if venv_ok; then say "                venv already works: would be skipped"; else say "                venv missing or broken: would be created"; fi
  say "Models:"
  for f in "$ONNX_NAME:$ONNX_BYTES:$ONNX_SHA256" "$VOICES_NAME:$VOICES_BYTES:$VOICES_SHA256"; do
    name="${f%%:*}"; rest="${f#*:}"; bytes="${rest%%:*}"; sha="${rest#*:}"
    state="would be downloaded"
    if [ -f "$MODELS/$name" ] && model_ok "$MODELS/$name" "$bytes" "$sha"; then state="already present and verified: skipped"
    elif [ -f "$MODELS/$name.part" ]; then state="partial download found: would be resumed"; fi
    say "  - $name  $bytes bytes  from $MODEL_BASE_URL/$name"
    say "    to $MODELS/$name  (sha256 $sha)  [$state]"
  done
  if ff="$(ffmpeg_path)"; then
    say "ffmpeg:        found at $ff (optional)"
  else
    say "ffmpeg:        not found (optional, for the speed presets above 1x). Suggestion: brew install ffmpeg (about 135 MB with dependencies). This script never installs it."
  fi
  exit 0
fi

# ---- install -----------------------------------------------------------------
say "reentry-brief setup"
mkdir -p "$ROOT" "$MODELS"

if venv_ok; then
  say "venv: already set up ($VENV)"
else
  say "venv: creating $VENV with $PY"
  rm -rf "$VENV"
  "$PY" -m venv "$VENV"
  "$VENV/bin/python" -m pip install --quiet --disable-pip-version-check --upgrade pip
  say "venv: installing kokoro-onnx==$KOKORO_ONNX_VERSION (about 150 MB, this takes a minute or two)"
  "$VENV/bin/python" -m pip install --disable-pip-version-check "kokoro-onnx==$KOKORO_ONNX_VERSION"
  venv_ok || die "the venv was created but kokoro_onnx does not import; see the pip output above"
fi

fetch() { # name bytes sha
  name="$1"; bytes="$2"; sha="$3"
  dest="$MODELS/$name"
  if model_ok "$dest" "$bytes" "$sha"; then
    say "model: $name already present and verified"
    return 0
  fi
  [ -f "$dest" ] && rm -f "$dest"   # present but wrong: start over
  say "model: downloading $name ($bytes bytes), resumable: re-run this script if it is interrupted"
  command -v curl >/dev/null 2>&1 || die "curl not found"
  curl --fail --location --retry 3 --continue-at - --progress-bar \
    --output "$dest.part" "$MODEL_BASE_URL/$name" || die "download of $name failed (re-run to resume)"
  if [ "$(size_of "$dest.part")" != "$bytes" ] || [ "$(sha256_of "$dest.part")" != "$sha" ]; then
    rm -f "$dest.part"
    die "$name failed the size/SHA-256 check and was discarded; run again"
  fi
  mv "$dest.part" "$dest"
  say "model: $name verified (sha256 $sha)"
}
fetch "$ONNX_NAME" "$ONNX_BYTES" "$ONNX_SHA256"
fetch "$VOICES_NAME" "$VOICES_BYTES" "$VOICES_SHA256"

if ff="$(ffmpeg_path)"; then
  say "ffmpeg: found at $ff"
else
  say "ffmpeg: not found. Optional: without it playback stays at 1x."
  say "        To get the speed presets run yourself:  brew install ffmpeg   (about 135 MB with dependencies)"
fi

say ""
say "Done. In Claude Code run /reentry setup to verify, then /reentry to try it."
