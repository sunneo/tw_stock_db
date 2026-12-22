#!/bin/sh
# 在既有建置目錄的副本裡，用既有的 mingw 編出缺的 Wine 10.0 內建 PE dll（不動原建置目錄）
set -e
B=/home/user/wine-build
[ -d $B/pe-gfx ] || cp -a $B/build32 $B/pe-gfx
cd $B/pe-gfx
t=""
for n in winmm wsock32 version ws2_32 iphlpapi dnsapi nsi msacm32 crtdll hid setupapi cabinet avifil32 msvfw32 dinput lz32 msrle32 msvidc32 iccvid mciavi32 mcicda; do t="$t dlls/$n/i386-windows/$n.dll"; done
make -j2 $t > pe.log 2>&1 || { echo FAIL; grep -iE 'error|\*\*\*' pe.log | head -20; exit 1; }
for f in $t; do sha256sum $f; stat -c %s $f; done
mkdir -p "$1"
cp $t "$1"/
