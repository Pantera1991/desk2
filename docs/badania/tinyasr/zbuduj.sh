#!/bin/bash
# Buduje sondy. Użycie: zbuduj.sh <folder próby>; kod tinyasr ma leżeć w <folder próby>/kod/tinyasr.
# tinyasr (GPL-3.0) i biblioteka sherpa-onnx, którą ma Desk, zostają poza repozytorium.
set -euo pipefail
P=$1
S=$(cd "$(dirname "$0")" && pwd)
CARGO_TARGET_DIR=$P/target nice -n 10 cargo build --release --features c-api -j 4 --manifest-path "$P/kod/tinyasr/Cargo.toml"
clang -O2 -Wall -DTINY -I"$P/kod/tinyasr/include" "$S/sonda.c" "$P/target/release/libtinyasr.a" -o "$P/sonda-tiny"

L=$(echo ~/Library/Caches/sherpa-rs/aarch64-apple-darwin/*/sherpa-onnx-v1.12.9-osx-universal2-static/lib)
H=$(dirname ~/.cargo/registry/src/*/sherpa-rs-sys-0.6.8/sherpa-onnx/sherpa-onnx/c-api/c-api.h)
clang -O2 -Wall -DSHERPA -I"$H" -c "$S/sonda.c" -o "$P/sonda-sherpa.o"
libs=()
for lib in "$L"/*.a; do [[ $lib == *portaudio* ]] || libs+=("$lib"); done
clang++ -w -Wl,-w "$P/sonda-sherpa.o" "${libs[@]}" -framework CoreML -framework Foundation -o "$P/sonda-sherpa"
