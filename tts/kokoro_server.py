#!/usr/bin/env python3
"""Persistent Kokoro TTS server.

Loads the model once, then reads one JSON request per stdin line:
    {"id": ..., "text": ..., "voice": ..., "lang": ..., "out": ...}
Speech is always rendered at speed 1.0 (the mod time-stretches with ffmpeg).
Each WAV is written atomically (out.part, then os.replace) and one JSON line is
printed per request, flushed at once:
    {"id": ..., "out": ..., "seconds": ...}   or   {"id": ..., "error": "..."}
Exits on EOF (the mod closes stdin / ends the process at reload or session end).
"""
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

# Replies go to the real stdout; anything libraries print is sent to stderr.
REPLY = sys.stdout
sys.stdout = sys.stderr


def reply(obj: dict) -> None:
    REPLY.write(json.dumps(obj) + "\n")
    REPLY.flush()


def main() -> int:
    try:
        import numpy as np
        from kokoro_onnx import Kokoro

        kokoro = Kokoro(MODEL, VOICES)
    except Exception as exc:
        reply({"id": "", "error": f"load failed: {type(exc).__name__}: {exc}"})
        return 1

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        rid = ""
        try:
            req = json.loads(line)
            rid = str(req.get("id", ""))
            text = str(req["text"]).strip()
            out = str(req["out"])
            voice = str(req.get("voice") or "am_michael")
            lang = str(req.get("lang") or "en-us")
            if not text:
                raise ValueError("empty text")
            samples, rate = kokoro.create(text, voice=voice, speed=1.0, lang=lang)
            pcm = (np.clip(np.asarray(samples, dtype=np.float32), -1.0, 1.0) * 32767.0).astype("<i2")
            os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
            tmp = out + ".part"
            with wave.open(tmp, "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(int(rate))
                w.writeframes(pcm.tobytes())
            os.replace(tmp, out)
            reply({"id": rid, "out": out, "seconds": round(len(pcm) / float(rate), 2)})
        except Exception as exc:  # one bad request must not end the server
            reply({"id": rid, "error": f"{type(exc).__name__}: {exc}"})
    return 0


if __name__ == "__main__":
    sys.exit(main())
