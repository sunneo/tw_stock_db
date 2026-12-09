#!/bin/sh
# 自建 32 位元 Wine 10.0（G4）。依 docs/PLAN.wasm-wine.md 的「G4 細節」。
#
# 不下載任何東西：來源 tarball 必須已在 $WINE_SRC_TAR，且 SHA-256 與下面釘死的值相同才會繼續。
# 建置一律在 WSL 的 ext4（$HOME 底下）進行；/mnt/* 是 Windows 掛載（慢、權限與符號連結不正確），拒絕使用。
# 不自動安裝任何套件；缺套件時 configure 會失敗並列出名稱，由使用者決定安裝。
#
# 用法（在 WSL 內執行）：
#   WINE_WORK=$HOME/wine-build sh build-wine32.sh
# 產物：$WINE_PREFIX（預設 $HOME/wine-install，ext4）；可用 WINE_OUT 另外複製一份（例如 ai-temp/wine-install，不進 repo）。
set -eu

WINE_VERSION=10.0
WINE_URL=https://dl.winehq.org/wine/source/10.0/wine-10.0.tar.xz
# 已釘死（2026-12-09 使用者同意下載後，於 ai-temp/wine-src 取得並核對大小與 sha256）。未與官方簽章比對。
WINE_BYTES=32011244
WINE_SHA256=c5e0b3f5f7efafb30e9cd4d9c624b85c583171d33549d933cd3402f341ac3601
WINE_SRC_TAR=${WINE_SRC_TAR:-/mnt/c/Users/hungfu.lee/Downloads/SRC/tw_stock_db/ai-temp/wine-src/wine-$WINE_VERSION.tar.xz}

WORK=${WINE_WORK:-$HOME/wine-build}
WINE_PREFIX=${WINE_PREFIX:-$HOME/wine-install}
JOBS=${WINE_JOBS:-4}   # 機器只有 2 GiB 記憶體：預設不用全部核心

case "$WORK" in
  /mnt/*|/c/*|/d/*) echo "拒絕執行：WINE_WORK=$WORK 在 Windows 掛載上；請用 WSL 的 ext4（例如 \$HOME/wine-build）。" >&2; exit 2 ;;
esac
case "$WINE_PREFIX" in
  /mnt/*) echo "拒絕執行：WINE_PREFIX=$WINE_PREFIX 在 Windows 掛載上；安裝樹請先放 ext4，完成後再用 WINE_OUT 複製。" >&2; exit 2 ;;
esac
if [ -z "$WINE_SHA256" ]; then
  echo "拒絕執行：WINE_SHA256 尚未釘死（來源：$WINE_URL）。" >&2
  exit 2
fi
if [ ! -f "$WINE_SRC_TAR" ]; then
  echo "拒絕執行：找不到來源 $WINE_SRC_TAR（本腳本不下載；請先取得使用者同意並放好檔案）。" >&2
  exit 2
fi
echo "$WINE_SHA256  $WINE_SRC_TAR" | sha256sum -c -

START=$(date +%s)
rm -rf "$WORK/wine-$WINE_VERSION" "$WORK/build32"
mkdir -p "$WORK"
tar -xf "$WINE_SRC_TAR" -C "$WORK"
mkdir -p "$WORK/build32"
cd "$WORK/build32"
# 純 32 位元：CC 為 gcc -m32 時 configure 只產生 i386 的 wine、wineserver 與 builtin DLL（不含 wow64）。
# 不需要 X、音訊、GnuTLS、FreeType（最小化，之後再依需要加回）。
CC="gcc -m32" CXX="g++ -m32" "$WORK/wine-$WINE_VERSION/configure" \
  --prefix="$WINE_PREFIX" \
  --without-x --without-alsa --without-pulse --without-gnutls --without-freetype
make -j"$JOBS"
make install
END=$(date +%s)
echo "完成：$WINE_PREFIX（建置 $((END - START)) 秒，${JOBS} 個平行工作）"
du -sh "$WINE_PREFIX"

if [ -n "${WINE_OUT:-}" ]; then
  case "$WINE_OUT" in /mnt/*) ;; *) echo "WINE_OUT 應為 Windows 掛載路徑（例如 /mnt/c/.../ai-temp/wine-install）" >&2; exit 2 ;; esac
  mkdir -p "$WINE_OUT"
  cp -a "$WINE_PREFIX/." "$WINE_OUT/"
  echo "已複製到 $WINE_OUT"
fi
