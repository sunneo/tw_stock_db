# DESIGN：Wine-on-wasm 優化全程記錄（FloatingAssistant）

狀態：進行中，隨進展持續更新（使用者 2026-12-19 07:18 指示）。本檔記錄整個優化過程與
最終結果：架構層、檔案區塊粗略說明（DESIGN 慣例）、每階段秒數對照、關鍵 root cause
與修法、deploy 版號歷程、未竟事項。即時推進/停手細節以 `docs/HANDOFF-wasm-wine.md`
逐節（§2.x）為準；早期設計推導見 `docs/DESIGN.wine-wasm.md`、`docs/PLAN.wine-native-host.md`；
未完成議題見 `docs/DESIGN.TODO.wine-*.md`。效能一律以秒報告（秒/幀、秒到選單），不用固定窗幀數。

## 目標

- 3D 遊戲在 Wine-over-wasm 上可玩，效率朝全 web 棧（JS/wasm/WebGPU/WebGL/Web Audio）
  近原生；圖形/音訊面 D3D、DirectDraw、Glide、D2D、GDI、DirectSound、winmm 並行補齊，
  驗證以 PCM/RMS 與截圖為準，不只看 API 成功。
- 基準（使用者）：Raspberry Pi 3B box86+x86 Wine（自編 2G+2G kernel）Diablo2 啟動
  10–20 秒、首頁後 1–2 秒到選單、順玩；理想形是 OpenDiablo2 式直接編 wasm（無 x86 翻譯層）。
- 順序：Diablo1 2D 先通（2D 繪圖計算量大於 3D），GLQuake/OpenArena/D3D/Glide/Diablo2 後排
  （Diablo2 無 shareware，需使用者合法檔案）。

## 架構層

1. **x86 執行核心**：自研 32 位元 x86 解碼＋直譯器＋基本區塊 JIT（dynarec → WebAssembly
   函式），x87 浮點、VMA 簿記。SMC（self-modifying code）以 commit 式版本化複本處理；
   時代 idiom 認出（fast inverse sqrt magic、Storm 產生的 blitter 等）把整段解碼換成
   host 實作，不精確者以 LSQ/數值擬合量測等價；AOT 方向：persistent tcache → offline
   AOT → idiom/macro 萃取，MPQ 資產層 AOT、clone detection。
2. **Wine 宿主層（wine-native-host）**：自編 Wine 10.0，PE 側（ntdll/kernel32/user32/
   shell32 等）、Unix 側與 wineserver 全部編 wasm32；客體與 Unix 側共用線性記憶體，
   Nt syscall 經 int 0x2e trap 查表派送；wineserver 有自己的線性記憶體與 fd 表。
   協作式多執行緒（coop）：單一 JS 執行緒上保存/還原 cpu.S+TLS+replyQ、FS base 切 TEB、
   runSlice 限步 round-robin，wsrv current/reply 路由隨執行緒切換（env `WINE_COOP_PTHREAD`，
   目前預設關，見未竟事項）。
3. **檔案層 overlay**：app 路徑唯讀；模擬的 `/work` 與 Wine 執行路徑放可讀寫 COW overlay，
   存檔/registry 落可寫層（跨 session 持久化未接，見未竟事項）。CD-ROM 虛擬媒體（D:）與
   MCI CDAUDIO 端到端通。
4. **2D 加速層（模擬 D2D 加速卡）**：guest 送 blit/fill/span/palette 指令，host/GPU 做像素
   （shader palette lookup、wasm SIMD span、dirty rect）。現行攔截點是 ddraw native shim
   （span/word 化）；present expand 本身僅 0.00057 秒/幀，瓶頸在 guest Storm blitter 與
   host syscall 路徑（PeekMessage/GetProp）。
5. **音訊**：dsound native shim（比照 ddraw）→ WAP1 framed PCM 經 wsrv_host 攔截
   `C:\wasm-audio.pcm` → worker_entry pcm_bridge 正規化 → cd_audio 出口 → Web Audio；
   佇列超即時 +3 秒丟棄並計數。winmm waveOut shim 尚未做（Diablo 音訊卡點）。
6. **網頁/桌面執行期**：Worker 入口＋訊息協定，資產依 manifest 下載驗大小/SHA-256
   （Cache Storage）；sampler（x86_sampler.js）在 vm 沙箱跑同一份打包 Worker 量測，
   支援連續幀錄影（SAMPLER_FRAME_DIR/FROM）與 PCM wav 出口（SAMPLER_PCM_WAV）。

## 檔案區塊地圖（粗略）

實作根目錄 `desktop-app/renderer/src/winewasm/`：

- `x86_subset.js`：x86 解碼＋直譯＋基本區塊掃描、宿主加速派送點、量測掛鉤；
  改它要重建 bundle。`x86_jit.js`：複合區塊 JIT、旗標活性、返回快取串接、tcache。
  `x87.js`：x87（含 PC24/PC53 inline）。`vma.js`：客體 VMA。`guest_fs.js`：客體 FS（對照路線）。
- `wine-native/m0_run.js`：執行器主體（PE 載入、Nt 派送、coop 排程器）。
  `unix_host.js`：真 Wine Unix 側（unix_min.wasm）宿主、request fd、TLS/TEB 墊片。
  `wsrv_host.js`：wineserver 宿主＋libc 墊片＋PCM 攔截。`host_overlay.js`：system32/nls/字型
  唯讀按需覆蓋層。`guest_debug.js`：客體除錯器、CallTracker。`nt_table.js` 等：syscall 對照表。
  `wasmdrv.c`/`wsrv_entry.c`/`unix_skel.c`：編進 wasm/客體的 C 入口。
- `wine-native/tools/ddraw-shim/ddraw_shim.c`：DirectDraw native shim（2D 加速攔截點）。
  `tools/dsound-shim/`：DirectSound native shim。`tools/x86_sampler.js`：量測/錄影取樣器。
  `tools/build_web_runtime.js`：打包 Worker。`tools/build_wine_assets.js`：資產目錄＋manifest
  （DLL 複製進目錄不進 manifest 等於沒載入，見 root cause）。
- `wine-native/web/worker_entry.js`：Worker 入口、pcm_bridge、資產下載。
  `assets_loader.js`：manifest 下載驗證。`shims.js`：Node 內建模組墊片。
- `wine-build/`：Wine 10.0/glibc32 wasm32 建置腳本與 patches。
- 文件：`docs/HANDOFF-wasm-wine.md`（每推進/停手一節）、`docs/DESIGN.wine.md`（本檔）、
  `docs/DESIGN.TODO.wine-2d-accel.md` / `wine-audio.md` / `wine-3d-game.md`（未完成議題）、
  `docs/BRIDGE.leader-muse.md`（leader/worker 發布協調，寫已發布版號）。

## 每階段秒數對照（sampler 量測，宿主負載影響大，同條件 A/B 才可比）

| 階段 | Diablo | WinQuake | 備註 |
|---|---|---|---|
| 主選單可達（截圖驗證完整） | 選單約 12.5–20 秒（負載高時 37–39 秒）；主視窗約 3.4 秒 | 主視窗約 5 秒 | diablo267 選單 logo/火焰/文字正確 |
| §2.165 進 Tristram 可移動 | 遊戲內 median 0.114 秒/幀（約 8.8 fps） | — | coop＋.snp 依賴鏈＋XLAT/LOOP 後 |
| §2.166 錄影管線 | 影片 17.28 秒、幀間隔 median 0.191 秒/幀（含錄影開銷） | 影片 33.36 秒、median 0.465 秒/幀 | 兩者當時無聲 |
| §2.167–168 dsound shim | 可玩無聲（掛 shim intro 卡住，見下） | median 0.399 秒/幀、PCM 約 22.4 秒、RMS 6542.7、dropped=0 | CD_AUDIO 另驗 RMS 8485.2 |
| §2.169 coop round-robin | 開 dsound 到主選單有聲（RMS 約 10k、peak 32767），未進 Tristram | — | Storm thread 卡 event 164 |
| §2.170 2D 量測 | present expand 0.00057 秒/幀（word4 0.00033、dirty10% 0.00007） | — | 瓶頸 guest blitter，非 present |
| §2.171 2D 第一刀 | 遊戲內 0.112→0.094 秒/幀（207 幀/50 秒） | — | ddraw shim span/word 化 |
| §2.172 2D 第二刀 | 遊戲內 0.094→**0.071 秒/幀**（255 幀/50 秒，全程 0.075） | — | present diag early-exit＋expand8 word 化 |
| §2.173 新版錄影 | 影片 24.12 秒（run 28–52 秒、119 幀）；錄影中遊戲內 gap median 0.113 秒/幀，無錄影 0.071 | 影片 24.89 秒含音訊、median 0.398 秒/幀、mean −12.6 dB、peak 0 dB | 錄影寫 PNG 本身拉慢，數字分開標 |

| §2.174 host 快取第一刀 | 遊戲內 median 0.072 秒/幀（≈0.071 基線） | — | GetProp 快取命中 72198/72546、request 37889→9666 次、dispatch 2.24→0.63 秒；省下時間被 poll 迴圈多轉吃掉（Peek 32694→72189 次、99% 回 FALSE），幀率瓶頸轉到 Peek/CallOneParam 每輪成本＋guest busy |
| §2.175 JIT 逃脫消解 | 遊戲內 median 0.077 秒/幀（251 幀） | lods/scas/cmps/xlat/lahf/sahf inline，翻譯 throw 逃脫全消、總逃脫約 358k→80116 次（剩 x87 70223＋gate 9339）；幀率仍被 poll 迴圈＋宿主負載吃掉，不宣稱改善；menu 雜訊確定性重現（PNG 232635 bytes 與 §2.174 相同） |
| §2.176 x87 逃脫消解 | 遊戲內 median 0.073 秒/幀（256 幀） | fild m64/fnstsw m16/fxam/fcompp inline，總逃脫 80116→19293、unknown x87 70223→8264；剩數學庫 fyl2x/f2xm1/ftst/fscale/fld tbyte 各約 1393 次 |

目標：Diablo 遊戲內 0.05 秒/幀。宿主大頭（§2.172，50 秒）：PeekMessage 32694 次/4.22 秒、
GetProp 33218 次/2.45 秒、NtWait 2.35 秒、Delay 1.87 秒——host 快取是下一刀最大項。

## 關鍵 root cause 與修法

- **SMC**：生成碼 JIT 驗證與 local eviction（§2.159 載入熱點 10.29→0.28 秒；v793 SMC local
  eviction＋x87 PC24/PC53 inline，x87 inline escapes 百萬級→約 7–21k，tcache warm hits 1011/1017）。
- **palette**：ddraw present palette 展開與 GDI palette handle 快取（§2.161）；GetDC seed
  預建 256 LUT、ReleaseDC exact-match hash（§2.171）。主選單雜訊/logo 角顏色仍待查。
- **COW overlay**：app 目錄可寫 COW overlay 修角色建立（§2.160）；跨 session 持久化未接。
- **coop 執行緒**：假 pthread_create 只會讓主執行緒等假事件（§2.162）；真協作排程＋wsrv
  current 切換＋wake 合成＋CoopExit 喚醒後 SNet dialog 消失（§2.163–164），round-robin 後
  Diablo 開 dsound 可到選單有聲（§2.169）。
- **.snp 依賴**：SNet「Invalid network provider name」真因是 battle/standard.snp 依賴鏈
  （WSOCK32→iphlpapi 等）不在資產 manifest；build_wine_assets 補 wsock32/iphlpapi/dnsapi/
  nsi/tapi32/hid/setupapi/cabinet 後 standard.snp 載入、dialog 消失（§2.165）。
- **XLAT/LOOP**：載入碼崩在未實作 opcode 0xD7（XLAT）與 0xE2（LOOP 家族）；x86_subset 補
  decode＋直譯＋JIT cond 後進 Tristram 且角色可移動（§2.165）。
- **dsound shim**：looping Unlock 整塊重送（dropped 57–65MB）改只送播放游標 delta 後
  dropped=0、RMS 6542.7（§2.168）；QI GUID 嚴格化。Diablo 掛 shim 仍卡 Smacker/winmm
  intro alertable wait（NtWaitForAlertByThreadId 44.6 秒），dsound.dll 停放、維持可玩無聲。
- **2D 加速**：shim 逐像素 memcpy_/palette 換算/全掃 diag 是熱點；span/word 化＋diag
  early-exit 兩刀 0.112→0.071 秒/幀（§2.171–172）。Storm blitter idiom 換 host span 未做。
- **sharedSync 全複製 bug**（§2.157）與資產 manifest 缺口（複製 DLL 不進 manifest 等於
  沒載入）是同類「看似做了、實際沒生效」教訓：驗證要看 mods/載入清單與截圖，不看檔案存在。

## deploy 版號歷程

- v784–v793：GUI 真程式上線（計算機/記事本/小畫家/接龍）、Diablo 主選單完整（v792）、
  SMC＋x87 inline（v793）。leader Claude 接手發布（BRIDGE.leader-muse.md，v794 起）。
- **v801 已發布**（§2.170，2026-12-19 06:26 輪）：§2.157–2.169 累積，desktop-app
  960e3b136、desktop-app-patch 37430ca18、manifest 801、123 檔 md5 全對、ls-remote 驗證。
  BRIDGE 已補寫已發布 v801/下一版 v802（§2.172）。規則：deploy 每次 +1、BRIDGE 寫版本號、
  不搶發，發布前 fetch＋BRIDGE 實查；下一版 **802**。
- 缺口：--no-web（網頁版 SHA 未釘 960e3b136，待 leader 補）；coop env gate 預設關，
  瀏覽器端 Diablo 進 Tristram 需開啟才成立；shim 改動（§2.171–172）不在 patch bundle，
  累積待 v802。

## 未竟事項（依序）

