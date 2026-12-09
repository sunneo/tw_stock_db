#!/bin/sh
# 自建 32 位元 Wine（G4）。依 docs/PLAN.wasm-wine.md §0F「原則」與「G4 細節」。
#
# 不下載任何東西：來源 tarball 必須已在 $WINE_SRC_TAR，而且 SHA-256 與下面釘死的值相同才會繼續。
# 來源 wine-10.0.tar.xz 的 SHA-256 已釘死（見下）；glibc 2.35 的 SHA-256 也已釘死，但本腳本尚未建 glibc。
# 這份腳本**尚未實測**：configure 的選項與所需套件，要在 WSL 上實際跑過才算定案。
set -eu

WINE_VERSION=10.0
WINE_URL=https://dl.winehq.org/wine/source/10.0/wine-10.0.tar.xz
# 已釘死（2026-12-09 使用者同意下載後，於 ai-temp/wine-src 取得並核對大小與 sha256）。未與官方簽章比對。
WINE_BYTES=32011244
WINE_SHA256=c5e0b3f5f7efafb30e9cd4d9c624b85c583171d33549d933cd3402f341ac3601
WINE_SRC_TAR=${WINE_SRC_TAR:-/mnt/c/Users/hungfu.lee/Downloads/SRC/tw_stock_db/ai-temp/wine-src/wine-$WINE_VERSION.tar.xz}

# glibc 2.35：G2／G4 的使用者空間來源（本腳本尚未用到，建置腳本待寫）
GLIBC_VERSION=2.35
GLIBC_URL=https://ftp.gnu.org/gnu/glibc/glibc-2.35.tar.xz
GLIBC_BYTES=18165952
GLIBC_SHA256=5123732f6b67ccd319305efd399971d58592122bcc2a6518a1bd2510dd0cf52e
WORK=${WINE_WORK:-$HOME/wine-build}

if [ -z "$WINE_SHA256" ]; then
  echo "拒絕執行：WINE_SHA256 尚未釘死（來源：$WINE_URL）。見 docs/PLAN.wasm-wine.md §0F G4。" >&2
  exit 2
fi
if [ ! -f "$WINE_SRC_TAR" ]; then
  echo "拒絕執行：找不到來源 $WINE_SRC_TAR（本腳本不下載；請先取得使用者同意並放好檔案）。" >&2
  exit 2
fi
echo "$WINE_SHA256  $WINE_SRC_TAR" | sha256sum -c -

mkdir -p "$WORK"
tar -xf "$WINE_SRC_TAR" -C "$WORK"
mkdir -p "$WORK/build32"
cd "$WORK/build32"
# 只建 32 位元；不需要 X、音訊、GnuTLS、FreeType（最小化，之後再依需要加回）
CC="gcc -m32" "$WORK/wine-$WINE_VERSION/configure" --enable-win32 \
  --without-x --without-alsa --without-pulse --without-gnutls --without-freetype
make -j"$(nproc)"
echo "完成（未實測）：$WORK/build32"
