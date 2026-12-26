#!/bin/bash
# bash run.sh <步驟檔> [輸出資料夾]；說明見 README.md
H="$(cd "$(dirname "$0")" && pwd -W 2>/dev/null || pwd)"; STEP=${1:-var.js}; export T_OUT=${2:-${TMPDIR:-/tmp}/app-run-${STEP%.js}}; mkdir -p "$T_OUT"; T_OUT="$(cd "$T_OUT" && pwd -W 2>/dev/null || pwd)"
NM=${NM:-D:/Downloads/videos-嗨投資-desktop-app/desktop-app/node_modules}; ELECTRON=${ELECTRON:-$NM/electron/dist/electron.exe}; APP=${APP:-$(cd "$H/../../../../../.." && pwd -W 2>/dev/null || pwd)}
unset ELECTRON_RUN_AS_NODE; export NODE_PATH="${NM//\//\\}" FA_DISABLE_MAIN_OVERLAY=1 FA_BROWSER_CONTROL_PORT=${PORT:-18942} T_DIR=${T_DIR:-$T_OUT/profile} T_STEP=$H/$STEP
timeout $((${T_SECS:-110} + 15)) "$ELECTRON" -r "$H/hook.js" "$APP" > "$T_OUT/out.txt" 2>&1; echo "rc $?"; cut -c1-600 "$T_OUT/log.txt"
