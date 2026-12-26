#!/usr/bin/env bash
# 遊戲回歸：每項跑完一定做健康檢查（run_health.js：還活著、沒有例外、沒有提早結束、最後仍有新畫面、忙碌時間合理），再比畫格序列。
# 用法：WK=<執行器.js> bash regress_games.sh <標籤> <項目>...        項目：wq glq glqp glide ddmode cube7 cube8 cube9 dia ft
#   基準：先用舊執行器跑一次同樣項目（標籤例如 base），之後 BASE=base 會逐格比對雜湊；基準跑得比較短時，多出來的尾段不算差異。
#   WINE_WORK＝工作目錄（預設主倉的 .wine-work，內有 assets、games、out）、ELECTRON＝electron 執行檔。每項各取一輪模擬鎖。
H=$(cd "$(dirname "$0")" && pwd); W=${WINE_WORK:-D:/Downloads/muse-wine-worker/.wine-work}; E=${ELECTRON:-/d/Downloads/videos-嗨投資-desktop-app/desktop-app/node_modules/electron/dist/electron.exe}
m() { cygpath -m "$1" 2>/dev/null || echo "$1"; }
[ -f "$WK" ] || { echo "WK 要指到執行器檔"; exit 2; }; tag=$1; shift; [ $# -gt 0 ] || { echo "沒有指定項目"; exit 2; }
# 開跑前先檢查：缺檔時 electron 會跳出錯誤視窗，不要讓它開起來
need() { [ -e "$1" ] || { echo "缺檔，不執行：$1"; exit 2; }; }
for f in "$H/run_health.js" "$H/cmp_frames.js" "$H/x86_sampler.js" "$H/page-run/main.js" "$H/../../gfx-idiom/gl-run/main.js" "$H/../../gfx-idiom/gl-run/page.html" "$E" "$W/assets"; do need "$f"; done
for g in "$@"; do case $g in
  wq) need "$W/games/quake/WINQUAKE.EXE";; glq) need "$W/games/glquake-tick/GLQUAKE.EXE";; glqp) need "$W/games/glquake/GLQUAKE.EXE";; glide) need "$W/games/glide/glide_test.exe";;
  ddmode) need "$W/games/ddmode/ddraw_mode_test.exe";; cube[789]) need "$W/games/cubes/cube_d3d${g#cube}.exe";; dia) need "$W/games/diablo/diablo_s.exe";; ft) need "$W/games/ft/FT.exe";;