1. PeekMessage host 快取（GetProp 已快取 §2.174；Peek 72189 次/4.45 秒、99% 回 FALSE、flags=PM_REMOVE，需正確失效設計：input/send/timer/paint 任一可能產生訊息）；NtUserCallOneParam 70805 次/0.74 秒同屬 poll 每輪成本；dg_cmd 指令分布讀出；
   Storm blitter idiom 認出換 host span；dirty rect present；shader palette LUT；GDI 攔截。
   目標 Diablo 0.071→0.05 秒/幀。
2. Diablo 音訊：winmm waveOut shim（Smack/Storm 走 waveOut）或查 coop alert-wait；
   有聲後重錄影片驗 fps＋聲音。WinQuake peak 觸頂 32767 段落待查。
3. overlay 跨 session 持久化（/work＋Wine 路徑可寫層保留存檔/registry）。
4. 待查 bug：dialog 無文字（瀏覽器 guiPresent popup 插入順序合成假設 §2.175，背景蓋文字；
   修法候選面積由大到小合成或 gui_window 帶 z-order）、主選單雜訊（§2.175 確定性重現，
   title→menu 轉場未完成 paint 被 present）、DIABLO logo 角顏色。x87 unknown 逃脫 70223 次/50 秒待分類。
5. coop 預設開的決策與 --no-web SHA 釘版（leader）；資產缺口 hid/setupapi/cabinet/
   msacm32＋audio DLL 正式打包。
6. 之後：GLQuake/OpenArena、D3D/Glide wrapper、Diablo2（需使用者合法檔案）。

## 運作規則

- 每推進/停手寫 HANDOFF 一節；DESIGN.* 含檔案區塊粗略說明；DESIGN.TODO.* 標未完成。
- 只有需要使用者 take action 才停；回報附秒數與截圖；錄影標時間戳/fps。
- 不讀 `desktop-app/builtin-secrets.json`；他人未提交檔案不動；生成檔（manifest/bundle）
  永遠重跑產生器、不手動 merge。

- §2.177（2026-12-19）：ftst/fscale/fld tbyte/fstp tbyte 精確 inline＋fxam 52 位元 mask 被 i64_const 32 位元截斷的 latent bug 修復（零誤判 denormal）；Diablo 50 秒逃脫 19293→15387、unknown x87 8264→2786（剩 fyl2x/f2xm1）、遊戲內 0.071 秒/幀、menu 12.61 秒；回歸 558/8/7 全綠，未 deploy（下一版 802）。

- §2.178（2026-12-19）：PeekMessage FALSE 快取量測負結果——poll 迴圈形狀 Peek→CallOneParam(routine7)→GetProp，66085 次/50 秒、4.28 秒；快取命中 80536 但 guest pacing spin 更多次（86733）、真 Peek 65→510µs 集中化，遊戲內 0.070–0.089 秒/幀無改善，已 revert。幀成本大頭改看 DispatchMessage callback／StretchDIBits／EndPaint。

- §2.179（2026-12-19）：選單雜訊定位——menu14/16/18 hash 全同 68a1630e、12.635→19.284 秒零幀、dialog 640x482 從未 flush、滑鼠/Down 不重畫；排除 GetProp cache/coop/ddraw shim D2D/Esc 時機（A/B 同 hash），root cause 方向為 modal dialog paint 不 present/flush 到宿主（與 dialog 無文字同源）；遊戲內 0.074 秒/幀、逃脫 15391，未 deploy（下一版 802）。

- §2.180（2026-12-19）：選單雜訊續查——宿主 surface re-flush（PeekMessage poll、300ms 節流、hash 變才送）與 shim modal timer（250ms、primary hash 變才 re-present＋InvalidateRect dialog）皆實作；證明 surface/primary 本身即雜訊、present 後 primary 不再變、invalidate 不修復，根因窄化到 primary 內容寫入（疑 §2.175-177 JIT inline，exclude 太慢未定）；遊戲內 0.074 秒/幀，未 deploy（下一版 802）。

- §2.181（2026-12-19）：選單雜訊 A/B——新增 jitDisable bisect gate（str175/misc175/x87new/strall，SAMPLER_JIT_DISABLE），四組 28 秒 menu hash 全同雜訊版 68a1630e，§2.175-177 JIT inline 與字串指令整族排除（misc/x87new 在 menu 前未執行）；下一步 shim ring 匯出追 Blt dst/caller 或 present 停止條件。未 deploy（下一版 802）。

- §2.182（2026-12-19）：選單雜訊根因定位——新增 dg_ring magic header＋SAMPLER_MEMSCAN ring 匯出與 guiDiag per-hwnd flush 統計；ring 證明 present 持續（139 次）但 gui frame 12.82 秒後歸零，guiDiag 證明只有主視窗曾 flush、dialog surface 從未到宿主，雜訊與 dialog 無文字同源於此 flush 缺口；present 改打主視窗/ShowWindow/GdiFlush A/B 皆無效已撤。下一步 wasmdrv 註冊/flush dialog surface（重建 unix_min）。未 deploy（下一版 802，BRIDGE 版號待核對）。

- §2.183（2026-12-19）：選單雜訊＋dialog 無文字修復。SAMPLER_SURFSCAN 掃 win32u surface BITMAPINFOHEADER（color_bits 在 hdr-4）證明 dialog surface 640x512 存在但 bits 全零；ring hdr present 診斷證明主視窗 WS_VISIBLE+topmost 蓋住 dialog、present target 從未切換、dialog paint 全被 clip。修復：ddraw present 改打可見前景視窗＋每 target raise topmost 一次。驗證：dialog flush 31 次、幀到 16.95 秒、menu 截圖完整（logo/火焰/文字）、50 秒實玩進 Tristram、median 0.074 秒/幀無回歸。未 deploy（802 待 BRIDGE 版號核對）。

- §2.184（2026-12-19）：class dialog 黑畫面追查（present 有到、ddraw palette 全零走 GDI logical palette、primary indices 完整；CLIPCHILDREN 與 palette 門檻兩修法 A/B 排除）＋stale surface reflush 修復（已銷毀視窗 bits 重用送白噪聲回瀏覽器；淘汰同 bits 舊 entry、reflush 只送最近 hwnd，選單 dialog 最後幀 22.3→19.24 秒）。未 deploy（802 待 BRIDGE 核對）。

- §2.185（2026-12-19）：新錄影 Diablo 52 秒/313 幀（選單完整無雜訊、class 仍黑、Tristram 移動；in-game median 0.107 秒/幀含錄影開銷，無錄影 0.071-0.077；無音訊）＋WinQuake 36 秒/55 幀（median 0.455 含錄影、CD 音訊併入）。未 deploy（802 待核對）。

- §2.186（2026-12-19）：class dialog 黑畫面修復。memscan dump 證明 primary indices 完整（灰階即完整 Choose Class dialog），但 dg_pal_cache rgb nz 只有 19（flags-only palette 以 DWORD 非零計數冒充 nz=255 覆寫好 palette）。修復：cache 改 rgb 計數＋完整/bright 門檻＋單調不覆寫、GDI logical palette 入 cache、DC palette 只接受完整者（20 色作 fallback）、handle scan 節流。驗證：class dialog 完整顯示（median 0.050-0.056 秒/幀）、選單乾淨、52 秒錄影到 Tristram（in-game 0.114 秒/幀含錄影、無音訊）。未 deploy（802 待 fetch 核對）。

- §2.187（2026-12-19）：class/name 頂部 banner 雜訊診斷。ring 去 present spam 後實測：banner 由 guest Lock/Unlock 直接寫入 primary（125,0-514,153、59210 bytes、每 stage 重寫、內容動畫變化），無 GetDC/Blt 參與，indices 本身橫條紋——非 shim mapback/Blt/present palette 問題，待查 guest Storm blitter 來源/translation table。WinQuake 同步錄影 30 秒（median 0.209 秒/幀含錄影、音訊 peak 32767）。未 deploy（802 待 fetch 核對）。
- §2.188（2026-12-19）：banner 雜訊 A/B。strall 全直譯與 storm.dll+0x9000..0xb000 JIT exclude 後 class hash 皆 ca70a945 不變（class median 0.050-0.052 秒/幀），字串 JIT 與該 Storm 區間翻譯排除；generated blitter 在 heap 執行未被 exclude 覆蓋。banner indices 無 shear/field/16bpp 結構（run mean 2.13、de-shear 平坦）。遠端實查 PATCH_VERSION=801、worker 領先 16 commit，下一版 802。錄影 diablo197（47.68 秒無音訊）/quake198（21.2 秒含 AAC）交付。
- §2.189（2026-12-19）：deploy v802（desktop-app cb3a0c780、patch 89a7e889e、manifest 802/123 md5 全核對；build 分段 mangle-only 20.7 秒＋web-lazy 47.3 秒）。banner heap JIT exclude（20000000-22000000）後 class hash ca70a945 不變、median 0.054 秒/幀，generated blitter JIT 排除；嫌疑轉直譯器語意/來源/translation/Lock pitch。

- §2.190（2026-12-19 12:0x）：banner 追查——Storm SBltROP3 生成 row code 為逐 byte copy（反組譯證實），blitter 執行忠實；嫌疑轉來源 bitmap/src pitch/SRCAND+SRCPAINT mask 合成。class median 0.046-0.052 秒/幀，v802 已發布、下一版 803。

- 音訊出口（§2.191）：dsound shim 全 frame 對齊、partial Unlock 發繪製 region、WAP1 reserved=buffer id；host per-stream PcmStreamConverter（leftover+resample 相位連續）與 per-stream queue cap（縮短不整段丟）；sampler wav 依 id/時間戳混音補零。WinQuake corr 0.161→0.993、單聲道 64%→0%、跳變 1.89%→0.03%；Diablo menu 音樂/音效分路有聲，Tristram 卡 event164。

- 音訊音量（§2.192）：dsound shim 出口套用 volume/pan（百分貝→Q16 gain、pan 衰減對側、8/16-bit、靜音不送）、frequency 決定 eff_rate；WAP1 reserved=bit31|(vol+10000)<<16|id，PCM_AUDIO log 帶 vol。Diablo menu vol=0 未行使、遊戲內距離衰減才行使；WinQuake 長靜音為慢幀 underrun，pacing 虛擬時鐘待查。

- Diablo event164（§2.193）：Storm 音效 coop 執行緒與主執行緒以 event164/done-event ping-pong 同步（52 秒 207 次），不是死等；load 黑畫面是主執行緒逐命令同步耗盡時間、present 停。pendingYield 節流與 coop slice 預算不可拿掉/加大（餓死主執行緒/輸入遺失，A/B 已證）；壓縮輸入腳本會遺失 name 打字。

- deploy v803（§2.194）：§2.191-§2.193 音訊修復上線（desktop-app da60216dd、patch 86b79ecda、manifest 803/123 md5 全核對）；下一版 804。

- Diablo event164 解開（§2.195）：coop 執行緒無限等待（timeoutPtr=NULL）立即 yield 回主執行緒，不坐滿 50ms CoopYield 門檻；有限 timeout 保持 50ms（winmm 週期等待靠逾時）。Storm 音效 ping-pong cycle 中位 86→6ms，Diablo 帶聲進 Tristram（PCM 到 51 秒、wav corr 1.0、單聲道 0%、跳變 0%）。原則：協作排程的等待讓出要看 timeout 語意——無限等待只有對方能喚醒，坐等是純稅；有限等待的逾時本身是進度，不可被節流吞掉。

- deploy v804（§2.196）：§2.195 event164 修復上線（desktop-app dc0d62219、patch ed3e5d310、manifest 804/123 md5 全核對）；下一版 805。

- 帶聲幀速基準（§2.197）：Diablo Tristram 帶聲 median 0.111-0.139 秒/幀（無聲舊基準 0.074），幀間隔 0.05/0.14 秒雙峰；效能目標須以帶聲分段量測為準，先 A/B 分辨 coop 音效稅／present／遊戲 pacing，再動 blitter idiom。

- 帶聲幀速歸因（§2.198 A/B）：Diablo Tristram 帶聲 median 0.104 秒/幀（n=46）vs 無聲 0.065（n=136），雙峰只在帶聲組；StretchDIBits 單次成本相同，稅在主執行緒 pipe wait loop——每圈一個 coop slice 後 sleepMs(timer)。設計原則：coop slice 有進展時 wait loop 不睡 timer，連續跑 slice（有界）直到 reply/無 runnable，sleep 只用於真閒置。

- wait loop 修正與 pacing 邊界（§2.199）：coop hook 回報有無跑 slice，pipe wait 有進展時不睡 timer（有界 16 圈）；NtWait 總時 14.9→9.6-9.9 秒但 Diablo 帶聲幀速 median 未改善（0.104→0.139 秒/幀，44-52 秒 0.111→0.120），省下的牆鐘轉成 PeekMessage 輪詢——幀率由遊戲 pacing／音訊時鐘決定。設計原則：排程修法先量 wait 牆鐘與幀速兩者，wait 變快不等于幀變快；長尾 stall（約 46 秒 refill）須窗口儀器化再修。

- stall 歸因修正（§2.200）：WINE_STALL_TRACE 儀器化證明 Diablo 約 46-48 秒 refill stall 期間主執行緒從未在 pipe 等 >250ms（STALLTRACE/STALLEND 皆 0），尾段在 NtUserPeekMessage 輪詢＋Diablo 本體 stack——stall 是 guest pacing 自旋等 guest 側條件（音訊游標/tick/Storm 完成旗標），非 host 排程。設計原則：長幀間隔先分 host 阻塞與 guest 自旋，儀器化 env-gated 保留（__wineCoopState 快照）供後續窗口取樣。

- 儀器化有效性（§2.201）：env-gated trace 必須驗證真的啟用——sampler/worker_entry env 白名單未含 WINE_STALL_TRACE 時 §2.200 的「0 筆」是假陰性，且 STALLEND 作用域 bug 一啟用即 crash。設計原則：新 trace 先以已知長等待窗口（如 load 段 909ms STALLEND）證明儀器活著，再用 0 筆下結論；白名單與透傳與儀器化同輪交付。實測修正：Diablo 遊戲段主執行緒是 NtDelayExecution Sleep pacing（約 24 次/秒）＋win32u callback，tick 正常前進，非 PeekMessage 自旋。

