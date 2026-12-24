# 交接：Wine 影片解碼（Indeo 3／5）

## 1. 開場提示
ROLE: worker
LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5
THRESHOLD: 30%

從 `desktop-app/docs/HANDOFF-wine-video.md` 接手，全文讀完並照做；以 low-context-long-run 的 worker 身分執行。只做影片解碼這一件，全程繁體中文。第一則訊息用一行確認讀過，並說明從第 3 節哪一項開始。

## 2.0 第二棒結果（2026-12-25，分支 `claude/wine-video-w8-e9687f`）
第 3 節六項已做完，以本節為準。
- **回歸（指令數版）**：魔法少年產品流程三次都有影片與聲音（第三次在機器忙時 36 秒走不到聲音段，改 60 秒；聲音對 `bgm01.wav` 相關 0.97～1.00）。`fio.exe` 結束碼 2、輸出同以往。Diablo 畫面都在歷次執行內（`rg-s14`、`rg-s22` 涵蓋全部），尾端同樣的 `unsupported opcode 0xd6` 在 v831 基準就有。
- **WinQuake**：不是退步。`rg-rel831-wq` 只有單次，同一支 v831 執行器重跑也只同到第 10 張；目前版關開關與 v831 某次 39／39 同序；開開關的差異畫面（主控台文字捲到不同行）在 v831 重跑中也出現。
- **開關速度**：WinQuake 45 秒呈現 關 44、69／開 51、61；立方體 45 秒 關 104、103／開 99、110，格間隔中位 0.25～0.26 秒。量不出變慢。
- **完整錄影**：`.wine-work/videos/ft-20261225-product-indeo-newgame.webm`（87,843,640 位元組，229 秒，不提交），領導已驗收。聲音：`bgm01`（12～112 秒）、`bgm23`（120～163）、`bgm18`（167 起）。已知未查、不擋發布：`bgm01` 有一窗相關 0.81、約 200 秒處有約 0.2 秒缺口。
- **黑畫面**：遊戲播的是 `op50.avi`（解碼呼叫的資料長度逐一對得上）。標誌前的黑是啟動視窗關閉後的載入（還沒有解碼呼叫），標誌後的黑是原片畫格。舊錄影有標誌，每 7 秒一格的縮圖沒抽到。
- **標題循環**：畫格 1695～1848（154 格，約 11 秒一輪）。165 秒重跑的解碼呼叫往回跳 3 次（123.6、135.3、146.2 秒）。
- **抓不到解碼器**：`WINE_INDEO_URL` 指向連不上的位址實跑，終端機顯示「影片（iv50）無法播放：連不上 …。程式照常執行，影片畫面會是空的。」，遊戲走到選單、按鍵有反應。
- **授權說明**：設定的「終端機」頁（`#ai-wine-licenses`），含 FFmpeg LGPL 2.1+、原始碼資料夾連結、`WINE_INDEO_URL`。
- **已併主線**（`dd499feaa`）：只有內嵌執行器那行衝突，用合併後原始碼重建。`wine-native` 單元測試與 `opt_registry` 通過；`abi_layout_test.js` 需要工作樹沒有的 `ai-temp` 工具鏈，未跑成。
- **併入後產品流程 60 秒**：有影片與聲音（呈現 1137 次，聲音對 `bgm01.wav` 相關 0.998）。`renderer/floating-assistant.js`／`.min.js` 來自主線、還不含本線改動，發布時要重建。
- **另外看到、未處理**：遊戲啟動視窗的中文是亂碼（Big5 被當 Latin-1 顯示）。
- 量測腳本在 `E:/Temp/claude/s/604966285818/scratchpad`（暫存，由筆記夾 `wine-video-scripts` 改路徑而來）。

## 2. 概況
分支 `claude/wine-indeo-video-988647`（起點 `313f5a09d`，已併入 `github/desktop-app` 的 `1e90e8e4c`）。

**Wine 的實際路徑**：遊戲 → `avifil32` 的 `AVIStreamGetFrame*` → `msvfw32` 的 `ICLocate`／`ICOpen` → `winmm` 的 `OpenDriver("vidc.iv50", "drivers32")` → 登錄 `HKLM\Software\Microsoft\Windows NT\CurrentVersion\Drivers32`。
產品前綴的這一段是空的，所以連資產包已有的 `iccvid`、`msrle32`、`msvidc32` 也載不到；`avifil32`、`msvfw32` 在資產包裡，不缺。Wine 內建的 `ir50_32.dll` 不在資產包。
`avifil32` 傳給驅動的旗標永遠是 0（不告知關鍵格），往回跳時從前一個關鍵格重送資料。

