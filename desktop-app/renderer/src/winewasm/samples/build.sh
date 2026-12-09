#!/bin/sh
# 在 WSL（Ubuntu-22.04）編出三支 i386 靜態 ELF。不下載任何東西；需要 gcc 11 與 binutils。
set -e
cd "$(dirname "$0")"
for p in intcalc strproc sort filecat filecopy mmapfill; do
  gcc -m32 -static -nostdlib -ffreestanding -O2 -fno-pic -march=i686 -mno-sse -mno-mmx \
      -fno-stack-protector -fcf-protection=none -fno-asynchronous-unwind-tables -fno-builtin \
      -Wl,-Ttext-segment=0x10000 -Wall -Wextra -Wno-unused-parameter -o "$p.elf" "$p.c" -lgcc
done
