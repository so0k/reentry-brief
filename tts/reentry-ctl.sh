#!/bin/sh
# reentry-ctl.sh <play|next|prev|replay|faster|slower|stop|toggle>
# Sends a command to the reentry-brief mod of the FOCUSED rex block (or of the block
# named by REENTRY_BLOCK). The mod polls ~/.cache/reentry-brief/control/<block id>
# every 300 ms, reads the command and deletes the file.
set -eu

cmd="${1:-}"
case "$cmd" in
  play|next|prev|replay|faster|slower|stop|toggle) ;;
  *) echo "usage: $0 play|next|prev|replay|faster|slower|stop|toggle" >&2; exit 2 ;;
esac

dir="${HOME}/.cache/reentry-brief/control"
block="${REENTRY_BLOCK:-}"

if [ -z "$block" ]; then
  json="$(rex session inspect --json 2>/dev/null)" || { echo "reentry-ctl: rex session inspect failed" >&2; exit 1; }
  if command -v jq >/dev/null 2>&1; then
    block="$(printf '%s' "$json" | jq -r '. as $r | [$r.windows[]? | select(.window_id == $r.active_window_id) | .focused_block_id][0] // empty')"
  else
    block="$(printf '%s' "$json" | python3 -c 'import json,sys
r=json.load(sys.stdin)
for w in r.get("windows",[]):
    if w.get("window_id")==r.get("active_window_id"):
        print(w.get("focused_block_id") or ""); break')"
  fi
fi

[ -n "$block" ] || { echo "reentry-ctl: no focused block found" >&2; exit 1; }
case "$block" in
  *[!A-Za-z0-9:_.-]*) echo "reentry-ctl: odd block id: $block" >&2; exit 1 ;;
esac

mkdir -p "$dir"
# Append: two quick taps before the 300 ms poll both count.
printf '%s\n' "$cmd" >> "$dir/$block"
