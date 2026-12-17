# reentry-brief

A Claude Code mod that speaks a **re-entry briefing** when you come back to a session. One cheap model call (Haiku by default) reads the conversation, finds every question or decision still waiting on you, expands shorthand such as "D2" into what it is, and writes a short spoken script plus a catch-up of what happened meanwhile. [Kokoro](https://github.com/thewh1teagle/kokoro-onnx) (a local text-to-speech model) reads it aloud, so you can walk back to your desk and hear what needs you.

## Requirements

- **macOS.** Playback uses `afplay`. On other systems `/reentry` explains this and does nothing else.
- **Claude Code 2.1.275 or later** (the first version whose `/plugin install ... --marketplace` line installs a mod with hooks and function-hooks; checked with `claude plugin validate`).
- **Voice setup** (once, see below): a Python 3.10 to 3.13 venv with `kokoro-onnx`, and the Kokoro model files. Without them the mod still works, using the macOS system voice, and tells you to run `/reentry setup`.
- **ffmpeg** is optional: it provides the speed presets above 1x. Without it playback stays at 1x.
- Optional: rex terminal integration for focus detection and keyboard control (see below).

### Disk and network

| what | size | where |
| --- | --- | --- |
| Python venv with kokoro-onnx, onnxruntime, numpy, phonemizer, espeakng-loader | about 170 MB | `~/.cache/reentry-brief/venv/` |
| Kokoro model `kokoro-v1.0.onnx` | 325,532,387 bytes | `~/.cache/reentry-brief/models/` |
| Kokoro voices `voices-v1.0.bin` | 28,214,398 bytes | `~/.cache/reentry-brief/models/` |
| ffmpeg (optional, via Homebrew, with its dependencies) | about 135 MB | Homebrew's prefix |
| Rendered clips (items, follow-up answers and resume tails) | about 1 MB per briefing (Opus; about 10 MB as WAV when ffmpeg cannot encode Opus); deleted after 7 days, or when a session passes 10 briefings | the plugin's data folder |

The models (353 MB together) are downloaded once from `https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/`, the Python packages from PyPI. After that, speech is rendered entirely on your machine.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install reentry-brief --marketplace so0k/reentry-brief
```

Answer `y` to add the marketplace and choose a scope. Claude Code then opens the plugin's options screen: press Esc to leave it and keep the defaults. You can change them later (see [/config options](#config-options)). If `/reentry` is not recognised in a session that was already open, run `/reload-plugins` there.

From a shell: `claude plugin install reentry-brief --marketplace so0k/reentry-brief`.

Then set up the voice (next two sections) and run `/reentry setup` to verify.

## Set it up with Claude Code

Paste this into a Claude Code session. It makes Claude check what you already have (read-only), explain what will be installed, and wait for your yes before it changes anything.

```text
I want to set up the "reentry-brief" Claude Code plugin (https://github.com/so0k/reentry-brief), a spoken re-entry briefing for Claude Code sessions. Please do this in two phases.

PHASE 1: do NOT install, download or change anything yet. First run read-only checks for what is already on this Mac:
- macOS (uname -s), and a Python 3.10 to 3.13 (python3.12, python3.11, python3.13, python3.10 or python3, on PATH or in /opt/homebrew/bin or /usr/local/bin).
- ffmpeg (on PATH, /opt/homebrew/bin or /usr/local/bin).
- An existing setup in ~/.cache/reentry-brief (venv, models), and the Kokoro model files in ~/.cache/kokoro-onnx from another tool: kokoro-v1.0.onnx must be 325,532,387 bytes and voices-v1.0.bin 28,214,398 bytes.
- The plugin itself (claude plugin list).
Then tell me what you found, what will be installed, and what can be skipped because it is already here. If no suitable Python was found, say so and stop. The full list, before skipping anything:
- A Python virtual environment at ~/.cache/reentry-brief/venv containing kokoro-onnx 0.6.1 and its dependencies (onnxruntime, numpy, phonemizer, espeakng-loader), about 170 MB, installed from PyPI. It needs Python 3.10 to 3.13 already on this Mac (I will not install Python for you).
- The Kokoro text-to-speech model and voices, about 353 MB (325,532,387 + 28,214,398 bytes), downloaded from https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx and .../voices-v1.0.bin into ~/.cache/reentry-brief/models/, and verified against pinned SHA-256 hashes.
- Optional, only if I agree separately: ffmpeg via Homebrew (brew install ffmpeg, about 135 MB with dependencies) for speed presets above 1x.
- The plugin itself, installed with: /plugin install reentry-brief --marketplace so0k/reentry-brief
How long it typically takes: about 2 to 10 minutes, mostly the downloads, depending on my network.
Where data goes: everything voice-related stays under ~/.cache/reentry-brief, plus the plugin's own folder managed by Claude Code. Playback is macOS only (afplay). At run time, each briefing sends the session transcript text to my Claude model (Haiku by default) through my normal Claude Code access; the audio is rendered locally (unless I switch to the optional Fish Audio voice).
Licences: kokoro-onnx is MIT; phonemizer is GPL-3 (installed into the venv, not bundled in the plugin); the Kokoro model is Apache-2.0 per upstream (please say that this is as stated by upstream, not something you verified); the plugin is MIT.
Then ask: "Proceed? (yes/no)" and stop until I answer.

PHASE 2: only after I answer yes:
1. Get setup.sh from the repository: clone https://github.com/so0k/reentry-brief into a temporary folder (or read setup.sh from the repo), and SHOW me its contents before running it.
2. If both model files are in ~/.cache/kokoro-onnx with the right sizes and not yet in ~/.cache/reentry-brief/models, copy them there so the download is skipped (setup.sh still verifies their SHA-256). Run `sh setup.sh --dry-run` and show me the plan, then run `sh setup.sh` (it is idempotent and resumes interrupted downloads). Report any failure plainly; do not work around a failed SHA-256 check.
3. Install the plugin, unless it is already installed. /plugin is interactive, so either run `claude plugin install reentry-brief --marketplace so0k/reentry-brief` from a shell if that works here, or tell me to type `/plugin install reentry-brief --marketplace so0k/reentry-brief` myself. If I type it, tell me that an options screen opens afterwards and that pressing Esc keeps the defaults.
4. If ffmpeg is not installed, offer `brew install ffmpeg` as a separate question and run it only if I say yes. Never install Homebrew packages without asking.
5. Finish by telling me to run `/reload-plugins` if `/reentry` is not recognised, then `/reentry setup` to verify the setup and `/reentry` to try the briefing, and tell me how to remove everything later (`sh setup.sh --uninstall` and `/plugin uninstall reentry-brief`).
```

## Manual setup

```sh
git clone https://github.com/so0k/reentry-brief
cd reentry-brief
sh setup.sh --dry-run   # prints the plan: what, sizes, where; changes nothing
sh setup.sh             # venv + models into ~/.cache/reentry-brief (idempotent, resumable)
brew install ffmpeg     # optional, for the speed presets
```

`setup.sh` needs macOS and a Python 3.10 to 3.13 (it prefers `python3.12` and `python3.11`, also looks in `/opt/homebrew/bin` and `/usr/local/bin`; install one with `brew install python@3.12` if needed). It pins `kokoro-onnx==0.6.1`, downloads the two model files with `curl` (resumable) and verifies their SHA-256:

| file | SHA-256 |
| --- | --- |
| `kokoro-v1.0.onnx` | `7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5` |
| `voices-v1.0.bin` | `bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d` |

It never installs Homebrew packages. Already have the models in `~/.cache/kokoro-onnx/` (from another Kokoro tool)? The mod falls back to that folder, so only the venv is needed. To use your own Python, set the `pythonPath` option instead.

Check the result any time with `/reentry setup`: it lists Python and `kokoro_onnx`, both model files with their expected sizes, and ffmpeg, and says what is missing.

## Usage

- `/reentry` (or `ctrl+x v`): play the briefing now. If the session moved on since the newest briefing (or that one is a fallback written without the model), a new one is written first and the command says "Writing a new briefing..."; otherwise the newest is played again with no model call and it says "Reopening the 14:32 briefing (nothing new since).". `/reentry stop` stops it. `/reentry show` (or `/reentry open`) reopens the pane on the newest stored briefing, ready where you left it, without writing a briefing or playing anything (with none stored: "No briefing yet: run /reentry."); use it after `q` closed the pane. `/reentry setup` checks the voice setup. `/reentry voice` says which voice is in use and switches it (see Fish Audio voice below). Any other word after `/reentry` answers with the usage instead of writing a briefing. `/reentry ask <question>` asks the briefer a follow-up; a bare `/reentry ask` opens the ask dialog (see below). (Claude Code ships its own `/brief`, which a mod may not take, hence the name.)
- When you return (terminal focus regained, or rex focus polled as a fallback) after Claude did work, a band and toast offer the briefing; set `autoPlay` to play at once.
- If the voice is not set up, the first `/reentry` toasts "Voice not set up: run /reentry setup" once and speaks with the macOS system voice meanwhile.
- No repeats: each briefing records what you took in of it (an item played to its end, or shown as the pane's current item for 5 seconds while the terminal has focus; the headline counts whenever an item was read). The next briefing gets those parts, plus any follow-ups you asked, as "already heard", with the row where that briefing stopped: its catch-up covers only what is new, its headline says what changed, and a question you already heard and that has not changed is a one- or two-sentence reminder. A question you never got to is still read in full.
- Questions are read in this order: questions on an open dialog first, then the oldest carried-over ones, then newer ones, then "what happened meanwhile".
- Carry-over: a question stays open until a LATER prompt of yours addressed it, or Claude reported it settled. If you answered a different question and moved on, it is read again with its age ("first raised three check-ins ago, still unanswered"). For each question the pane shows the full original message where it was first stated, as markdown. It is read on demand from the session transcript by the row's uuid (cached in memory, never stored); if that row cannot be found the stored excerpt is shown instead. A table too wide for the pane is shown as a list, one `Header: value` line per cell.

## Pane, keys and history

The pane body (headline, item list, the item's script and, for a question, where it was first asked) scrolls. While Kokoro reads the briefing, the sentence you are hearing is drawn in the theme's accent color (an item of one sentence too), and it stays marked while paused; the text and its wrapping do not move. Items read whole (Fish Audio), follow-up answers and messages read with `t` are not marked. The header `Briefing 2/5 · 14:32 · item 3/6` and one centered row of icon buttons (the rate is shown between 🔽 and 🔼) are pinned at the bottom of the pane, right above the prompt (the body is the pane's one `overflowY="scroll"` Box; what is stacked below it stays put). The buttons are cards (a Button that holds a Box draws no `[ ]` brackets, only one column at its left), so the whole row, rate included, is 52 columns at 1.5× (53 at 1.25× and 1.75×, 50 at 1× and 2×) and stays on one line in a pane that wide. The hotkeys are not drawn on the buttons; `?` names each. Keys work while the pane has focus:

| key | icon | action |
| --- | --- | --- |
| `[` | ⏮ | older briefing (dimmed at the oldest) |
| `]` | ⏭ | newer briefing (dimmed at the newest) |
| `p` | ◀ | previous item or follow-up (from item 1 to the last follow-up) |
| `n` | ▶ | next item or follow-up (after the last item come the follow-ups, then item 1 again) |
| `s` | ⏯ | play / pause (an item or a follow-up) |
| `r` | 🔁 | replay the item or follow-up |
| `-` | 🔽 | slower (stops at 1×); the current rate is shown between 🔽 and 🔼 |
| `=` | 🔼 | faster (wraps 2× back to 1×) |
| `o` | 📍 | scroll the transcript to where the question was first raised (questions with an origin only) |
| `t` | 🔊 | read the original message shown for the question aloud; press again to stop (questions with text to read only) |
| `a` | 💬 | ask the briefer: opens a dialog with two presets ("Explain the current item in more detail", "What changed since my last prompt?"); type your own question under Other |
| `l` | | read the follow-up you are on aloud; on an item, go to the newest answered follow-up and read it (shown once there is an answer) |
| `y` | | add the follow-up you are on (on an item: the newest answer) to your prompt draft (shown once there is an answer) |
| `q` | ✖ | close (Escape also closes; closing by any route stops playback) |
| `?` | ? | toggle the help panel (keys, presets, strip, `/reentry`) |

Reading the original message (`t`): the pane reads, word for word and with no model call, the message it shows under "First asked" (the transcript row, or the stored excerpt when that row cannot be found). It is read in parts of roughly 400 characters, split at paragraphs and sentence ends, at the current speed and with the same voice and fallbacks as the briefing. Fenced code blocks and tables are not read; "Code block skipped." or "Table skipped." is said in their place, and a link is read as its text (a bare URL as "link"). While it reads, the header ends with `· reading 2/7`; `n` and `p` move by part (`n` on the last part ends the reading, `p` on the first restarts it), `r` repeats the part, `s` pauses and resumes it, and `-` and `=` change the rate from where you are. `t` again, closing the pane, or changing briefing stops it. When the last part ends, the briefing is back at the same question and does not go on to the next item.

Asking the briefer (`a`, 💬, `/reentry ask` for the dialog, or `/reentry ask <question>`). Pane hotkeys only work while the pane holds the keyboard: Claude Code gives it to the pane only while your prompt is empty (or after ctrl+x tab, or a click), so with a draft in the prompt use `/reentry ask`. (0.7.0 also had a text field under the buttons; it could not get the keyboard while the prompt held a draft, so it is gone.) The dialog is the engine's own AskUserQuestion; the plugin does not brief it as one of Claude's questions. Each ask is one model call with the same model and effort as the briefing, and the same limits (up to 32,000 tokens and 4 minutes; 64,000 tokens and 9 minutes at `xhigh` or `max`). It gets the conversation (the same digest as the briefing: your prompts and Claude's prose, no tool calls or output), the briefing you are viewing and the earlier follow-ups on it. Each answer becomes a follow-up of the briefing: a position after its last item (see Follow-ups below), shown with what the call used (`context 52k tokens (48k cached) · 210 out`). When it arrives while nothing plays and you are viewing that briefing, the pane goes to it and reads it aloud; otherwise it says "Answer ready: l reads it aloud". The conversation goes first in the prompt as its own cached block, so a second question within five minutes reads it from the prompt cache. Answers are kept on their briefing (the newest 10, 3000 characters each in the store: a longer answer is shown and read whole in the session, but after a reload only its first 3000 characters are left) and count as heard for the next briefing. `y` appends the follow-up you are on (else the newest answer) to your prompt as a note, so a decision can go back to the main session together with whatever you type there. The pane header line under the headline also shows what the briefing call itself used (`briefer context 61k tokens · 640 out`).

Follow-ups: the answers of a briefing (oldest first) are positions after its last item, in one ring with the items: `n` on the last item goes to follow-up 1, on through the follow-ups, then back to item 1; `p` on item 1 goes to the last follow-up, and on follow-up 1 to the last item. (With no follow-ups `n` on the last item replays it and `p` on item 1 stays, as before.) The item list shows them as `Q1. ...`, `Q2. ...` under the items, the current one marked like an item, and the header ends with `· follow-up 1/2` instead of `· item 3/6`. On a follow-up the body shows its question, answer and usage. Moving to a follow-up while something plays reads it aloud; while paused or ready it is only selected (`s` reads it). `s`, `r`, the speed keys and resume work on a follow-up as on an item; a long answer is played in parts of about 400 characters, but `n` and `p` move on through the ring, not through the parts. Follow-ups belong to the whole briefing, not to the item you were on when you asked, and they never count as heard items (the briefing's next run still gets them as asked questions). The position is the status index (`index >= items` is a follow-up), so it survives a hot reload.

The Button API has no tooltip prop, so the help panel is where each icon is named. n/p/r/s and the speed keys act on the viewed briefing.

When your prompt grows or shrinks by a row (typing past the line, a newline, a clear or submit), the docked pane is drawn again so its pinned controls row sits at the pane's new bottom; typing within a line redraws nothing.

### Toasts

Every toast the mod can show:

| toast | when |
| --- | --- |
| `Re-entry briefing ready: <n> waiting on you. ctrl+x v to play.` | you came back after Claude worked, a briefing is ready and `autoPlay` is off |
| `Voice not set up: run /reentry setup` | once per load, the first time the system voice stands in because the venv or models are missing |
| `Fish Audio failed (<reason>); using Kokoro.` | once per load or switch, when a Fish Audio request fails |
| `Kokoro failed; using the system voice.` | once per load, the first time the system voice stands in although the setup is there |
| `ffmpeg could not encode Opus (libopus); keeping clips as WAV, which take about ten times the space.` | once per load, when ffmpeg cannot encode Opus (clips and tails stay WAV) |
| `ffmpeg could not change the speed (<path>); playing at 1x. Install ffmpeg or set its path in the plugin options.` | once per load, when a speed stretch fails (not after the Opus toast) |
| `ffmpeg could not resume mid-item; restarting the item at the new speed.` | once per load, when the tail for a resume or speed change cannot be cut |
| `Nothing to read for this question.` | `t` on a question whose message has nothing readable (only symbols) |
| `No briefing to ask about yet: run /reentry first.` | `a`, `/reentry ask` with no briefing |
| `No answer to read yet: press a to ask the briefer.` | `l` with no answered follow-up |
| `No answer to add yet: ask the briefer first (a).` | `y` with no answered follow-up |
| `Answer added to your prompt.` | `y` added the note |
| `Could not write to the prompt.` | `y` could not fill the prompt |
| `That message is not on screen right now (scroll up once, then try again).` | `o` (📍 or a strip press) when the question's row is not drawn |
| `Could not scroll: <reason>` / `Could not scroll to that message.` | `o` when Claude Code refused or failed the scroll |

### History (last 10)

- Every computed briefing (id, `createdAt`, headline, items) is kept, newest last, capped at 10. A recompute whose freshness key equals the newest entry's replaces it (no duplicate).
- Persisted in `$.store` under `history:<session id>` (so `claude --resume` finds it): a JSON array of at most 10 briefings, no audio, `excerpt` capped at 600 characters each; a few KB per briefing (the whole store is capped at 4 MiB across sessions, so if a write is refused the oldest half is dropped and the write retried). Hot reloads keep it in the `history` atom.
- `[`/`]` switch the viewed briefing (playback stops; the item index restarts at 1). Playing an older briefing reuses its clips on disk (names carry the briefing id) and synthesizes only the missing ones.
- A briefing that falls out of the 10 has its clip files (base and `x<rate>` variants) deleted from the clips dir.
- Clips older than 7 days are deleted when a session starts, whichever session made them. The briefing text is kept, and replaying such a briefing renders its audio again (locally, no model call).
- A new auto or `/reentry` briefing switches the view to the newest.

## Dialog behaviour (AskUserQuestion)

- The mod records every `AskUserQuestion` call (the call itself is never delayed or changed). The open dialog's questions go to the summarizer, which matches them to where they were first raised.
- If you come back while the session is waiting on that dialog, the briefing opens and plays at once with the dialog questions first (`autoPlayOnDialog`, default on).
- A strip is drawn above the dialog: one status line (phase, item position, rate such as `1.5×`, title) and one row of five icon buttons: ◀ ▶ ⏯ 🔽 🔼 (prev, next, play/pause, slower, faster; 28 columns, flush). The terminal skips a tree of more than 12 rows around a dialog (counted at 40 columns, the engine's own node inside, each Button counted as a row), and it did so even for a one-question dialog, so the strip is held to a fixed budget: one status line truncated to 30 characters plus at most five buttons, whatever the dialog holds. Replay and origin are in the pane (and `reentry-ctl.sh replay`). Hotkeys do not fire while a dialog is open (Claude Code holds the keyboard), so these buttons are click-only. Use `reentry-ctl.sh` (below) to drive playback from the keyboard while a dialog is open.
- Scroll-to-origin works only when the first-statement row is on screen's message list (the mod matches by the message text it saw drawn) and only on a press of yours; otherwise it says so in a toast.

## /config options

| option | default | meaning |
| --- | --- | --- |
| `model` | `haiku` | summarizer model (`haiku` or `sonnet`), for the briefing and follow-up questions |
| `effort` | `default` | how hard the summarizer thinks, for the briefing and follow-up questions: `default` (no effort sent: the model's own, medium for Haiku and high for Sonnet), `low`, `medium`, `high`, `xhigh` or `max`. More effort is slower and spends more tokens. A model that takes no effort ignores it |
| `pythonPath` | empty (auto) | interpreter with `kokoro_onnx` and `numpy`. Empty: `~/.cache/reentry-brief/venv/bin/python` if it exists, else `python3` |
| `voice` | `am_michael` | Kokoro voice |
| `voiceEngine` | `kokoro` | `kokoro` (this Mac) or `fish` (Fish Audio, see below). `/reentry voice` overrides it |
| `fishApiKey` | empty | Fish Audio API key, kept in the macOS Keychain by Claude Code. Empty: the Keychain item `fish-api-key` |
| `fishVoice` | a Fish Audio sample voice | Fish Audio voice id (`reference_id`) |
| `fishModel` | `s3-pro-free` | `s3-pro-free` (no charge, fair-use limits) or `s3-pro` (billed) |
| `speed` | `1.5` | initial rate; one of the presets 1, 1.25, 1.5, 1.75, 2 (anything else snaps to the nearest, so an old 1.4 or 1.6 becomes 1.5) |
| `ffmpegPath` | empty (auto) | ffmpeg used for the time-stretch. Empty: `ffmpeg` on PATH, then `/opt/homebrew/bin/ffmpeg`, `/usr/local/bin/ffmpeg`. If it fails or is missing the 1× clip plays and a toast says so once |
| `autoPlay` | off | on return with an unheard briefing: play at once (off: band + toast) |
| `autoPlayOnDialog` | on | on return while an AskUserQuestion dialog waits: play at once, dialog first |
| `maxDigestChars` | 300000 | cap on conversation text sent to the summarizer (newest kept) |

## Fish Audio voice (optional)

`/reentry voice fish` renders speech with [Fish Audio](https://fish.audio) instead of Kokoro with the `fishModel` option's model (`s3-pro-free` by default), `/reentry voice fish s3-pro` uses the billed `s3-pro` model (`/reentry voice fish s3-pro-free` the free one), `/reentry voice kokoro` switches back, and `/reentry voice` says which is in use and how long the last clips took. The choice (engine and model) is kept across sessions and wins over the options. Fish Audio renders and plays each item whole (one request per item). It needs an API key: set the `fishApiKey` option, or add a Keychain item (it prompts for the key, so the key stays out of your shell history):

```
security add-generic-password -a "$USER" -s fish-api-key -w
```

The text being spoken is sent to `api.fish.audio`. If a request fails, Kokoro renders that item and a toast says why; after two failures in a row Fish is not asked again until a reload or `/reentry voice fish`.

## Speech pipeline and speed

- The Kokoro server holds over 1 GB while loaded, in each session that uses it. It exits after 60 seconds without a request and starts again for the next one (about half a second).

- Kokoro renders and plays an item sentence by sentence (a sentence of fewer than 25 characters goes with its neighbour; it cuts only where a capital or a digit follows the stop, so "e.g. this" and "0.7.0" stay whole), so a long item starts as soon as its first sentence is rendered instead of after the whole item. A briefing whose items are all one sentence is played the same way, one sentence per item. Follow-up answers are read the same way. The next two sentences are rendered while one plays. afplay takes about 0.9 s longer than the clip it plays, so each sentence starts one clip length after the one before started (the length is read from the clip's header) and the two plays overlap for that moment; between items a 0.35 s pause is added. Pause, `n`, `p`, a speed change and `q` stop both plays. A resume or speed change carries on in the sentence it stopped in. An item counts as heard after its last sentence. Sentence clips are cached as items of their own (`<id>-s-<n>-...`). Fish Audio reads whole items, and so does `t`.
- Each Kokoro clip is rendered once, at 1×, to WAV; ffmpeg encodes it to Opus at 32 kb/s in an MP4 container (`<id>-<n>-base-<voice>-<hash>.m4a`, about a tenth of the WAV) and the WAV is deleted. Opus in Ogg is not used: afplay stops it early. A WAV of the same name left by an earlier version is encoded instead of rendered again. If ffmpeg cannot encode Opus (no libopus), the WAV is kept and a toast says so once. The other rates are ffmpeg `atempo` stretches of that clip (`<id>-<n>-x1.5-<voice>-<hash>.m4a`, about 0.1 s each), cached beside it. Presets: 1, 1.25, 1.5, 1.75, 2. `=` steps up and wraps 2 → 1; `-` steps down and stops at 1. The same goes for the strip buttons and `reentry-ctl.sh faster|slower`. Changing speed carries on from where you are in the current item (a quarter second before, so no word is lost) at the new rate; if ffmpeg cannot cut that tail, the item restarts at the new rate and a toast says so once. The tail is cut as WAV (its header says how much is left), then encoded to Opus like a full clip (`<id>-<n>-tail.m4a`, the WAV deleted); without libopus it stays WAV. The next item is prefetched (base and current-rate clip).
- A saved speed survives a hot reload (snapped to a preset); a rate equal to the untouched default (1.5, or 1.4 from older versions) yields to the configured `speed`.
- The rate is shown in the pane between 🔽 and 🔼, in the band, and in the dialog strip's status line.
- `tts/kokoro_server.py` is one persistent Kokoro process (model loaded once, about 3 s saved per clip). The mod starts it lazily with `$.process.open`, sends one JSON request line per clip (`{id, text, voice, lang, out}`), and matches the reply lines (`{id, out, seconds}` or `{id, error}`) by id. Requests go out one at a time, and one nobody needs any more (playback moved on or stopped) is never sent. The process ends with the session or a reload and is restarted on demand after a crash. If it cannot run, the one-shot `tts/synth.py` is used, and then the system voice as the last resort.

## Keyboard control from outside: reentry-ctl and rex (optional)

Everything above works without rex. If you use the rex terminal, the mod also reads rex's focus state and can be driven from rex keybindings. The mod polls a control file every 300 ms: `~/.cache/reentry-brief/control/<rex block id>` (the session id outside rex). Each line is a command (`play next prev replay faster slower stop toggle`); the mod reads the file and deletes it. `tts/reentry-ctl.sh <command>` writes it for the focused rex block (override with `REENTRY_BLOCK`). It needs `rex` and `jq` (or `python3`).

```sh
/path/to/reentry-brief/tts/reentry-ctl.sh next
```

(Use the folder you cloned the repository to, or the plugin's install folder.) Example rex keybindings, to add to your own rex config (this plugin never edits it):

```lua
local ctl = "/path/to/reentry-brief/tts/reentry-ctl.sh"
local function brief(cmd)
  return function(ctx, args)
    local r, err = rex.exec{ ctl, cmd }
    if r == nil then error(err, 0) end
  end
end
rex.action{ name = "brief_next", title = "Briefing: next", run = brief("next") }
rex.action{ name = "brief_prev", title = "Briefing: previous", run = brief("prev") }
rex.action{ name = "brief_stop", title = "Briefing: stop", run = brief("stop") }
rex.bind("shift+cmd+n", "brief_next")
rex.bind("shift+cmd+p", "brief_prev")
rex.bind("shift+cmd+s", "brief_stop")
```

(The Lua snippet follows the rex docs but is untested here.)

## Cost

Each follow-up question is one more call over the same digest (cheaper when a second question reuses the prompt cache); the pane shows its tokens. One cheap model call per away-turn: the briefing is computed once when Claude goes idle while you are away (or when you run `/reentry` after the conversation moved on) and reused while it has not moved on. With `haiku` at the default effort that is a few cents on a long session; `sonnet` costs more, and so does a higher `effort` (the model may think longer and write more, all billed as output tokens). Each call may write up to 32,000 tokens (64,000 at `xhigh` or `max`); that is a ceiling, not what a call usually spends. Nothing is called while you are present, and re-playing or skipping reuses the cached briefing.

## Privacy

- Each briefing makes **one** model call (`$.model.complete`), and each follow-up question one more, through your own Claude Code model access, with the model you choose (`haiku` by default). The conversation text (newest first, capped by `maxDigestChars`) is sent to that model as the prompt, exactly as if you had typed it into the session. Apart from the optional Fish Audio voice below, the plugin makes no other network request and talks to no server of its own.
- Speech is rendered locally by Kokoro by default, and nothing is uploaded. With the Fish Audio voice on, every text read aloud (briefings, answers, and original messages read with `t`) is sent to `api.fish.audio`; Fish Audio's own terms cover what happens to it there.
- The only downloads are the one-time ones from `setup.sh` (PyPI, GitHub releases).

## Troubleshooting

- **"Voice not set up: run /reentry setup"**: run `/reentry setup`; it names what is missing. Then `sh setup.sh`, and run `/reentry` again (no restart needed).
- **The system voice speaks instead of Kokoro**: the same cause, or the Kokoro server failed to start. `/reentry setup` shows whether `kokoro_onnx` imports with the interpreter in use.
- **Playback stays at 1x**: ffmpeg is missing or failed (a toast says so once). `brew install ffmpeg`, or set `ffmpegPath`.
- **Nothing happens, "needs macOS"**: playback is macOS only.
- **`/brief`**: that is Claude Code's own command; this plugin's is `/reentry`.
- **Python 3.14 or older than 3.10**: `setup.sh` refuses it (kokoro-onnx's dependencies); use `brew install python@3.12`.
- **"summary unavailable"**: the briefer call gave nothing usable, so the briefing reads the last thing Claude said instead. The pane's status line says why, for example `summary unavailable: API error 529 (overloaded)` or `summary unavailable: the answer looks cut off (32,000 tokens out)` ("looks cut off" is a guess: the reply opens a JSON object that never closes; the API gives no stop reason). The reason is not read aloud. After later briefings, step back to it with `[`, or open the store file `~/.claude/plugins/store/reentry-brief_*.json`: the `history:<session id>` entries with `isFallback: true` carry a `failure` record (kind, HTTP status and error class, the four token counts, whether the schema was applied, resolved model, the effort asked for (absent at `default`), maxTokens sent, duration, reply and digest length in characters). For a reply that is not valid JSON it also keeps the reply's last 200 characters (`tail`), so a cut-off can be recognised; that text stays in the local store only. The briefing call may write up to 32,000 tokens and is given 4 minutes (64,000 tokens and 9 minutes at `xhigh` or `max` effort, under the ten minutes after which a provider ends such a request); a call that runs past its time is `aborted`. With `claude --debug` one `summary unavailable: kind=...` line (numbers only, no conversation text) goes to the debug log.

## Uninstall

```sh
sh setup.sh --uninstall   # removes ~/.cache/reentry-brief (venv, models, control files)
```

and in Claude Code `/plugin uninstall reentry-brief`. Homebrew's ffmpeg is yours to keep or `brew uninstall ffmpeg`.

## Development

`claude plugin validate .` and `claude plugin test .` run from the repository root (the repository root is the plugin folder). The engine writes typings into `.claude-plugin/types/` (git-ignored). To try changes live: `claude --plugin-dir .`.

## Licences

This plugin is MIT (see `LICENSE`). It installs, but does not bundle: [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx) (MIT), onnxruntime, numpy, [phonemizer](https://github.com/bootphon/phonemizer) (GPL-3, installed into your venv by pip) and espeakng-loader (which carries espeak-ng, GPL-3), and the Kokoro model and voices (Apache-2.0, as stated by upstream; check the upstream repository for the terms that apply to you).
