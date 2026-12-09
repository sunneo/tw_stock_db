#!/bin/sh
# 在 WSL（Ubuntu-22.04）編出 ET_DYN（PIE）的動態程式。用法：sh build.sh（在本目錄，WSL ext4 路徑下執行，不要在 /mnt 下建置）。
# 直譯器用 /home/user/g2-glibc/lib/ld-linux.so.2（與 wine 相同的 glibc 2.35 執行環境）。
cd "$(dirname "$0")" || exit 1
gcc -m32 -fPIE -pie -O2 -march=i686 -mno-sse -mno-mmx \
  -Wl,--dynamic-linker=/home/user/g2-glibc/lib/ld-linux.so.2 \
  -o pie_hello pie_hello.c || exit 1
