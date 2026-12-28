#!/usr/bin/env bash
# 即時存檔當開發工具：從書籤直接跳到遊戲中段，跑幾秒，看結果。說明見共用筆記 SNAP-HOWTO.md
#   wsnap.sh <遊戲> <書籤> <秒> [截圖|錄影|剖析|呼叫錄製]        讀書籤 → 跑 → 輸出
#   wsnap.sh make <遊戲> <秒|按鍵腳本> <書籤>                      從頭跑到那裡，存成書籤
#   wsnap.sh list                                                   列出書籤
# 按鍵腳本（逗號分隔）：秒:鍵[*按住秒]、秒:click@x@y、秒:save（存成 <書籤>）、秒:save=別名
# 選項：--after <秒>（先空跑幾秒再開始截圖、剖析、錄影、計數；讀完頭幾十秒較慢）  --keys <腳本>（時間從讀完起算）  --from <書籤>（make 從書籤接著做）  --out <夾>  --worker <執行器.js>  --repo <版本庫>  --timed（等機器閒置才跑）  --write（准許寫遊戲資料夾）
set -e
usage() { sed -n '2,8p' "$0"; exit 2; }
B=/d/Downloads/muse-wine-worker; BW=D:/Downloads/muse-wine-worker/.wine-work; HERE="$(cygpath -m "$(cd "$(dirname "$0")" && pwd)")"
EL=/d/Downloads/videos-嗨投資-desktop-app/desktop-app/node_modules/electron/dist/electron.exe
pos=(); KEYS=; AFTER=0; FROM=; OUT=; WK=; REPO=; GATE=--no-idle; RW=
while [ $# -gt 0 ]; do case "$1" in --keys) KEYS=$2; shift 2;; --after) AFTER=$2; shift 2;; --from) FROM=$2; shift 2;; --out) OUT=$2; shift 2;; --worker) WK=$2; shift 2;; --repo) REPO=$2; shift 2;; --timed) GATE=; shift;; --write) RW=1; shift;; -h|--help) usage;; *) pos+=("$1"); shift;; esac; done
set -- "${pos[@]}"; [ $# -gt 0 ] || usage
if [ "$1" = list ]; then exec python -X utf8 -I "$HERE/wsnap_sum.py" list "$BW/snap"; fi
MODE=截圖; MAKE=; if [ "$1" = make ]; then MAKE=1; [ $# -eq 4 ] || usage; g=$2; spec=$3; name=$4; else [ $# -ge 3 ] || usage; g=$1; FROM=$2; SEC=$3; MODE=${4:-截圖}; fi
G=$BW/games; ARGS=; CD=; AU=
case $g in
  cube) D=cubes X=cube_d3d8.exe;; glide) D=glide X=glide_test.exe;;
  wq) D=quake X=WINQUAKE.EXE ARGS='-nojoy -nocdaudio';; glq) D=glquake X=GLQUAKE.EXE ARGS='-window -nojoy -nocdaudio';;
  d2) D=d2-save X=Game.exe ARGS=-w;; d2-d3d) D=d2-save X=Game.exe ARGS='-d3d -w';; d2-3dfx) D=d2-save X=Game.exe ARGS='-3dfx -w';;
  ft) D=ft X=FT.exe CD=$G/ft-cd AU=$G/ft-music;; ft-save) D=ft-save X=FT.exe CD=$G/ft-cd AU=$G/ft-music;;
  *) echo "不認得的遊戲 $g（有 cube glide wq glq d2 d2-d3d d2-3dfx ft ft-save）"; exit 2;; esac
