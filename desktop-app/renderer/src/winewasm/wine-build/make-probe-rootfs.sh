#!/bin/sh
# 組出 Wine 探針用的客體根目錄（rootfs），供 samples/wine/probe.js --root 使用。
# 用法：sh make-probe-rootfs.sh <來源目錄> <輸出目錄>
#   來源目錄（不進 repo）須含：
#     home/user/wine-install/bin/wine、home/user/wine-install/lib/wine、home/user/wine-install/share/wine
#     home/user/wineserver-static        （link-wineserver-static.sh 的產物；WINESERVER 環境變數指向它）
#     home/user/hello.exe
#   輸出目錄：客體根（/ 對應這裡）。會建立 tmp/.wine-0（0700）、wineprefix 的 dosdevices 連結（寫入 .guestlinks.json）。
# 先以 probe-rootfs.sha256 驗證來源檔案的雜湊（與 scratch 基準一致才繼續）。
set -eu
SRC=$1
OUT=$2
HERE=$(cd "$(dirname "$0")" && pwd)
MANIFEST="$HERE/probe-rootfs.sha256"

if [ ! -f "$MANIFEST" ]; then echo "缺少 $MANIFEST" >&2; exit 1; fi
( cd "$SRC" && sha256sum -c --quiet "$MANIFEST" ) || { echo "來源檔案雜湊不符（與 probe-rootfs.sha256 不同），停止" >&2; exit 1; }

rm -rf "$OUT"
mkdir -p "$OUT"
cp -r "$SRC/." "$OUT/"
mkdir -p "$OUT/tmp/.wine-0" "$OUT/home/user/wineprefix/dosdevices" "$OUT/home/user/wineprefix/drive_c"

# 目錄權限：主機檔案系統保存不了 0700，所以寫在 manifest 裡（probe.js 載入時套用）。
# 448 = 0700（wine 要求 /tmp/.wine-<uid> 不可被其他使用者存取）；1023 = 1777（/tmp）。
cat > "$OUT/.guestmodes.json" <<'EOF'
{ "/tmp": 1023, "/tmp/.wine-0": 448 }
EOF
# dosdevices 符號連結（c:／z:）。
cat > "$OUT/.guestlinks.json" <<'EOF'
{ "/home/user/wineprefix/dosdevices/c:": "../drive_c", "/home/user/wineprefix/dosdevices/z:": "/" }
EOF
echo "rootfs 已組好：$OUT"