esac; done
samp() { ELECTRON_RUN_AS_NODE=1 timeout -k 10 $((SEC+90)) "$E" --max-old-space-size=4096 "$(m "$H/x86_sampler.js")" "$WK" "$W/assets" "$1" "$SEC" "$O/result.json" > "$O/log.txt" 2>&1 || echo "  行程結束碼 $?"; }
glr() { : > "$O/log.txt"; FA_GL_LOG=$O/log.txt env -u ELECTRON_RUN_AS_NODE timeout -k 10 $((SEC+90)) "$E" "$(m "$H/../../gfx-idiom/gl-run")" "$WK" "$W/assets" "$1" "$SEC" "$O/result.json" > "$O/electron.txt" 2>&1 || echo "  行程結束碼 $?"; }
Q='["-basedir","Z:\\.wine-exe","-nojoy","-nosound","-nocdaudio","+con_notifytime","0","+scr_centertime","0","+timedemo","demo1"]'
one() (
  g=$1; G=$W/games; O=$W/out/rg-$tag-$g; mkdir -p "$O"; rm -f "$O/result.json" "$O/ev.json" "$O/frames.txt"; HO=
  export SAMPLER_JIT=1 SAMPLER_PNG=$O/shot SAMPLER_FRAMEHASH=$O/frames.txt SAMPLER_APP_MAXFILE_MB=64 SAMPLER_APP_MAXTOTAL_MB=96 SAMPLER_STDOUT_MAX=4000000
  # 鎖裡放擁有者檔：放的時候只移除自己建立的鎖，別人的 rmdir 也動不到它
  until mkdir "$W/SIM.lock" 2>/dev/null; do sleep 3; done; own=$W/SIM.lock/owner-regress-$$-$RANDOM; : > "$own"
  trap 'if [ -e "$own" ]; then rm -f "$own"; rmdir "$W/SIM.lock"; else echo "警告：模擬鎖已不是自己的，不移除" >&2; fi' EXIT
  case $g in
    wq) SEC=45; export SAMPLER_VCLOCK=0.05 SAMPLER_INPUT_SCRIPT='[]' SAMPLER_ARGS=$Q WINEDLLOVERRIDES='dsound=native' SAMPLER_APP_DIR=$G/quake; samp "$G/quake/WINQUAKE.EXE";;
    glq) SEC=200; HO=--min-3d=20;   # 用固定計時的複本（tools/quake_tick.py 產生），比對才不受轉接層的查詢次數影響； 要進到 3D 才算數，約 100 秒後才離開主控台
      export FA_GL_FORWARD=1 SAMPLER_VCLOCK=0.05 SAMPLER_INPUT_SCRIPT='[]' SAMPLER_ARGS=${Q/\"-nojoy\"/\"-window\",\"-nojoy\"} WINEDLLOVERRIDES='dsound=native;opengl32=native' SAMPLER_APP_DIR=$G/glquake-tick; glr "$G/glquake-tick/GLQUAKE.EXE";;
    glqp) SEC=180; HO=--min-3d=20;   # 產品頁面路徑（正常時鐘、有聲音）：測試工具能跑不代表使用者能用
      P=$(m "$H/page-run"); XENV='{"WINE_GL_STATS":"1"}' WORKER_SRC=$(m "$WK") PARGS='"-window -nojoy -nocdaudio +timedemo demo1"' ASSETS=$W/assets/wine env -u ELECTRON_RUN_AS_NODE \
        timeout -k 10 $((SEC+90)) "$E" "$P" "$(m "$H/../../../../../..")" "$G/glquake" GLQUAKE.EXE "$O" "$SEC" "60,100,140,$((SEC-5))" "" > "$O/log.txt" 2>&1 || echo "  行程結束碼 $?";;
    glide) SEC=20;   # 測試程式開窗約 20 秒後自己正常結束（第 25 秒上下），時間要短於它
      export SAMPLER_SCRIPT='[]' SAMPLER_INPUT_SCRIPT='[]' WINEDLLOVERRIDES='glide3x=native' SAMPLER_APP_DIR=$G/glide; glr "$G/glide/glide_test.exe";;
    ddmode) SEC=20; HO=--min-3d=0; export SAMPLER_SCREEN=1024x768 SAMPLER_SCRIPT='[]' SAMPLER_INPUT_SCRIPT='[]' WINEDLLOVERRIDES='ddraw=native' SAMPLER_APP_DIR=$G/ddmode; glr "$G/ddmode/ddraw_mode_test.exe"   # 看標準輸出的 PASS／FAIL
      node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).stdout||"";console.log(s);process.exit(/RESULT pass \d+ fail 0\b/.test(s)?0:1)' "$O/result.json"; exit;;
    cube7|cube8|cube9) SEC=25; [ $g = cube7 ] || { HO="--min-3d=100"; export FA_GL_FORWARD=1; }   # D3D8／D3D9 要真的由顯示卡畫（立體畫面數）
      export SAMPLER_SCREEN=1024x768 SAMPLER_SCRIPT='[]' SAMPLER_INPUT_SCRIPT='[]' WINEDLLOVERRIDES='ddraw=native;d3d8=native;d3d9=native' SAMPLER_APP_DIR=$G/cubes; glr "$G/cubes/cube_d3d${g#cube}.exe";;
    dia) SEC=40; export WINEDLLOVERRIDES='ddraw=native;dsound=native' WINE_COOP_PTHREAD=1 SAMPLER_APP_DIR=$G/diablo; samp "$G/diablo/diablo_s.exe";;
    ft) SEC=75; HO=--max-quiet=20;   # 設定頁按 Enter 開始，之後兩次跳過影片到標題
      export SAMPLER_SCRIPT='[]' WINEDLLOVERRIDES='ddraw=native;dsound=native' WINE_COOP_PTHREAD=1 WINE_COOP_SLEEP_YIELD=1
      export SAMPLER_APP_DIR=$G/ft SAMPLER_APP_SKIP=DirectX,movie,music SAMPLER_APP_MAXFILE_MB=200 SAMPLER_APP_MAXTOTAL_MB=260 SAMPLER_CDROM_DIR=$G/ft-cd SAMPLER_CDROM_MAXTOTAL_MB=512 SAMPLER_CDROM_AUDIO_DIR=$G/ft-music SAMPLER_CDROM_AUDIO_SEC=20
      k=; for t in 22000 40000 50000; do k="$k,{\"at\":$t,\"ev\":{\"t\":\"key\",\"vk\":13}},{\"at\":$((t+250)),\"ev\":{\"t\":\"key\",\"vk\":13,\"up\":true}}"; done; export SAMPLER_INPUT_SCRIPT="[${k#,}]"
      glr "$G/ft/FT.exe";;
    *) echo "不認得的項目 $g"; exit 2;;
  esac
  rc=0; node "$(m "$H/run_health.js")" $HO "$O/$([ $g = glqp ] && echo ev.json || echo result.json)" || rc=1
  case $g in wq|glq) ;; *) BASE=;; esac   # 只有固定時鐘的展示片逐格可重現
  if [ -n "$BASE" ]; then node "$(m "$H/cmp_frames.js")" "$W/out/rg-$BASE-$g/frames.txt" "$O/frames.txt" || rc=1; fi
  exit $rc
)
fail=0; first=1; for g in "$@"; do [ $first = 1 ] || sleep 20; first=0; one "$g" || fail=1; done
[ $fail = 0 ] && echo "全部通過" || echo "有項目失敗"; exit $fail