- Sleep 分段與 coop 排程（§2.202）：主執行緒 Sleep/select 不可整段 hostSleepMs 睡滿——睡期間其他 guest 執行緒不跑、但 dsound 位置以牆鐘前進，refill 落後形成 pacing 稅。改 5ms 分段、段間跑 coop slice 與輸入鉤子、fd 就緒提前返回，總睡眠長度不變。Diablo 帶聲 median 0.138→0.094 秒/幀（44-52 秒 0.115→0.087）。設計原則：host 同步阻塞（sleep/wait）期間必須持續排程 coop 執行緒，阻塞長度照 guest 語意、排程不可停。

- deploy v805（§2.203）：§2.199-§2.202 上線（desktop-app a7fc92f6f、patch 7f74f5d21、manifest 805/123 md5 全核對）；Diablo 帶聲 0.094 秒/幀。下一版 806。

- §2.204 WinQuake PC64：CW=0x33f 使 x87 arith 全 escape（58886/61681）；新增預設關的 x87Pc64As53 A/B 開關（PC64 走 f64 路徑，53 位元捨入非 exact），esc→11634、median 0.411→0.337 秒/幀、q20 hash 不變。exact PC64 待 64 位元 mantissa mirror。

- §2.205 fsin/fcos inline（僅 x87Pc64As53 近似層）：quadrant reduction（Cody-Waite pi/2 hi/lo/lo2）＋|r|<=pi/4 多項式（sin r^15／cos r^14），gate |x|<=4096（WinQuake sin table 角度至 276 rad）；WinQuake esc 11634→2783、q20 hash 不變；TCACHE_VERSION 3。旗標關走 escape 保 80 位元 exact。

- §2.206 16 位元 shift/rotate inline 全面化：CL 計數、計數>=16、ror 比照 8 位元公式（寬度 16、與 shiftJS16 逐位元），TCACHE_VERSION 4；WinQuake esc 2783→1377（剩全 x87 gate fallback）、q20 hash 不變。

- §2.207 fsin/fcos PC24：WinQuake gameplay cw=0x0c3f（PC24+RC trunc）使 §2.205 fsin/fcos 全 escape 並連鎖 mantNeg；gate 放行 PC24 任意 RC、結果依 RC 捨入 24 位元（近似層內），esc 1377→54（剩 fistpll exact-80 運算元）、q20 hash 不變；TCACHE_VERSION 5。gateWhy 分桶須查 top+mask，查 st(1)/誤標 PC 會誤導歸因。

- §2.208 m64 mirror：狀態區 slot 101+2p/102+2p 存 80 位元 mantissa，mirrorOut 全寫、mirrorIn 於 mant<0 無 mask 時物化；fist64 以 i64 keep/guard/sticky exact 捨入（e in [-63,62]、正值 e<=61），WinQuake esc 54→0。inline 寫入必留 mant>=0 或 f64 mask 是 stale m64 不被讀的前提，新增 inline 寫暫存器路徑須維持此不變量（或同步更新 m64）。wasm_emit 缺 opcode 會讓 JIT 編譯靜默失敗全直譯，esc/hits 斷言是必要防線。TCACHE_VERSION 6。

- §2.209 exact-80 搬移：m64Known（整數位元=1）為 exact 已知判準；copyReg/fxch 同步 m64，fld tbyte 正規 exact-80 全 inline（f64 精確值仍走 f64 mirror 路徑保 arith inline、其餘 mant24/mask=0/m64/se），fstp tbyte m64 原樣寫出。TCACHE_VERSION 7。deploy 前置：publish.sh dirty guard 擋他人未提交來源（含 build-assistant.js）時不可 --skip-build 硬發（bundle 會缺新碼或嵌入半成品），累積待發並在 HANDOFF 記錄。

- §2.210 exact PC64 add/sub：FPATH=3（PC==1/3 的 fadd/fsub/fsubr，優先於 as53 近似層）；運算元 exact m64 三來源（mant24<<40／mask mant53<<11／m64 mirror），128 位元對齊＋sticky（sticky 只在指數差 d>64 出現，此時正規化 shift<=1，rem/half/sticky 判定 exact；相減 sticky 改寫 (M128-1)+sticky），RC0..3 捨入 64 位元，gate 指數 [-16319,16381] 保結果常態或零。結果 storeExact64 同步 se/mant24/tag/m64，低 11 位元零且 f64 指數範圍才寫 mask——exact 結果多為 mant<0 無 mask，下游 fstp m32/m64、fcom gate 尚不收（WinQuake esc 86），下游 exact 轉換是下一步。i64 locals 3→7（FA64..FD64，f64 locals 後移）；i64_const 只編 32 位元常數，大 mask 須以 shift 組裝（fld80 低 40 位元檢查曾因此被截成 -1）。TCACHE_VERSION 8。

- §2.211 exact 下游：fst m32/m64 在 mant<0 無 mask 且 m64 已知時走 FPATH=2 fstExactEmit（m64 依 RC 捨入 24/53 位元，gate 結果常態 E in [-126,126]/[-1022,1022]，旗標照直譯器丟棄 fl 不 raise）；fcomMem/fcomReg 運算元 exact 已知（mant24/mask/m64/零）走 FPATH=3 fcomExactEmit（sign/exp/m64 比較，mem m32 denormal 經 loadF32Op 正規化亦 exact）。WinQuake esc 86→0。wasm_emit 無 i64_xor（0x85 未定義），清位元用 i64_sub；新用 opcode 前先查 wasm_emit 表，否則 translate 丟錯整塊 escape 且不易察覺。TCACHE_VERSION 9。

- §2.212 exact PC64 fmul：opKey=1 於 PC1/3 走 FPATH=3；128 位元乘積以 32 位元 limb 組（lo32=<<32>>32，避 i64_const 只編 32 位元常數的截斷），中段係數 t=(p0>>32)+(p1 低32)+(p2 低32)，lo=p0低32|(t低32<<32)、hi=p3+(p1>>32)+(p2>>32)+(t>>32)。正規化二分：P>=2^127 keep=hi/rem=lo/E=EA+EB+1，否則 keep=(hi<<1)|(lo>>63)/rem=lo<<1/E=EA+EB，rem exact 無 sticky，捨入尾段同 §2.210。gate 指數和 [-16380,16381]（零免）保證結果常態且捨入進位不溢位；溢位/denormal/unnormal escape 直譯器。TCACHE_VERSION 10。exact 四則只剩 fdiv/fdivr（長除法）未 inline，之後 PC64-as53 近似層可退場。

- §2.213 exact PC64 fdiv/fdivr：opKey=6/7 於 PC1/3 走 FPATH=3；divr 先 swapAB64 統一被除數 A/除數 B。MA<MB 時 E=EA-EB-1、rem65=MA<<1，否則 E=EA-EB、rem=MA；64 步二進位長除法逐位產商（rem65 以 FSTK 高位＋FH64 表示，減除數後 rem<除數），末 rem<除數，捨入以 rem vs 除數-rem 判 2*rem vs 除數免溢位、tie 看商 LSB，尾段同 §2.210。gate 補除數非零（FPATH=3 原缺）＋指數差 [-16381,16382]（零被除數免）保證結果常態；溢位/denormal/unnormal escape 直譯器。TCACHE_VERSION 11。exact 四則（add/sub/mul/div）至此完成，PC64-as53 近似層可評估退場。

### §2.214 exact PC64 fsqrt＋as53 退場（2026-12-19）
- 檔案區塊：`x86_jit.js` sqrt64Emit（storeExact64 後）、fsqrt gate/emit 分流（FPATH=3 exact／1 f64）、fsin/fcos 解碼與 gate、TCACHE_VERSION 12；`x86_subset_test.js` exact fsqrt 測試區塊。
- 設計：PC64 運算全面 exact（四則 §2.210/212/213＋fsqrt 本節），f64 近似只剩 fiArith PC64 與 as53 旗標下的 fsin/fcos；預設路徑不開旗標即 exact 且 esc 18/30 秒 demo，量測腳本不再需要 SAMPLER_X87_PC64_AS53。fsqrt 用 restoring 整數平方根而非 Newton：64 步 i64 運算、rem exact 判捨入、無收斂/修正證明負擔。

### §2.215 exact PC64 fiArith/ficom（2026-12-19）
- 檔案區塊：`x86_jit.js` loadIntExact（loadRegExact 後）、arith64Emit/fcomExactEmit intMem 分支、fiArith/fiCom gate（pc53Gate(opKey)/A-exact 分流）與 body 分流、TCACHE_VERSION 13；`x86_subset_test.js` exact fiArith/ficom 測試區塊。
- 設計：整數運算元先正規化成 exact-80（clz 移位，零/INT_MIN 皆 exact）再共用 §2.210/212/213 exact 四則與比較，不另寫整數專用算術；gate 只需補 fimul 指數和上限（int 指數<=31 是常數界）。至此 PC64 arith/com/sqrt 全 exact，as53 旗標只剩 fsin/fcos PC64 量測近似（預設關、esc 18/30 秒 demo 為其 gate fallback）。

### §2.216 tcache 持久化設計（tcache_store.js／worker_entry.js／m0_run.js）

- **分層**：x86_jit makeFactory 只認同步 `cpu.translationCache {get,put}`（§2.154）；持久化層 `wine-native/tcache_store.js` 在同步介面後接非同步後端。啟動 preload 把現行版條目整批讀進 Map（get 零 await，瀏覽器 IndexedDB 與 sampler 檔案後端同型）；put 先進 Map 再 fire-and-forget 寫後端，pending 佇列以 flush(timeout) 有界落盤。正確性不依賴快取：後端任何錯誤吞掉當 miss，key 本身含版本＋guest bytes hash（§2.154），舊版/改碼自然不命中。
- **LRU**：Map 插入序即 LRU 序，get touch 移到最新；淘汰以總 bytes（預設 128MB——WinQuake 1614 條實測 78MB，32MB 會淘汰大半）與條數（8192）雙上限，淘汰同步刪後端；單條大於上限直接不收，避免淘汰全表。preload 依 lastUsed 舊→新插入使 LRU 序正確，舊 TCACHE_VERSION 條目順手刪（永不命中、只佔配額）。
- **export/import（FAP）**：整包 bundle `FATC1|u32 version|u32 count|每條 u16 keyLen,key,u32 bytesLen,bytes,u32 metaLen,metaJSON{escRecs,reexec,lastUsed}`。匯入先全解析驗證（magic/版本/長度/meta）才插入，損壞或版本不符整包拒絕。宿主可把 bundle 存進使用者提供的 FAP/檔案，下次以 msg.tcacheImport 帶回、msg.tcacheExport 取回新包；無 FAP 時 IndexedDB（db `fa-wine-tcache`）為預設後端。
- **接線**：`web/worker_entry.js` 在 runEmulator 前建 store＋preload＋import，stderr 印 `TCACHE version/preloaded/imported/entries/bytes/preloadMs` 與結束統計，msg.tcache=false 可關。`m0_run.js` 以 opts.translationCache 注入，但不覆寫 cpu 上已設者——X86Cpu 建構子內 sampler probe 先設檔案後端，覆寫會使量測後端失效（§2.216 實測抓到）。
- **量測**：WinQuake 冷 compile 10.922 秒→暖 7.117 秒、emitMs 3.788→0.715 秒、hits 1543、preload 0.668 秒（1614 條/78MB，檔案後端）；剩餘 compile 為 modMs（V8 編 wasm bytes，命中仍在）與新區塊 miss。DLL AOT 方向即在此之上預先產生 bundle 隨資產出貨。

### §2.217 dsound Lock wrap split 設計（dsound_shim.c buf_Lock）

- **合約**：DirectSound Lock(offset, bytes) 跨 ring 結尾時回傳兩段：segment1 到 ring 結尾、segment2 從 ring 開頭補足；guest 對兩段 paint 後 Unlock(p1,b1,p2,b2)，shim 以 painted-region emit（§2.191）依序送出。README 自始宣稱 wrap split，但實作把 bytes clamp 到 `size-off`，segment2 永遠空——合約與實作不一致即 bug 本體。
- **量測方法**：pacing underrun 不看 RMS，看 cover＝ΣPCM 音長／chunk 到達 span 與播放游標模擬 underrun（cursor=max(cursor,arrival)+dur）。dropped/trimmed=0 先排除 worker_entry allowance 丟棄；steady-state dt≈dur 排除 paint 速度；剩餘缺口對照 ring lap 週期定位到跨界遺失。修復後同表對照：cover 78.3%→86.7%、underrun 6.56→4.59 秒。
- **邊界**：lock bytes 超過整個 ring 時 clamp 到一 lap（真 DS 回 DSERR_INVALIDPARAM，guest 不應如此呼叫；clamp 保守不崩）。ENTIREBUFFER／FROMWRITECURSOR 路徑不變。stall 期 guest 不 Unlock 時維持靜音，不合成 ring loop 重播——重播是「重複」聽感來源，靜音＋縮短 stall（perf）才是正確方向。

### §2.224 ddraw present_timer invalidate 設計（ddraw_shim.c present_timer）

- **原則**：shim 人造的 WM_TIMER／Invalidate 是模擬全螢幕 scanout 的手段，不得改變 guest 訊息佇列的空/非空節奏。Storm SDlg timer 只在 PeekMessage 無訊息分支檢查（§2.223），任何週期性無條件 invalidate 都會以 WM_PAINT 餓死它——症狀不在 shim 自己的畫面，而在 guest 動畫停擺（banner logobuf 未合成）。同類人造訊息（timer、invalidate、post）新增前先問：佇列還會不會空？
- **修法形狀**：invalidate 與造成它的 present 綁定（represented 才 invalidate），不與 tick 綁定。hash-gate 已存在於 re-present，invalidate 共用同一 gate；§2.179 的「present 蓋掉 dialog paint 需重畫」在 represented tick 仍成立，靜止畫面則完全不製造 paint。
- **量測**：get_message 層計數（unix_host GUIDBG MSGDBG，header/reply 原始字）可直接判讀佇列節奏：空回覆次數、WM_PAINT/WM_TIMER 分布、wparam 分布。block-entry trace 在 JIT chaining 下不可靠（§2.223），wineserver request 層是可靠觀測點。