if [ -n "$MAKE" ]; then
  KS=; ST=; SEC=0; case $spec in *:*) IFS=, read -ra L <<< "$spec";; *) L=("$spec:save");; esac
  for e in "${L[@]}"; do t=${e%%:*}; k=${e#*:}; case $k in save) ST="$ST,save@$t:$name";; save=*) ST="$ST,save@$t:${k#save=}";; *) KS="$KS,$e";; esac; SEC=$(python -I -c "import sys;print(max(float(sys.argv[1]),float(sys.argv[2])))" $SEC $t); done
  [ -n "$ST" ] || { echo "腳本裡沒有 save"; exit 2; }; export STATE=${ST#,}; KEYS=${KS#,}; SEC=$(python -I -c "print(int(float('$SEC'))+60)"); SHOTS=
else export STATE=; SHOTS=$(python -I -c "s=float('$SEC');n=min(8,max(2,int(s)));print(','.join('%g'%round(float('$AFTER')+s*(i+1)/n-0.2,1) for i in range(n)))"); fi
LOAD=; [ -n "$FROM" ] && { LOAD=$BW/snap/$g/$FROM.wsave; [ -f "$LOAD" ] || { echo "沒有這個書籤：$LOAD"; exit 2; }; }
# 受測的程式：預設是目前所在的版本庫，現場打包（只加錄製模組，其他和產品相同）
[ -n "$REPO" ] || REPO=$(cygpath -m "$(git rev-parse --show-toplevel)")
OUT=${OUT:-$BW/snap/out/$g-${name:-$FROM}-$(date +%m%d-%H%M%S)}; mkdir -p "$OUT"
NW=$REPO/desktop-app/renderer/src/winewasm/wine-native
if [ -z "$WK" ]; then case $MODE in 呼叫錄製|calls|繪圖錄製|raster|雙錄|both) [ -f "$NW/tools/wsnap_dev.js" ] || { echo "$REPO 沒有 wsnap_dev.js，不能錄製"; exit 2; };; esac
  WK=$OUT/worker.js; WSNAP_DEV=1 node "$NW/tools/build_web_runtime.js" "$WK" > "$OUT/build.txt" 2>&1 || { cat "$OUT/build.txt"; exit 1; }; fi
R=false; C=0; RA=0; unset PROF; case $MODE in 截圖|shot) ;; 錄影|rec) R=true;; 剖析|prof) export PROF=1;; 呼叫錄製|calls) C=$(python -I -c "print(int(float('$SEC')*800))");; 繪圖錄製|raster) RA=$(python -I -c "print(int(float('$SEC')*1000))");; 雙錄|both) C=$(python -I -c "print(int(float('$SEC')*800))"); RA=$(python -I -c "print(int(float('$SEC')*1000))");; *) usage;; esac
export SNAP="{\"load\":\"$LOAD\",\"dir\":\"$BW/snap/$g\",\"rec\":$R,\"calls\":$C,\"raster\":$RA,\"after\":$AFTER}" WORKER_SRC=$WK ASSETS=${ASSETS:-$BW/assets/wine} PORT=18472 UDD=$BW/snap/udd/$g CDROM=$CD AUDIO=$AU RW=$RW NOREC=1
[ -n "$ARGS" ] && export PARGS="\"$ARGS\"" || unset PARGS
[ $R = true ] && export NOREC=0; unset ELECTRON_RUN_AS_NODE CMDS STALL TERMUI PRESENT
SEC=$(python -I -c "print('%g'%(float('$SEC')+float('$AFTER')))"); export GIT_AT="$(git -C "$REPO" log -1 --format=%h 2>/dev/null)$(git -C "$REPO" diff --quiet HEAD -- desktop-app 2>/dev/null || echo +改)"
cd $B; r=0; python .wine-work/tools/sim_gate.py $GATE --name "wsnap-$g" --secs $((${SEC%.*}+30)) --timeout $((${SEC%.*}+240)) -- "$EL" "$HERE/page-run" "$REPO" "$G/$D" "$X" "$OUT" "$SEC" "$SHOTS" "$KEYS" > "$OUT/log.txt" 2>&1 || r=$?
python -X utf8 -I "$HERE/wsnap_sum.py" run "$OUT" "$BW/snap/$g" "$GIT_AT" || r=1; exit $r
