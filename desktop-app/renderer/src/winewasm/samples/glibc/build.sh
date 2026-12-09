#!/bin/sh
# 在 WSL（Ubuntu-22.04）用 glibc 靜態連結、i686（無 SSE）編出 *.elf。用法：sh build.sh（在本目錄，WSL 路徑下執行）。
cd "$(dirname "$0")" || exit 1
for p in hello mem_sort fileio; do
  gcc -m32 -static -O2 -fno-pic -march=i686 -mno-sse -mno-mmx -Wl,-Ttext-segment=0x10000 -o "$p.elf" "$p.c" || exit 1
done
