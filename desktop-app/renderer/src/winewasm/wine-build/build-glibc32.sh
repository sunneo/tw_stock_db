#!/bin/sh
# 自建 32 位元 glibc 2.35（G2 的使用者空間：ld-linux.so.2、libc.so.6、libm.so.6）。依 docs/PLAN.wasm-wine.md §0F。
#
# 不下載任何東西：來源 tarball 必須已在 $GLIBC_SRC_TAR，大小與 SHA-256 與下面釘死的值相同才會繼續。
# 編譯輸出與安裝目錄放在 ai-temp/（不進 repo）。腳本本身進 repo。
# **尚未實測**：WSL 目前缺 bison（sudo apt-get install bison）；缺了 configure 會失敗。
set -eu

GLIBC_VERSION=2.35
GLIBC_URL=https://ftp.gnu.org/gnu/glibc/glibc-2.35.tar.xz
GLIBC_BYTES=18165952
GLIBC_SHA256=5123732f6b67ccd319305efd399971d58592122bcc2a6518a1bd2510dd0cf52e
AITMP=${AITMP:-/mnt/c/Users/hungfu.lee/Downloads/SRC/tw_stock_db/ai-temp}
GLIBC_SRC_TAR=${GLIBC_SRC_TAR:-$AITMP/wine-src/glibc-$GLIBC_VERSION.tar.xz}
OUT=${GLIBC_OUT:-$AITMP/glibc32-$GLIBC_VERSION}
ROOTFS=${ROOTFS:-$AITMP/g2-rootfs}

if [ ! -f "$GLIBC_SRC_TAR" ]; then
  echo "拒絕執行：找不到來源 $GLIBC_SRC_TAR（本腳本不下載；來源：$GLIBC_URL）。" >&2
  exit 2
fi
size=$(wc -c < "$GLIBC_SRC_TAR")
if [ "$size" -ne "$GLIBC_BYTES" ]; then
  echo "拒絕執行：大小 $size ≠ 釘死的 $GLIBC_BYTES" >&2
  exit 2
fi
echo "$GLIBC_SHA256  $GLIBC_SRC_TAR" | sha256sum -c -

if ! command -v bison >/dev/null 2>&1; then
  echo "拒絕執行：缺 bison（glibc 的 configure 需要）。請使用者同意後執行：sudo apt-get install bison" >&2
  exit 3
fi

mkdir -p "$OUT/src" "$OUT/build" "$OUT/install"
[ -d "$OUT/src/glibc-$GLIBC_VERSION" ] || tar -xf "$GLIBC_SRC_TAR" -C "$OUT/src"
cd "$OUT/build"
# 32 位元 i686、不用 SSE（與 G1 的樣本相同的 CPU 基準；cpuid 在客體裡回報最大葉 0）
CC="gcc -m32" CXX="g++ -m32" \
  "$OUT/src/glibc-$GLIBC_VERSION/configure" --build=x86_64-linux-gnu --host=i686-linux-gnu \
  --prefix=/usr --disable-nls --disable-werror --enable-kernel=3.2 --without-selinux
make -j"$(nproc)"
make install DESTDIR="$OUT/install"

# 組 rootfs：客體的 PT_INTERP 是 /lib/ld-linux.so.2，DT_NEEDED 從 /lib 找（LD_LIBRARY_PATH=/lib）。
mkdir -p "$ROOTFS/lib"
for f in ld-linux.so.2 libc.so.6 libm.so.6; do
  cp "$OUT/install/usr/lib/$f" "$ROOTFS/lib/$f"
done
echo "完成（未實測）：$ROOTFS/lib"
