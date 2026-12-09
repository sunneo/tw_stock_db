#!/bin/sh
# G4 步驟 2：把自編 Wine 的 ELF（wine、wine-preloader、wineserver）連結到我們的 glibc 2.35 rootfs。
# 在 WSL 內執行；不安裝任何套件。
#
# 為什麼不用「外部 ld-linux 直接跑 wine」：那樣 wine 會自己 re-exec 失敗（could not exec the wine loader），
# 而且 ntdll.so 的搜尋路徑寫死在二進位裡。改為把 ELF 的 PT_INTERP 指到 rootfs 的 ld-linux，
# RUNPATH 指到 rootfs 的 lib，這樣 wine 直接用我們的 glibc 載入。
#
# 用法：
#   G2_LIB=/mnt/c/.../ai-temp/g2-rootfs/lib WINE_BUILD=$HOME/wine-build/build32 sh relink-wine-glibc.sh
set -eu

G2_LIB=${G2_LIB:?set G2_LIB to the glibc 2.35 rootfs lib dir (e.g. ai-temp/g2-rootfs/lib)}
WINE_BUILD=${WINE_BUILD:-$HOME/wine-build/build32}
DST=${G2_DST:-$HOME/g2-glibc/lib}

case "$DST" in /mnt/*) echo "拒絕：runtime 必須放 ext4，不能在 /mnt/*" >&2; exit 2 ;; esac

mkdir -p "$DST"
cp -f "$G2_LIB/ld-linux.so.2" "$G2_LIB/libc.so.6" "$G2_LIB/libm.so.6" "$DST/"

cd "$WINE_BUILD"
rm -f loader/wine loader/wine-preloader server/wineserver
make -j4 LDFLAGS="-Wl,--dynamic-linker=$DST/ld-linux.so.2 -Wl,-rpath,$DST" \
  loader/wine loader/wine-preloader server/wineserver
echo "relink OK"
readelf -l loader/wine | grep -A1 INTERP | tail -1