**做法**
- 客體驅動 `tools/vidc-indeo/vidcindeo.c`（5,632 位元組，內嵌在 `host_shims.js`）：處理驅動訊息，壓縮資料以 `int 0xfa`（eax＝`FVID`、ebx＝參數）交給宿主。輸出 16（555／565）、24、32 位元，上下兩種方向；不支援 8 位元與縮放。
- 宿主 `indeo_host.js`：解碼器用到才同步下載並驗 SHA-256，之後存 Cache Storage；每支影片一個解碼器重用；畫格以「從關鍵格起的壓縮資料雜湊鏈」識別並快取 RGB（上限 48 MB）。登錄值由 `addVideoDrivers` 補上。
- 掛點：`web/worker_entry.js` 把它和 Glide 包在同一個 `__faGlide.attach`。
- 取不到解碼器：驅動回「格式不支援」，終端機顯示原因，程式照常執行。
- 協作執行緒兩個開關改為預設開；`_terminalRunPe` 轉交終端機 export 的 `WINE_COOP_PTHREAD`、`WINE_COOP_SLEEP_YIELD`（=0 關）、`WINE_INDEO_URL`（自訂解碼器）。

**解碼驗證（實測，i5-2320，`tools/indeo-decoder/verify.js`，對照本機 ffmpeg）**

| | op32.avi（Indeo 3） | op50.avi（Indeo 5） |
|---|---|---|
| 畫格 | 1849 | 1849（ffmpeg 只輸出 1833；其餘 16 格是空資料，維持上一格） |
| YUV 平面與 ffmpeg 不同的畫格 | 0 | 0 |
| 轉 RGB 與 ffmpeg 的最大差（每 37 格取一格） | 1 | 1 |
| 解碼毫秒 中位／p99／最大 | 0.26／0.51／10.61 | 0.91／1.48／31.26 |
| 轉 RGB 毫秒 中位／p99／最大 | 0.80／1.17／3.65 | 0.79／1.11／20.60 |
| 隨機定位 300 次＋1605–1699 循環三輪，與順序解碼不同 | 0 | 0 |
| 產品路徑（快取）循環第二輪起的解碼次數 | 0 | 0 |

RGB 差 1 的原因沒有查（色彩轉換是自寫的定點運算，ffmpeg 用 swscale）。遊戲內（離線取樣器，75 秒）：宿主呼叫 743 次共 1437 毫秒，平均每次 1.9 毫秒。

**產品路徑的全黑與修正（`m0_run.js` 的 `__wineCoopHook`，翻譯器線的檔案，已告知領導並獲同意）**
- 現象：離線取樣器正常，但產品啟動流程（整包載入）開場與標題全黑、選單前無聲，沒有錯誤訊息。
- 原因：遊戲在 `0x577ae1` 建立音樂執行緒，接著馬上呼叫組路徑函式 `0x5a59e3` 找影片。該函式用全域緩衝 `0x7a99ac`、`0x7a9498` 與計數 `0x5c1c78`，不是執行緒安全的。舊排程在建立者的下一個 500 指令切片空檔就讓新執行緒起跑。
- 證據（除錯版 `worker_dbg.js`，紀錄在筆記夾 `wine-video-scripts/evidence/`）：

