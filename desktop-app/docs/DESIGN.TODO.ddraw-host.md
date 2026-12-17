# DESIGN.TODO.ddraw-host — DirectDraw host 翻譯（shim 已落地，Diablo 過 ddraw）

狀態：最小 shim 已實作＋Diablo 實跑驗證（HANDOFF §2.121）；present 尚未看到實際畫面（卡在後續 smackw32/dsound 段的 virtual.c assert），故保留 TODO。

## 問題

Wine 的 `ddraw.dll`（2.8MB）相依 `wined3d.dll`（21MB）→ `opengl32.dll`；opengl32 的 unix 側 `dlopen()` libGL，宿主 stub 回 0（`unix_host.js` L.dlopen），DllMain 失敗，`LdrLoadDll` 回 `0xc0000142`，遊戲看到「unable to find ddraw.dll / DLL initialization failed」（§2.118）。manifest 內 PE 齊全，不是缺檔。

## 路線決策

| 路線 | 成本 | 覆蓋 | 決策 |
|---|---|---|---|
| 補 opengl32 unix 側（WebGL 橋） | 大：GL 入口數百、wined3d 狀態機 | 通吃 DDraw/D3D8/9/GLQuake | 長期目標，未做 |
| PE32 ddraw shim（GDI present） | 小：單檔 freestanding C | 2D palettized 遊戲（Diablo 世代） | **先做，已落地** |
| dlopen 假 handle＋GL stub | 小但不可控 | wined3d caps 查詢多半失敗 | 不採 |

## 檔案區塊

| 區塊 | 檔案 | 說明 |
|---|---|---|
| shim 本體 | `renderer/src/winewasm/wine-native/tools/ddraw-shim/ddraw_shim.c` | freestanding（無 CRT），import 僅 kernel32/user32/gdi32；IDirectDraw/IDirectDrawSurface/IDirectDrawPalette 子集：CreateSurface（＋back buffer）、Lock/Unlock、Blt/BltFast（含 color fill）、Flip、palette、GetDC/ReleaseDC（DIB section＋最近色 map-back）、present 走 GDI `StretchDIBits`；未實作 slot log 後回 DD_OK |
| build | 同目錄 `build_ddraw_shim.py` | x86_64 MinGW 產 PE32：`gcc -m32 -ffreestanding -c`＋`dlltool -m i386 -f --32 -k`＋`ld -mi386pe --shared`；產物 `out/ddraw.dll` 不進 git |
| 啟用 | 遊戲目錄放 `ddraw.dll`＋`WINEDLLOVERRIDES=ddraw=native` | Wine builtin 優先，沒 override 時 app 目錄的 shim 不會被載（diablo8 驗證） |
| env plumbing | `web/worker_entry.js`、`tools/x86_sampler.js` | `msg.env.WINEDLLOVERRIDES`→guest ENV；sampler 白名單加 WINEDLLOVERRIDES/WINEDEBUG/FDBG，stderr 訊息進 json stdout（`SAMPLER_STDOUT_MAX`） |
| libc 補齊 | `unix_host.js` `L.bsearch`、`wsrv_host.js` `fillStatfs` | override 表查詢用 bsearch（此前只有 qsort）；Diablo 過 ddraw 後查磁碟空間走 fstatfs64 |

## 踩過的坑（§2.121）

- import 名帶 stdcall 裝飾（`CreateFileW@28`）時 Wine 查不到 export，落到 aborting stub，錯誤訊息看起來像「函式未實作」；`dlltool -k` 去裝飾後全通。OutputDebugStringA/CreateFileA/W/GetProcessHeap 都曾因此誤判。
- shim 不能寫 log 檔的結論已推翻（同上根因）；目前 log 只存最後一則、present 時寫視窗標題，之後可改回檔案 log。

## 未完成

1. Diablo 目前過 ddraw＋dsound 載入、進 SVid（smackw32）後 assert：`range != free_ranges_end && range->end >= start (wine/unix/virtual.c:1416)`，NtMapViewOfSection 路徑（diablo19/20，黑畫面 guiFrame 1）。先查是 smackw32 還是 dsound 的 section mapping。
2. present 實際畫面未驗證（需過上一步）；8bpp palette 路徑、Flip/Blt 計數待量測。
3. dsound shim 同法（DirectSoundCreate）視 dsound builtin 是否可用再決定；音訊 PCM 驗證見 DESIGN.TODO.wine-audio。
4. D3D8/9、Glide、D2D 最小里程碑未做；長期仍是 opengl32 WebGL 橋。
