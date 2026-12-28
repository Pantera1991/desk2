#!/bin/bash
# Przepisuje wygenerowane nagrania TTS dwoma silnikami rozpoznawania mowy (jak w docs/badania/tinyasr.md):
#   1. Whisper Large v3 Turbo INT8 (pliki z folderu voice Deska)
#   2. TinyASR pl-cs-sk z listą słów Deska
# Czasów STT nie bierzemy — uruchamiamy po 3 tory naraz z niskim priorytetem (nice 10),
# żeby 5 silników x 3 warianty policzyło się sprawnie na 18 rdzeniach.
#
# Użycie: bash ocen_stt.sh <folder_proby> <silnik1> [silnik2 ...]
set -euo pipefail

P=$1
shift
TINY_PROBE=/Volumes/agents/build/tinyasr-proba
VOICE_DIR="$HOME/Library/Application Support/desk/voice"
OUT="$P/wyniki/stt"
mkdir -p "$OUT"

HINTS="$P/listy/podpowiedzi.txt"
printf '%s' "commit, branch, worktree, Codex, push, main, merge, Vitest, diff, rebase, pull request, GitHub, Claude, Opus, deploy, dev, endpoint, API, TypeScript, code review, Gemini, npm, build, Linux, TestFlight, prompt, README, workflow, GitHub Actions, dark mode, Docker, Kubernetes, React, frontend, backend, token, Cursor, release, Windows, Android, webhook, Desk, URL, JSON, CPU, GPU, RAM, WAV, MIT, HTTP, PLN" > "$HINTS"

renice 10 $$ >/dev/null 2>&1 || true

run_one() {
  local eng=$1 var=$2
  local lst="$P/listy/${eng}.${var}.lst"
  if [[ ! -f "$lst" ]]; then
    echo "Pomijam brak listy: $lst"
    return
  fi
  echo "$(date +%T) START STT $eng / $var"
  nice -n 10 "$TINY_PROBE/sonda-tiny" plik "$lst" "$TINY_PROBE/modele" "$HINTS" > "$OUT/${eng}.${var}.tiny.jsonl"
  nice -n 10 "$TINY_PROBE/sonda-sherpa" plik "$lst" whisper "$VOICE_DIR" > "$OUT/${eng}.${var}.whisper.jsonl"
  echo "$(date +%T) DONE  STT $eng / $var"
}

MAX_JOBS=3
pids=()
for eng in "$@"; do
  for var in czyste telefon telefon_szum; do
    run_one "$eng" "$var" &
    pids+=($!)
    if (( ${#pids[@]} >= MAX_JOBS )); then
      wait -n 2>/dev/null || wait "${pids[0]}"
      # odśwież listę żywych PID
      alive=()
      for p in "${pids[@]}"; do
        kill -0 "$p" 2>/dev/null && alive+=("$p") || true
      done
      pids=("${alive[@]}")
    fi
  done
done
wait
echo "$(date +%T) koniec STT"
