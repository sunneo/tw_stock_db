#!/bin/sh
# 建置 wsconnect 測試程式：i386、靜態、非 PIE、連結位址 0x10000（linux_abi 的客體配置），用自家的靜態 glibc 2.35（glibc32-build）。
# 內核標頭（linux/limits.h）由主機 /usr/include 補（glibc 的 i386 標頭仍優先）。
# 在 WSL 用檔案方式執行（MSYS_NO_PATHCONV=1 wsl -d Ubuntu-22.04 -- sh /mnt/c/.../build.sh）。
# 產物：$OUT/launcher、$OUT/client（預設 $HOME/wsconnect-out，不進 repo）。
set -eu
SRC_DIR=$(cd "$(dirname "$0")" && pwd)
LIB=$HOME/glibc32-build/install/usr/lib
INC=$HOME/glibc32-build/install/usr/include
GCCINC=$(gcc -m32 -print-file-name=include)
CRTBEG=$(gcc -m32 -print-file-name=crtbeginT.o)
CRTEND=$(gcc -m32 -print-file-name=crtend.o)
GCCDIR=$(dirname "$(gcc -m32 -print-libgcc-file-name)")
OUT=${OUT:-$HOME/wsconnect-out}
mkdir -p "$OUT"
for p in launcher client; do
  gcc -m32 -O2 -fno-pic -nostdinc -isystem "$INC" -isystem "$GCCINC" -isystem /usr/include -c "$SRC_DIR/$p.c" -o "$OUT/$p.o"
  gcc -m32 -static -no-pie -nostdlib -Wl,-Ttext-segment=0x10000 -o "$OUT/$p" \
    "$LIB/crt1.o" "$LIB/crti.o" "$CRTBEG" "$OUT/$p.o" \
    -L"$LIB" -L"$GCCDIR" -Wl,--start-group -lc -lgcc -lgcc_eh -Wl,--end-group "$CRTEND" "$LIB/crtn.o"
  echo "built $OUT/$p"
done
