#!/usr/bin/env bash
# Generate fictional speech and timing references locally on macOS.
set -euo pipefail

OUT="${1:-call.wav}"
BASE="${OUT%.*}"
REFERENCE="${BASE}.reference.txt"
SPEAKERS="${BASE}.speakers.tsv"
AGENT_VOICE="${AGENT_VOICE:-Samantha}"
CUSTOMER_VOICE="${CUSTOMER_VOICE:-Alex}"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# speaker|text
LINES=(
  "agent|Hello, this is Avery Lane at the example service desk. Who am I speaking with?"
  "customer|My name is Riley Reed. I am calling about a renewal reminder."
  "agent|Thanks Riley. Which number should I use to call you back?"
  "customer|Please use two zero two, five five five, zero one four seven."
  "agent|Thanks. I can call on Friday morning to review the options."
  "customer|Friday works. Thank you, Avery."
)

echo "Synthesising ${#LINES[@]} lines"

CONCAT="$WORK/concat.txt"
: > "$CONCAT"
: > "$REFERENCE"
printf '# start_seconds\tend_seconds\tspeaker\n' > "$SPEAKERS"

i=0
offset="0.000"
for entry in "${LINES[@]}"; do
  speaker="${entry%%|*}"
  text="${entry#*|}"
  voice="$AGENT_VOICE"
  [ "$speaker" = "customer" ] && voice="$CUSTOMER_VOICE"

  say -v "$voice" -o "$WORK/line_$i.aiff" "$text"
  ffmpeg -loglevel error -y -i "$WORK/line_$i.aiff" -ar 16000 -ac 1 "$WORK/line_$i.wav"
  line_duration=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$WORK/line_$i.wav")
  end=$(awk -v start="$offset" -v duration="$line_duration" 'BEGIN { printf "%.3f", start + duration }')
  role="Agent"
  [ "$speaker" = "customer" ] && role="Customer"
  printf '%s\t%s\t%s\n' "$offset" "$end" "$role" >> "$SPEAKERS"
  printf '%s\n' "$text" >> "$REFERENCE"
  offset=$(awk -v end="$end" 'BEGIN { printf "%.3f", end + 0.4 }')

  # A short pause between turns, so the diarizer sees a boundary.
  ffmpeg -loglevel error -y -f lavfi -i "anullsrc=r=16000:cl=mono" -t 0.4 "$WORK/pause_$i.wav"

  echo "file 'line_$i.wav'"  >> "$CONCAT"
  echo "file 'pause_$i.wav'" >> "$CONCAT"
  i=$((i + 1))
done

ffmpeg -loglevel error -y -f concat -safe 0 -i "$CONCAT" -c copy "$OUT"

duration=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT")
echo "Wrote $OUT (${duration%.*}s, mono, 16kHz)"
echo "Wrote $REFERENCE (WER/entity reference)"
echo "Wrote $SPEAKERS (time-labelled speaker reference)"
echo
echo "Expected extraction:"
echo "  agent_name             Avery Lane"
echo "  customer_name          Riley Reed"
echo "  customer_phone_number  +12025550147 (E.164)"
