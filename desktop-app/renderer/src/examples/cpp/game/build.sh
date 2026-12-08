#!/bin/sh
# 建置 game/*.cpp → .ll 與 .wasm（需要 @yowasp/clang，見 ../tools/cxx.mjs 與 CLANG_BUNDLE）。
# 用法：sh build.sh [輸出資料夾，預設 out]
set -e
cd "$(dirname "$0")"
OUT=${1:-out}
mkdir -p "$OUT"
for src in sdl2_pong sdl2_piano; do
  node ../tools/cxx.mjs --ll   -I ../common -o "$OUT/$src.ll"   "$src.cpp"
  node ../tools/cxx.mjs --wasm -I ../common -o "$OUT/$src.wasm" "$src.cpp"
done
echo "game: 完成 → $OUT"
