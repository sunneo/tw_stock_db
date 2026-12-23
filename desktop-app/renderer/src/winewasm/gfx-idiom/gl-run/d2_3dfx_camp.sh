#!/usr/bin/env bash
# Diablo II 以 -3dfx 走到第一幕營地的驗收跑法（約 330 秒）。
# 用法：bash d2_3dfx_camp.sh <打包好的 worker.js> <assets 資料夾> <遊戲資料夾> <輸出資料夾>
# ELECTRON 指到 electron 執行檔；遊戲資料夾裡不可有第三方 glide3x.dll 被載入。
set -e
[ $# -eq 4 ] || { sed -n '2,4p' "$0"; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd)"
: "${ELECTRON:?請用 ELECTRON 指到 electron 執行檔}"
winpath() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else realpath -m "$1"; fi; }
mkdir -p "$4/frames"; : > "$4/log.txt"
OUT="$(winpath "$4")"
export SAMPLER_STDOUT_MAX=2000000 SAMPLER_APP_LAZY_MB=4 SAMPLER_APP_MAXFILE_MB=8 SAMPLER_APP_MAXTOTAL_MB=64 SAMPLER_JIT=1
export WINE_COOP_PTHREAD=1 WINE_COOP_SLEEP_YIELD=1 SAMPLER_ARGS='["-3dfx","-w"]'
export SAMPLER_INPUT_SCRIPT="$(cat "$HERE/d2_3dfx_camp.input.json")"
export SAMPLER_APP_DIR="$(winpath "$3")" SAMPLER_PNG="$OUT/shot" SAMPLER_FRAMEHASH="$OUT/frames.txt" FA_GL_LOG="$OUT/log.txt"
export SAMPLER_FRAME_DIR="$OUT/frames" SAMPLER_FRAME_EVERY_MS="${SAMPLER_FRAME_EVERY_MS:-5000}"
timeout -k 10 480 "$ELECTRON" "$(winpath "$HERE")" "$(winpath "$1")" "$(winpath "$2")" "$(winpath "$3/Game.exe")" 330 "$OUT/result.json" > "$4/electron.txt" 2>&1 || echo "rc=$?"
