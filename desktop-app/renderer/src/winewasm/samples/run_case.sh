#!/bin/sh
# 用法：sh run_case.sh <程式名（不含 .elf）> <stdin 檔（相對於本目錄，或 /dev/null）> [參數…]
# stdout 原樣輸出；結束碼印到 stderr 的最後一行 EXIT=<n>。
cd "$(dirname "$0")" || exit 1
prog=$1; shift
stdin=$1; shift
"./$prog.elf" "$@" < "$stdin"
rc=$?
echo "EXIT=$rc" 1>&2
exit 0
