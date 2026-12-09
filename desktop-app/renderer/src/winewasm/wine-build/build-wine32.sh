#!/bin/sh
# 自建 32 位元 Wine（G4）。依 docs/PLAN.wasm-wine.md §0F「原則」與「G4 細節」。
#
# 不下載任何東西：來源 tarball 必須已在 $WINE_SRC_TAR，而且 SHA-256 與下面釘死的值相同才會繼續。
# WINE_SHA256 尚未填寫（尚未取得檔案、尚未取得使用者同意下載），所以目前執行會被拒絕。
# 這份腳本**尚未實測**：configure 的選項與所需套件，要在 WSL 上實際跑過才算定案。
set -eu

WINE_VERSION=10.0
WINE_URL=https://dl.winehq.org/wine/source/10.0/wine-10.0.tar.xz
WINE_SHA256=   # 待填：取得 tarball 後用 sha256sum 記錄，之後不得改動
WINE_SRC_TAR=${WINE_SRC_TAR:-$HOME/wine-src/wine-$WINE_VERSION.tar.xz}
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