| 起跑延後 | 新執行緒起跑時 | 之後的影片路徑 | 次數 |
|---|---|---|---|
| 0（舊行為） | 主執行緒在函式中（idx=0），路徑還沒複製 | `Z:\.wine-exe\`（檔名被清空），影片不播 | 2／2 |
| 1（多一個切片） | 仍在函式中，但已複製完 | 正確，僥倖沒事 | 5／5 |
| 1000000（新行為） | 函式已結束（idx=-1） | 正確 | 1／1 |

- 改法（**改的是執行緒起跑時機，不是切片長度**）：主執行緒沒有阻塞時，新執行緒等建立者再跑 `WINE_COOP_NEW_INSTR`（預設 1000000）道客體指令才第一次執行；主執行緒一等待就照舊立刻執行。用指令數不用牆鐘，不受機器快慢與負載影響。
- 指令數是以切片額度累計（每片 500），不是逐道計數。產品的主控台程式不走切片迴圈（`live` 只給視窗程式），忙等不等待時新執行緒仍不會起跑，這是原有限制，沒有改。
- 不餓死：`tools/coop-probe/coop_spin.c`（主執行緒純忙等旗標）正常 112 毫秒、另加 4 個忙迴圈的高負載下 126 毫秒，都輪到，結束碼 0。

**錄影**：`.wine-work/videos/ft-20261224-896953513-product-indeo.webm`（不提交）。隱藏視窗跑產品的 `_terminalRunPe`、原始 op32／op50、解碼器從 `vendor-assets` 遠端下載、產品的音訊主機；即時錄製，是實際速度。
- 錄影用的是牆鐘 100 毫秒的前一版（`896953513`），不是現在的指令數版。
- 看過每 7 秒一格的縮圖：開場動畫 → 藍色標題與飄雪 → 選單疊在上面。**沒有整支看完；廠商標誌段沒看到畫面（縮圖前 14 秒是黑的，未查）；沒進新遊戲。**
- 聲音與 `music/bgm01.wav` 全長 100 秒逐 4 秒比對：位移 0 毫秒，相關 0.99 以上（`align.js`）。

**遠端下載**：真的工作執行緒裡，第一次 880 毫秒（含驗檢查碼），第二次命中快取 19 毫秒、沒有網路請求。

**協作執行緒開關的影響（取樣器；都在起跑延後改動之前量的）**

| 程式 | 關 | 開 |
|---|---|---|
| hello.exe、fio.exe | 結束碼與輸出相同 | 相同 |
| cube_d3d7，45 秒，第 6 格後每格間隔中位 | 0.26、0.24 秒 | 0.23、0.23 秒 |
| WinQuake timedemo，45 秒呈現格數 | 64、72 | 85、71 |

量測時機器負載 10%～58% 不等，看不出變慢，不能據此說變快。

**資產（領導已上傳，`vendor-assets` 分支 `29a91ebeb`，`vendor/wine-indeo/` 七個檔，檢查碼已核對）**
- 本機來源：`D:/Downloads/muse-wine-worker/.wine-work/assets-upload/wine-indeo/`。
- 程式寫死的檔案：`indeo-1429e77ea2bd.wasm`，104,897 位元組，SHA-256 `1429e77ea2bdbf6efd5e95065d3ff8fef9dbe583afcd5ba2df908b1faa3741d1`。其餘檔案的大小與檢查碼在 `manifest.json`。

**公開發布前的授權事項**
1. 解碼器是 FFmpeg 8.0 的 `indeo3`／`indeo5`，LGPL 2.1 或更新版本；FFmpeg 檔案一行未改，沒有用 GPL 或 nonfree 部分。
2. wasm 要和 `COPYING.LGPLv2.1`、`README.md`、`ffmpeg-8.0.tar.xz`（對應原始碼）、`indeo_glue.c`、`build.js` 一起上傳，不可只傳 wasm。
3. 產品的授權／關於頁要寫明「使用 FFmpeg，LGPL 2.1」並連到該資料夾。**還沒加。**
4. 使用者能換成自己修改的版本：`export WINE_INDEO_URL=<網址>`（單元測試驗過，遊戲裡未實跑）。
5. Indeo 格式的專利狀態未查。官方壓縮檔的 GPG 簽章未驗（本機沒有公鑰），只記錄 SHA-256。

## 3. 待辦（依序）
1. **領導驗收條件 4（都用目前的指令數版）**：魔法少年走產品流程連跑三次都要有影片與聲音（`pq.sh <名> null 36`；看「NET … indeo」與聲音起點，並看截圖）；`fio.exe`、WinQuake、Diablo（有音效執行緒）各跑一次；立方體與 WinQuake 開關各再量兩次。跑之前先看處理器負載，滿載時遊戲開不起來。
2. **完整錄影重錄**：`rec.sh rec3 215 "30,135,160,172,185,200,213" "14:Enter,168:ArrowUp,172:Enter"`。選單預設反白「讀取進度」，要先按上再按 Enter 才是「開始新遊戲」。確認廠商標誌 → 開場 → 標題循環至少三輪 → 選單 → 進入新遊戲，整支看完，再用 `align.js` 對聲音。
3. 查廠商標誌段（`op32.avi`？）為什麼縮圖上是黑的：可能只是停留太短或錄影沒抓到，未查。
4. 模擬抓不到解碼器（`xhr.js` 的 `INDEO_OFFLINE=1`）實跑遊戲一次，確認訊息與遊戲可繼續（目前只有單元測試）。
5. 產品的授權／關於頁加 FFmpeg LGPL 2.1 說明（先問領導放哪裡）。
6. 全部通過後回報領導合併；**在那之前領導不會合併**。

## 4. 工作方式
- 跑模擬前以 mkdir 取得 `D:/Downloads/muse-wine-worker/.wine-work/SIM.lock`，跑完 rmdir；同時只能一個，別刪別人的鎖。建置不要和量測同時跑。
- 數字只寫實測值與條件，沒量到寫「未量」，不猜原因。圖與影片要親自看過才能說正確。
- 檔案分工：這條線擁有影像驅動、`web/worker_entry.js`、`web/shims.js`、`host_shims.js`、`floating-assistant.js` 的 Wine 部分。`x86_*.js`、`x87.js`、`m0_run.js`、`uml/llvm_core.js`、成對範例屬翻譯器線；`ddraw_shim.c`、`raster_*` 不動。要改別人的檔先用 SendMessage 告訴領導。
- 不開真桌面版視窗；絕不讀不提交 `desktop-app/builtin-secrets.json`；原遊戲目錄唯讀；遊戲檔、影片、截圖、畫格不提交；不安裝套件、不刪 node_modules；不強制推送；只停自己開的行程，使用者的 Diablo II 視窗不要動。
- 內嵌區塊改來源模組再重嵌。不推主線、不發布：推自己的分支，由領導核對後合併發布。
- 每次報告先寫結果，最後一行 `WALLS:`。

## 5. 使用者原話（皆由領導轉達）
- 2026-12-24：「魔法少年的標題畫面是全黑的嗎  我以為應該要有藍色背景」
- 2026-12-24：「影片是一回事  藍色背景畫面是另一回事   標題畫面那應該不是播放著電影的  ? 他有著一個動畫  像是下雪一樣重播的」
- 2026-12-24：「我建議下一棒做解碼，用opus」
- 2026-12-23：「接下來請持續完成，直到可以達到正常運作，順暢的目標。……要有錄影 要有進步的報告，每次進步都要commit, push, deploy 碰到reset limit必須寫好handoff, commit, push 接下來都要自動產生接手的任務，不要特別過問」
- 2026-12-23：「elemental arts開場動畫的聲音應該要跟bgm01.wav一致」
- 2026-12-23：「希望你不會自己合成聲音來交差」

## 6. 交接程序
以 worker 身分執行 low-context-long-run 技能（ROLE、LEADER、THRESHOLD 同第 1 節）。脈絡到 30% 時：做完手上這項、提交、更新本檔並推送，用 SendMessage 給領導 `HANDOFF READY - <task> - doc - branch - last commit - next todo` 後結束。

## 7. 陷阱與捷徑
腳本在共用筆記夾 `wine-video-scripts/`（路徑寫死在 `env.sh`，換暫存區要改 `S=`）：
- `ft.sh <秒> <輸出名> [光碟資料夾]`：離線取樣器跑魔法少年；`rec.sh <輸出名> <秒> <截圖秒> <秒:鍵>`：隱藏視窗跑產品的 `_terminalRunPe`，即時錄下畫面與聲音（`rec.webm`）。
- `ftrec/` 由 `mkrec.py` 從 `bench2-main.js` 產生；解碼器預設從遠端下載（`INDEO_LOCAL=1` 改用本機檔）；`WORKER_SRC=<檔>` 可換執行器，`XENV=<json>` 可帶環境變數。`xhr.js` 讓取樣器從本機取得解碼器；`INDEO_OFFLINE=1` 模擬抓不到。
- 原始光碟資料夾：`.wine-work/games/ft-cd-orig`（硬連結；`ft-cd` 裡的 `op50.avi` 是轉檔版，不可拿來驗收）。
- 建解碼器：Node 16 跑不動 yowasp-clang（沒有錯誤訊息），要用 Electron 的 Node；它的虛擬檔案系統要巢狀物件。重建結果逐位元相同。
- 重建執行器：`tools/build_web_runtime.js <檔>`，再用筆記夾 `wine-d3d6-scripts/embed_con.js <檔> --write` 寫進 `floating-assistant.js`（該檔 grep 要加 `-a`）。
- 從 Git Bash 叫 WSL 要先 `export MSYS_NO_PATHCONV=1`。
- **離線取樣器通過不代表產品路徑會動**，驗收一律走 `rec.sh`。`dis.py` 可看遊戲反組譯（先用 objdump 產生 `ft.asm`）。
- 取樣器按 Enter 要在 22 秒（9 秒太早，遊戲不會啟動）；產品路徑 14 秒可以。
- 本機 Python 沒有 numpy，`audio_align.py` 跑不動，用 `align.js`。
WALLS：yowasp-clang 在 Node 16 無訊息失敗；`HAVE_*` 巨集逐一補；模擬鎖被別條線占用時要排隊。
