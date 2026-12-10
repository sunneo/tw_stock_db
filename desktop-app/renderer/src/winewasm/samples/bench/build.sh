#!/bin/sh
# 效能基準套件：在 WSL（Ubuntu-22.04）編出 i386 的三種 ELF。不下載任何東西。
#   bench_static  靜態連結、i686、無 SSE（浮點走 x87）
#   bench_dyn     動態連結（-no-pie，ET_EXEC，位址 0x10000）；執行時需要 rootfs 的 ld-linux／libc
# 用法：sh build.sh（於本目錄，WSL 路徑下執行）。二進位不進 repo；repo 只保留原始碼與 SHA256SUMS。
cd "$(dirname "$0")" || exit 1
BASE="-m32 -O2 -fno-pic -march=i686 -mno-mmx -Wall"
gcc $BASE -mno-sse -mfpmath=387 -static -Wl,-Ttext-segment=0x10000 -o bench_static bench.c || exit 1
gcc $BASE -mno-sse -mfpmath=387 -no-pie -Wl,-Ttext-segment=0x10000 -o bench_dyn bench.c || exit 1
sha256sum bench.c build.sh > SHA256SUMS
echo built
