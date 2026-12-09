#!/bin/sh
# 把自編 wineserver 的目標檔（build32/server/*.o）用我們自己的靜態 glibc 2.35 連結成靜態、非 PIE 的 ELF32。
# 連結位址 0x10000：linux_abi 的客體配置要求 ELF 從 0x10000 起（預設 0x08048000 放不下）。
# 用途：linux_abi 不支援動態連結（只看 PT_LOAD），所以 wineserver 要先靜態化才能在客體裡跑（里程碑 3）。
# 前置：WSL Ubuntu-22.04；$HOME/wine-build/build32/server/*.o（wine 已建置）；$HOME/glibc32-build/install/usr/lib 有 crt1.o、crti.o、crtn.o、libc.a。
# 執行：在 WSL 用檔案方式跑（MSYS_NO_PATHCONV=1 wsl -d Ubuntu-22.04 -- sh /mnt/c/.../link-wineserver-static.sh），不要用 sh -c。
# 產物：$HOME/wineserver-static（WSL ext4，不進 repo）。已驗證：WSL 原生 `wineserver-static -f` 常駐（timeout 5 秒後被殺，rc=124），
#       `WINESERVER=$HOME/wineserver-static wine hello.exe` 印出 hello from wine32，退出碼 7。
# 注意：連結器會印 getpwuid 的靜態連結警告（request.o），無害。
set -u
SRV=$HOME/wine-build/build32/server
LIB=$HOME/glibc32-build/install/usr/lib
ls "$LIB/crt1.o" "$LIB/crti.o" "$LIB/crtn.o" "$LIB/libc.a" >/dev/null || { echo "缺少 glibc 靜態元件"; exit 1; }
GCCLIB=$(gcc -m32 -print-libgcc-file-name)
GCCDIR=$(dirname "$GCCLIB")
CRTBEG=$(gcc -m32 -print-file-name=crtbeginT.o)
CRTEND=$(gcc -m32 -print-file-name=crtend.o)
cd "$SRV" || exit 1
OBJS=$(ls *.o | tr '\n' ' ')
gcc -m32 -static -no-pie -nostdlib -Wl,-Ttext-segment=0x10000 -o "$HOME/wineserver-static" \
  "$LIB/crt1.o" "$LIB/crti.o" "$CRTBEG" $OBJS \
  -L"$LIB" -L"$GCCDIR" -Wl,--start-group -lc -lgcc -lgcc_eh -lm -Wl,--end-group \
  "$CRTEND" "$LIB/crtn.o"
echo "link rc=$?"
file "$HOME/wineserver-static"
