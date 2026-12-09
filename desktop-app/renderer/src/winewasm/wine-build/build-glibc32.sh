#!/bin/sh
# 自建 32 位元 glibc 2.35（G2 的使用者空間：ld-linux.so.2、libc.so.6、libm.so.6）。依 docs/PLAN.wasm-wine.md §0F。
#
# 不下載任何東西：來源 tarball 必須已在 $GLIBC_SRC_TAR，大小與 SHA-256 與下面釘死的值相同才會繼續。
# 編譯在 WORKDIR（預設 WSL 家目錄下的 glibc32-build，ext4）進行：不在 /mnt/c（drvfs）上編，避免 NTFS 的大小寫、
# 時間戳與 ar／make 掃描造成的怪異連結錯誤。編完只把 install 結果複製回 $OUT/install（tar 搬運）。
# 編譯產物與 install 都不進 repo。腳本本身進 repo。
# 缺 bison 時拒絕執行（已驗證）。configure 參數：明確 CFLAGS、--disable-cet、--disable-werror、--disable-nls。
set -eu

GLIBC_VERSION=2.35
GLIBC_URL=https://ftp.gnu.org/gnu/glibc/glibc-2.35.tar.xz
GLIBC_BYTES=18165952
GLIBC_SHA256=5123732f6b67ccd319305efd399971d58592122bcc2a6518a1bd2510dd0cf52e
AITMP=${AITMP:-/mnt/c/Users/hungfu.lee/Downloads/SRC/tw_stock_db/ai-temp}
GLIBC_SRC_TAR=${GLIBC_SRC_TAR:-$AITMP/wine-src/glibc-$GLIBC_VERSION.tar.xz}
OUT=${GLIBC_OUT:-$AITMP/glibc32-$GLIBC_VERSION}
ROOTFS=${ROOTFS:-$AITMP/g2-rootfs}
# WORKDIR：編譯目錄，必須在 WSL 原生檔案系統（不要放 /mnt/c）
WORKDIR=${WORKDIR:-$HOME/glibc32-build}

case "$WORKDIR" in
  /mnt/*) echo "拒絕執行：WORKDIR=$WORKDIR 在 drvfs 上；請用 WSL 原生檔案系統（例如 \$HOME）" >&2; exit 4 ;;
esac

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

SRC="$WORKDIR/src/glibc-$GLIBC_VERSION"
BLD="$WORKDIR/build"
INST="$WORKDIR/install"
mkdir -p "$WORKDIR/src" "$BLD" "$OUT"
[ -d "$SRC" ] || tar -xf "$GLIBC_SRC_TAR" -C "$WORKDIR/src"
rm -rf "$BLD" "$INST"
mkdir -p "$BLD" "$INST"
cd "$BLD"
# 32 位元 i686、不用 SSE（與 G1 的樣本相同的 CPU 基準；cpuid 在客體裡回報最大葉 0）
CC="gcc -m32" CXX="g++ -m32" \
  CFLAGS="-O2 -g -fno-stack-protector -fcf-protection=none -U_FORTIFY_SOURCE" \
  "$SRC/configure" --build=x86_64-linux-gnu --host=i686-linux-gnu \
  --prefix=/usr --disable-nls --disable-werror --disable-cet --enable-kernel=3.2 --without-selinux
make -j"$(nproc)"
make install DESTDIR="$INST"

# 只把 install 結果搬回 ai-temp（tar 串流，保留權限與連結）
rm -rf "$OUT/install"
mkdir -p "$OUT/install"
tar -C "$INST" -cf - . | tar -C "$OUT/install" -xf -

# 組 rootfs：客體的 PT_INTERP 是 /lib/ld-linux.so.2，DT_NEEDED 從 /lib 找（LD_LIBRARY_PATH=/lib）。
mkdir -p "$ROOTFS/lib"
for f in ld-linux.so.2 libc.so.6 libm.so.6; do
  # glibc 的 slibdir 是 /lib（非 /usr/lib）：ld-linux 與 libc／libm 都裝在 install/lib
  cp "$OUT/install/lib/$f" "$ROOTFS/lib/$f"
done
echo "完成：編譯目錄 $WORKDIR；install 複製到 $OUT/install；rootfs $ROOTFS/lib"
