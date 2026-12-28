#!/bin/bash
# Użycie: zmierz.sh szybkosc|jakosc <folder próby> <folder voice Deska, tylko do odczytu>
# szybkosc: silniki po kolei, nigdy dwa naraz, po 4 wątki; tylko z tego bierzemy czasy i pamięć.
# jakosc:   same teksty, dwa tory naraz z niskim priorytetem; czasów z tego nie bierzemy.
set -euo pipefail
what=$1 P=$2 V=$3
D=$P/dane W=$P/wyniki
mkdir -p "$W"
printf '%s' "commit, branch, worktree, Codex, push, main, merge, Vitest, diff, rebase, pull request, GitHub, Claude, Opus, deploy, dev, endpoint, API, TypeScript, code review, Gemini, npm, build, Linux, TestFlight, prompt, README, workflow, GitHub Actions, dark mode, Docker, Kubernetes, React, frontend, backend, token, Cursor, release, Windows, Android, webhook" > "$D/podpowiedzi.txt"

run() { # silnik tryb zestaw
  echo "$(date +%T) $*, obciążenie $(sysctl -n vm.loadavg)"
  case $1 in
    tiny) "$P/sonda-tiny" "$2" "$D/$3.lst" "$P/modele" ;;
    tiny-podpowiedzi) "$P/sonda-tiny" "$2" "$D/$3.lst" "$P/modele" "$D/podpowiedzi.txt" ;;
    *) "$P/sonda-sherpa" "$2" "$D/$3.lst" "$1" "$V" ;;
  esac > "$W/$1$([[ $2 == zywo ]] && echo -zywo || true).$3.jsonl"
}

if [[ $what == szybkosc ]]; then
  for e in tiny parakeet whisper; do
    for s in fleurs cv; do run $e plik $s; done
    run $e zywo zywo
  done
else
  renice 10 $$ > /dev/null
  (for s in pol pol_cicho haslo; do run whisper plik $s; done
   for s in fleurs cv; do run tiny zywo $s; done) &
  (for s in pol_szum cv_szum bez_mowy; do run whisper plik $s; done
   for s in pol pol_szum pol_cicho cv_szum bez_mowy haslo; do run parakeet plik $s; run tiny plik $s; run tiny zywo $s; done
   for s in pol pol_szum pol_cicho cv fleurs; do run tiny-podpowiedzi plik $s; done) &
  wait
fi
echo "$(date +%T) koniec"
