#!/bin/bash
# 編主控台測試程式：wsl 裡執行 build.sh <輸出資料夾>
cd "$(dirname "$0")" && mkdir -p "$1" && for f in *.c; do i686-w64-mingw32-gcc -O1 -s -static $([ $f = alloc.c ] && echo -mwindows) "$f" -o "$1/${f%.c}.exe" || exit 1; done; ls -l "$1"