### §2.225 host shim 出貨設計（host_shims.js／tools/embed_host_shims.py／web/worker_entry.js）

- **原則**：guest 側 shim DLL 是宿主程式的一部分，必須隨宿主版本出貨，不能靠使用者目錄裡的手複製檔案——否則 C 修復 commit 了、deploy 了，使用者跑的還是舊 shim（§2.217/§2.224 皆中）。shim 原始碼在 tools/*-shim/*.c，建置產物經 embed 腳本轉成產生檔 host_shims.js 進 bundle；改 shim C 後必須重建 DLL＋重跑 embed，測試以 md5/size 鎖定內嵌內容。
- **注入形狀**：只覆蓋「已經在用 shim」的 app（目錄已有同名 DLL 或 override 明示 native），不替沒用 shim 的 app 擅自啟用 native override——啟用與否是 app 相容性決策，更新已啟用者是版本一致性。注入點在 worker_entry 掛載 appFiles 之前，override 同步補齊，stderr 留 `SHIM injected` 行供驗收判讀。
- **量測**：驗收要故意把目錄換回舊 shim 再跑（本輪 pre202），證明修復來自注入而非目錄檔案；截圖時機須等 guest timer 合成（menu 首幀後數秒），早期截圖雜訊不代表注入失敗。

### §2.226 Diablo 帶聲 Tristram 與 PCM pacing 設計註記

- **event164 定性更新**：Storm 音效 ping-pong 本身不是死等（§2.193），是主執行緒時間預算問題；累積效能修復後同腳本帶聲進城，證明不需改 coop 節流/預算（§2.193 A/B 排除項維持有效）。驗收帶聲進城必須同時給截圖（城鎮畫面）＋stream 分路量化（logo/menu/Tristram 各 stream 的時間窗、peak、dropped/trimmed）＋wav 逐秒 RMS 連續性，不能只報總 RMS。
- **pacing 原則**：PCM 生產速率必須以 guest 游標的即時推進為準；chunk 音訊秒數（bytes/byte_rate）與到達間隔的比值是 pacing 健康指標，持續 >1 表示 shim 游標超前或整圈重送，host queue cap 只是吸收層、不是修復。量測先行：記錄 queue depth 與 delta/buffer_len 分布，再決定修 shim 游標或 host 節流。

### §2.227 PCM pacing 量測單位（web/worker_entry.js __faPcmSink）

- **單位原則**：PCM 出口 log 的 bytes 是正規化後 44100 stereo s16（176400 B/s），guest 格式只決定 guestBytes 與 byteRate；任何 pacing 判讀必須用 audioSec（正規化秒數）對牆鐘間隔，或直接讀 aheadSec（queuedSec 減牆鐘＝佇列超前量，穩定小正值＝即時、持續增長＝生產者超前、負值＝underrun/靜音段）。§2.226 的 4 倍超前是單位誤讀（22050 mono16 guest rate 恰為正規化 rate 的 1/4），不是 shim 游標 bug——查 pacing 前先確認量測單位，再查 cur_pos/Unlock。
- **驗收形狀**：aheadSec 範圍＋dropped/trimmed＋wav 量化（active/corr/單聲道/跳變）＋截圖，四者一起給；只報 RMS 或只報 chunk bytes 都會誤導。

### §2.229 validate/compile 稅與量測腳本條件等待（x86_subset validateBlock／x86_jit codegen／x86_sampler input script）

- **稅的形狀**：Diablo 52 秒 busy 17.35 秒中，SMC validate 約 2.4 秒（3.17M calls、602.8MB 逐 byte FNV、0.78 us/call 微基準）、JIT compile 4.24 秒（genMs 2.79 秒為主、emit 1.67 秒）。hash 改 aligned32 xor-fold 只省約 5%（0.74 us/call），不值得動正確性面；compile 槓桿是 codegen 產生速度、複合區塊大小（cblocks/compile 約 37、wasm 約 9.8KB/compile）與 tcache 命中率。報 fps 前先扣這兩筆宿主稅，否則 blitter 優化會被 compile/validate 噪音蓋掉。
- **量測腳本原則**：固定時刻 input script 在宿主負載漂移下會把按鍵送進還沒出現的 dialog（本輪 winAppear 晚 1.1-1.5 秒、5 跑全卡 Choose Class），且卡住後的 dialog paint loop 會製造 eviction/compile 風暴（evicted 6.1k-6.6k vs 正常 1033），數據形狀完全不同。A/B 腳本必須以視窗/幀條件等待（waitWins/waitFrames）對準階段轉換，固定時刻只作最早送出下限；每輪先驗 shots/winAppear 階段正確，才比 median/p90/busy。

### §2.230 條件等待量測腳本與 tcache 持久化的收益邊界（x86_sampler input script／x86_jit tcache）

- **腳本形狀**：Diablo 階段轉換以大視窗出現序為準（主窗→menu→menu 後段→class 前置→class→Enter Name），waitWins 對準階段、delayMs 自條件滿足起算、at 只作最早下限。固定時刻腳本在宿主負載漂移下會階段錯位一格（enter 被前一 dialog 消費），且錯位後的 dialog paint loop 製造 compile/eviction 風暴，整組數據不可比。條件腳本兩跑 winAppear 漂移約 0.7 秒仍正確進 Tristram，A/B 前先驗 input 時刻與 winAppear 的相對序。
- **tcache 收益邊界**：warm 命中使 compileMs 7.83→2.79 秒，省下的是 codegen（genMs 6.25→1.28 秒、emitMs 1.70→0.16 秒）；wasm module compile（modMs 約 1.07 秒）與 preload（1.08 秒）不隨命中下降，成為 warm 路徑的新地板。持久化下一步是 module 序列化快取或 preload 與 guest 啟動並行，而不是再提高命中率（warm misses 已只剩 171）。
- **幀速歸因順序**：cold/warm town median 0.103/0.085 秒/幀的差主要來自 compile 稅，blitter 本體未變；報 fps 改善前先扣 compile/validate/preload 三筆宿主稅。walk 段 2 秒級 stall（兩跑皆現）是 mean/p90 的主因，優先於 median 微調。

### §2.231 長幀歸因先做無操作對照（x86_sampler input script A/B）

- **對照原則**：長幀與輸入事件時間接近不等于輸入造成。walk/no-walk 同腳本對照顯示 2.06+1.19 秒與 2.17+1.33 秒 stall 形狀相同且 stall 起點早於點擊約 1.6 秒，歸因改為 town-entry 固定事件。任何 idiom/加速宣稱修掉長幀前，先跑無操作對照確認長幀的觸發條件，否則會把載入/等待事件誤記為 blitter 成本。
- **OOB 定位邊界**：tail OOB 崩潰在 unix_min win32u（GetForegroundWindow/GetThreadInfo→get_desktop_window），呼叫者是 ddraw shim present() 的每幀 fg 查詢。shim 快取 fg 只能降頻、不能證明修復；先確認崩潰是否與呼叫計數/present 計數定值相關，再分 win32u 結構損壞與 shim 呼叫模式兩線處理。

### §2.232 長幀歸因用長系統呼叫時間軸（SAMPLER_LONGSYS_MS）

- **工具**：tools/x86_sampler.js 的 wrapSys 在 SAMPLER_LONGSYS_MS>0 時記錄單次長呼叫的起訖秒、eax、excl/host/cb 拆分、巢狀深度與堆疊參數，輸出 longSys。excl 口徑已扣子呼叫，窗內加總可直接與幀間隔對照，差額即 sub-threshold 呼叫＋guest 計算。
- **判讀**：town-entry stall 2.347 秒窗內長呼叫 excl 僅 1.102 秒（NtWait 15 次 1.054 秒），證明不是單一長等待；coop wait 以約 60ms 切片串聯時主窗不出幀，排程/喚醒節奏是槓桿，繪圖 idiom 修不了這種長幀。量長幀先分「等」「忙等輪詢」「真計算」三類再選優化線。

### §2.233 長幀窗內計數用系統呼叫時間桶（SAMPLER_SYSBUCKET_MS）

- **工具**：tools/x86_sampler.js 在 SAMPLER_SYSBUCKET_MS>0 時依呼叫起點分桶記錄次數/exclMs，輸出 sysBuckets＋sysNames。與 frameStats 逐幀秒數對照，可直接算長幀窗內 Peek/present/Dispatch 次數，分辨「訊息輪詢」「等事件」「guest 固定步進迴圈」三型長幀。
- **判讀**：Diablo town-entry stall 窗內 Peek 0 次、present 約 0 次，固定 33 次 NtDelayExecution＋GetDC/SelectPalette/DoPalette/ReleaseDC 循環——是 palette fade 步進，每步 Sleep 約 13.4ms 被 coop NtWait 切片拉長到牆鐘約 78ms。長幀優化先分型：輪詢型砍 Peek/GetProp、等待型改 coop quantum、步進型量每步拆分再決定 host 合併或排程，blitter idiom 修不了步進型長幀。
- §2.235（2026-12-19 22:3x-22:5x）：fade 窗 coop knob A/B（同腳本交錯 A-B-C-A、宿主負載 typeperf 18-46% 記錄在案）。A=短睡 SELECT=5/BUSY=5：town median 0.108/0.115、p90 0.200/0.206 秒/幀、busy 17.07/17.47 秒、fade present gap 最大 1.72/1.74 秒。B=A+YIELD=10/PENDING=50：進度卡死（guest 17.66 秒、esc 39、未進 class、wav 16.52 秒 RMS 585）——有限等待提前 yield 使 winmm 約 30ms 週期等待等不到逾時。C=A+YIELD=35：town median 0.127、p90 0.196 秒/幀、busy 17.42 秒、gap 最大 1.84 秒，與 A 同在負載漂移內、無改善。判讀：yield 門檻不是 fade stall 槓桿且有下限（須 > winmm 等待週期）；下一步量 coop hook 40ms 節流與 slice 指令預算在 fade 窗的佔比，或轉 Storm blitter idiom 熱迴圈覆蓋率。
- §2.236（2026-12-19 22:4x-23:1x）：coop slice 預算 A/B＋40ms 節流順序 bug 修正。SLICE=100k（vs 預設 300k，短睡同條件交錯 A-B-A、宿主負載 15-35%）：town median 0.129（A 兩跑 0.129/0.103）、p90 0.386（A 0.244/0.237）秒/幀、fade gap 最大 2.71 秒（A 1.62/1.74）、wav 44.71 秒（A 約 46.1）——縮小 slice 無改善且偏差，預設 300k 維持。40ms 節流只作用於主迴圈非 force 呼叫（wsrv 等待 force 繞過），不是 fade 槓桿；但舊順序在 th.lastReplay 更新後才節流 return，被節流呼叫刷新 lastReplay 使 pendingYield 緒被 500ms 重播節流跳過——已改為選緒前檢查、coopLast 只在真的跑 slice 時更新。修正後跑 town median 0.096、p90 0.242 秒/幀、busy 16.98 秒、wav 45.62 秒 RMS 2135，漂移內無退化、不宣稱改善。fade 窗 excl 仍以 NtWait（0xe9）2.3-3.3 秒/8 秒窗為主體。
- §2.237（2026-12-19 22:52-23:0x）：WinQuake 短睡 knob A/B（SELECT_COOP_MIN=5/HOST_SLEEP_BUSY=5，worker252 bundle、tcache228、30 秒、宿主負載 17-54%）。有效三跑 B/A/A：median 0.098 vs 0.090/0.092 秒/幀、p90 約 3.0 秒/幀（demo 換景）、busy 20.9 vs 20.45/20.95 秒、PCM cover 73.5% vs 75.9%/70.2%、dropped=0 全跑——短睡不餓死 WinQuake 音訊、也無幀率改善；其價值在 Diablo fade Delay 3.0ms（§2.234）。首跑 A 因 wsrvLoaded 15.39 秒（宿主負載卡載入）作廢重跑。翻預設待領導 v806 同步後與 Diablo 重複跑一併決策，避免發佈中改預設。
- §2.238（2026-12-19 23:0x）：idiom 熱入口量測工具 entryDiag（x86_subset 分派器 gated 計數、sampler SAMPLER_ENTRYDIAG＋CLEAR=split，預設關、行為不變）。完整模式 hot 直方圖歸屬被 TRAP 頁 0x330000 污染（29-42%，含宿主等待/編譯），且逐派送包裝在宿主負載 60% 下 50 秒未進 town——idiom 覆蓋率改用分派次數×ninstr 估計（串接內迴圈低估，屬排名訊號）。Diablo loading 段（enter-game 後）兩跑 top10 分派占比 21.18%/21.09% 可重現；est 前二 ntdll+0x1ebe0/+0x27fc0（各約 13.6k 次、ninstr 633/597），ddraw shim present 區塊群（+0x43a1/+0x4412/+0x56c8/+0x5721）次之，storm+0x106a5/+0x21013 再次。diablo_s+0x65450 為 x87 fsqrt helper（or cl,cl/jne/fsqrt），loading 段直譯 10212 次、esc x87 1334＋gate fallback 1506——x87 inline 覆蓋是 loading 槓桿，非 blitter。town 段待宿主負載降後同工具量。
- §2.239（2026-12-19 23:2x）：entryDiag v2 實際執行指令歸屬（JIT slot31＋interp delta 歸前一入口、TRAP 頁與 >20M 執行緒切換假 delta 不歸屬；SAMPLER_ENTRYDIAG 自動開 JITCOUNT，逐指令計數使時序不可比、只作覆蓋率）。Diablo loading 段（enter-game 後 13.2 秒）totalExec 210.9M，top10 exec 占比 78.67%；前三皆 storm 內部迴圈：+0x2c580 33.45%（441 次、avg 159927，byte copy 0x2000 chunk 形狀）、+0xc4c5 17.43%（423 次、avg 86910，SFile 讀取/解壓內部）、+0x2c551 9.53%（575 次、avg 34968）——合計 60.4%，idiom 第一優先是 storm byte-copy/SFile 迴圈識別（memcpy/memmove 形狀→wasm memory.copy/SIMD），非 x87。§2.238 est 前二 ntdll+0x1ebe0/+0x27fc0 實為 RtlEnter/LeaveCriticalSection，avgExec 23.6/21.4（ninstr 633/597 高估約 27 倍），exec 占比各約 0.15%。x87 分型：unknown 1334＝f2xm1/fyl2x 各 667；gate 1506 全 mantNegNoMask（cw=133f PC64 frndint/ftst/fscale 1265＋cw=127f PC53 fmul m64 241，topMant=-1 exact-80 值），量級相對 210.9M exec 可忽略，降優先。

### §2.240 byte-copy idiom recompile 設計（x86_jit.js matchCopyLoop/emitCopyIdiom、wasm_emit.js memory_copy/memory_fill）
- **檔案區塊**：`x86_jit.js` 自我跳躍區塊入口（selfLoop 分派前）先試 matchCopyLoop，命中且 guard 成立直接 bulk 並 br 回分派，否則落回原迴圈 codegen；`wasm_emit.js` OP 表新增 memory_copy/memory_fill；`tools/x86_sampler.js` 結果加 copyIdiom 計數；`x86_copy_idiom_diff_test.js` 差分測試。
- **guard 原則**：先驗 count cell 位址範圍才載入 n（wild 位址走原迴圈 fault）；n 門檻 4..1MiB 短路，短 match 不付逐頁檢查；src/dst 區間不回繞且 <= cacheAddr-4、count cell 不與 src/dst 重疊、逐頁 prot（src 讀、dst 寫、count 讀寫）全過才 bulk。任一不成立零副作用落回原迴圈（僅 declines 計數）。
- **語意**：dist=1 memory.fill、0<dist<n pattern doubling（與逐 byte 前向複製等價）、其餘 memory.copy；結尾狀態 r8/count/SRC/DST/旗標與原迴圈跑完一致，CF 不動；fuel 扣 n 近似原逐圈扣減，排程點在分派邊界。
- **量測結論**：微基準 n>=7 明顯加速（n=512 約百倍）；Diablo 實際 hits avg 約 7.2 bytes、declines 多為 n<4 短 match，幀率在宿主負載漂移下未宣稱改善。理想值方向：短 match 展開（n<=16 直線複製）與 storm 另外兩熱迴圈分型，覆蓋率以 exec 佔比而非 hits 計。
### §2.241 storm 熱迴圈分型＋JIT 二元分派樹（x86_jit.js emitBlock/emitDispatch）
- **分型**：storm+0xc4c5 是 ReadFile 返回點，其後 c628-c677 為 MPQ sector dword 解密迴圈（約 20 指令/dword、table 查表＋xor-stream key 更新）；storm+0x2c551 是 call 0x2c620（Huffman symbol 解碼，內含 0x2c850 bit-consume 每 symbol 2-3 次、table 查表）返回點，+0x2c580 是 call 0x2c7d0（match 距離解碼）返回點、其後 2c598 byte-copy 已由 §2.240 idiom 覆蓋。entryDiag 歸屬點是返回位址而非迴圈頭，後續分型先看返回點前 call。
- **檔案區塊**：`x86_jit.js` 分派段 emitBlock（leaf if＋本體，br 深度加 depth）/emitDispatch（區塊 eip 無號排序、二元搜尋樹 if/else）；區塊數 ≤8 或 jitDisable=lindispatch 走舊線性 if 鏈。copy idiom br 深度加 dispDepth。TCACHE_VERSION 16→17。
- **量測**：微基準 switch 鏈 N=16 二元 12.6-13.3ms vs 線性 30.0ms、N=64 73.3-110.3 vs 159.0（20 萬迭代、宿主負載約 24-27%）；Diablo 52 秒 A/B/A/B（d257a-d，負載 18-34% 漂移）enter-game 36.14/37.68/35.40/35.21 秒、busy 19.17/18.78/16.40/16.07 秒、name 段 median 0.119/0.117/0.095/0.103 秒/幀——warm 對 warm 差異在漂移內，不宣稱 Diablo 幀率改善；保留理由是 generic 大複合區塊分派成本與微基準。理想值方向：br_table perfect-hash 分派、guard call inline/hoist、Huffman bit-reader 形狀識別。
### §2.242 inline guard（x86_jit.js nullGuard／wasm_emit.js local_tee）
- **量測**：§2.101 的 guard call 3 未被 V8 inline。wasm 微基準 8M 次 dword 存取：call guard 58.0-61.0ms、inline 全檢查（末頁一律查）30.5-31.9ms、inline＋跨頁才查末頁 24.5-25.4ms、fastcall（失敗才 call）30.4-31.8ms、page-cache 28.1-31.7ms、range-only 8.6-9.3ms、無 guard 6.4-7.0ms。prot 載入是 inline 版主要成本；page-cache/fastcall 分支版不敵布林組合。
- **檔案區塊**：`x86_jit.js` nullGuard 改 inline 特化（sz/need 為 emit 期常數：need=1/2 用 eqz、sz>1 末位元組頁只在跨頁時查、失敗 env.fault(addr,need)+unreachable，語意與 guard 函式逐項相同）；位址存專用 local NG=50（NLOCALS 50→51，i64 FM..FD64 51..57、f64 F0..F5 58..63 連動位移）；jitDisable=inlineguard 回舊 call 3（A/B，字串入 tcache key）；TCACHE_VERSION 17→18。`wasm_emit.js` op 新增 local_tee（備用）。guard 函式仍發射（call 路徑用）。
- **理想值方向**：prot 檢查 hoist（同頁連續存取的區塊級證明而非 runtime cache）、range+prot 合併需先建立 prot[0]=0 且 cache 區頁 prot=0 的不變量（目前 null page 初始 prot=15、setProt 可設 cache 區，故不可只查 prot）。
### §2.243 錄影節流 SAMPLER_FRAME_EVERY_MS（x86_sampler.js）
- **量測**：每 present 存 PNG（loading/town 幀約 400KB）干擾 loading 與音訊 flush：Diablo 無節流兩跑 52-54 秒只到 loading bar 約 12-20%、WinQuake PCM 只 flush 7 chunks、aheadSec -10.70。節流 250ms 後 Diablo 54 秒進 Tristram（enter-game 32.87 秒、town 幀至 53.93 秒）；WinQuake 節流 200ms＋短睡 knob 後 PCM 36 chunks、640x512 median 0.093 秒/幀。
- **檔案區塊**：`wine-native/tools/x86_sampler.js` 新增 `SAMPLER_FRAME_EVERY_MS`（預設 0＝原行為；>0 時全域 lastRecT 節流 recFrames PNG）。僅 sampler 工具，不進 bundle、不影響正式 renderer。
- **音訊驗收形狀**：wav 以 50ms 窗算 active/burst、L/R corr、mono 等值率、相鄰 sample jump；Diablo corr 1.000/mono 1.000（單聲道複製）、maxJump 3639、jump>20k 0；WinQuake corr 0.992/mono 0.933、maxJump 459，但 peak 1163/RMS 80.9 偏小聲（與 §2.237 q253 RMS 83.3 同量級，非雜訊版）。
### §2.244 PeekMessage false 快取（m0_run.js onInt）
- **量測**：Diablo 選單/town 主執行緒以約 900/s 輪詢 NtUserPeekMessage（46 秒跑 41425 次僅 328 true、host 1.96 秒）；同參數 false 結果快取 1ms 後真查降至約 3800 次、cache hit 約 51000，town 幀間隔 median 維持 0.073-0.087 秒/幀（off 0.077/0.087），不宣稱 fps 提升，收益是省 unix win32u 往返與瀏覽器 CPU。
- **檔案區塊**：`wine-native/m0_run.js` onInt 在進 unix 前攔 0x1157：參數（msg/hwnd/filter/flags）逐項相同且窗內才回 0；true 不快取、窗滿必真查，輸入/timer/paint 最多延遲一窗。env `WINE_PEEK_CACHE_MS` 預設 1、設 0 關閉；`web/worker_entry.js` 與 sampler env 白名單透傳。hostStats 新增 peekRealN/peekCacheHit。
### §2.245 Peek 快取 hit 快速路徑（m0_run.js onInt 頂部）
- **量測**：§2.244 後 peek sys 計時仍約 24us/次；hit 在 onInt 頂部提前返回（跳 coop 快照配置、trace 字串、handler 查找、guiReflush；真查每窗至少一次、reflush 節流 300ms 不受影響）後降至 19.0us/次（A/B/A：1200ms/63250、1388ms/59412、1245ms/65420），每 hit 省約 4.4us、46 秒跑約 0.26 秒；town median 0.080/0.079/0.086 秒/幀不宣稱 fps 提升。剩餘約 19us 為 trap 進出（JIT 離開/直譯分派/重入）本身，下一層是 wasm 內檢查或 spin yield。
- **檔案區塊**：`wine-native/m0_run.js` onInt 頂部 fast path（vec 0x2e、eax 0x1157、窗內、五參數逐項相同才回 TRAP+2 且 eax=0；hostStats.peekFastHit 計數）；env `WINE_PEEK_FAST` 預設開、設 0 回舊路徑；`web/worker_entry.js` 與 sampler env 白名單透傳。
### §2.246 GetCursorPos 快取（m0_run.js onInt 頂部）
- **識別**：NtUserCallOneParam 主導形狀 param=0x27fe54/code=7/caller user32+0x2e8ac 共 58585/58947 次；user32 export 表確認 caller 屬 GetCursorPos(POINT*)（函數體 mov [esp+4],7 後 call NtUserCallOneParam）。Diablo poll 每圈 Peek+GetProp+GetCursorPos 三 trap。
- **實作**：真查結果 (x,y,status) 快取 1ms（env `WINE_CURSOR_CACHE_MS` 預設 1、0 關閉），窗內 onInt 頂部直接寫回 POINT* 並回 status，不進 unix win32u；code!=7 或 param=0 不命中。`WINE_CALLONE_TRACE` 儀器化保留（預設關）。worker_entry/sampler env 透傳。
- **量測**：A/B/A 46 秒 town median 0.062/0.088/0.071 秒/幀，poll 次數 82.8k/64.9k/86.3k，CallOneParam 由關閉時 64873 次 697ms 掉出 sysTopExcl 前十；cursorHit 78.7k/82.2k、真查約 3.7k。
### §2.247 GetProp hit 快速路徑（m0_run.js onInt 頂部）
- **動機**：§2.174 GetProp 結果快取 hit 仍走完整 onInt（coop 快照配置、handler 查找、trace 字串），83-87k 次/46 秒、約 4.8us/次（419-438ms）。
- **實作**：onInt 頂部（cursor/peek fast 之前）直接命中回值＋LastError 重放，跳 coop 快照（GetProp 不阻塞、快照重播不需要，同 peek/cursor 模式）；atom 形狀加 last-entry memo（hwnd+atom 完全決定鍵，命中前以 propCache.get 驗證未被 clear/覆寫），字串形狀逐次建鍵查 Map。env `WINE_PROP_FAST=0` 回舊路徑 A/B，`WINE_NO_PROP_CACHE` 全關不變。hostStats 新增 propFastHit；worker_entry/sampler env 透傳。
- **量測**：A/B/A 46 秒 poll（peek 次數）95.8k/88.0k/94.0k（+7-9%）、propFastHit=全部 hit（96.5k/94.7k）、GetProp 由關閉時 88901 次 406ms 掉出 sysTopExcl；town median 0.077/0.077/0.076 秒/幀不變（幀節奏受 wait/delay  bound），不宣稱 fps，省 host CPU。
### §2.248 fpuMirrorIn snapshot 跳過（x86_subset.js）
- **動機**：runSlice trap 前後各呼叫 fpuMirrorIn（§2.147），poll 三 trap/圈約 270k trap/46 秒；mirror 未變時仍做 8 組 BigInt 物化，微基準 0.36us/次。performance.now 窗檢查僅 97ns/次（全跑約 17ms）排除。
- **實作**：snapshot 比對 slot 64..117（54 個 int，微基準 0.018us）相同跳過同步；fpuMirrorOut 失效 snapshot（物件可能有 mirror 表達不了的低位元變化，保證不漏同步）。opts.mirrorSnap，env `WINE_MIRROR_SNAP=0` 關閉 A/B，worker_entry/sampler 透傳；stats mirrorSkip/mirrorSync。另加 env `WINE_SHAPE_TRACE` 形狀計數（MessageCall/SetEvent 分佈量測，預設關）。
- **量測**：A/B/A 46 秒 poll（peek 次數）99.7k/95.7k/97.5k（開 +2-4%）；town median 0.076/0.077/0.130 秒/幀（第三跑 host 負載升、copyIdiom 路徑不同，不宣稱 fps）。
### §2.249 Peek/Cursor 快取窗 1->4ms（wine-native/m0_run.js）
- **動機**：poll 圈約 0.46ms（peek/prop/cursor 各約 100k/46 秒），1ms 窗仍真查 peek 4.0k、cursor 3.7k 次/46 秒；真查進 unix win32u 約 70-90us/次（由 A/B 差分估），hit trap 本身約 11-13us/次（sampler excl 口徑，含包裝）。
- **實作**：`WINE_PEEK_CACHE_MS`/`WINE_CURSOR_CACHE_MS` 預設 1 改 4（env 仍可調、0 關閉）；輸入/游標延遲上限 4ms，遠小於 town 幀 57-80ms。bundle worker265.js 999440 bytes。
- **量測**：A/B/A 46 秒 peek 101.7k/108.1k/100.2k（4ms +7-8%）、真查 4048->1416、cursor 真查 3717->1097；預設驗證 d265d peek 104.0k、真查 1405、輸入 27 事件全送達。不宣稱 fps（幀 median 0.057-0.080 秒/幀噪聲內）。
### §2.250 ddraw present guest 減負（ddraw-shim/ddraw_shim.c）
- **動機**：StretchDIBits host 3.6ms/次（640x480->1024x768 放大寫入為主，8bpp/32bpp 來源同價實測）；guest 側每 present 另做 expand8 307200px + banner checksum 62400B + 整面 dump 複製 307200B + SetWindowTextA，皆可省。
- **實作**：pal_nz 且 pitch==w 時 8bpp DIB_RGB_COLORS 直送（bmi RGBQUAD 調色盤 present 頂部已建）並跳過 expand8；SVid 奇列複製僅 pal_nz=0 的 expand 分支保留。diag chk/dump 節流每 16 次 present；標題未變不 SetWindowTextA。
- **量測**：A/B/A 46 秒 peek 106775/108374/106786（+1.5%）、present 119/128/122、Stretch 3.60/3.40/3.56ms/次、busy 18.39/18.60/18.42 秒，不宣稱 fps。截圖 hash 與舊 dll 完全相同（menu bdfc9dc5、game2 13ad2984），無視覺回歸。
### §2.251 coop debug log 預設關（unix_host/wsrv_host/m0_run）
- **動機**：REQSTATS 量測 dispatch 1516ms/46 秒、srv.call 639ms，差額約 877ms 為 dispatch 本體；其中 COOPALL 每 request（coopSeen 後約 10k 次）做 Object.keys(codes).find 線性查名＋console.log，COOPREQ 對 select/event_op/create_event 再 log 一次，m0 scheduler 每 slice/yield log。coop 功能啟用（WINE_COOP_PTHREAD）不應等於 debug log 全開。
- **實作**：上述 log 改由 WINE_COOP_DEBUG=1 才輸出（worker_entry/sampler 透傳）；new_thread heap scan 與 coopSeen/coopSrvThreads 功能設定保留，thread error log 保留。sharedSync 480ms/11903 calls、compare 1.40GB 為下一層。
- **量測**：A/B/A（debug 開/關/開）dispatch 1516/881/1491ms、select 267/130/267ms、event_op 239/106/227ms、peek 104.0k/111.5k/107.3k、town median 0.066/0.064/0.069 秒/幀；截圖 hash 不變。
### §2.252 sharedSync 熱區比對（wsrv_host.js sharedSync）
- **動機**：desktop heap 映射 167936 bytes 每 mutating request/poll 全掃 cmp，Diablo 46 秒 sharedSync 484-487ms、比對 1.40GB、changed 2763-2816（約 1/3 全掃有變）；diff samples first 360-704/last <=801、changedBytes 均約 614，變動集中前 1KB。
- **實作**：大映射只比對前 WINE_SHARED_HOT_BYTES（預設 8192，0=舊全掃）即時同步，冷區全掃有界延遲（100ms 或 256 次任一先到，同 §2.157 staleness 界限）；小映射（4KB queue）恆全掃，wake_bits 不延遲。REQSTATS 加 sharedHotCalls/sharedFullCalls/sharedMaxLast。
- **量測**：B（HOT=0）sharedSync 484/487ms、compare 1.398/1.397GB、dispatch 869/856ms；A（預設熱區）sharedSync 101ms、compare 159MB、dispatch 521ms、hot 7825/full 365。peek/town median 有漂移不單宣稱 fps。
### §2.253 SMC validate 合併區間＋word-wise hash（x86_jit.js compile 端、x86_subset.js validateBlock）
- **動機**：Diablo 46 秒 validateCalls 4.6-4.7M（每 JIT block 入口一次）、validateBytes 約 738-754MB；peek poll 每圈約 43 block 入口、hash 約 6.6KB。SAMPLER_VALIDATE_OFF 對照 peek excl 13.2->1.4us/次但卡 menu（SMC stale，validate 不可關）。
- **實作**：compile 時 smcRanges 排序合併相鄰/重疊區間（覆蓋 byte 集合不變）；hash 改 word-wise（DataView 未對齊 getUint32 每 4 byte 一次 imul＋尾 byte，compile/validate 同步，cpu.validateWord 旗標，WINE_VALIDATE_BYTE=1 回舊逐 byte A/B）。smcHash 不入 tcache，免 TCACHE bump。微基準 dvword 比 byte 快 1.3-2.1x（28x6B 425->325ns、8x20B 269->157ns、1x161B 221->105ns）。
- **量測**：舊版 d269a peek 111172、busy 19.45 秒、town median 0.116 秒/幀；新版 word d269c/d269e peek 118150/116102、busy 18.83/18.76 秒；byte+合併 d269d peek 117125、busy 18.83 秒。合併是主要收益、word 額外收益在漂移內；poll 約 +5%、busy 約 -0.65 秒/跑，不單宣稱 fps。
### §2.254 sharedSync 熱區 8192->2048（wsrv_host.js）
- **動機**：§2.252 熱區比對把 sharedSync 484->101ms、compare 1.40GB->159MB；diff 樣本 first/last 約 704-800，熱區 8192 仍多比約 6KB/次。
- **實作**：WINE_SHARED_HOT_BYTES 預設 8192->2048（=8192 回舊、0=舊全掃）；冷區有界全掃（100ms/256 次）不變，正確性不靠熱區大小、只影響冷變更發現延遲上限內的比對量。
- **量測（A/B/A 同腳本 46 秒、tcache258 warm、worker269 bundle+env）**：8192 d271a/d271c compare 155.6/154.1MB、sharedSync 113.5/113.8ms、town median -/0.078 秒/幀、peek 226223/214524；2048 d271b compare 92.9MB（-40%）、sharedSync 99.7ms（-12%）、town median 0.079 秒/幀、peek 219811。changedBytes 三跑皆約 1.50-1.52MB、輸入 28 全送達、截圖 hash 不變。不宣稱 fps，省 host 比對。

- 2026-12-20 §2.257：WinQuake 音量鏈定位——dsound vol=0 全開、host 不重套 gain，小聲在 guest paint（volume cvar 預設 0.7、無 config.cfg；`+volume 1` peak 1297->1664 方向一致）；host 不做 normalization。效能目標不變：Diablo town median ~0.064 秒/幀先破 0.05 再往 0.030、WinQuake median 0.103 秒/幀破 0.05；主成本 JIT compile burst（6.08 秒/跑、tcache miss 511）餓 present/input，壓 compile/AOT 與 present 路徑，bug 修復不得以慢換、fps 不得掩蓋畫面/聲音 bug。

- 2026-12-20 §2.258：Diablo class/name banner 條紋根因＝fErase 修正（§2.143）條件 parent===lastDialog，但共用 banner static 的 parent 是 dialog#3、lastDialog 已移到 class#4/name#5；改以 dialog 建立序號>=2 判定（title#1 仍排除待 A/B），class/name banner 火焰正確、menu 無回歸、title logo 雜訊未修。效能目標不變：town median ~0.064 秒/幀先破 0.05 再往 0.030、WinQuake 0.103 破 0.05；bug 修復不得以慢換、fps 不得掩蓋畫面/聲音 bug。
### §2.259 Diablo title logo 雜訊修復（fErase 門檻序號>=1）
- **根因**：與 §2.258 同一 fErase 機制——title dialog(#1) 的 SDlgStatic 被序號>=2 門檻排除，SDlgDrawBitmap 永不重畫、logo 矩形停在首次未初始化複製的雜訊。§2.143 當年排除 title 是因 palette fade 干擾（選單洋紅殘字），但那是 §2.186 palette cache 與 §2.224 timer 修復之前。
- **檔案區塊**：`wine-native/unix_host.js` get_update_region fErase 修正門檻改 `WINE_FERASE_MIN_ORDER`（預設 1、=2 回舊、=last 回 §2.258 前條件）；`web/worker_entry.js` 與 `tools/x86_sampler.js` env 白名單透傳 MIN_ORDER/PARENT。
- **驗證**：d276 A（門檻2）title 175957 bytes 雜訊矩形、9 幀 median 0.130 秒/幀；B（=1）title 火焰 DIABLO 正確 88493/89488 bytes、88 幀 median 0.067 秒/幀、menu26 截圖 hash 與 A 完全相同（無洋紅回歸）；預設 d276c title 89 幀 median 0.067、menu median 0.069、class 0.057 秒/幀，busy 13.63->11.06 秒、PeekMessage 121697->13009 次（客體不再 spin-poll）。三階段 title/menu/class 截圖乾淨（name §2.258 已修）；含聲錄影逐 frame 審計仍待重錄交付。

## §2.267 title 藍底轉場幀（2026-12-20）

- 區塊：`tools/ddraw-shim/ddraw_shim.c` present() palette 選擇（pal_select/pal_cache_update/present fallback 鏈）+ `host_shims.js`（embed_host_shims.py 生成，勿手改）。
- 根因：title dialog 頭 4 次 present（present 5-8）ddraw palette 全零（Storm fade palette 未設），GDI palette 掃描候選被 multi-channel gate 拒，fallback 用到 logo/Smacker 期在 main window target 下 cache 的藍 palette，title indices 被呈現成藍底黑矩形（mean RGB 約 23,24,77 起，約 0.38 秒）。
- 修復：pal cache 記錄填入時的 present target，fallback 只限同 target；跨 target stale cache 改直送全零 ddraw palette（黑＝fade-from-black 起點），不用 DIB_PAL_COLORS（預設 palette 黃綠垃圾，實測 mean 203,208,60）。ring type23 記錄每 present 的 rgbnz/bright/got/scan/cache_nz/target 供 memscan 診斷。
- 驗證：worker298 title 逐幀 f0004-6 全黑、f0007 起紅 fade（mean 4,2,0→23,9,2），t18/t21 hash 與修復前相同；全程到 name banner/殘字乾淨。

## §2.271 WinQuake loading/demo 口徑與 byte-xor80 idiom（2026-12-20）

- 口徑更正：WinQuake 11.5-14.2 秒密集幀是 console loading 畫面 present（截圖 hash 不變），demo 本體在約 6.6-7.1 秒客體純運算 gap 後才開始，median 約 0.72-1.0 秒/幀；整體 frame median 被 loading 幀稀釋，不可作 demo fps。效能目標 demo 破 0.05 秒/幀不變。
- 區塊：`x86_jit.js` matchXorLoop/emitXorIdiom（§2.240 copy idiom 旁，selfLoop hook，TCACHE_VERSION 19）；`x86_xor_idiom_diff_test.js` 差分測試。
- 形狀：`mov r8,[IDX+SRC+d0]; inc IDX; sub/xor/add r8,0x80; cmp LIM,IDX; mov [IDX+DST+d1],r8; jg head`（SNDDMA paint，entryDiag exec 20%）。入口驗有號 n、範圍、逐頁權限、重疊（dst<=src 或不重疊），word 迴圈 load32^0x80808080＋tail，結尾狀態精確還原，不成立落回原迴圈；jitDisable=xoridiom A/B。
- 驗證：213 cases 差分 0 fails；WinQuake idiom hits 121/bytes 1615948 確定性，busy 27.60 vs 28.79 秒（單跑、host 漂移不宣稱 fps），demo 截圖乾淨、聲音小聲/aheadSec 未關。

## §2.272 WinQuake demo 熱入口與 z-span fill idiom（2026-12-20）

- 量測口徑：ENTRYDIAG 以 SAMPLER_SPLIT_VK=145/SPLIT_LABEL 在 demo 本體開始後（22 秒）清空，排除 loading 段；JITCOUNT 使 tcache 全 miss，僅排名不可比時序。demo top10 exec 佔 37.5%，熱區為軟體渲染 span/z 填充。
- 區塊：`x86_jit.js` matchZSpanLoop/emitZSpanIdiom（§2.271 xor idiom 旁，selfLoop hook，TCACHE_VERSION 20）；`x86_zspan_idiom_diff_test.js` 差分測試。
- 形狀：19 指令 z-span 內圈（mov/add/shr/and/or 打包 16.16 定點 z、兩 dword store、DST+=8、dec CNT jne），角色泛化且全相異才匹配；入口驗 CNT/範圍/逐頁寫權限，精簡 wasm 迴圈重算，結尾狀態精確還原，不成立落回原迴圈；jitDisable=zspanidiom A/B。
- 驗證：81 cases 差分 0 fails；WinQuake idiom hits 約 2.2 萬/跑、截圖 hash 與開 idiom 前同幀一致，busy/demo median 在 compile/host 漂移內不宣稱 fps。

## §2.273 gx ALU flags need-gating（2026-12-20）

- 區塊：`x86_jit.js` setFlags（need 參數）/aluGx/incdecGx/alu16Gx/incdec16Gx/emitGx/emitInstr（TCACHE_VERSION 21）。
- 設計：flags 活性分析（liveOut&writes）結果串進 gx ALU 路徑，只 emit 活旗標的計算；PF 摺疊最貴、span 迴圈只需 CF。jitDisable=gxflags 回全旗標供 A/B（字串入 tcache key 不串味）。
- 結果：WinQuake A/B/A 漂移內無 fps 增益（V8 DCE 死 local），保留為 codegen 瘦身；效能主因不在旗標計算，轉向 compile/instantiate 與 span 本體。

## §2.274 compile 成本拆解與 threshold（2026-12-20）

- 區塊：`wine-native/tools/x86_sampler.js`（SAMPLER_THRESHOLD env）；量測對象 `x86_jit.js` compileParts（gen/mod/inst/collect 分段，§2.101 起已有、sampler JSON 有輸出）與 `x86_subset.js` threshold 分派計數（hits>=threshold 觸發 tryCompile）。
- 設計結論：暖跑 compileMs 大項是 V8 編譯約 132MB wasm bytes（modMs 約 1.85 秒），instantiate 僅約 0.13 秒；bytes 來自複合區塊子區塊重疊複製（約 50 子區塊/複合、平均約 70KB/條）乘上低門檻（50）編譯的約 1900 個入口。提高門檻等於只為真正熱的入口付編譯費，冷入口直譯反而便宜；WinQuake 甜點 thr500（demo median 0.83->0.44-0.47 秒/幀、compileMs 3.07->1.48-1.51 秒），thr1000 直譯量過高反轉。正式預設待 Diablo 驗證後調整，或改依複合大小自適應（預估 bytes 大者門檻更高）。
- preload：全量預載約 3900 條/281MB 付 1.5-1.8 秒、利用率約 48%；單檔 pack 順序讀＋slice view 或命中才讀是後續方向（瀏覽器 tcache_store 同型）。
### §2.275 自適應 JIT 門檻（大複合區塊延後編譯）
- **量測**：全域 threshold 對兩遊戲方向相反——WinQuake thr500 demo median 約減半（§2.274），Diablo thr50/200/500 town/loading median 0.052-0.057/0.073/0.081 秒/幀（提高反而慢，interp 1.9M→5.5M→9.9M）；差異在複合區塊大小（WinQuake 平均約 63KB/條、Diablo 約 12KB/條）。
- **實作**：`x86_jit.js` collect 後算複合指令數，>=250 且 hits<500 丟 jitDefer；`x86_subset.js` tryCompile 接住不黑名單/不計編譯次數、deferUntil 前走直譯；`m0_run.js` 預設 deferInstr=250/deferThr=500（M1_JIT_DEFER_INSTR=0 關），worker_entry/sampler 透傳（SAMPLER_DEFER_INSTR）。免 TCACHE bump（bytes 不變）。
- **結果**：Diablo defer250 median 0.056 秒/幀維持 thr50 水準、wasm bytes 63.4→40.2MB；WinQuake defer250 demo(>36秒)median 0.532 vs defer800 0.669 秒/幀、bytes 111→80MB。compileMs 兩邊未同步下降（tcache miss/gen 浮動），不宣稱全域 fps。
### §2.276 tcache lazy preload（量測端）＋ Diablo town 分段口徑
- **量測**：Diablo 50 秒同腳本 A/B/A（defer250/0/250）town 本體（>47 秒、town3 截圖證 Tristram+HUD）median 0.071/0.081/0.074 秒/幀，defer 中性、wasm bytes 72.6->45.0MB；>36-44 秒口徑含 loading（town1 截圖為 loading 進度條）median 約 0.09-0.10 不可當 town。town 距 0.05 仍遠，p90 約 0.23 秒/幀，1.3-1.5 秒確定性 gap 在 loading/walk 轉場。
- **實作**：sampler tcache 預載改 lazy（`SAMPLER_TCACHE_LAZY=1`，預設舊行為）：啟動只 readdir 建 key 索引，命中才 sync 讀條目進 Map；未命中約 40% 永不讀。產品端 IndexedDB preload 同理可背景化（未做）。
- **結果**：preloadMs 3305->48.5ms、firstSlice 4.57->1.25 秒、enter-game 提早約 1.9 秒；town median 漂移內、busy +0.7 秒（sync 讀攤入執行期）。
### §2.277 產品端 tcache preload 背景化（worker_entry.js／tcache_store.js）
- **實作**：`web/worker_entry.js` 不再 await IndexedDB preload 才跑 guest——preload 背景進行、完成才 post TCACHE 統計；`msg.tcachePreloadBg=false` 回舊 await（A/B）。importBundle（FAP 整包）維持同步先行。`tcache_store.js` preload 跳過 map 已有 key：背景期間 guest 先編譯 put 的同 key 較新，不覆蓋、不動 LRU 序；新測試覆蓋（tcache_store 8 項）。
- **預期收益**：啟動省 preload 全量讀時間（sampler 同型量測 preloadMs 3305ms、§2.274 產品口徑約 1.5-1.8 秒、利用率約 48%）；代價是 preload 完成前命中的區塊先編譯一次（put 後 preload 跳過，正確性不依賴快取）。真瀏覽器 IndexedDB 實測待發版後驗。
### §2.278 PeekMessage false 快取 flags 遮罩＋intro 黑屏 race 重現（m0_run.js）
- **實作**：peek false 快取比對忽略 PM_REMOVE/PM_NOYIELD（無訊息時 false 與此二位無關），PM_QS_* 高位仍比對；fast/slow 兩路徑同步。bundle worker323.js 1027514 bytes。
- **量測**：Diablo 50 秒同腳本 town 本體 >47 秒 median 0.062-0.087 秒/幀（漂移、未破 0.05）；PeekMessage hostMs 2.3-2.5 秒/跑、真查僅約 514-607 次（平均約 4ms/次，server request/coop 量化疑似），fast hit 本身便宜。peek/cursor 窗 4->12ms 實驗：hostMs 2512->1977ms、town median 0.087->0.069 秒/幀（單跑漂移內）、guest poll 次數 7343->19196（spin 吃掉收益），未改預設。
- **bug（未關、優先）**：intro esc 後黑屏 spin 本輪 7 跑重現 3 次（339a/c/g，busy 約 32 秒、guiFrames 3、全黑截圖、wav 僅約 0.53MB），patch 前後皆發生，非本輪引入；esc/winAppear 時序無明顯分界，疑 Smacker/dsound 或 coop event race。下輪先定位此 race（ENTRYDIAG/EIPTRACE 或 watchdog dump），再談 town 破 0.05。
### §2.280 present 雙重 copy 消除：gui flush view＋Uint32 BGRA→RGBA（unix_host.js／web/worker_entry.js）
- **問題**：每幀 flush 先在 unix_host `slice` 整面 surface（town 1024x768=3.1MB、約 0.76ms@640x512 量測），worker_entry 再逐 byte BGRA→RGBA（約 2.10ms@640x482）；兩者都在 guest 幀路徑上，PeekMessage hostMs 含 reflush 成本。
- **改法**：unix_host 兩處 flush（wasm_gui_flush／reflushGuiIfChanged）改 `subarray` view——消費端全同步（m0_run GUIDBG/GUIPNG、worker_entry 轉成新 rgba 後才 post），不保留引用；worker_entry 轉換改 Uint32 R/B swap（LE），未對齊 view fallback 逐 byte。微基準（Electron node、640x482）：byte 2.10→Uint32 1.22ms/幀、輸出 diff 0；slice 0.76→subarray ~0ms。
- **量測（A/B/A、Diablo 50 秒同腳本 thr50/defer250/tcache228）**：town 本體 >44 秒 median worker324 0.092/0.101 秒/幀 → worker325 0.066/0.067 秒/幀（>47 秒 0.080/0.081→0.062/0.062）；busy 16.47/16.58→17.20/17.11 秒（幀數變多，busy 非效率指標）。視覺回歸：town3 截圖 hash 與 baseline 同跑一致（341r=341p a7fc11520970、341t=341s 94f2080d77d3），menu/town 目視乾淨無雜訊/錯色；wav 約 7.3MB 正常。bundle worker325.js 1028464 bytes。未破 0.05 秒/幀，不宣稱達標。
- **intro race 追蹤**：sliceLogMem 擴 16→32 words（[obj+0x54/0x58] 在第 21/23 word）；本輪 15 跑（esc 7.0-9.0 秒、含 2 跑平行負載）全通過未重現，race 未關。反組譯補強：聲道旗標由 one-shot timeSetEvent 回呼 0x7220 或 stop 函式 0x6ce0 走串列設定；+0x28 為 playing 旗標（queue 0x6d50 清聲道旗標後設 +0x28=1、0x6ce0 清 +0x28 並 Stop buffer vtable+0x48）。卡住需 +0x28==0 且聲道旗標 0，嫌疑轉向 one-shot timer 回呼未觸發（coop timer 緒已 done）。
### §2.281 sampler gui copy lazy＋trap 子計時：town 量測口徑修正（tools/x86_sampler.js／m0_run.js）
- **發現**：town 每 250ms bucket 僅約 3 次 Peek 但 excl 約 31ms（約 10ms/次，menu 輪詢稀釋成全跑平均 2.4ms）；追蹤後大項是量測端本身——sampler gui_frame handler 每幀逐像素 RGBA→BGRA copy 進 surface bits（1024x768 微基準 5.02ms/幀），同步跑在 StretchDIBits/Peek paint flush 的呼叫鏈內，灌水 town frame interval 與 sysTop。產品端無此 copy（頁面 putImageData），故先前 town median 含約 5ms/幀量測開銷。
- **改法**：sampler 全幀 gui_frame 只保留 rgba 參考（worker_entry 每 flush 新配置、不重用），copy 延後到 shot/dump/錄影/結束 hash 時 materializeSurface（Uint32 R/B swap，2.35ms/幀微基準）；partial rect 先 materialize 再合成。SAMPLER_GUI_LAZY=0 回舊逐像素 copy A/B。m0_run hostStats 新增子計時：peekRealMs（h(arg) 本體）、peekReflushMs、stretchN/Ms、guiFlushN/Ms（onGuiFlush 消費端，含 worker_entry BGRA→RGBA 轉換）。
- **量測 A/B/A（Diablo 50 秒同腳本 thr50/defer250/tcache228、worker326）**：town >44 秒 median lazy 0.058/0.050 vs lazy=0 0.073 秒/幀；>47 秒 0.041/0.049 vs 0.064。peekRealMs 925/972 vs 1549ms、guiFlushMs 1121/1127（約 4.1ms/次）vs 1747ms。**這是量測口徑修正、非產品加速**；修正後 town 本體 median 約 0.05 秒/幀上下、p90 約 0.14-0.15，長 gap（0.12-0.25 秒、約每 3 幀）仍在。
- **子計時結論**：Peek 真查本體約 1.4ms/次（655-680 次、約 0.93-0.97 秒/跑）、reflush 僅約 46ms/跑；StretchDIBits 約 2.8ms/次含 gui flush 消費端；guiFlush 約 4.1ms/次主要是 worker_entry BGRA→RGBA 轉換（1024x768 Uint32 約 2.4ms＋配置），產品端下一步是頁面 WebGL swizzle 免 CPU 轉換（頁面端在 src/floating-assistant.js guiFrame putImageData，非本線檔案、待協調）。
- **視覺回歸**：342e town/menu/name 截圖目視乾淨（Tristram+HUD、紅惡魔 logo 無雜訊、Enter Name banner 無條紋、MUSE 字正常）；wav 約 7.27MB。bundle worker326.js 1029086 bytes。

### §2.282 WinQuake lazy 口徑重量＋defer/accel 對照：demo median 約 0.60 秒/幀，瓶頸 guest 渲染
- **量測（40 秒同腳本 thr50/worker326/tcache228、tilde 8 秒關 console、demo 本體 >28 秒 median）**：lazy 預設 0.604（q343a）/0.617（q343c）vs SAMPLER_GUI_LAZY=0 0.601（q343b）秒/幀——WinQuake 640x512、guiFlush 僅約 55 次/跑，lazy 口徑修正對它中性（Diablo 1024x768 才有約 5ms/幀量測開銷）。p90 約 0.99-1.25 秒/幀。
- **defer 對照**：defer250/deferThr500（現預設）0.604-0.617；defer0 0.954（bytes 126MB、firstT 10.44 vs 8.74 秒）；deferThr100 0.982（bytes 109MB）。現預設仍最佳，不改。M1_ACCEL=1 單跑 0.565（host load 前 19%）漂移內未定案。
- **熱點（非 lite 全量，q343full2）**：winquake.exe 25.68 秒/31.17 秒總計，單一入口最高僅約 1%（0x116c0 80601 jit 323ms、0x2aced 33558 jit 244ms），其後大量入口 interp 恰 500（defer 門檻）各 120-220ms——成本攤在整個軟體渲染器，非單一 span。ntdll floor 485ms/fabs 363ms（interp 各約 11 萬、eips 1652/961）為次要目標。JIT 內指令約 250M/40 秒（q343jit，計數擾動下）。
- **結論**：WinQuake 破 0.05 秒/幀需 guest 渲染整體加速（JIT codegen 品質/idiom 群/host 2D 卡），present/trap/accel 單點救不了 12 倍差距。下一步 span 群 idiom 先以 pattern 量測找重複序列，或評估 640x400 DIB present 路徑把 guest blit 換 host。
- **視覺/聲音**：q343c q36 截圖 3D demo+HUD 乾淨無雜訊（goal files winquake-demo36-2026-12-20-343.png）；wav 逐秒 RMS 多在 25-234、peak 319-2551，28 秒爆音 RMS 3282/peak 23050——gain/爆音未關，不宣稱修復。

### §2.283 WinQuake 熱迴圈形狀分佈：span 覆蓋率低、x87 與 defer-interp 為主；floor accel 骨架 hits=0
- **量測（q345pat：40 秒 pattern 全量、worker326、thr50/defer250/tcache228、host load 前 15.7%）**：busy 26.46 秒、compileMs 3600、bytes 76.9MB、compiled 1285、interp 指令 3.52M、jitCalls 267031、esc 180。demo 本體 >28 秒 median 0.945 秒/幀（pattern 擾動＋負載，不與 §2.282 的 0.60 直接比）。winquake.exe 26.77 秒佔 hot 總計 32.42 秒的 82.6%，單一入口最高 1.04%。
- **形狀分佈（pattern n-gram dyn，入口加權、內迴圈低估，排名訊號）**：x87 x87 3.27M 第一、gx.mov gx.mov 3.07M、test/jcc 1.02M；span 定點鏈 add/sbb 0.485M、adc/add 0.418M、mov/adc 0.413M，約 x87 的 1/7。top25 入口合計 5.37 秒，其中 interp 恰 500（defer 門檻）21 個佔 3.29 秒。小 getter 0x116c0（2 指令）jit 80605 次 338.6ms（約 4.2us/次 dispatch）。
- **結論**：span heuristic idiom 單做覆蓋率不足以救 12 倍差距，暫緩硬做；優先序改 x87 快路徑擴大、tiered compilation（解 defer-interp 與 compile bytes 兩難）、call 串接/inline，GL 路線平行評估。BFS 路線表見 docs/DESIGN.TODO.jit-heuristic.md（骨架＋flag 預設關＋counters，coverage×payoff 逐項調，終態全開）。
- **更正 §2.282**：ntdll!floor/fabs 是最近匯出符號歸屬（eips 1652/961 為整段區間），非該函式熱；WinQuake 無 CRT import（靜態 CRT）、Diablo 亦然。floor/ceil/fabs host accel 骨架（x86_subset 指紋＋kind:f64 攔截、m0_run 執行期登記 msvcrt/ucrtbase、登記後 flushCache）差分測試 3000/函式全綠（hits 約 2950、declines 為非有限/denormal 交回客體），但 WinQuake（q344a-d）與 Diablo（344a）hits 皆 0——保留為 M1_ACCEL 閘門後骨架，不宣稱加速，待呼叫 CRT 匯出的程式驗證。
- **視覺/聲音**：q345pat q36 截圖 3D demo+HUD 乾淨無雜訊（goal files winquake-demo36-2026-12-20-345.jpg）；wav 逐秒 RMS 5-16 秒 57-145、17 秒後 21-60、peak 最高 1208，小聲未關不宣稱修復。

### §2.284 BFS 骨架全數落地：六份 DESIGN.TODO＋jitEnable counters（預設關、byte-identical）
- **文件**：desktop-app/docs/DESIGN.TODO.{heuristic-idiom,tiered-compilation,superblock-trace,lazy-flags,register-promotion,pgo-layout}.md 各一份（設計、guard/驗收、對應檔案區塊）；驗收後逐項改名 DESIGN.<topic>.md，未實現不提前改名。DESIGN.TODO.jit-heuristic.md 為總表。
- **骨架**：x86_jit.js 新增 jitEnable 概念開關（JIT_BFS 六概念，sampler SAMPLER_JIT_ENABLE，tcache key 入字串）；預設全關，關時不跑分析不改 codegen；開啟時 analysis-only counters（stats.jitBfs：composites/blocks/instrs/hit/decline/saved=0＋各概念機會量），不 emit 任何 bytes。x86_jit_bfs_skeleton_test 驗證開/關 translate bytes 逐 byte 相同、執行與直譯一致、只開單一概念只計該概念。
- **counters 實測（WinQuake q346bfs2，worker346 bundle 全開，1209 composites/33273 blocks/208679 指令靜態、未動態加權）**：lazyflags flagWrites 53408、dead 26869（50.3%）、partialNeed 16614；heuristic span 鏈 2361（1.13%）、x87 21394（10.3%）、mov 51193（24.5%）；tiered small/med/large 446/480/283；regpromo mem 指令 80010（38.4%）、exits 10552；pgo 分支 17478、indirect 1794；superblock jcc 區塊 20440、selfLoop 376（internalEdges 含保守後繼灌水僅排名）。coverage×payoff 初判：lazyflags partialNeed 與 x87/mov 群優先，span 仍低。
- **秒數**：本輪不宣稱加速（骨架不改 codegen）；q346bfs2 因 jitEnable 入 tcache key 全 miss 重編（compileMs 9405、host load 前 22.9%）demo 本體 median 不與 §2.282 的 0.60 比。預設關路徑與 §2.283 相同。
- **視覺/聲音**：q36 截圖 demo+HUD 乾淨無雜訊（goal files winquake-demo36-2026-12-20-346.jpg）；wav 逐秒 RMS 23-133、peak <=1163，小聲未關不宣稱修復。
- **下一步 tune 順序**：(1) lazyflags：partialNeed 物化延遲（PF 優先）骨架→真 codegen A/B。(2) x87 快路徑 coverage（PC 分佈）歸 heuristic-idiom 項。(3) tiered baseline 小模組編譯量 compile bytes/modMs。

### §2.285 lazyflags 功能本體：PF 延遲物化（預設關）
- **實作**：jitEnable=lazyflags 開時 pfEmit 存 snapshot（PFT＝低位元組|pending bit8，5 ops 取代 17 ops 摺疊），jp/jnp/pushf/lahf/escape/離開才物化，被覆寫永不物化；sahf/popf/comis/bitscan/idiom/reload 清 pending。預設關 byte-identical。TCACHE v22。
- **驗證**：lazyflags 差分 13 值×三模式全狀態一致；subset 2705 等回歸全綠；WinQuake q36 截圖乾淨。
- **秒數**：A/B/A median（demo >28 秒）off 0.646/lazy 0.838/off 0.924 秒/幀、busy 約 28.2-28.6 秒，漂移內不宣稱；pfDeferred 靜態站點（71 個 miss composites 內）1158。
- **狀態**：六概念中第一項功能本體完成（已實作未開）；其餘五項骨架。BFS：全實作後逐項開。

### §2.286 tiered 功能本體：baseline capped composite→optimizing（預設關）＋block-lto 骨架
- **實作**：jitEnable=tiered 開時大複合先編 baseline（collect BFS 前綴、指令預算 max(24,deferInstr/8)、不發佈 chain），分派器計 hits 到 deferThreshold 換 optimizing 全複合；預設關＝§2.275 defer 原行為。entry-only baseline 實測後繼入口爆炸（compiled 974→3077、27→67MB）改 capped。blocklto 第七概念骨架（DESIGN.TODO.block-lto.md、analysis counters、JIT_BFS 七項）。
- **驗證**：tiered 差分（直譯/off/tiered 全狀態一致、baseline 2/optimizing 1）；subset 2705 等回歸全綠；WinQuake q36 截圖乾淨。
- **秒數**：A/B/A demo >28 秒 median off 0.089（frames 停/host 100%）/tiered 0.698/off 1.343 秒/幀，漂移內不宣稱；tiered interp 1.48M vs off 2.71/3.48M，compiled 2638 vs 974/1296、compileMs 8.82 秒——早離直譯換編譯量，tune 再調。
- **狀態**：七概念中 lazyflags/tiered 功能本體完成（已實作未開）；regpromo/superblock/pgo/heuristic/blocklto 骨架。BFS：全實作後逐項開。

### §2.287 superblock 功能本體：無條件邊拉直 inline（預設關）
- **實作**：jitEnable=superblock 開時 jmp/limit/call 後繼本體 inline 在前驅末端（emitBody 共用、分派表保留），guard＝複合內/trace 深<=4/後繼<=48 指令/累計<=96/visited 防循環/多前驅只准<=6 指令；inline 前 fuelCheck 扣燃料語意不變。條件邊 declineCond（冷跑 22186，最大項，等 PGO 方向）。TCACHE v23。
- **驗證**：superblock 差分（五組初值直譯/off/on 全狀態一致、straightened 6）；skeleton/subset 2705 等回歸全綠；WinQuake q36 截圖乾淨。
- **秒數**：WinQuake >28 秒 median 冷 off 1.630→superblock 1.295（straightened 5628）；暖 off 0.443→superblock 0.962——tcache 冷暖/進度段組成混淆，不宣稱；tune 階段同溫度同窗再定奪。
- **狀態**：七概念中 lazyflags/tiered/superblock 功能本體完成（已實作未開）；regpromo/pgo/heuristic/blocklto 骨架。BFS：全實作後逐項開。

### §2.288 regpromo 功能本體：RMW 指令內 EA CSE（預設關）
- **實作**：jitEnable=regpromo 時 RMW（alu/incdec/unary/shift/shd/xadd/cmpxchg/xchg）內同形狀 EA 只算一次 tee 存 EA local、第二次 local_get；guard＝guest reg/EA 寫入 emit 攔截失效、指令邊界重置、簡單形狀不快取、nullGuard 照跑、只 RMW arm 不付 tee 成本。TCACHE v24。
- **驗證**：regpromo 差分（xadd base 寫回失效等四組初值全狀態+記憶體一致、eaCse 12）；skeleton/subset 2705 等回歸全綠；WinQuake q36 截圖乾淨。
- **秒數**：WinQuake >28 秒 median off 冷 0.402→regpromo 0.969→off 暖 1.443→regpromo arm 0.886——進度段/host load 混淆，不宣稱；eaCse 靜態 902（未 arm 計）。跨複合不寫回未做。
- **狀態**：七概念中 lazyflags/tiered/superblock/regpromo 功能本體完成（已實作未開）；pgo/heuristic/blocklto 骨架。BFS：全實作後逐項開。

### §2.289 pgo 功能本體：profile 加權分派 layout（預設關，部分完成）
- **實作**：jitEnable=pgo 時權重＝1＋profile hits（cpu.hits＋宿主 cpu.pgoProfile）＋8×in-edge；線性分派熱區塊前排、二元樹依累計權重切分；成本未改善不套用；任何權重下 CUR 全等比對、side-exit 完整（profile 只作提示）。TCACHE v25。分支方向/間接目標 profile 與熱方向拉直未做，DESIGN.TODO.pgo-layout 維持 TODO。
- **驗證**：pgo 差分（27 區塊偏斜權重 saved 298、直譯/off/pgo 一致）；skeleton/subset 2705 等回歸全綠；WinQuake q36 截圖乾淨。
- **秒數**：WinQuake >28 秒 median off 冷 0.749→pgo 冷 0.493→off 暖 0.425——tcache 冷暖混淆，不宣稱；layoutTrees 734/layoutLinear 277、saved 56470（預期比較省×100）。
- **狀態**：七概念中 lazyflags/tiered/superblock/regpromo/pgo 功能本體完成（已實作未開）；heuristic/blocklto 骨架。BFS：全實作後逐項開。

### §2.290 heuristic 功能本體：形狀評分 fill 家族（預設關，部分完成）
- **實作**：jitEnable=heuristic 時 self-loop 以特徵評分（滿分 14/門檻 12：store、induction stride=寬度、count dec 最後旗標寫者、值 invariant、disp 順序一致）辨識 fill 家族（byte/word/dword、inc/add、兩種順序、imm/r8/r），guard 全過 memory.fill bulk、否則落回原迴圈。TCACHE v26。span/palette/affine 等家族未做，DESIGN.TODO.heuristic-idiom 維持 TODO。
- **驗證**：heuristic 差分 423 案 bulkHits 194；skeleton/subset 2705 等回歸全綠；WinQuake q36 截圖乾淨。
- **秒數**：WinQuake >28 秒 median off 冷 0.706→heuristic 冷 0.919→off 暖 0.530——tcache 冷暖/進度段混淆，不宣稱；matched 13、heuristicScore 268。
- **狀態**：七概念中 lazyflags/tiered/superblock/regpromo/pgo/heuristic 功能本體完成（已實作未開）；blocklto 骨架。BFS：全實作後逐項開。

### §2.291 blocklto 功能本體：call-ret inline（預設關，部分完成）；七項功能本體齊
- **實作**：jitEnable=blocklto 時，複合內小 callee（<=24 指令、ret pop=0、不碰 esp 白名單）inline 在 call 點連 ret 一起消；返回位址照常壓棧並載入比對 fall，alias 改寫走原分派。TCACHE v27。跨複合 relink/const-prop/guard-hoist/多 block callee 未做，DESIGN.TODO.block-lto 維持 TODO。
- **驗證**：blocklto 差分 50 案（含 alias 專測、三 decline 形狀）；skeleton/subset 2705 等回歸全綠；WinQuake q36 截圖乾淨。
- **秒數**：WinQuake >28 秒 median off 冷 0.480→blocklto 冷 0.870→off 暖 0.427——tcache 冷暖/進度段混淆，不宣稱；inlinedCalls 42、declineNotRet 5078。
- **狀態**：七概念 lazyflags/tiered/superblock/regpromo/pgo/heuristic/blocklto 功能本體全完成（已實作未開）。BFS 下一階段：逐項開關 tune，一次一項。


### §2.299 BFS tune 7 blocklto：multi-block chain（預設關，不翻預設）
- **實作**：call callee 沿 jmp/limit 無條件邊追到 ret 的 chain inline（<=4 block、總 <=24 指令、全程 esp-free、每 block fuelCheck、ret [esp] alias 比對）；counters chainInlined/inlinedBlocks，TCACHE v30，預設關 byte-identical。
- **秒數**：原版 A/B WinQuake median 0.411/0.411→0.453/0.406、Diablo town >40 0.055/0.049→0.115/0.054 秒/幀（混合）；chain 冷跑 chainInlined Q2/D1 覆蓋極小，chain 版 A/B 表面 median 兩對皆優但判定漂移，不宣稱。
- **驗證**：blocklto 差分 82 案、七概念差分、subset 2705 全綠；q36/town 截圖乾淨。
- **狀態**：BFS 七項 tune 全走完，tiered/regpromo 預設開，其餘五項已實作未開。下一步分支方向 profile＋superblock 熱邊、heuristic span/x87/mov 家族。


### §2.300 tcache 512MB/32768＋整包淘汰（學習成本加權）
- **實作**：`tcache_store.js` 預設 512MB/32768 條（原 128MB/8192）；條目 app 標籤（put/import 標目前 app、get 命中 retag、backend/bundle 落盤）；超限整包淘汰其他 app 中保留價值最低者（bytes/(1+ageDays)，學習成本×再用衰減），目前 app/legacy 才逐條 LRU；app 聚合增量維護，stats evictedGroups/groups。worker_entry 以 exeName 傳 appId。
- **量測**：合成雙遊戲 preload 135.4MB（WinQuake 83.9+Diablo 51.5）：舊上限整包淘汰 WinQuake 只剩 Diablo，新上限 2800 條全保留、insert/evict 0.003 秒（IndexedDB 實讀未重測，仍 §2.277 背景 1.5-3.3 秒）。
- **驗證**：tcache_store.test 14 案、subset 2705 全綠；worker365 bundle 入碼；q365 煙霧截圖乾淨（host load 漂移，不宣稱秒數）。
- **狀態**：五項未翻預設概念依使用者定調改列微調中，覆蓋天花板量測＋擴覆蓋後再 A/B 定案，不以覆蓋極小定案保留關。
