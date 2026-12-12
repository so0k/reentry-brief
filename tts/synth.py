#!/usr/bin/env python3
"""Kokoro TTS helper. stdin: JSON {text, voice, speed, lang, out}.
Writes a 16-bit mono WAV (stdlib wave; soundfile is not installed) to `out`
and prints one JSON line {"out": ..., "seconds": ...}. Errors: JSON {"error"} on
stdout and exit code 1."""
import json
import os
import sys
import wave



def models_dir() -> str:
    """REENTRY_MODELS_DIR (set by the mod), else ~/.cache/reentry-brief/models,
    else the older ~/.cache/kokoro-onnx when only that holds the models."""
    env = os.environ.get("REENTRY_MODELS_DIR")
    if env:
        return os.path.expanduser(env)
    primary = os.path.expanduser("~/.cache/reentry-brief/models")
    legacy = os.path.expanduser("~/.cache/kokoro-onnx")
    if not os.path.exists(os.path.join(primary, "kokoro-v1.0.onnx")) and os.path.exists(
        os.path.join(legacy, "kokoro-v1.0.onnx")
    ):
        return legacy
    return primary


MODELS = models_dir()
MODEL = os.path.join(MODELS, "kokoro-v1.0.onnx")
VOICES = os.path.join(MODELS, "voices-v1.0.bin")


def main() -> int:
    try:
        req = json.loads(sys.stdin.read())
        text = str(req["text"]).strip()
        out = str(req["out"])
        voice = str(req.get("voice") or "am_michael")
        speed = float(req.get("speed") or 1.0)
        lang = str(req.get("lang") or "en-us")
        if not text:
            raise ValueError("empty text")
        import numpy as np
        from kokoro_onnx import Kokoro

        kokoro = Kokoro(MODEL, VOICES)
        samples, rate = kokoro.create(text, voice=voice, speed=speed, lang=lang)
        pcm = (np.clip(np.asarray(samples, dtype=np.float32), -1.0, 1.0) * 32767.0).astype("<i2")
        os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
        tmp = out + ".part"
        with wave.open(tmp, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(int(rate))
            w.writeframes(pcm.tobytes())
        os.replace(tmp, out)
        print(json.dumps({"out": out, "seconds": round(len(pcm) / float(rate), 2)}))
        return 0
    except Exception as exc:  # report to the caller, never traceback-only
        print(json.dumps({"error": f"{type(exc).__name__}: {exc}"}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
