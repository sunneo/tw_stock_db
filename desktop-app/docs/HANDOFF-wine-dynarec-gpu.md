# 交接：Wine 繪圖改寫（執行期翻譯器→顯示卡）

## 1. 開場提示

ROLE: worker
LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5
THRESHOLD: 30%
依 `desktop-app/docs/HANDOFF-wine-dynarec-gpu.md` 接手（先整份讀完，含使用者原話與工作方式），以 worker 身分跑 low-context-long-run 技能；
分支 `desktop-app`，工作目錄 `D:\Downloads\muse-wine-worker`（2026-12-22 起；舊工作樹只當唯讀來源）。
第一則回覆用一行確認讀過文件與要做的第一個待辦。主目標（使用者 2026-12-22）：「接手後幫我做一樣的優化，辨識繪圖pattern與runtime jit, dynarec改寫成d2d或d3d，讓裡面環境認得d3d, opengl，讓elementary arts可以順利順暢執行」，從第 3 節第 0 項做起（先讀第 9.3–9.5 節）。回覆與文件一律繁體中文（中文句子裡不夾英文縮寫術語）。

## 2. 概況

第 1–4 步完成：資產與三個遊戲取得、WinQuake 與 GLQuake 固定輸入基準、熱點量測、設計文件
`desktop-app/docs/DESIGN.TODO.wine-dynarec-gpu.md`。第 5 步（打通最大占比樣式到顯示卡）尚未開始。
未推送、未部署。提交見 `git log`（本輪提交訊息以 `wine:` 開頭）。

本機工作目錄 `.wine-work/`（已被自己的 `.gitignore` 排除，勿提交、勿刪）：
`assets/wine`（wine-v3 下載 63 檔 81,685,929 位元組，加上 12 個自編程式庫）、`games/{diablo,quake,glquake}`、`dl/`、`run.sh`、`wine_web_worker.js`、`winquake.asm`、`out/`。

### 完成判準（整條線；使用者第 19、20 項）

順序：支援度優先，效率其次。

1. 支援：客體程式列舉得到硬體 Direct3D、建得出裝置、能正常畫（Direct3D 7／8／9 各有範例證明）。
2. 效能：同一場景，wine 內版本對「直接寫原生」的比值要量出來並持續逼近。原生基準兩個：同一支 `.exe` 在本機 Windows 直接跑（執行前先說明是哪支，只跑自己編的範例）、直接用瀏覽器顯示卡介面寫的同場景。
3. 作法方向：Direct3D 呼叫在轉接層整批轉給顯示卡（不經軟體光柵、不經逐像素的客體碼），每幀只跨界一次；剩下的時間拆開量（客體處理器翻譯、跨界、顯示卡、呈現），哪塊大打哪塊，回報附拆解表。
4. 翻譯結果持久化（含繪圖改寫後的版本），重開後不必重編；編譯停頓可以接受。版本庫已有 tcache（IndexedDB、LRU、匯出匯入，見操作手冊）：先查實際命中率、重開後是否真的免重編、淘汰情形，**不要重做**。快取鍵要含翻譯器版本與改寫開關。
5. 長跑收斂：熱區塊逐層升級（跨區塊合併、暫存器配置、旗標省略、必要時離線最佳化器重編熱區，產物同樣持久化）。已有 tiered、superblock、pgo、blocklto 等開關，逐一量長跑後的穩態速度，不只量冷啟動。
6. 驗收量法：同一程式第 1 次、第 2 次（暖快取）、長跑 10 分鐘後，三組的每幀秒數、編譯時間、命中率、翻譯區塊佔執行時間比、對原生的比值。

## 3. 待辦（依序；2026-12-23 第六棒更新）

**優先順序（2026-12-23 領導依使用者第 17 項更新，蓋過下面第 0 項的排序）：** 先支援度與能用（跑得起來、畫面對、能操作），再把效率做到可玩、趨近天花板速度。
所以第 0 項的 a 照做、其次是下面第 00 項；b（顯示卡加速）排在支援度之後。

**第八棒接續（2026-12-23 第七棒更新；順序照領導指派，細節在第 9.7 節）：**
① 轉接層內建的回歸：Diablo、WinQuake、GLQuake 各跑一次（現在 `opengl32` 預設注入，GLQuake 走的路會變；WinQuake 基準命令裡的 `WINEDLLOVERRIDES` 照舊）。
② 四支立方體各錄一支影片（逐幀、無失真、照停留時間＋25 MB 以下壓縮副本，`.wine-work/mkvideo.py`）；魔法少年選單操作也錄一支。登記到應用程式內的範例清單（`floating-assistant.js` 的 `FA_PY_EXAMPLES` 由腳本產生，查 `scripts/`；目前只登記在 `examples/wine/README.md`）。
③ 呈現與繪圖呼叫交給顯示卡（立方體目前軟體光柵約每秒 1 張，魔法少年選單約 3 秒一幀）；附時間拆解與原生比值。
④ 翻譯結果持久化量測（第 1 次、暖快取、長跑 10 分鐘）。⑤ 三款錄影與 Diablo 回歸，之後 Diablo II、Half-Life Uplink。
影片另附 25 MB 以下壓縮副本（使用者手機端看不到超過 30 MB 的檔案）。

**2026-12-23 領導追加（第七棒交接後到達；原話第 22–26 項）：**

甲、**聲音（支援度；排在選單文字與輸入之後、立方體之前，也就是下一棒的第一件，與轉接層回歸併做）：**
- 背景音樂多半走 MCI：`FT.exe` 匯入 `WINMM.dll` 的 `mciSendCommandA`／`mciGetErrorStringA`，字串有 `music\bgm%…`。查客體有沒有 `mciwave.drv`／`mciwave.dll` 與登錄／`system.ini` 的 MCI 裝置設定、`mciSendCommand` 回傳碼（記 `mciGetErrorString` 文字）、winmm 波形輸出（waveOut 走哪個驅動）有沒有接到宿主聲音。音效走 DirectSound 是另一條，分開驗。修好後內建到執行環境、免設定。
  （第 9.6 節另記：影片時的「WAV 串流」音樂是執行緒讀 `d:\music\bgm01.wav` 餵 DirectSound，兩條路都要確認。）
- 開場：`movie/op32.avi`（Indeo 3）、`op50.avi`（Indeo 5）都沒有音軌、長 123.3 秒，聲音應是遊戲另播 `music/bgm01.wav`（22050 Hz、16 位元、雙聲道、100.2 秒），不是轉檔丟掉。
  驗收：開場期間用 `SAMPLER_PCM_WAV` 擷取，和 `bgm01.wav` 對齊比較（起點偏移、相關係數、斷續／變速／爆音、逐秒均方根），併進影片聲音軌。對不上就查 DirectSound 轉接層與遊戲播放路徑（串流緩衝輪詢可能受畫面速度影響）。
  要用涵蓋整段的影片副本或解決 Indeo 解碼，10 秒裁剪版不算。（本機現行 `games/ft-cd/movie/op50.avi` 是全長 1849 格索引版，見第 9.6 節。）
- 之後每支影片都用 `SAMPLER_PCM_WAV` 併入聲音軌（與畫面時間軸對齊），回報每支均方根／峰值，確認不是整段靜音。
- 回報要分清：客體有沒有真的送出聲音，或只是錄影沒錄到。應用程式／網頁版實際播放是否出聲另列，沒驗證就寫未驗證。

乙、**整體架構約束（之後每個改動都適用；目標段）：** 整套（wine 移植、翻譯器與動態改寫、d3d／opengl／聲音／輸入轉接層、橋接、快取、量測與回歸工具、範例）是自成一體的單位，可整包搬到別的宿主或產品。新程式不散到外面；與應用程式的接點收斂成少數明確介面（檔案、顯示、聲音、輸入、持久化、設定），宿主相依部分走可替換的轉接。版控原始碼要能重建所有內嵌二進位（列指令並驗證）；大檔（如 `x86_jit.js`）只記拆分建議、不順手大重構。**暫留原庫，不另開儲存庫。**
- 待辦（空檔做，不插隊到選單、輸入、音樂之前）：寫 `desktop-app/docs/DESIGN.wine-platform.md`：現況分層與目錄、對外介面清單、越界依賴應用程式的檔案與行號（實查）、建置與回歸一鍵指令、搬移步驟、「暫留原庫」。
- 待辦（之後由領導安排，現在不做）：目錄搬移。

000. **轉接層內建到執行環境（使用者第 21 項；支援度，排在第 0 項 a 黑畫面／按鍵之後立刻做）：**
   - 現況（領導查到）：`wine-native/host_shims.js` 的 `injectHostShims` 只在程式資料夾自帶同名程式庫、或 `WINEDLLOVERRIDES` 明寫 `=native` 時注入。
   - 改成內建：不需自帶程式庫、不需環境變數，就能列舉並使用 DirectDraw／Direct3D 7、8、9、OpenGL、DirectSound、DirectInput 等全部已有轉接層（放進客體系統目錄、設成預設載入順序；程式自帶同名程式庫時行為不變）。留退路開關可關掉。
   - 應用程式裡的 wine 執行器、網頁版、取樣器走同一套，不是只改取樣器。
   - 注意相依順序與匯出序號；做完回歸 Diablo、WinQuake、GLQuake（`opengl32` 預設注入會改變 GLQuake 走的路）。

00. **旋轉立方體範例（使用者第 18 項；支援度的最小驗收）：**
   - 領導查到：`renderer/src/examples/llc/gpgpu/cube_*.ll` 是在應用程式內用直譯器跑的程式，`cube_d3d.ll` 檔頭自寫「不是真 D3D API」，也不在已發布的 v817 內。
   - 要做的是像早期 dxdiag 那樣：在 wine 裡跑的 Windows 執行檔，真的呼叫圖形介面畫**有材質、持續旋轉**的立方體，畫面上顯示每秒張數與是否走硬體。
   - DirectDraw＋Direct3D7、Direct3D8、Direct3D9、OpenGL 各一支。先確認現有 `examples/wine/` 的 d3d8test／d3d9test／gl1315test 是否真的在畫面上持續旋轉（不是只跑子檢查）。
   - 原始碼與小執行檔進版控、登記到範例清單，各錄一支影片。
   - 天花板對照：同樣的立方體直接用瀏覽器顯示卡介面畫的每秒張數當上限，回報 wine 內版本達到幾成。
   - 魔法少年走的是 DirectX 6／7，這支做在它卡住處旁邊。

0. **下一步（第七棒）**，依序：
   a. 魔法少年標題選單：(1) 選單框出現了但**文字是空白**（查 `GetDC` 後的 GDI 文字／字型，另 9.3 提到字碼頁 1252）；
      (2) 合成按鍵送不到遊戲（DirectInput，未查；線索：`wsrv_host.js` 輸入走 `send_hardware_message`，看 Wine `dinput` 靠哪個掛鉤收鍵盤）；
      (3) 選單畫面約每 3 秒才呈現一幀（標題之後很慢，未查熱點）。判準：按鍵能在選單移動並開始遊戲。
   b. **使用者 2026-12-23：「這種慢速是我們需要優化的」**：影片 320×240→640×480 放大（`Surf_Blt` 拉伸）與 `present` 的 565→32 位元展開改由顯示卡做
      （沿用 `gfx-idiom/gl_forward.js` 的 `int 0xfa`），開關預設關、畫面比對、不錄影時量秒數。尚未開始。
   c. 錄影（逐幀）：WinQuake、GLQuake、Diablo 分享版各一支（尚未錄）；Diablo 順便回歸檢查第五棒的 `ddraw` 改動（16 位元路徑、顯示模式列舉現在回 9 種，之前 0 種）。
      本棒改了 `wsrv_host.js`、`m0_run.js`（新開關預設關、`kill` 補上），Diablo 回歸也要涵蓋。合成腳本 `.wine-work/mkvideo.py`。
   d. 之後才是把 3D 呼叫轉給顯示卡。
先前待辦：GLQuake 轉送驗收的背景結果在 `.wine-work/out/glq-fwd/`。

1. 魔法少年（`D:\Downloads\Softwares\Elemental Arts\Elemental Arts`，唯讀，複製到 `.wine-work/games/` 用，不提交）：先讓它跑起來（直接跑 `FT.exe`）。記下卡在哪（缺函式庫、裝置列舉、DirectDraw／Direct3D 版本、影片、音樂）；新寫出的 `ft.log` 是裝置辨識的證據。
2. 橋接驅動：讓客體環境認得硬體 Direct3D（及 OpenGL）。
3. 量它的熱點：繪圖呼叫在橋接處轉給顯示卡（可沿用 `gfx-idiom/gl_forward.js` 的清單與 `int 0xfa` 敲門）；自己畫點的 2D 迴圈由翻譯器辨識改寫。落點 WebGL2（或查證後的 WebGPU），理由寫進設計文件。
4. 「順暢」驗收：同條件、不用虛擬時鐘，各場景（選單、2D、3D 戰鬥或地圖）每幀秒數中位數與 p90，開關前後對照加截圖。
5. Diablo II（`D:\Downloads\Diablo2`，約 2.2 GB，唯讀、不提交任何遊戲檔）：先 `Game.exe -w`；比較橋接在 DirectDraw 與 Direct3D 兩條路；`D2VidTst.exe` 可驗證硬體 Direct3D 辨識。Glide 不在範圍。不要載入或執行 `BH.dll`、`BH.Injector.exe`、`113map`、`PlugY`、`D2GS*`；存檔與紀錄內容不寫進提交或回報；注意 `SAMPLER_APP_MAXFILE_MB`／`MAXTOTAL_MB`；使用者開著的原生遊戲行程不要動。原生全螢幕失敗是 `SetDisplayMode failed - DDERR_UNSUPPORTED`，不需重裝。
6. 回歸與其餘：GLQuake（轉送的畫面與秒數）、WinQuake 掃描線改寫（開關預設關）、暗黑破壞神分享版、Half-Life Uplink。

開關一律預設關（驗收通過後是否預設開由使用者決定）。

重建與重跑（在版本庫根目錄，Git Bash）：

- `node desktop-app/renderer/src/winewasm/wine-native/tools/build_web_runtime.js .wine-work/wine_web_worker.js`（改翻譯器後必須重建）
- `bash .wine-work/run.sh <diablo|quake|glquake> <exe> <秒> <輸出名>`，其餘用 `SAMPLER_*`、`WINEDLLOVERRIDES` 環境變數。
- WinQuake 基準：`WINEDLLOVERRIDES='dsound=native' SAMPLER_VCLOCK=0.05 SAMPLER_INPUT_SCRIPT='[]' SAMPLER_ARGS='["-basedir","Z:\\.wine-exe","-nojoy","-nosound","-nocdaudio","+con_notifytime","0","+scr_centertime","0","+timedemo","demo1"]'`，`quake WINQUAKE.EXE 60`。
- GLQuake：同上加 `-window`，`WINEDLLOVERRIDES='dsound=native;opengl32=native'`，`glquake GLQUAKE.EXE 480`。
- 比對：`python -I desktop-app/renderer/src/winewasm/gfx-idiom/baseline/cmpframes.py <基準> <本次 frames.txt>`（`equal` 段從 0 連續到較短一方即相同）。

## 4. 工作方式

每步提交；不推送、不部署、不發布、不重啟排程；不讀不提交 `desktop-app/builtin-secrets.json`；不改 `D:\Downloads\videos-嗨投資-desktop-app`、前一棒工作目錄 `wine-gfx-idiom-02fa5c`；不安裝套件、不刪 `node_modules`；不做大範圍遞迴搜尋（`HANDOFF-wasm-wine.md` 近 1MB，用 Grep 工具加 `-o` 限定，勿用 Git Bash 的 grep，會卡住）；只停自己開的行程；建置雜訊不提交；改檔用 Edit 工具；量測輸出重導向到檔案；只跑動到的測試；量不到寫「未量」，不外推。

## 5. 使用者原話（2026-12-22）

1. 「muse有寫下一個HANDOFF-wine-wasm作為接手，請接手繼續優化。持續把wine的繪圖優化，做到辨識繪圖的pattern(idiom)與改寫」
2. 「下載」（回答：要讓它下載約 77.6 MB 的 Wine 資產做實機對照嗎？來源 wspi-wasm-assets）
3. 「也幫我抓winquake, diablo shareware, glquake 做到一致性測試」
4. 「我們不要軟體光柵  要讓runtime jit把idiom抓出來動態改寫做dynarec 去改寫成openg或d3d」
5. 「改用 Sonnet」
6. （經領導，2026-12-22）「就像即使是跑half-life uplink 在wine on wasm，也要錄製/trace出繪圖，然後改寫。甚至要做到一個橋接driver讓wine那層認為裝置支援d3d, opengl」

領導指示（經領導）：第 1–4 步做完回報一次，然後不用等回覆，接著把占比最高的樣式打通到顯示卡（開關預設關、基準畫面比對、同條件開關量秒數中位數／p90／忙碌時間、標明是否真的跑在顯示卡上）。

7. （經領導，2026-12-22）「一併抓」（回答：「要我讓它也抓 Half-Life Uplink 試玩版來測嗎？」）
8. （經領導，2026-12-22）「這裡有一套早期的exe檔案是魔法少年 "D:\Downloads\Softwares\Elemental Arts\Elemental Arts"  裡面也是3D+2d繪圖 首次打開會辨識有沒有顯示卡」

9. （經領導，2026-12-22）「接手後幫我做一樣的優化，辨識繪圖pattern與runtime jit, dynarec改寫成d2d或d3d，讓裡面環境認得d3d, opengl，讓elementary arts可以順利順暢執行」
10. （經領導，2026-12-22）「我有diablo2 之前放在raspberry pi，我把他從raspberry pi scp回來，D:\Downloads\Diablo2」
11. （經領導，2026-12-22）「幫我讓他在我本地run起來，並讓wine跑起來  還是我要重裝」
12. （經領導，2026-12-22）「舉例D:\Downloads\muse-wine-worker\desktop-app\renderer\src\winewasm\wine-native\tools 這裡沒有track」「dsound跟d3d,相關的前面的修正進度都在這」
13. （經領導，2026-12-22）「我們要切換工作目錄過去   因為另一邊有一些untrack的東西沒commit上去」「他已經停了，來確認一下他的現況並接手」「然後我們再真正把結果同步回D:\Downloads\videos-嗨投資-desktop-app\desktop-app」

14. （經領導，2026-12-22）「有辦法都各自有錄影嗎」

15. （經領導，2026-12-22）「用來確保中間有雜訊我們可以看到」（補充錄影目的）

16. （使用者直接對第五棒，2026-12-23）「這種慢速是我們需要優化的」（針對開場影片每格很慢、轉接層逐像素放大）

17. （經領導，2026-12-23）「支援度，availability第一，接著必須優化效率到playable，要趨近天花板速度」
18. （經領導，2026-12-23）「btw我現在才發現examples沒有muse宣稱的cube_d3d,那些範例」「就是早期dxdiag那種有材質的旋轉立方體」

19. （經領導，2026-12-23）「我們要讓wine裡面看得懂d3d，而且要優化到趨近直接寫原生」
20. （經領導，2026-12-23）「編譯時間可以有停頓，但是要做到tcache, 編完可以persistent，最佳理想狀況就是經過long run，整個程式就像整個用wasm/jit/llvm寫過一樣貼近原生」
21. （經領導，2026-12-23）「可以讓我wine runtime裡面就有那些d3d, opengl, directx嗎」

22. （經領導，2026-12-23）「為什麼沒有聲音呢」
23. （經領導，2026-12-23）「elemental arts開場動畫的聲音應該要跟bgm01.wav一致」
24. （經領導，2026-12-23）「原本玩遊戲應該要播的   以前我放到 win98, winme 可以聽到音樂」
25. （經領導，2026-12-23）「我們整個wine的優化跟移植+d3d, opengl, dynarec的overall solution 我希望整個可以盡可能的是一個群體，也就是將來具備可移植性跟持續維護性」
26. （經領導，2026-12-23，回答是否另開儲存庫）「先留在原庫」

27. （經領導，2026-12-23，第八棒起）：
「接下來請持續完成，直到可以達到正常運作，順暢的目標。
包括魔法少年、diablo , winquake, glquake, diablo 2, half life-uplink
要讓裡面認得d3d, opengl, 並讓不支援3d的，可以用ddraw/d2d的優化去改寫，來達到順暢繪圖的目標
要有錄影

要有進步的報告，每次進步都要commit, push, deploy
碰到reset limit必須寫好handoff, commit, push

接下來都要自動產生接手的任務，不要特別過問」

第 27 項改了舊規定：第 4 節「不推送、不部署、不發布」作廢，改為每次進步提交、推送、發布（門檻與範圍見下方第 9.8 節）；每個目標各自記分：能啟動、畫面正確、能操作、有聲音、順暢（同條件每幀秒數中位數與 p90，不用虛擬時鐘）、有含聲音的錄影。進步報告在 `REPORT.wine-progress.md`。

依第 15 項，錄影要抓得到中間的雜訊／閃爍／錯幀（優先於下面第 14 項的取樣寫法）：
- 每一個呈現出來的畫面（每次顯示／翻頁／搬移上螢幕）都存一張，**不可用 `SAMPLER_FRAME_EVERY_MS` 依時間抽樣**；量太大就分段，不丟幀。
- 無失真或接近無失真編碼（`libx264 -qp 0`，或另存 `ffv1` 母檔），不縮放、不插幀，保留每幀原本停留時間。
- 擷取本身會拖慢：錄影與秒數量測分開跑並標明。
- 做自動檢查：列出與前後幀都差很大的孤立幀、突然全黑或花屏的幀（附幀號與時間），回報一併列出。
- 開關開、關各錄一份，方便對照雜訊是否改寫造成。

錄影要求（領導轉述第 14 項，尚未開始；與第 3 節第 0 項併行安排）：
- 每個目標各一支 mp4：魔法少年、Diablo 分享版、Diablo II、WinQuake、GLQuake、Half-Life Uplink。放 `.wine-work/videos/`（不提交），檔名含目標、日期、提交短雜湊、開關狀態。
- ffmpeg：`J:\Downloads\softwares\ffmpeg-x86\bin\ffmpeg.exe`。用擷取的畫面逐格合成，間隔夠密、能看出是否順暢；時間軸照實際經過時間，不用固定幀率假裝流暢；畫面或檔名標明是否用了虛擬時鐘。
- 有聲音且擷取得到就併入，沒有就標明無聲。跑不起來的目標也錄到卡住的畫面並在回報寫明，不可略過不講。
- 每次該目標有實質進展就更新，回報附完整路徑。WinQuake、GLQuake、Diablo 分享版已能跑，先錄。
- 取樣器可用的料：`SAMPLER_FRAME_DIR`（每個畫面存 PNG，附時間）、`SAMPLER_FRAME_EVERY_MS`、`SAMPLER_PCM_WAV`（聲音）；`tools/x86_sampler.js` 的註解提到 `record_playtest` 組影片（未查證該工具是否在）。

### 5.1 追加工作（領導轉達，尚未開始；併入待辦 0–3）

- Half-Life: Uplink（取代先前「不要下載」）：本機已有先用；否則抓官方免費試玩版（不抓完整版）。記網址、檔名、大小、SHA256，有公開檢查碼就比對；放新的空資料夾、不提交；安裝檔不直接執行，用解壓工具取檔，解不開就回報；明顯超過約 200 MB 或來源可疑就停下回報。回報能不能跑、卡在哪、繪圖呼叫追蹤結果；部分畫面不算通過。
- 魔法少年（`D:\Downloads\Softwares\Elemental Arts\Elemental Arts`，約 379 MB）：原目錄唯讀、一個位元組都不改，複製到自己的空資料夾，遊戲檔不提交，任何裡面的程式都不在本機原生執行。先直接跑 `FT.exe`（1999，匯入 DDRAW、DINPUT、DSOUND；3D 是經 DirectDraw 取得的 Direct3D 立即模式，介面版本待確認）。`ft.log`（cp950）要求硬體「Direct3D HAL」、全螢幕 640x480x16、多重紋理 2、紋理格式 565／1555／4444／332／PAL8／L8／AL88、顯示記憶體約 14 MB。橋接驅動完成判準加一項：裝置列舉把橋接認成硬體 HAL，以遊戲新寫出的 `ft.log` 為證。3D 呼叫在橋接錄；2D（DirectDraw 搬移／鎖定畫點）兩條路都看。
- 把分支 `claude/wine-gfx-idiom-02fa5c` 的提交 `69b0920bd`（HANDOFF §2.619）併進本分支，先確認只有文件與原始碼。該節列的暫存資料夾有 Diablo、Quake 分享版可唯讀複製。
- 領導提到缺 WinQuake／GLQuake 的 Windows 執行檔：本分支已取得（見第 7 節雜湊，`.wine-work/games/`），不必再找；`QUAKE.EXE` 是 DOS 程式不能用。

28. （經領導，2026-12-23）使用者原話：「可以讓他寫好交接後，自己寫，撞到compact的位置也寫交接」
做法：交接文件自己維護；每個工作段落後看脈絡用量，超過 40% 先寫到冷啟動能接手、提交、推送，之後每多約 5% 再更新；看到前文被摘要＝壓縮發生，先重讀本文件與原話；大指令輸出先限長度。（本工作階段實測自動壓縮點是 97%、視窗 100 萬。）

29. （使用者，2026-12-23，第八棒執行中直接輸入）：
「diablo2選人畫面，野蠻人是不是走出來應該要吼一下  這邊好像沒聽到聲音」
「而且中間loading畫面他沒有置中或展開  跑到左上去了」
「解析度切換的狀況  如果是在我們模擬的視窗會有什麼呈現  會模擬的視窗也變小嗎  這個模擬的視窗變小後  我們還能對他resize嗎」
「glide3x是我忘了列  但如果我們可以對他翻譯改寫成webgl2會更好」

## 6. 交接程序

以 worker 身分跑 low-context-long-run 技能（ROLE: worker，LEADER 與 THRESHOLD 如上）；到門檻時更新本檔、提交、向領導送 `HANDOFF READY`。

## 7. 陷阱與捷徑

- 客體缺程式庫時錯誤碼 0xC0000135；轉接層只有在 `WINEDLLOVERRIDES` 寫 `=native` 時才注入。
- WinQuake 不加 `-nojoy` 會因 `dinput8` 失敗；需要 `-basedir Z:\.wine-exe`。
- 取樣器畫面擷取依牆鐘；只有虛擬時鐘加定量重播能讓畫面重現。`SAMPLER_VCLOCK` 下量到的秒數無效。
- Diablo 兩種組合都在片頭後停住（見設計文件「未解」），前一代理用過 `WINE_COOP_PTHREAD=1`。
- Electron 當 node 用：`D:\Downloads\videos-嗨投資-desktop-app\desktop-app\node_modules\electron\dist\electron.exe`（唯讀使用，`ELECTRON_RUN_AS_NODE=1`）。系統 node 是 16。
- WSL `Ubuntu-22.04` 有 mingw 與 Wine 10.0 原始碼；呼叫用 `wsl.exe -e sh <腳本檔>`，不要把指令塞在 `-- sh -c` 裡（變數會被吃掉）。無 capstone，反組譯用 WSL 的 `i686-w64-mingw32-objdump`。
- 下載來源與雜湊：Wine 資產 `https://raw.githubusercontent.com/sunneo/wspi-wasm-assets/main/wine-v3/`（逐檔對 git blob 與清單 SHA256 全符）；
  `https://www.infania.net/misc1/quake/` 的 `quake106.zip`（9,094,045，ec6c9d34b1ae0252ac0066045b6611a7919c2a0d78a3a66d9387a8f597553239）、`wq100.zip`（344,416，5c8809247c65d627608a71bed3b1ca9ecabe06843051ba2c75b6753dba698944）、`glq1114.zip`（342,820，b7d027bb1b1b62cd4838e107a432bf0b6fe64252f607175e2b17a5ac557dc9e9）、`glq1114.txt`；
  `id1/pak0.pak` 18,689,235（35a9c55e5e5a284a159ad2a62e0e8def23d829561fe2f54eb402dbc0a9a946af）。
  Diablo 分享版複製自前一代理目錄 `wine319-out\diablo569-app`（不含其中的轉接層程式庫），雜湊在 `.wine-work/diablo.sha256`。
- WALLS：缺程式庫、Diablo 卡住、真實時間造成畫面不重現、Git Bash grep 大檔逾時、WSL 引號。

## 8. 第零步盤點（2026-12-22，工作目錄切換到 `D:\Downloads\muse-wine-worker`）

`.wine-work/`（259 MB）已從舊工作樹複製到本目錄，被它自己的 `.gitignore` 排除。未追蹤檔一個都沒刪。

已提交：
- `desktop-app/docs/HANDOFF-MANUAL-wine-on-wasm-2026-12-20.md`（操作手冊；內容是舊狀態，以本檔為準）。
- `desktop-app/renderer/src/winewasm/wine-native/tools/muse-probes/`：`wine319-out/` 的 71 個客體探測程式原始碼。
- `desktop-app/renderer/src/winewasm/gfx-idiom/muse-cube/`：`cube_d3d_opt.ll` 與量測腳本（未重跑）。

不提交與理由：
- `ai-temp/clang-toolchain`、`ai-temp/node`、`ai-temp/wine-src`：下載的工具鏈與第三方原始碼。
- `ai-temp/cube_backend.eval.js`：產生物。`probe_backend*.py`：一次性的原始碼搜尋。`commit-push-614.js`、`push-wt-614.js`：一次性推送腳本（會推送，不要執行）。`handoff614.txt`：即 `HANDOFF-wasm-wine.md` §2.614 的草稿。
- `wine319-out/` 其餘：建置產物（wasm、json 快取、dll、exe、o、a）、截圖、紀錄、遊戲檔；`worker*.js`、`host_shims*.js` 是建出的執行環境副本；各版 `opengl_shim.c` 是中間快照（正式版在 `tools/opengl-shim/`）；`examples-*`、`scr*.c`、`tick*.c`、`deploy-v811*.py` 是一次性腳本。
- `dsound-shim/out/`：建置產物，原始碼已在版控（`dsound_shim.c`、`build_dsound_shim.py`、`README.md`）。

回答橋樑檔「接手有出入」（只看過本工作目錄的 `ai-temp/`、`wine319-out/`，以檔名與關鍵字搜尋）：
- 重播、分類器、轉發緩衝：沒找到檔案。
- 編碼規格模擬程式：沒找到（`*spec*` 是 `d3d8spec.c` 鏡面反射測試，不是它）。
- 收斂文件 `pattern-convergence-2026-12-22`：沒有檔案，只在 `ai-temp/handoff614.txt` 被提到。
- P3–P5 量測程式：沒找到。
- `cube_d3d_opt.ll`：`ai-temp/cube_d3d_opt.ll`，本次提交到 `gfx-idiom/muse-cube/`。
- `D:\Downloads\muse-wine-assets\`：本機不存在。

## 9. 進度（2026-12-22，第三棒）

- 甲完成：`d8b0d9dbb`，數字與判讀在設計文件「甲」一節（顯示卡一次落地 5 毫秒；宿主腳本直接畫同清單只要 1.3 毫秒，已如實寫明）。
- 乙第一版：`b876b9b88`，見設計文件「乙」一節。GLQuake 驗收結果見下一行。
- 重建順序：`opengl-shim/build_opengl_shim.py` 建出程式庫 → 只換 `host_shims.js` 裡 `opengl32.dll` 那一段
  （不要跑整個 `embed_host_shims.py`，其他轉接層的 `out/` 未確認是最新）→ 重建 `wine_web_worker.js`。
- 陷阱：客體的 Windows 環境變數拿不到宿主自訂值；`wine319-out/gl658` 這支測試在本版會以位址 0 當掉（未查是否原本就如此）。
- 本工作樹沒有 `node_modules`，Electron 唯讀借用 `D:\Downloads\videos-嗨投資-desktop-app`。
- 待辦：乙驗收（GLQuake 畫面比對與秒數）→ 退回軟體的項目依命中補 → 讓 Wine 認為支援 Direct3D／OpenGL → 丙（WinQuake 掃描線）→ Diablo、Half-Life Uplink、魔法少年。
### 9.1 各轉接層編好檔的盤點（2026-12-22）

`out/` 沒有刪改；備份在第三棒的暫存資料夾。比較方式：版控原始碼重編到別處，比程式段、唯讀資料段、匯出、字串。

| 檔案 | SHA256 | 結果 |
|---|---|---|
| `ddraw-shim/out/ddraw.dll`（92326） | `8a89d88196e05a94ea1505ca07ac52f3cfa6f077923754e3f93760a3902a9e11` | 舊版：程式段與提交 `a04a20c56` 的原始碼相同 |
| `dsound-shim/out/dsound.dll`（20281） | `6df5e4c01f2f0efcb165c0132f52b8666d130e3fddfb3b87d401bd61e7b609df` | 與現行原始碼同（程式段、資料段、匯出） |
| `opengl-shim/out/opengl32.dll`（145486） | `c87aba4d9456c9698cfaf878011254041a66ef4c7393a9ddd4fa243078f457d3` | 舊版（334 個匯出）：同 `a04a20c56` |

`host_shims.js` 內嵌的 18 個程式庫（提交 `d8b0d9dbb` 時）與現行原始碼重編的程式段、唯讀資料段、匯出全部相同。
d3d8／d3d9／d3d10 沒有 `out/`，出貨的編好檔就是內嵌那份。沒有只存在二進位裡的修正，因此不提交任何二進位。
上述時間戳全是同一秒（04:16:36，看來是複製時間），不代表比原始碼新。

### 9.2 GLQuake 轉送第一次實跑（2026-12-22，未通過驗收）

`bash .wine-work/glrun.sh 420 glq-fwd 1`：展示畫面的立體場景首次出現（軟體基準 480 秒只到載入畫面），
呈現 395 次、轉送 286 次清單、463525 個三角形、宿主端累計 2819 毫秒、宿主端零錯誤。虛擬時鐘下的數字，不是秒數基準。
**畫面不正確**：`out/glq-fwd/shot_131124.png` 是灰階、看不到貼圖。原因未查；首要嫌疑是轉接層只有 16 個貼圖槽
（`Ctx.texs[16]`，整輪只上傳 12 次），次要是光照圖那一遍的混合或亮度格式。先用同一畫面的軟體路徑比對再下結論。

### 9.3 魔法少年第一次跑起來（2026-12-23，第四棒）

重跑：`bash .wine-work/ft.sh <秒> <輸出名>`（虛擬光碟＝`.wine-work/games/ft-cd`：`FT.exe`＋`music`＋`movie`；`games/ft` 是整份副本）。
啟動對話框要送 Enter：`SAMPLER_SCRIPT='[]' SAMPLER_INPUT_SCRIPT='[{"at":22000,"ev":{"t":"key","vk":13}},{"at":22200,"ev":{"t":"key","vk":13,"up":true}}]'`；
遊戲寫的 `ft.log` 用 `SAMPLER_OVERLAY_EXPORT=<絕對路徑.json>` 取出（`files[].b64`，cp950）。`SAMPLER_CALLS`／`SAMPLER_INPUTDBG=1` 可追呼叫與輸入。

依序解掉的卡點：
1. 缺程式庫（0xC0000135）：`avifil32 msvfw32 dinput lz32 msrle32 msvidc32 iccvid mciavi32`，用 WSL `/home/user/wine-build/pe-gfx` 編（清單已加進 `tools/build_missing_dlls.sh`），放進 `.wine-work/assets/wine/i386-windows/` 並改 `manifest.json`（原清單備份 `.wine-work/assets/manifest.before-ft.json`）。**產品端的資產包（`wspi-wasm-assets`）沒有這些檔，要發布得使用者同意。**
2. 光碟檢查：遊戲在光碟機找 `ft.exe`，掛虛擬光碟即過。
3. 序號匯入：`DSETUP.dll` 第 11 號、`DSOUND.dll` 第 2 號（原本指到 `DirectSoundCreate8`，裝置筆數變成指標值、紀錄框寫一百多萬行）。兩個轉接層改成原版序號。
4. 顯示卡名稱空白：`GetDeviceIdentifier` 補上名稱。
5. 裝置列舉：`IDirect3D`／`2`／`3` 回呼是 6 參數且要硬體裝置；已回報「Direct3D HAL」，`ft.log` 寫出 `is selected`。

注意：轉接層只用 `tools/embed_one_shim.py <dll>` 換單一段；各 `tools/*/out/` 沒有重建（建在暫存資料夾），**比 `host_shims.js` 舊，絕不可跑整份 `embed_host_shims.py`**。
另外未處理：遊戲裡的中文顯示成亂碼（系統字碼頁是 1252，不是 950）；`movie/*.avi` 是 Indeo 3.2／5.0，沒有解碼器，影片能否跳過未查。

### 9.4 給下一棒的捷徑與撞牆紀錄

- 反組譯遊戲：暫存資料夾裡寫腳本檔，PowerShell 或 `MSYS_NO_PATHCONV=1 wsl.exe -e sh /mnt/e/...`；`i686-w64-mingw32-objdump -d -M intel`。
- 找卡點的順序：`ft.log` → `SAMPLER_CALLS`（匯入函式）→ 反組譯呼叫端。COM 方法（vtable）追不到，直接在轉接層加記錄或看回傳值；轉接層的 `logmsg` 沒有寫檔（只留最後一行）。
- 輸入：滑鼠座標沒對準對話框按鈕，用按鍵（Enter）；`post` 事件沒作用（`guiTid` 沒有人設）。
- WALLS（第四棒）：序號匯入兩次中招（新轉接層匯出一律寫原版序號）；回呼參數個數依介面版本不同；Bash 工作目錄會在子代理式切換後跑掉（指令一律先 `cd` 絕對路徑）。
- 「Action not supported」線索（未查證是哪一處）：`DDERR_UNSUPPORTED`＝`0x80004001`。`d3d_vt3` 的 `CreateLight`／`CreateMaterial`／`CreateViewport`／`FindDevice` 都接 `D3D_StubOut2`；`DD_GetCaps` 回的能力幾乎全零（沒有 3D、沒有顯示記憶體欄位）。原始 `ft.log` 下一行是 `Fullscreen Mode (640 x 480 x 16bit)`，所以錯在寫它之前。`IDirect3DDevice3` 的虛擬函式表與轉接層現有的 `Device7` 版面不同，`D3D_CreateDevice3` 直接沿用 `D3D_CreateDevice`，要核對。
- 原版 `ft.log` 顯示卡需求：多重紋理 2、紋理格式 565／1555／4444／332／PAL8／L8／AL88、顯示記憶體約 14 MB。

### 9.5 第五棒（2026-12-23）：魔法少年進到開場影片

依序解掉（皆在 `ddraw-shim/ddraw_shim.c` 與新檔 `d3d6.inc`）：`IDirect3D3` 的材質／光源／視埠／`Device3`／`Texture2`；顯示模式列舉（原回 0 種 → 「Invalid Screen Mode」）；多重紋理欄位位置；Z 緩衝列舉回呼判斷；`GetDC`／`ReleaseDC` 與 `present` 不支援 16 位元（全黑的原因）；16 位元拉伸逐像素呼叫 `memcpy_` 太慢。`ft.log` 現在寫到全螢幕 640x480x16、7 種紋理格式、顯示記憶體，`Multi Texture` 欄位修正後未重新核對。
- 影片：遊戲用 Indeo 5（`op50.avi`），Wine 沒有解碼器，MS Video 1 也解不開。**只在自己的副本**轉成未壓縮 24 位元、前 10 秒、正高度（`vflip` 後把 `biHeight` 改正）；原檔備份在 `.wine-work/games/ft-movie-orig/`。這是測試用繞法，產品端要另有解碼方案。
- 秒數（錄影中量的，含擷取開銷）：影片段每次呈現中位數 0.34→0.11 秒（p90 0.42→0.18），黑畫面段 0.93→0.10 秒。
- 影片：`.wine-work/videos/ft-20261223-6ca5cace2-d3d6fix-trimmovie.mp4`（1118 幀、43 種畫面、孤立幀 0、無聲）。
- 診斷法：`SHIM_CFLAGS=-DSHIM_TRACE python build_ddraw_shim.py <暫存目錄>` 建出逐筆寫標準輸出的版本（同訊息最多 12 次），`embed_one_shim.py` 換段、`build_web_runtime.js` 重建；取樣時 `SAMPLER_STDOUT_MAX=2000000`。出貨前要用不帶旗標的版本換回。輸出約 25 KB 處會截斷（原因未查）。`SAMPLER_EIPTRACE=200000` 加 `result.json` 的 `mods` 可定位空轉位置。
- 未驗證：沒有做 3D 繪圖（目前遊戲還沒呼叫任何 `Draw*`），`d3d6.inc` 的繪圖相關方法未實跑。

### 9.6 第六棒（2026-12-23）：魔法少年開場影片播完、進到標題選單

重跑：`bash .wine-work/ft.sh 215 <輸出名>`（`ft.sh` 已內建：啟動對話框 Enter、光碟音軌、`WINE_COOP_PTHREAD=1`、`WINE_COOP_SLEEP_YIELD=1`）；逐幀畫面加 `SAMPLER_FRAME_DIR=<絕對路徑>`（先 `mkdir`）。提交 `f8294004f`。

黑畫面原因（反組譯 `ft.exe` 影片函式 `0x575000`）：播放位置是浮點數 `[0x76e3ac]`（單位＝格），到第 85 格後，若音樂視窗就緒（`[0x5df5f8]`）而未在播放（`[0x5df600]==0`）就固定在 85。
遊戲用的是「WAV 串流」那套音樂（`[0x5df5ec]=1`，執行緒 `0x572d1a` 讀 `d:\music\bgm01.wav` 餵 DirectSound），依序卡在：
1. 沒開協作執行緒時 `CreateThread` 失敗 → 開 `WINE_COOP_PTHREAD=1`；
2. 開了之後協作執行緒的 `Sleep(100)` 原地睡 20 毫秒不讓出，主執行緒餓死 → 新開關 `WINE_COOP_SLEEP_YIELD`（預設關；`wsrv_host.js`、`m0_run.js`）；
3. 停串流緒（`TerminateThread`）呼叫到沒實作的 `kill`，客體整個結束 → `L.kill` 回成功（被終止的協作執行緒不會真的收掉）。

另外的本機改動（`.wine-work/`，不提交）：
- **影片仍是測試用繞法，Indeo 解碼列待辦、未解決。** `games/ft-cd/movie/op50.avi` 由原檔（`games/ft-movie-orig/`）轉成全長 1849 格索引、每 3 格共用一份 24 位元畫面（約 142 MB，腳本 `x/mkavi.py`）。
  不可剪短：腳本按格數寫死（第 1605–1699 格循環），剪成 150 格會走不下去；8 位元調色盤版會讓 `msvfw32` 當掉（未查）。
- 虛擬光碟 `ft-cd/music` 只放 `bgm01–09.wav`（遊樂資料夾上限 256 MB），完整 24 首在 `games/ft-music/`；之後的關卡可能要調高上限。
- 資產包加了 `mcicda.dll`（`manifest.json` 已加；**產品端資產包沒有，要發布得使用者同意**）。本次實際沒走光碟音軌路徑，探測程式 `games/mciprobe` 證實 `mcicda` 開啟／播放正常。
- 影片成品：`.wine-work/videos/ft-20261223-f8294004f-title-coop-fullmovie.mp4`（923 幀、561 種畫面、孤立幀 0、無聲；開關 `WINE_COOP_SLEEP_YIELD=1`；含擷取開銷，秒數不可當基準）。

撞牆與捷徑（9.6 節續）：`SAMPLER_CALLS` 的命中只看得到經分派器進入的呼叫（翻譯後互相串接的呼叫看不到），判斷「有沒有呼叫」改用 `SAMPLER_MEMDUMP` 讀遊戲全域變數；
`${VAR:-含大括號的 JSON}` 在 bash 會被截斷；`sys.stdout` 約 660 位元組後的客體 `printf` 會掉（用 `WriteFile`）。

### 9.7 第七棒（2026-12-23）

提交：`aaafae0e5`（`dinput.dll` 轉接層、轉接層預設全部注入，`WINE_HOST_SHIMS=0` 關閉）、`aad872418`（資產清單加中日韓字碼頁表）、`7ac895b77`（四支立方體、d3d8／d3d9 轉接層修正）。

- **魔法少年標題選單已能操作、有文字**（開始新遊戲／讀取進度／結束遊戲）。空白字原因：Big5 字元集的細明體、缺 `c_950.nls`；按鍵：Wine 內建 `dinput` 在協作執行緒下收不到，改用自己的輪詢轉接層。
  本機資產已補 `nls/c_932/936/949/950`（`manifest.json` 原檔備份 `.wine-work/assets/manifest.before-nls.json`）；**產品資產包 `wspi-wasm-assets` 沒有這些檔，發布要使用者同意**。應用程式內嵌的 wine 執行環境成品未重建（只改原始碼）。
- 測試捷徑：`ft.sh 280` ＋ `SAMPLER_INPUT_SCRIPT` 在 205／225 秒按方向鍵（vk 40）、245 秒按 Enter；選單約 200 秒出現。
- 立方體：`examples/wine/cube_{d3d7,d3d8,d3d9,gl}.c`，`python build_cubes.py <暫存目錄>`（Strawberry 的 gcc）；跑法：複製到 `.wine-work/games/cubes/`，`bash .wine-work/run.sh cubes cube_d3d9.exe 40 <名>`。d3d8／d3d9／d3d7 都畫得出來，**軟體光柵約每秒 1 張（第一張要數秒）**；GL 版只看到啟動訊息與「Wine-on-wasm software GL」，40 秒內沒有畫面，未查。d3d8test／d3d9test 子檢查全過，只有 120 幀目標不過。
- 回歸未做：Diablo、WinQuake、GLQuake；`d3d9` 修正後其他用到貼圖的程式未驗。
- 轉接層陷阱：有些虛擬表與參數是照我們自己的舊測試寫的，和正式標頭不符；改轉接層前用 WSL `/home/user/wine-full/wine-10.0/include` 核對格號。
- WALLS（第七棒）：大型 grep 打到 `host_shims.js`／`floating-assistant.js` 單行內嵌資料會吐數十 MB（指定檔案或 `cut -c1-200`）；WSL 腳本輸出開頭有亂碼警告可忽略。


### 9.8 第八棒（2026-12-23）

**聲音（魔法少年背景音樂，完成）**：`FT.exe` 唯一的 `mciSendCommandA` 包裝（`0x572a98`）只用來開光碟音軌（裝置型別 `cdaudio`）；預設設定下音樂走「WAV 串流」：執行緒讀 `music\bgm%02d.wav` 餵 DirectSound 環形緩衝（128 KB，約 1.49 秒）。原本轉接層在「寫入時」送聲音 → 開頭一圈整段漏掉、之後提早一圈。改成：游標後方回填（距游標超過環長 3/4 的部分鎖定）改依播放游標送出；寫在游標前面的作法（WinQuake）不變。結果與 `bgm01.wav` 位移 0.000 秒、相關 0.999（668 個 0.15 秒視窗 667 個 >0.8）。
工具：`tools/audio_align.py`（需 numpy，不要加 `-I`，否則找不到使用者套件）、`tools/mkvideo.py <result.json> <輸出.mp4> --audio <wav>`（含 25 MB 以下副本）。影片 `.wine-work/videos/ft-20261223-dc47b0364-bgm.mp4`（含聲音、選單上下與確認）。
node 是 16 版，沒有 `node --test`，逐檔 `node xxx.test.js`。
**發布注意**：遠端名是 `github`（`scripts/publish.sh` 預設 `origin` 指向本機目錄，要 `REMOTE=github`）；線上是 v817，下一版 818。工作樹有 8 個只有換行字元差異的 M 檔（`git diff --ignore-space-at-eol` 為空），發布前會被當成未提交來源擋下。

**Half-Life: Uplink（已取得）**：`https://archive.org/download/Half-lifeUplink/hluplink.exe`，50,872,079 位元組，SHA256 `9f236e9785980c127d46870a828ba4dac756308767ebd498b85bd7edff3305a8`（MD5 `498afa6af130a64ff5966774654b0f18`，與另一個上傳者 `archive.org/details/hluplink` 的記錄一致；沒有官方公開檢查碼）。放 `.wine-work/dl/hluplink/`，不執行安裝檔：用 `tools/wise_extract.py <exe> <空資料夾>` 解出 82 段（逐段以 CRC32 驗證），再 `tools/wise_names.py <解出資料夾> <目的資料夾>` 依腳本檔名還原（`sw.dll` 名稱比對會配錯，要手動用 880128 位元組那段蓋掉）。已解到 `.wine-work/games/hluplink/`。

**發布（未完成）**：`scripts/publish.sh --skip-build`（`REMOTE=github WEB_REMOTE=origin LIVE_PATCH_PREV_REF=github/desktop-app-patch NODE_PATH=D:/Downloads/videos-嗨投資-desktop-app/desktop-app/node_modules`）被自動模式權限檢查擋下，已請領導向使用者取得核准；不要換工具或拆步驟繞過。乾跑通過（v818）。建置前要把 `renderer/video-report/*.py` 還原成 LF（`git show HEAD:檔 > 檔`），否則換行字元會嵌進 `video-report-py.js`。回歸：三款不比 v817 差（`scratchpad` 的 v817 執行環境由 `git archive 415cc8a23` 建出）。
**Half-Life: Uplink 第一次跑起來**：`SAMPLER_ARGS='["-nojoy","-window","-soft","-w","640","-h","480","-console"]'`、`SAMPLER_APP_MAXFILE_MB=100 SAMPLER_APP_MAXTOTAL_MB=160`、`WINE_COOP_PTHREAD=1`。開場影片走 MCI `avivideo` 開不起來（錯誤 263，跳訊息框），按 Enter 後進主選單與難度畫面。
- Half-Life 偶發停住（四次兩次，約第 231 秒、第 1674 次上屏後）：客體在 `sw.dll+0x88ec9` 的表面串列迴圈無窮繞（`mov esi,[esi]`／比較 `[esi+0xc]`），同函式含執行期改寫的指令（`mov esi,ds:0x12345678` 佔位）。原因未定（翻譯器對自我改寫或浮點的誤譯、或協作執行緒競爭都可能），未追。
- 按鍵注入原本掃描碼恆為 0（`wsrv_host.js` `hwInputRequest`），已補 US 掃描碼與延伸鍵旗標。
- 取樣器新增 `SAMPLER_APP_LAZY_MB`（大檔按需讀磁碟）；Diablo II 用硬連結放 `.wine-work/games/d2/`（只放原版程式與資料檔，不含 BH／PlugY／D2GS）。
- **Diablo II 1.13c 出到標題畫面**：啟動即在 `fog.dll` 無窮遞迴的根因＝`fog.dll` 檢查 `CRITICAL_SECTION.DebugInfo`，Wine 只在回報版本低於 6.2 時配置。改：程式資料夾有 `fog.dll` 時回報 `winxp`（`user.reg` 的 `Software\Wine\Version`；`WINE_WINVER=<版本>` 指定、`0` 關）。跑法：`SAMPLER_APP_LAZY_MB=4 SAMPLER_APP_MAXFILE_MB=8 SAMPLER_APP_MAXTOTAL_MB=64 SAMPLER_ARGS='["-w"]' WINE_COOP_PTHREAD=1`，`run.sh d2 Game.exe`。另需原版 `binkw32.dll`、`ijl11.dll`、`glide3x.dll`。標題約 31 秒後不再上屏、取樣器也收不了尾（要靠外層逾時），未查。

**Diablo II 進到遊戲內（2026-12-23，盜賊營地）**，依序修了四個根因：
1. 例外分派巢狀執行，客體接住例外後主迴圈不再讓出（`m0_run.js`，改成系統呼叫返回時轉跳分派器）→ 出到主選單。
2. 建立角色報「磁碟空間不足」：大容量被當 32 位元溢位 → 有 `fog.dll` 時把回報容量上限設 1900 MB（`WINE_DISK_CAP_MB`）。
3. 協作執行緒在 `NtContinue` 內部讓出後，喚醒時被「合成返回值」→ 落到呼叫後的中斷指令，執行緒死掉。喚醒後要重播、不可合成（`NtContinue` 不返回）；也不可禁止它讓出（暫停狀態建立的執行緒會永遠卡住整個模擬器）。
4. 讀取畫面停住＝其實是太慢：協作執行緒的有限時間等待要睡滿 50 毫秒才讓出（`WINE_COOP_YIELD_MS`），音效執行緒每拍踩到，約四到五成時間在宿主端空睡。預設改 1（立即讓出；逾時由伺服端寫回喚醒）。
另外 `dsound_shim.c` 套音量的逐取樣迴圈改字組＋32 位元乘法（這項單獨量不出差別）。
目前速度（單次、含錄影開銷）：遊戲內中位數約 0.57 秒／幀、p90 約 2 秒。跑法加 `SAMPLER_INPUT_SCRIPT`（畫面座標＝視窗座標＋(112,84)：60 秒點單一玩者、68 秒點職業、85 秒確認、95 秒起打名字、102 秒 Enter），約 230 秒進到遊戲。
量測手法：在 `m0_run.js` 協作排程器返回前暫時累加每條執行緒的片數、耗時、讓出時的系統呼叫（用完還原）；`WINE_PACE_TRACE=1` 看主執行緒每秒系統呼叫與時鐘是否前進；`SAMPLER_EIPTRACE=4000` 配 `result.json` 的 `mods` 看最後停在哪。

### 9.9 接手點（2026-12-23，隨時更新）

**現況**：`desktop-app` 分支最後提交 `64e52b87d`（已推 `github`）。Diablo II 進到遊戲內；線上仍是 v817；v818 未發布（發布指令被自動模式權限檢查擋下，要使用者親自核准，不可繞過）。
**回歸（`WINE_COOP_YIELD_MS` 預設 1）已通過**：魔法少年（聲音相關 0.999、開場影片 0.078 秒／幀）、Half-Life 進到遊戲開場、WinQuake 上屏 138（提交前 133、v817 119）、GLQuake 與 Diablo 分享版同前。
**下一步（依序）**：(1) 已完成：Diablo II 遊戲內走動並錄影（`.wine-work/videos/d2-20261223-29fdf55e2-ingame-walk.mp4`，926 幀、孤立幀 0，遊戲內 0.42／0.71 秒）；(2) Diablo II 遊戲內走動、聲音比對、含聲音錄影（`tools/mkvideo.py`）；(3) 速度：Diablo II 遊戲內 0.57／2.0 秒，再量每條執行緒耗時找下一個瓶頸，之後做顯示卡加速；(4) 更新 `REPORT.wine-progress.md`。
**陷阱**：工作樹有自己建置出來的產物（`renderer/*.js`、`web-lazy/*`、`judge-core.js`、`video-report-*`），不要提交，`git add` 逐檔指定；改 `dsound_shim.c` 後用 `build_dsound_shim.py` 加 `embed_one_shim.py`，不可整批 `embed_host_shims.py`；改 `wine-native` 後要重建 `.wine-work/wine_web_worker.js`。

**速度量測的更正與結果（Diablo II 遊戲內）**：
- 取樣器非精簡模式會包住 `blocks.get`，剖析裡佔約 16%，量到的秒數偏慢。量速度一律加 `SAMPLER_LITE=1`、不存圖：遊戲內 0.197／0.266、0.200／0.297 秒（兩次）。
- 剖析法：`--inspect` 開跑，約 250 秒時取 25 秒（`Profiler.start/stop`，websocket 要 `ping_interval=None`）。精簡模式下：翻譯區塊入口驗證 `validateBlock` 20–22%、宿主睡眠 11%、分派迴圈 9–11%、翻譯後程式約 29%。
- 試過沒效（已撤）：驗證改「字索引／遮罩／期望值」比對表（比例不變，成本在每次要比的字數，平均約 157 位元組）；宿主睡眠用協作執行緒下次可跑時間限制（中位數無改善）。要壓驗證成本得改成寫入追蹤（頁面沒被寫過就不驗）或縮小驗證範圍，屬較大改動。

### 9.10 接手點（2026-12-23，脈絡 40% 時寫；比 9.9 新）

**已推送**：Diablo II 進遊戲、走動、錄影；WinQuake 錄影。遊戲內約 0.2 秒／幀（`SAMPLER_LITE=1`）。
**工作樹未提交（做到一半）**：
- 唯讀碼頁略過自我改寫驗證（`wsrv_host.js` 記 `mmap`／`mprotect`、`x86_subset.js` `validateBlock`、`m0_run.js`、取樣器轉送 `WINE_SMC_RO`）。確認生效（約 96% 略過；統計欄位沒列出）、三組翻譯器測試過；速度只量一次 0.175／0.349，需開關對照（`WINE_SMC_RO=0`）與三款回歸後才提交。
- `tools/mkvideo.py`：換解析度的幀裁掉填充後置中（壓縮副本放大填滿）。已用 Diablo II 驗證。
**使用者問題與狀態**：
- 野蠻人吼聲：遊戲 8 條串流聲道建好後，選單到點野蠻人**從未呼叫一次性音效的 `Play`**（只播音樂／環境音）；不是轉接層丟掉。原因未找到。記錄法：暫時在 `dsound_shim.c` 加 `pcm_send(..., bits=99)`、`worker_entry.js` 的 sink 印出，用完還原。
- 讀取畫面偏左上：是錄影工具的錯（已修）。
- 模擬視窗：遊戲換解析度時網頁端關掉重開成新尺寸（`floating-assistant.js` `guiWindow`）；可拉邊框／最大化但畫布固定一比一、不縮放。可用畫布節點的 `fit` 開等比例填滿（滑鼠座標要確認），等使用者決定。（讀程式判斷，未實機驗證。）
**下一件（使用者指示）**：自寫 `glide3x.dll` 轉接層把 D2 的 Glide 呼叫改接 WebGL2（不載入遊戲資料夾裡的第三方 `glide3x.dll`），`Game.exe -3dfx -w`。`D2Glide.dll` 匯入 35 個函式（`objdump -p`；第三方包裝器匯出 126 項＝整套 Glide 3）。使用者問「可以做齊嗎」→ 目標是整套匯出，D2 用不到的標明未驗證。先讀 `tools/opengl-shim` 與 `gfx-idiom/gl_forward.js` 的轉送做法。預期上限：軟體繪圖只佔客體指令約 14%（`storm.dll` 解壓／解碼佔 55%），速度收益有限，量了才算。
**剖析資料**：`SAMPLER_ENTRYDIAG=1 SAMPLER_ENTRYDIAG_CLEAR=split SAMPLER_SPLIT_VK=16`（腳本在 240 秒送一次 Shift）→ `result.json` 的 `entryDiag`。

**Glide／DirectX 做齊不在本棒**（使用者 2026-12-23 原話「跟directx一樣  我請leader開一個分支去全部做齊」）：本棒不動。接手筆記在共用筆記資料夾 `glide3x-handover-from-w8.md`。9.10 的「下一件」改為：量測收尾 → Diablo 分享版含聲音錄影 → 修它約 41 秒的當掉 → 回到速度。

### 9.11 接手點（2026-12-23，脈絡 21%；比 9.10 新）

**已推送**：到 `10d4efb05`。魔法少年：換曲不重疊（`3113be542`）、故事畫面世界地圖（`10d4efb05`：`ProcessVertices` 轉換＋世界矩陣型別 1）。新影片 `.wine-work/videos/ft-20261223-10d4efb05-newgame-story-small.mp4`。
**未提交**：`x86_subset.js` 唯讀碼頁略過驗證（需開關對照與 WinQuake 回歸）。`.wine-work/wine_web_worker.js` 是含這個未提交改動編出來的。
**未做回歸**：`10d4efb05` 後沒重跑 GLQuake／Diablo（改動只動 `ProcessVertices` 與矩陣型別 1）。
**下一件**：黑畫面數分鐘的速度（軟體繪圖 5000 三角形混色；接顯示卡）、故事文字行首缺字方框、翻譯器 SSE／MMX 等補齊、Diablo 分享版含聲音錄影（`d1rec.sh`，暫存區）再修約 41 秒的當掉。
**魔法少年追查法**：`SAMPLER_CALLS` 支援 `{"mod":"ft.exe","rva":"…","argStr":n,"retVal":true}` 追遊戲內部函式；轉接層 `SHIM_TRACE` 版記錄逐筆繪圖。

**Diablo 分享版（9.11 之後）**：含聲音影片 `.wine-work/videos/diablo1-20261223-ef7f356d6-shareware-small.mp4` 已交。缺陷：標題畫面燃燒的 DIABLO 字樣（`ui_art\logo.pcx`）是雜訊；改動前舊版模擬器同樣，不是本日回歸。`SAMPLER_JIT=0` 太慢、兩次都沒走到標題（第二次停在北方工作室標誌約 100 秒後）。下一步可試：解出 `logo.pcx`（封包內 implode 壓縮，需寫解壓）比對，或追 `storm.dll` 透明搬移呼叫。

**魔法少年故事文字行首缺字方框（放下）**：遊戲資料 `game00.dat` 的字串沒有前導字元；故事文字不走 `ExtTextOutA`／`TextOutA`／`DrawTextA`（這些只畫到選單）。下一步可追逐字繪製（`GetGlyphOutlineA` 或遊戲自帶字型）。

### 9.12 接手點（2026-12-23，大魔王大戰；比 9.11 新）

**已做**：三角形改由主機端畫（`wine-native/raster_host.js`）、鏡面色、鏡頭後方頂點丟掉。逐項結果與影片秒數見 `REPORT.wine-progress.md`。
**未解**：(1) 冰、雷特效：FVF `0x1e2`、`SRCALPHA/ONE`、64×64 貼圖的放射三角形，頂點主色與鏡面色皆 0；下一步倒出整個頂點與第 0 層混色參數，往遊戲端算色處追（`SAMPLER_CALLS`）。(2) 戰後劇情（影片 634 秒起）字框空白、場景貼圖變黑白。(3) 快速路徑與主機端光柵未對 Quake／Diablo 重跑回歸（這兩者不走 Direct3D 三角形）。
**重跑**：暫存區的腳本不保證存在；輸入腳本要點是 22 秒 Enter、190 秒上、200 秒 Enter、260–380 秒每 30 秒 Enter、392 秒起每 8 秒按住 Enter 1.5 秒，跑 900 秒。
**發布提醒**：`ddraw.dll` 有變（版次已在 `host_shims.js` 遞增），要跑 `publish_shims.py` 更新 vendor-assets。

### 9.13 接手點（2026-12-23；比 9.12 新）

透明遮罩已修（沒綁貼圖時貼圖引數的運算停用）。使用者原版描述的演出順序見 `REPORT.wine-progress.md`。
下一步：(1) 雷射方向／起點錯：場景用 `ProcessVertices`（10800、4628 頂點），拿 Wine 的 ddraw 行為比對座標轉換；(2) 冰、雷沒畫出來：查 `Dev_DrawPrimitiveStrided` 等略過的呼叫；(3) 戰後字框空白、貼圖黑白。
原版對照：`wsl -d Ubuntu-22.04`，遊戲複本 `~/ft-ref`，`WINEPREFIX=~/ft-ref-prefix wine explorer /desktop=ftref,1024x768 FT.exe`（`LANG=zh_TW.UTF-8`），設定視窗要點「開始遊戲」（按鍵 Return 無效）；直接用 `wine FT.exe` 開始遊戲會因視窗系統錯誤結束。用完 `wineserver -k`。一次只跑一組模擬或錄影（使用者反映很卡）。

### 9.14 接手點（2026-12-23，第九棒交接；脈絡 44%；最新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。先讀本節與 `REPORT.wine-progress.md`，跑 low-context-long-run 技能的 worker 守則；第一則回覆一行確認讀過與第一項。回覆繁體中文（中文句子裡不夾英文縮寫術語），最後一行 `WALLS:`。

**概況**：分支 `desktop-app`，程式最後提交 `f3c6d7ea6`（已推送、領導已發布 v820，`ddraw.dll` 版次 6）。發布由領導做。回歸（Diablo、Quake）無新壞掉；Diablo 分享版 `opcode 0xd6 @0x2020eff0` 是舊問題。

**待辦（依序）**
1. 特效缺失（火球、冰晶、粒子、雷球）。原版對照影片 `.wine-work/videos/ft-wine-reference.mp4`（99–129 秒；戰後 200 秒起彩色、字框有字、之後可操作戰棋）。我方長直線不是原版內容。診斷資料（筆記夾 `wine-w8-scripts/diag_e.txt`、`an.py`）：疊加混色（`SRCALPHA/ONE`）的 FVF `0x1e2` 三角形，`COLOROP=MODULATE(貼圖,頂點)`、`ALPHAOP=SELECTARG1(貼圖)`；冰晶頂點色 `0xff9999ff`（固定值，照理看得到卻沒有）、粒子主色 0＋鏡面色 `0xff4c1919`、放射光束主色黑。下一步：對冰晶那種呼叫記 WORLD 矩陣、投影後螢幕座標、實際改變的像素數（先分清是座標轉換、深度測試或貼圖透明度）。
2. 戰後場景黑白、字框空白：戰後貼圖 `256×256` 565 格式只有 2 色（`uniq 2`，黑白），表示貼圖內容在載入時就壞了；查轉接層把圖寫進貼圖表面的路徑（`GetDC`／`ReleaseDC`、`Blt`、8 位元調色盤轉換）。這項可能比第 1 項好查。
3. 修完重錄大戰（`host.sh` 的輸入時間表，900 秒），逐項回報影片秒數給領導。使用者清單原話：「大戰的地方他會載入地圖動畫，然後是人物對話，會有魔法師使用冰魔法，雷魔法，然後魔王用熱閃彈，最後魔王被勇者一劍砍下去」。
4. 之後：效率（影片解碼、儲存、Glide）、Diablo 分享版當掉、Diablo II、Half-Life、GLQuake。

**使用者原話（本棒新增，逐字，2026-12-23）**
- 「出現全黑、全紅背景應該是錯的，表示透明沒上」
- 「好像沒看到一開始冰塊魔法的特效?」
- 「8:13 感覺是魔法的座標跟方向錯了，一開始魔王應該是發射直線雷射」
- 「然後後面被打後，用熱光彈打一個人」
- 「接著禿頭的魔法師應該要舉手放由上到下的雷電  雷電會有一個球狀特效從魔王身上跑出來」
- 「wine應該可以跑原版」「可以跑原版錄影」「可以用wine嗎」「wsl」「安裝 Wine」
- 「裡面顯卡的設定是錯的  大概記到我以前的」（那是 Wine 的預設顯示卡名稱，已說明）
- 「很卡，把不該執行的process，多的background process kill」（經領導轉達）

**原版（Wine）跑法**：WSL `Ubuntu-22.04` 已裝 wine 6.0.3（使用者同意安裝）。遊戲複本 `~/ft-ref`，前綴 `~/ft-ref-prefix`。用 `wine-w8-scripts/w3.sh`（虛擬桌面、滑鼠點「開始遊戲」），約 20 秒後按 Return 跳到標題選單，`wrec.sh` 錄影（`x11grab`＋`RDPSink.monitor`，按 Up、Return 開新遊戲，之後每 8 秒 Return），結束自動 `wineserver -k`。

**陷阱**
- 一次只跑一組模擬或錄影；不要用 `find /` 掃整顆碟。只停自己開的行程。
- 診斷版轉接層：`SHIM_CFLAGS=-DSHIM_TRACE`＋`embed_one_shim.py` 會改 `host_shims.js`，建完 worker 要把 `host_shims.js` 與 `ddraw_shim.c` 還原。
- 影片是可變幀率，抽圖量秒數要從頭逐秒抽（`fps=1:round=up`，不要用 `-ss` 跳）。
- WinQuake 單次畫格數在 116–145 之間浮動（處理速率相同），不要拿單次當退步。
- `raster_fast_test.c` 用本機 gcc 不加 `-m32`。

### 9.15 接手點（2026-12-23，第十棒；比 9.14 新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。先讀本節與 9.14（使用者原話、陷阱、原版跑法都在 9.14，仍有效），跑 low-context-long-run 技能的 worker 守則；第一則回覆一行確認讀過與第一項。回覆繁體中文（中文句子裡不夾英文縮寫術語），最後一行 `WALLS:`。

**本棒完成**：客體 `NtFreeVirtualMemory` 原本是空動作。魔法少年反覆保留／釋放 1984 KB（類型 0x2000／0x8000），累積到約 593 MB 後 2 MB 配置全部失敗。改成只把整塊釋放（位址 0x20000000..0x40000000）交給 virtual.c：用量穩在 114 MB、配置失敗 0 次。全部轉交會在啟動時 `free_ranges` 斷言失敗（`virtual.c:1416`），不要那樣改。回歸：WinQuake 120 格、Diablo 分享版仍是舊的 `0xd6` 當機；GLQuake 未跑。

**戰後黑白、字框空白：已解（同一個修法）**。1300 秒實跑（`out/pb3`）戰後 256×256 點陣圖全為 32 位元、畫面彩色、字框有字，並走到戰棋操作。影片 `.wine-work/videos/ft-20261223-4344bd31e-battle-to-srpg.mp4`（含 `-small`）。先前「仍是黑白」是誤判：取樣器輸出資料夾重跑時**不清空**，看到的是上一次沒修時的舊畫格。**每次用新的輸出名稱，或先確認畫格檔時間。**

**按鍵時間表**：`host.sh` 只排到 873 秒，這台慢時走不到戰後；要排到約 1290 秒、跑 1300 秒（`wine-w10-scripts/pb3.sh` 的做法）。

**其他順手看到、未改**：`Dev_MultiplyTransform` 相乘順序反了（應為傳入矩陣 × 目前矩陣），但舊診斷輸出沒看到遊戲呼叫它。

**之後**：特效缺失（9.14 第 1 項，未開始）→ 重錄大戰逐項回報秒數（9.14 第 3 項）。


### 9.16 接手點（2026-12-24，第十一棒；比 9.15 新）

已修：舊版視埠裁剪範圍（人物浮空）。待辦依序：(1) 重錄大戰整支並逐段看完；(2) 放射線起點應在魔王正上方、收束到同一落點（修後先看還錯不錯）；(3) 動畫與對話不同步；(4) 特效缺失；(5) Diablo II 速度與聲音。
捷徑：擷取整格繪圖呼叫的做法——複製 `ddraw-shim` 到暫存、插入每 10 秒擷取一整格的記錄、建好後嵌入 `host_shims.js`、建 worker 後把 `host_shims.js` 還原；跑約 440 秒即到大戰開場。標題選單游標預設位置不固定，固定按鍵表偶爾會選到「結束遊戲」，重跑即可。合成影片聲音需用本棒之後的取樣結果（`cdAudio.pcmT0`）。

### 9.17 接手點（2026-12-24，第十一棒交接；比 9.16 新，最新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。先讀本節、9.16、9.14（陷阱與原版跑法），跑 low-context-long-run 技能的 worker 守則；第一則回覆一行確認讀過與第一項。回覆繁體中文（中文句子裡不夾英文縮寫術語），最後一行 `WALLS:`。

**概況**：分支 `desktop-app`。浮空修正 `461691998`（合併 `252926aa7`，已推送，未發布；`ddraw.dll` 版次 7）。整支重錄：`.wine-work/videos/ft-20261224-461691998-battle-to-srpg.mp4`（1300 秒、含聲音；取樣在 `.wine-work/out/w11-full`）。

**整支看完的結果（影片秒數）**：地圖動畫 213–311；開場對話 356–413，人物貼地、影子在腳下；魔王處火球 453、536 閃光；紅光段 542–568 長直線橫掃畫面（錯）；645 魔王處一團白色塊（疑似沒貼圖）；703–824 由上而下的弧線；1134 我方處爆炸；1143–1155 放射星芒落在下方牆面（位置錯）；魔王倒下 1161–1171、白閃 1173；戰後地圖 1179–1223；戰後場景與對話 1252–1282。冰晶、雷球、揮劍沒看到。

**待辦（依序）**
1. 畫面長時間不更新：824→1134 秒約五分鐘沒有新畫格（另有 413→453、497→536、568→645）。假設（未驗證）：疊加混色 `SRCALPHA/ONE` 不在 `dev_tri_fast` 快速路徑與 `raster_host.js`，大面積光束走通用路徑極慢；先量再改。開場鏡頭拉近慢、動畫與對話不同步多半同源。
2. 放射線特效：起點應在魔王正上方、收束到同一落點，與原版（`ft-wine-reference.mp4` 99–129 秒：火球帶粒子、冰晶、雷電加球）逐幕對照。擷取整格繪圖呼叫的做法見 9.16（腳本樣本：筆記夾 `wine-w11-scripts/`）。
3. 特效缺失（冰晶、雷球、白色塊）。
4. 畫面被拉伸：遊戲 640x480 被 `present()` 拉到客戶區 646x512。
5. 之後：Diablo II 速度與聲音。

**使用者原話（本棒新增，經領導，2026-12-24）**
- 「這個影片根本是一團亂!」「後面戰棋是一回事   前面座標也明顯一團亂，人都浮空了」
- 「這個他不知道在哪誰? 而且下面的牆在正常畫面是不會在這角度的，這畫面也可以看到人物沉入地面」
- 「不知道他的魔法在打誰  那個位置根本沒人」
- 「這看起來是這樣: 魔法特效的起點不對，他應該是在魔王的正上方出現，然後集中往某一個位置」「另外是魔法動畫還沒演完，人物已經在照著對話倒地了」
- 「為什麼過這麼久  這個bug還沒修」
- （使用者直接問本棒）「為什麼截圖有右邊那麼厚的黑邊」：答覆是畫格 PNG 存整塊緩衝、合成又補邊；`mkvideo.py` 已改成只裁遊戲視窗。
領導要求：回報前整支逐段看完；根因要用原版同一幕比對，不靠猜；動畫不同步不可靠拉長按鍵間隔掩蓋。

### 9.18 接手點（2026-12-24，第十二棒交接；比 9.17 新，最新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。先讀本節、9.17、9.14（陷阱與原版跑法），跑 low-context-long-run 技能的 worker 守則；第一則回覆一行確認讀過與第一項。回覆繁體中文（中文句子裡不夾英文縮寫術語），最後一行 `WALLS:`。

**提交狀態**
- `d1a0a9f7b` 背面剔除，已嵌入 `host_shims.js`（`ddraw.dll` 版次 8）。實跑驗證過（擷取版 `.wine-work/out/w11-fx`）：擋住畫面的外牆消失。沒跑 Diablo／Quake 回歸。
- 其後一筆「交接第十二棒」：補齊轉接層未實作欄位（分段式繪圖、逐點輸入、座標轉換、狀態區塊、貼圖載入、批次搬移、垂直遮沒、FindDevice、舊版 D3D 虛表等）＋`check_vtables.py`（16 表 0 不符）。**只有編譯與比對，未實跑驗證，也沒有嵌入 `host_shims.js`**（出貨版仍是版次 8）。要生效：`build_ddraw_shim.py <暫存目錄>` → `embed_one_shim.py <dll>`，實跑魔法少年＋回歸後才提交。建置腳本匯入多了 `Sleep`。

**特效分析（放射線）**
- 球狀特效（70 個扇形、世界矩陣放大 15 倍）與光暈的世界矩陣平移＝(6.5,1.4,-11.5)＝魔王位置，正確。
- 放射軌跡＝16 條帶狀三角形（168 頂點、疊加混色、64x64 貼圖），世界矩陣為單位矩陣，頂點是遊戲自算的世界座標；收束點尚未確認（只存了前 48 頂點，需全部）。
- 原版線端的火球光點我們完全沒畫：擷取的繪圖呼叫裡沒有對應的貼片；`TransformVertices`、`Begin/Vertex/End` 整趟沒被呼叫（排除）。**未排除**：`DrawPrimitiveStrided`（擷取當時是空函式、會靜默丟掉；現已實作）——下一步先嵌入補齊版實跑看光點有沒有出現。
- 魔王處白色塊（原版是橘色火球）：疑似貼圖沒取到，未查。
- 停按確認鍵（移除 552–700 秒的按鍵，筆記夾 `wine-w11-scripts/go_nokey.sh`）時特效自己演完，約 654 秒才出下一句對話：「沒等動畫演完」是固定按鍵表造成。錄大戰要在特效段停按。

**待辦（依序）**：(1) 嵌入補齊版實跑，查光點／白色塊；(2) 放射線起點落點與原版逐幕對照；(3) 824→1134 秒畫面不更新（9.17 第 1 項）；(4) 冰晶、雷球、揮劍；(5) 畫面拉伸 646x512；(6) `IDirect3DDevice`（執行緩衝區）與 `IDirect3DDevice2` 整組未實作（`Device2` 現在拿到第 7 版欄位排列）、覆疊顯示不支援；(7) Diablo II。

**使用者原話（本棒，逐字，2026-12-24）**
- 「先修魔法特效的起點和落點」
- 「為什麼沒有等魔法動畫演完?」
- 「而且正常狀況那個牆體不會遮使用者的畫面」「通常會把眼前跟camera重疊的去掉」
- 「shit...可以不要有空函式嗎」
- 「不要出現 "多數空函式本來就可以什麼都不做"」「我不接受這種定調」
- 「每個人呼叫慣例不同  你不能確保有哪種程式會用到不同寫法」
- 「也許那些空的是我們這時代覺得應該有取代的  有相同效果的  但也有可能早期的開發者對功能會用別的方式達成，例如還沒對3D function熟悉  或當下的環境的lib只有那方法可以用」
（貼近鏡頭的裁切：目前仍只有整片丟棄「眼後」頂點，沒有近平面裁切；本場景擷取到的頂點都在鏡頭前，未補。）


### 效能衝刺階段必做：補快速畫法（2026-12-24 排定；現階段只做特效，不動這項）

使用者原話：「特效修好，快速畫法請在衝刺效能的時候達成」。
1. 先在繪圖轉接層加慢速路徑計數，量出各遊戲實際退回慢速路徑的原因與像素占比。
2. 再照占比高低補快速畫法，含：線、點、平面圖塊搬移（含去背色與放大）、霧效、8 位元與去背色貼圖、第二層貼圖等。


### 9.19 接手點（2026-12-24，第十三棒交接；比 9.18 新，最新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。先讀本節、9.18、9.14（陷阱與原版跑法），再讀 `REPORT.wine-progress.md` 第十二棒兩節，跑 low-context-long-run 技能的 worker 守則；第一則回覆一行確認讀過與第一項。回覆繁體中文（中文句子裡不夾英文縮寫術語），最後一行 `WALLS:`。

**已完成**：`377a4086a`（疊加混色走快速畫法，版次 9）；其後一筆「整批三角形」（版次 10）。特效的**畫法已與原版一致**（放慢時鐘逐格比對，`.wine-work/videos/ft-effects-compare.png`）。白色塊、只剩長直線、沒有冰晶雷球都是跳格，不要再往座標或貼圖找。

**待辦（依序）**
1. 特效段停頓（正常速度看不到完整特效的剩餘原因）：
   - `ft.exe` 0x5a5edb–0x5a5f25：`for(i=0;i<20000;i++) if(tbl[i]==p)`，表在 0x7aecbc，計數存在 [ebp-0xc]；配置端同型迴圈 0x5a5e72–0x5a5eb1 掃位元組表 0x7a9d34。未最佳化編譯，每圈約 9 個指令、跨 3 個小區塊。做法：在翻譯器（`x86_subset.js`，已有搬移迴圈辨識 `copyIdiom` 可參考）辨識「堆疊計數的線性搜尋迴圈」一次算完；要通用，不可認遊戲位址。
   - `lstrcmpiA`→`CompareStringA/W` 逐一找檔名（476–481 秒）。
   - 用 `SAMPLER_SLICELOG_MS=1250` 看停頓落在哪（`result.json` 的 `sliceLog`，配 `frameStats` 的間隔）。
2. 停頓解掉後用正常速度重錄整場，逐段看完，和原版 99–129 秒並排。錄影時特效段停按確認鍵（`input_nokey.json`）。
3. 冰晶、雷球、揮劍在正常速度下確認出現；揮劍尚未與原版比對。
4. 對話框應半透明（原版看得到後面地形，我方是實心藍；放慢時鐘下也是實心，**這是畫錯不是跳格**，貼圖可能是 4444 或頂點透明度沒吃到）；畫面 640x480 被拉成 646x512。
5. 舊版 `IDirect3DDevice`／`IDirect3DDevice2`。
6. 效能衝刺階段：補快速畫法（見本檔末段，使用者指定留到那時）。

**捷徑**（腳本都在筆記夾 `wine-w12-scripts/`，暫存路徑要改成自己的）
- `SAMPLER_SLOWCLOCK=420,20`＋`go_slow.sh`：第 420 秒起客體時間走 1/20，判斷「畫錯」或「跳格」的唯一可靠方法。
- `mk.sh` 擷取版（逐呼叫倒出）、`mkprof.sh` 計時版（每 10 秒印各步驟毫秒，`pf.py` 解讀）；兩者都會改 `host_shims.js` 再還原，`mk.sh` 用 `git checkout` 還原，**有未提交的正式嵌入時改用 `mkprof.sh` 的備份做法**。
- `sheet.sh <輸出> <起> <迄> <步距> <欄> <列> <寬> <檔>`：畫格拼圖。`regress.sh <標籤> <worker>`：WinQuake＋Diablo。
- 改 `raster_host.js` 的 `tri()` 要同步改 `tools/raster-kernel/raster_kernel.c`，用 electron 跑 `tools/raster-kernel/build.js`，再跑 `raster_host.test.js`（本機 node 16 太舊，用 electron 當 node）。
- 客體 `rdtsc` 只是計數器，不能計時。

**使用者原話（本棒，經領導，2026-12-24）**
- 「先修特效」
- 「特效修好，快速畫法請在衝刺效能的時候達成」

### 9.20 接手點（2026-12-24，第十四棒交接；比 9.19 新，最新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。先讀本節、9.19、9.14（使用者原話、陷阱、原版跑法），跑 low-context-long-run 技能的 worker 守則；第一則回覆一行確認讀過與第一項。回覆繁體中文（中文句子裡不夾英文縮寫術語），最後一行 `WALLS:`。

**已完成（已推送）**
- `94f70d859` 線性搜尋迴圈改寫（`x86_jit.js`，差分測試 1046 組）。領導已發布 v824。
- `be7a8f4c5` `lstrcmpiA` 快速路徑（`x86_subset.js`、`m0_run.js`）。客體 40000 組開／關逐位元相同。500 秒大戰 425–481 秒停頓 12 段 33.5 秒 → 1 段 1.5 秒；開戰前載入 24.1 秒 → 4.9 秒；整場在正常速度走完到回世界地圖。
- 本次交接提交另含轉接層原始碼的對話框半透明修改（舊式 `TEXTUREMAPBLEND`：貼圖沒有 alpha 時取頂點透明度）。**只編譯過，未實跑、未嵌入 `host_shims.js`**。要生效：`build_ddraw_shim.py <暫存>` → `embed_one_shim.py <dll>`，看開場對話框是否半透明、跑回歸後才提交。

**待辦（依序）**
1. 模擬有排他鎖：`.wine-work/SIM.lock`（`mkdir` 取、跑完 `rmdir`），和顯示卡那個工作階段輪流，每次一輪。
2. `be7a8f4c5` 的 WinQuake／Diablo 回歸（`regress.sh <標籤> <worker 絕對路徑>`）。
3. 密集抽圖重錄 416–456 秒（`FEV=100`、`SAMPLER_FRAME_FROM=415`），和原版 `ft-wine-reference.mp4` 99–129 秒並排。每秒一張的抽圖看到兩處疑似不同：(a) 熱閃彈後黃色放射線殘留到雷魔法段（約 448–449 秒），原版沒有；(b) 雷魔法段只看到小藍球與頂端藍色直條，之後整片白（約 451 秒），原版是大紫球加閃電。冰、火球、雷光前段、一劍砍倒都有出現。
4. 正常速度整場錄影（含聲音）整支看完再回報。
5. 對話框半透明實跑；640x480 被拉成 646x512；舊 `IDirect3DDevice`／`Device2`；GLQuake 回歸（本棒未跑）。
6. 接顯示卡由另一個工作階段做；`raster_host.js`、`raster_kernel.js` 歸該工作階段。

**捷徑**（筆記夾 `wine-w14-scripts/`，暫存路徑要改成自己的）
- `battle.sh <名> <worker> <秒>`：跑大戰，約 225 秒若停在「讀取進度」選單會停掉自己那個行程重跑（`menu.py` 判定）。
- `gaps.py <名>…` 列停頓；`sheet.py <名> <起> <迄> <步距> <欄> <檔>` 拼圖；`sym.sh <result.json 的 wsl 路徑> <起> <迄>` 把停頓區間的取樣換成函式名（Wine 的 DLL 帶除錯符號，`addr2line` 可用；轉接層從 `host_shims.js` 抽出後用 `nm`）。
- 取樣器新選項 `SAMPLER_SLICELOG_FROM`、`SAMPLER_SLICELOG_MAX`。
- `WINE_STRCMP_ACCEL=0` 關快速路徑做對照；客體對照程式 `wine-native/tools/strcmp-diff/strcmp_diff.c`。
- `NtWriteFile` 一萬多次主要是音效轉接層送聲音的封包與遊戲自己的 `dslib` 錯誤紀錄，不是我們的除錯輸出。

**使用者原話（本棒，經領導，2026-12-24）**
- 「看進度，特效段停頓查到了嗎」「什麼時候開始進展到特效」「是否應該今天中午前應該把效率調好」
- 「繪圖加速還沒接上去?」
- 「我們不是有錄很多繪圖指令  可以有個地方先動工? 搜尋資料夾也是一個要解決的pattern, 他不算是搜尋資料夾，是載入魔法特效的動畫檔案」「至於為什麼他要搜尋  是不是因為沒有安裝  沒有registry ?」
- 「看能不能讓他放魔法找資料夾的事情最小化   因為我們還透過fap串接」「即使沒有fap，全部檔案送進去呢?」
- 「或者這邊應該要做到read ahead」（停頓已消，第一／二次播放與翻譯毫秒未量，未做預先讀取）

**交接後領導追加（2026-12-24；優先於本節上面的待辦順序）**
1. 取得下一輪模擬鎖後，先跑 `be7a8f4c5` 的 WinQuake 與 Diablo 回歸（它改到所有程式共用的比對），通過後傳「可發布」；領導發布期間不要開模擬。
2. 發布後正常速度重錄整場，和原版並排，整支看完、聲音對齊再回報；同幕比對要包含揮劍，以及動畫、對話、倒地的先後。
3. 停頓數字兩個門檻都寫，不要寫成停頓全消：1.5 秒以上 33.5 → 1.5 秒；1 秒以上（400 秒後）33.5 → 約 10 秒、共 8 段（領導算的）。順便看剩下 1.1–1.5 秒的 8 段是什麼。
4. 讀檔與預先讀取的分項量測不做，報告寫「未量」與原因（停頓已大幅減少）。
5. 重錄之後處理：對話框仍是實心藍、每行開頭仍有缺字方框。

### 9.21 接手點（2026-12-24，第十五棒交接；比 9.20 新，最新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。先讀本節、9.20、9.14（使用者原話、陷阱、原版跑法）與 `REPORT.wine-progress.md` 第十五棒，跑 low-context-long-run 技能的 worker 守則；第一則回覆一行確認讀過與第一項。回覆繁體中文（中文句子裡不夾英文縮寫術語），最後一行 `WALLS:`。

**主線**：只改翻譯器（浮點、函式呼叫），目標大戰特效段每秒 30 格。最新基準（計時版、不雜湊不存圖、本機 2026-12-24，單次）：特效段（436–456 秒）**每格 156 毫秒、6.25 格/秒**，對話段（380–416 秒）每格 92 毫秒、10.9 格/秒。起點是 268 毫秒／3.8 格；下降主要來自主線 `e9dbf10cf` 像素核心（宿主畫三角形 58→25）與版次 13（GetDC／ReleaseDC 合計 22→0.2），版次 12（清除 9→1.2）次之，編譯 19→11 原因未查。每筆提交都報「同段每格毫秒」與「改的那項毫秒」。

**已提交**：`b24cb99ed`（版次 11）、`3e710a60c`（lstrcmpA）、`cc8ecc77c`（版次 12）、`8ed5811b6`（版次 13 GetDC 免複製）、`1ecb7b373`（`hot_bench.c`）。`ddraw_shim.c` 已交給顯示卡那邊（繪圖佇列與直接呈現由它設計實作），本線不再改；客體側量測見下。**固定規則：模擬鎖由發布占用時，不推送 `github/desktop-app`。**

**熱閃彈／雷魔法差異的結論**：不是畫錯。慢速時鐘下和原版一致；正常速度是特效段每秒 1–5 格加停頓，逐格推進的特效拖慢、蓋到下一段。

**管理者指定的下一步（依序）**
1. x87（比 GetDC 重要）：
   - 先記錄大戰特效段實際的精度控制字分布（每種精度的指令數），小測試用同一控制字重量（`hot_bench.c` 已改成 80／53／24 位元三項）。先前「慢 180 倍」是在 MinGW 預設 80 位元下量的，不能引用。
   - 查真 ddraw 建立裝置時（沒設保留旗標）會切 24 位元，我們轉接層有沒有照做；只有與原版行為相符才改。
   - 以區塊為單位：進區塊只檢查一次控制字／例外遮罩／堆疊狀態，區塊內沒有 `fldcw` 就不再查；靜態追蹤堆疊頂端，元素留在 WebAssembly f64 區域變數，`fxch` 只換編號，離開區塊或呼叫慢路徑才寫回；標記字與狀態字延後計算；24 位元每次運算後 f32 捨入再轉回，確認兩次捨入正確，極端指數交回原路。
   - 差分測試涵蓋三種精度、四種捨入、非數值、無限大、非正規數、堆疊溢位與下溢，逐位元相同；用真遊戲熱點浮點區塊當測試。
2. 函式呼叫返回、間接呼叫：返回位址預測、呼叫端快取、小函式併入呼叫端。
3. 翻譯器編譯（每格 17–19 毫秒、尖峰 82 以上）：查是新碼還是重編；持久化翻譯快取實測（取樣器 `SAMPLER_TCACHE`）：整場編譯 15.3 → 5.7 秒，特效段每格 16.6 → 6.5 毫秒，沒有歸零（第二輪命中 6522、未命中 170）。
4. 繪圖佇列已交給顯示卡那邊。供它參考：共用記憶體需要跨來源隔離，Electron 的 file:// 頁面沒有（`main.js` 1836 行附近）；`dev_batch` 目前依宿主回傳值 0xFFFFFFFF 退回客體畫法，延後送出時不能依賴回傳值。
5. 之後：整支含聲音重錄、揮劍與倒地先後比對、WSL Wine 量 FT.exe 的整場原生比值、缺字方框（原版對照影片也有）、640x480 拉成 646x512、GLQuake 回歸、舊版 Direct3D 裝置介面。

**檔案分工**：`raster_host.js`、`raster_kernel.js`、`raster_webgl.js`、`ddraw_shim.c` 歸顯示卡那邊。

**實測（本機）**
- 每格分項（版次 11 時，436–456 秒）：宿主畫三角形 58、轉接層客體側畫圖 10、編譯 19、翻頁含送出 12、清除 9（版次 12 後 1.5）、Lock 8、其餘約 150。
- 指令數：特效段每格約 1100 萬條、對話段約 2400 萬；直譯約 0.05%；回分派器整場約 5000 萬次（每格約 1.2 萬）。
- 最新分項（特效段）：畫圖 30（含宿主 25）、翻頁含送出 12、編譯 11、Lock 1.7、清除 1.2、GetDC 0.2，其餘約 100 是遊戲與 Wine。
- 轉接層客體側：每格繪圖呼叫特效段約 30 次、對話段 14 次；GetDC／ReleaseDC 改前各 1 次（約 22 毫秒、兩次逐像素轉換），已解。
- `NtUserPeekMessage` 時間是視窗表面送出（不是等待）；取樣器的雜湊與存圖會灌進去。產品端 BGRA→RGBA 轉換約每格 1.6 毫秒。
- 同機小測試（翻譯碼／原生，未受精度影響的項目）：粒子逐筆呼叫更新慢 32 倍、函式呼叫返回 18 倍、間接呼叫 40 倍、記憶體讀寫 10 倍、旗標分支 7 倍。
- `Surf_Lock`／`Surf_Unlock` 仍有除錯用整張快照與逐位元組比對（`dg_prev`）：可拿掉，範圍尚未向管理者報。

**工具**（筆記夾 `wine-w15-scripts/`，暫存路徑要改成自己的）
- `locked.sh`（取模擬鎖）、`battle.sh`＋`go.sh`（`NOFRAMES=1` 不存圖不雜湊）、`mkprof2.sh`／`mkprof3.sh`（計時版／含指令數；`prof2.py`、`prof3.py`）、`pf2.py <out> <欄數>`（436–456 秒每格分項；`mkprof2` 欄數 4、`mkprof3` 欄數 6，指令數用 `SAMPLER_JITCOUNT=1`）、`bench.sh`（熱點小測試）、`sym.sh`（停頓取樣換函式名）、`sd.sh`（字串比對開／關）、`dct.sh`（GetDC 客體測試新舊對照）、`regress.sh <標籤> <worker 絕對路徑>`。
- 陷阱：`.wine-work/run.sh` 不吃 `WORKER`（用筆記夾的 `run_w.sh`）；取樣器只把白名單裡的環境變數傳進客體；MinGW 程式預設 80 位元浮點精度。

### 9.22 接手點（2026-12-24，第十六棒交接，翻譯器線；比 9.21 新，最新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。在 `D:\Downloads\muse-wine-worker`、分支 `desktop-app` 接手翻譯器線。先讀本節、9.21、9.14（使用者原話、陷阱、原版跑法），跑 low-context-long-run 技能的 worker 守則；第一則回覆一行確認讀過與第一項。回覆繁體中文（中文句子裡不夾英文縮寫術語），最後一行 `WALLS:`。

**概況**：目標是大戰特效段每秒 30 格。只改 `x86_jit.js`、`x86_subset.js`、`x87.js`、`x86_sampler.js`、`m0_run.js`；`ddraw_shim.c`、`d3d6.inc`、`raster_host.js`、`raster_kernel.*`、`raster_webgl.js` 歸顯示卡線。發布由領導做。

**已完成（已推送）**
- `a9fef7840` 浮點指令區段版本。熱點小測試 53／24 位元快 1.6 倍（原生的 111→68、140→86 倍）。但特效段浮點只占指令 0.1～0.75%（只用 53 位元），對魔法少年幫助很小。
- `a9b447d60` 返回快取重新發佈＋索引混高位元。特效段同一段 20 秒：進分派器 509 萬→51 萬次，命中率 42%→98%。開關 `SAMPLER_JIT_DISABLE=chainfix`（浮點那筆是 `x87run`）。

**格數（新舊交替各兩次，計時版、輕量取樣器、不存圖不雜湊，436–456 秒）**：舊（兩個開關都關）每格 139.0、129.3 毫秒；新 116.4、111.0 毫秒。平均 134.2 → 113.7 毫秒（7.5 → 8.8 格/秒）。改善幾乎全來自返回快取（沒中次數整場 8000 萬 → 250 萬，確認開關生效）。和舊的 156 毫秒不能直接比（當時取樣器每次分派都計時）。

**量到的時間分布**（特效段 20 秒，V8 取樣器，修正前）：翻譯出的客體程式只占 15～18%；宿主畫三角形（沒具名的 WebAssembly）16～23%；進出分派器與取樣器自身約一半。修正後翻譯碼 20%、畫圖 23%。所以下一個大頭**不是**單條指令的品質，而是區塊之間與 JavaScript 的往返，以及宿主端。

**待辦（依序）**
1. 修正後重做一次取樣（指令在下面），看剩下的 JavaScript 時間：`js-to-wasm::i`（修正後仍 12.5%，但進分派器只剩十分之一，歸屬不明，先查是不是取樣器把翻譯碼算進包裝層）、`fpuMirrorIn`、`validateBlock`（每次進分派器都比對原始位元組）、編譯。
2. 每次串接都把 12 個暫存器寫回、再載入（區塊之間走 `call_indirect` 跨模組）：量它占翻譯碼多少；小函式併入呼叫端。
3. 記憶體讀寫（慢 10 倍）與旗標（慢 7 倍）。
4. 翻譯器編譯：特效段 20 秒約 1.7～1.9 秒、600～670 個區塊。

**量測做法**
- 分派計數與取樣：`SAMPLER_CPUPROF=436,456 SAMPLER_CHAIN_STATS=1 SAMPLER_LITE=1 NOFRAMES=1 bash locked.sh bash battle.sh <名> <worker> 470`，結果在 `.wine-work/out/<名>/result.json.cpuprofile`、`.counters.json`；`prof_an.py <名>`、`prof2an.py <名>` 分析。
- 新舊交替量格數：`abrun.sh`（先 `mkprof3.sh` 建計時版）。
- 不加 `SAMPLER_LITE=1` 時取樣器每次分派都計時，約多一成開銷；舊的每格毫秒（156）含這一成。

**工具**：筆記夾 `wine-w16-scripts/`（裡面的暫存路徑要改成自己的）。

**陷阱**
- `x87_run_diff_test.js` 要有 `process.exit`；進段條件含狀態字 PE 已設，測試要先設。
- `prot_test`、`shared_map_test` 本機配不到記憶體、`safety_test` 兩項逾時：改動前就如此。
- 模擬鎖 `.wine-work/SIM.lock` 和顯示卡線輪流，常要等 5～10 分鐘。
- 工具指令裡不要用 `rm -f $變數/*`（會被安全檢查整條拒絕）。

### 9.23 量測工具與產品端啟動設定的差異（2026-12-24，只讀程式得出，未實跑驗證）

產品端指 `desktop-app/renderer/src/floating-assistant.js:162034` 送出的啟動訊息，只有 `base/exe/exeName/args/files/extraDlls/cwd/screen/live`。以下路徑的 `winewasm/` 指 `desktop-app/renderer/src/winewasm/`。

| 項目 | 量測工具（`x86_sampler.js:849` 加本線腳本） | 產品端 | 依據 |
|---|---|---|---|
| `jit` | `SAMPLER_JIT=1` → `true` | 沒送 → 關（直譯） | `wine-native/m0_run.js:673`、`web/worker_entry.js:441` |
| `jitThreshold` | 未設 → 50 | 未設 → 50 | `m0_run.js:674` |
| `jitDeferInstr`／`jitDeferThreshold` | 未設 → 250／500 | 同左（開翻譯器後才有作用） | `m0_run.js:676-677` |
| `jitEnable` | 未設 → `tiered,regpromo,lazyflags` | 同左 | `m0_run.js:680` |
| `accel` | `M1_ACCEL` 未設 → 關 | 未送 → 關 | `m0_run.js:119`、`m0_run.js:1223` |
| `tcache`（翻譯快取） | Node 沒有 IndexedDB，只在記憶體；`SAMPLER_TCACHE` 未設 | `jit` 開時預設持久化到 IndexedDB | `web/worker_entry.js:420-431` |
| `WINE_COOP_PTHREAD`／`WINE_COOP_SLEEP_YIELD` | `1`／`1`（`.wine-work/ft.sh`） | 沒有 `env` → 關 | `web/worker_entry.js:124-125`、`m0_run.js:986` |
| `WINEDLLOVERRIDES` | `dsound=native;ddraw=native` | 未設，由內嵌轉接層注入時補上 | `web/worker_entry.js:175`、`:380` |
| `WINEDEBUG` | `err+all,warn+module` | 未設 | `.wine-work/ft.sh` |
| `screen`／原生畫面 | 未設 `SAMPLER_SCREEN` → 無 `screen`，原生畫面關 | GUI 程式送 `[1024,768]` → 預設開 `createwindow` | `m0_run.js:434-440`、`floating-assistant.js:162034` |

影響：開翻譯器後產品端仍和量測不同的是多執行緒排程器、原生畫面模式、翻譯快取持久化、除錯輸出量。本文件所有格數都是「離線量測，翻譯器開啟」，不代表產品已達到。

### 9.24 接手點（2026-12-24，第十七棒交接，翻譯器線；比 9.23 新，最新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。在 `D:\Downloads\muse-wine-worker`、分支 `desktop-app`。先讀本節、`DESIGN.TODO.wine-tier2.md`（全文；**目前最優先的要求與使用者原話**）、9.23；第一則回覆一行確認讀過與第一項。回覆繁體中文，最後一行 `WALLS:`。

**待辦（依序）**：立方體一對 `cube_3d`／`cube_cl.ll` 與對照腳本 → 登錄表介面定稿提交 → 四支場景 → 盤點表 → 小模式 → 第二層翻譯。

**v828 純特效段基準**（離線量測、翻譯器開啟，i5-2320／GT 720；劇情畫格界定：對話段每格固定 770 三角形之後，每格 ≥600 的前兩個連續區段，紀錄 2 秒一筆；工具 `seg2.py`）：
173.6、177.6（開取樣器）、224.2 毫秒/格。第三輪偏慢原因未知（查無顯示卡線建置重疊的證據）。舊的固定秒數數字（122–152）含非特效畫格，作廢。

**記憶體頁面保護查表上限實驗**（只量測、未提交：建出的 worker 在 CPU 建構子加 `pageProt: false`；新舊交替）：見下方「結果」。
開翻譯器後每次存取的守衛是範圍比較＋保護表查表＋跨頁判斷（`x86_jit.js` `nullGuard`）。全關保護會改變例外語意，產品不可直接關；可做的是合併同基底暫存器的相鄰檢查、無分支的跨頁判斷。未實作。

**立方體分帳**（`cube_d3d7.exe`，`SAMPLER_SCREEN=1024x768`、無協作執行緒，30 秒；約 260–300 毫秒/格；14 秒取樣）：
- 翻譯碼 57%，幾乎全在 `ddraw.dll`：`dev_tri_raw` 37.5%、`_present` 5.8%、`dev_shade` 5.0%、`rvtx_at` 2.9%、`dev_raster` 2.3%。每格約 1200 萬條客體指令。原因見設計文件第 7 節。
- 其餘約 43%（取樣占比，已量）：JavaScript 30%（`js-to-wasm` 6.6%，多半是取樣歸屬錯誤；取樣器自身 `post` 3.8%、`postMessage` 3.4%、`blocks.get` 1.4%；`onGuiFlush` 3.4%、`once` 2.6%、`runSlice` 兩項 2.6%、`checkAddr` 1.8%、`fpuMirrorIn` 1.7%、`step` 1.1%、編譯各函式合計約 2%）、其他 wasm（Wine unix 側與伺服端）7%、閒置 5.1%、垃圾回收與其他 0.8%。
- 14 秒內：分派器呼叫 7.4 萬、串接命中 296 萬、編譯 97 塊 460 毫秒、直譯 7.5 萬條。
- 另一次完整模式：`NtUserPeekMessage` 宿主時間 60 次共 1352 毫秒（每次約 22 毫秒，含畫面送出）。伺服器呼叫次數與時間、訊息取用的細分：未量。

**取樣器歸屬**：最後建立的 wasm 模組的自身時間會被記到 `js-to-wasm::i`（Electron 內建 V8 15.2 小實驗重現 4 次）。不要用該占比決定修改順序。

**工具**：側記筆記夾 `wine-w17-scripts/`（暫存路徑要改成自己的）。`locked.sh` 會記處理器占用到 `load.log`，並在有 `yield.flag` 時先讓別人取一次鎖。`cube.sh`、`cubesum.py`、`prof_an.py`、`who.py`、`sym.py`、`seg2.py`、`ab.sh`。專案 clang 在 `ai-temp/clang-toolchain/`。

**未完成**：立方體一對、對照腳本、LLVM→wasm 基準（`llvm/base.c` 草稿未跑）、盤點表、場景範例、登錄表、第二層翻譯。`cube_cl.ll` 與 `.ll` 範例的重嵌建置等領導通知。

**結果（查表上限實驗）**

| 純特效段（劇情畫格，新舊交替） | 第一次 | 第二次 | 平均 |
|---|---|---|---|
| 有保護查表（現行） | 159.9 | 154.8 | 157.4 毫秒/格 |
| 關掉保護查表 | 130.1 | 131.7 | 130.9 毫秒/格 |

差 26.5 毫秒/格（約 17%），其中編譯少約 3.6 毫秒（產生的程式較小），宿主時間相同。離線量測、翻譯器開啟。這是**上限**，不是可直接拿到的值。在已試過的項目裡它是目前最大的一項，下一棒做翻譯器時建議先做守衛合併。
同一版本這一批的現行值（157.4）和前面基準（173.6、224.2）不同，跨批次不能直接比，只能比同一批的交替結果。

### 9.25 接手點（2026-12-24，第十八棒交接，翻譯器線；比 9.24 新，最新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。在 `D:\Downloads\muse-wine-worker`、分支 `desktop-app`。先讀本節、`DESIGN.TODO.wine-tier2.md`（使用者原話與工作方法）、`DESIGN.wine-opt-layer.md`；第一則回覆一行確認讀過與第一項。回覆繁體中文，最後一行 `WALLS:`。

**已完成（已推送）**
- 成對立方體：`examples/wine/3d/cube_3d.c`／`.exe` 對 `examples/llc/gpgpu/cube_cl.ll`（產生器 `_gen/_gen_cube_cl.py`）。頂點轉換逐位元相同，校驗一致。
- 成對粒子：`examples/wine/patterns/particles.c`／`.exe` 對 `examples/llc/patterns/particles.ll`。Wine 端共用部分 `patterns/pair_common.h`（下三支場景直接用）。
- 對照表：`node desktop-app/renderer/src/winewasm/wine-native/tools/pair_bench.js`（要設 `WINE_ELECTRON`；worker 預設 `.wine-work/wine_worker_tier2.js`，用 `build_web_runtime.js` 建）。`x86_sampler.js` 新增 `SAMPLER_EXIT_ON_END=1`。
- 登錄表介面 `DESIGN.wine-opt-layer.md`＋核心 `winewasm/opt_registry.js`（有測試，**尚未接進 worker**）。已通知領導轉告顯示卡線。
- `.ll` 編譯器查證：不能直接操作客體記憶體（缺匯入記憶體、資料基底、具名匯出），而且 `alloca` 全在線性記憶體、沒有提升成區域變數（對照組本身偏慢）。詳見該設計文件第 4 節。

**量測**（離線、翻譯器開啟、i5-2320、`screen` 1024x768、無協作執行緒、裝置路徑為軟體光柵；整機占用 11～93%，顯示卡線同時在跑，兩輪或三輪的範圍；毫秒/格）

| 範例 | LLVM IR（wasm） | Wine | 倍數 | 只算頂點／粒子更新：LLVM IR 對 Wine |
|---|---|---|---|---|
| cube（含 HUD） | 3.3～4.6 | 323～366 | 73～104 | 0.0037 對 2.7～3.3 |
| cube_notext | 3.6～7.0 | 46～54 | 7～13 | 0.0037 對 2.1～2.7 |
| cube_raw（客體逐像素） | 2.75 | 1880～4747 | 684～1726 | 不可靠：穩定期只有 4 格 |
| particles（1200 三角形） | 9.0～11.4 | 44～48 | 4～5 | 0.07～0.08 對 2.0～2.1 |

- HUD 一項就把立方體從約 50 拉到約 330 毫秒/格（客體光柵，顯示卡線的項目）。
- **只算頂點**那段 Wine 慢 490～900 倍，遠高於熱點小測試的 x87 68～86 倍；內容是雙精度泰勒級數、兩次 4x4 乘法、36 頂點、144 次浮點轉整數。原因未查。建議下一棒先取樣這段（`cpu=200`、格數 40），是第二層翻譯最明確的目標。
- 顯示卡線 9.24 量到的產品端 207～214 毫秒和這裡的數字條件不同，不能比。

**領導 2026-12-24 追加（順序改以此為準；第 1、2 項已完成）**：1 立方體第一張對照表（已回報）；2 `.ll` 區域變數提升（已完成，`uml/llvm_core.js` 獨立提交、由領導發布；`llvm_mem2reg.test.js`；23 個 `.ll` 範例開關輸出相同，其中 14 個在 node 卡在需要瀏覽器、實際行為未驗）；3 `.ll` 補匯入記憶體（含共享旗標與上限）、依名稱匯出、核心禁全域與堆疊或可指定基底，用一支搜尋或填色核心驗證（先檢查範圍、不過就退回、結果與手寫核心逐位元相同）；4 `opt` 接線（`cpu.opt`、worker 建置）與第一個 `loop` 項目，再做場景。另用專案 clang 對同一份運算編 wasm 當獨立參考值，比提升後的 `.ll` 差多少（未做）。
`uml` 的另外五支測試要載 `../gpu/cl_front.js`，檔案已搬到子模組 `gpgpu/opencl/`，原樣跑會失敗（改動前就如此）；暫時用 `node -r` 轉接路徑跑，四支過、`llvm_vbo_test.js` 因 node 沒有 JSPI 失敗。

**待辦（原清單）**
1. 查「只算頂點」為何慢到數百倍（取樣；看是否大量 `fldcw`、直譯或離開翻譯碼，量了才下結論）。
2. 場景範例還缺 `scene3d_overlay2d`、`glide_like`、`d3d_like`，接進 `pair_bench.js` 的 `PAIRS` 與 `build_cubes.py` 名單。
3. 盤點表與小模式（設計文件第 4 節）。
4. 第二層翻譯：記憶體保護查表合併（9.24 量到上限約 17%）。
5. 登錄表接線（`cpu.opt`、worker 建置、把 `x86_jit.js` 迴圈改寫移入）。
6. 選做：`llvm_core.js` 加區域變數提升後重量對照組。

**陷阱**
- 對照表一次要 3～4 分鐘（每支 Wine 開機約 20 秒以上，加上前 10 格編譯十幾秒），達不到「約一分鐘」；要更快得讓一次開機跑多支。
- `pair_bench.js` 取模擬鎖；等鎖可能近 10 分鐘，請在背景跑。同時只啟一個寫同一輸出檔。
- 這個資料夾同時有別的工作階段在提交（2026-12-24 有標題列改動），只加自己改的檔。
- 墊片版 OpenCL 只懂很簡單的 OpenCL C：強制轉型只能套在單一變數，整數除法兩邊要都是整數名稱。

**範例重嵌 `floating-assistant.js` 與整體建置：未做，等領導通知。**

### 9.26 接手點（2026-12-24，第十九棒交接，翻譯器線；比 9.25 新，最新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。在 `D:\Downloads\muse-wine-worker`、分支 `desktop-app`。先讀本節、`DESIGN.TODO.wine-tier2.md`、`DESIGN.wine-opt-layer.md`；第一則回覆一行確認讀過與第一項。回覆繁體中文，最後一行 `WALLS:`。

**本棒完成（已推送 `github`）**
- `ae0283756` 「只算頂點」的 490～900 倍**作廢**：原本只量 20 回合（800 次呼叫平均 2.65 毫秒，8 萬次平均 0.15），翻譯器分層重編與升級的一次性開銷佔大部分，LLVM 端又只有約 2 毫秒。成對範例改成先跑同樣回合數暖身再計時、回合數拉高。
  取樣（穩定期）：翻譯碼 75.6%、JavaScript 12%（多是取樣器自身）、離開翻譯碼可忽略（逃脫 0）、直譯只在開機。熱點小測試的 x87 倍數（68）與此相符；關掉區段版本（`x87run`）每格 0.36 對 0.15 毫秒。控制字切換與浮點狀態載入存回各占多少：**未分開量**。
- `cddc4e719`（前一棒）`.ll` 區域變數提升；`eb40420e2` 對專案 clang `-O2` 差約 1.4～3 倍（表在設計文件第 4 節）。
- `491c1b89c` `.ll` 核心模式（匯入記憶體、具名匯出）＋`rangeCheck`＋`patterns/scan_fill.ll`。
- `48b25916d` 登錄表接進 worker，`op.search` 移入（`WINE_OPT=-op.search` 可關）。
- 場景範例第一支 `scene3d_overlay2d`（本節同一批提交）。

**量測**（i5-2320、GT 720、翻譯器開、離線取樣器、軟體光柵；整機占用 8～99%，兩輪範圍，毫秒/格）

| 範例 | LLVM IR（wasm） | Wine | 只算頂點：LLVM IR 對 Wine（倍數） |
|---|---|---|---|
| cube_notext | 3.4～5.3 | 38.7～44.0 | 0.0035～0.0048 對 0.13～0.16（28～45） |
| particles | 7.2～8.3 | 50～94 | 0.060 對 1.95～2.08（33～35） |
| scene | 5.0～6.0 | 84～97 | 0.020～0.024 對 0.68～0.97（28～49） |
| scene_noread | 4.7～5.2 | 116～152 | 0.016～0.020 對 0.68～0.79（33～50） |

`scene_noread`（不讀回）量到比讀回版慢，原因未查（量測時占用起伏大）。

**待辦（依序）**
1. 場景範例 `glide_like`、`d3d_like`（寫法照 `scene3d_overlay2d`：`wine/patterns/*.c`＋`llc/_gen/_gen_*.py`，加進 `build_cubes.py` 與 `pair_bench.js` 的 `PAIRS`）。
2. 盤點表與小模式（`scan_fill.ll` 已有搜尋、填色核心，還沒有 Wine 端成對程式）。
3. 第二層翻譯：x87 狀態留在區域變數、記憶體保護查表合併（上限約 17%，不可直接關）。
4. 登錄表：其餘改寫（`op.copy`／`op.xor`／`op.zspan`／`op.fill`／`entry`）移入；`.ll` 核心掛進掛點（呼叫前 `rangeCheck`）。
5. 對照表一次開機跑多支（目前兩支約 85～115 秒，全部約 4～5 分鐘，推估）。

**工具與陷阱**
- 筆記夾 `wine-w18-scripts/`：`vx.sh`（單跑一支範例）、`prof_an.py`、`clangref.mjs`（暫存路徑要改）。electron 在 `D:/Downloads/videos-嗨投資-desktop-app/desktop-app/node_modules/electron/dist/`，跑 `pair_bench.js` 要設 `WINE_ELECTRON`。
- `.wine-work/wine_worker_tier2.js` 是接線前建的；量新碼前用 `build_web_runtime.js` 重建。
- `uml` 有四支測試要把 `../gpu/*` 轉到 `gpgpu/*/`（改動前就如此）；轉接後三支過，`llvm_vbo_test.js` 因沒有 JSPI 失敗。
- **範例重嵌 `floating-assistant.js` 與整體建置：未做，等領導通知。** 領導發布清單要含 `uml/llvm_core.js` 與 worker（`m0_run.js`、`x86_jit.js`、`opt_registry.js`）。

**9.26 補：發布回歸（領導 2026-12-24 要求，做到一半因脈絡 29% 交接；下一棒接這項，優先於上面的待辦；期間不要推影響產品的改動）**
- 已過（基準 `7eaac96a4`，`build_web_runtime.js` 建出）：搜尋／複製／XOR／z-span 改寫、掃描快取、模組快取、間接呼叫防護、間接自我修改、間接取樣、x87 區段與缺口差分、`chain_test`、`opt_registry`；`WINE_OPT=-all` 立方體能跑、校驗一致（取樣器原本不傳 `WINE_OPT`，已補）。立方體關文字前後各兩次（接線前後）：整格 49.0、52.4 → 45.8、37.6 毫秒，沒有變慢（雜訊大）。
- **未做**：WinQuake 96 格一致性；「索引」那組差分測試（`winewasm` 下沒找到以 index 命名的測試，要向領導確認指哪一支）；魔法少年離線開場到大戰；先前停在需要瀏覽器的 14 支 `.ll` 範例開／關比對（含 SDL2、OpenGL、OpenCL 各看畫面）。

### 9.27 接手點（2026-12-24，第二十棒交接，翻譯器線；比 9.26 新，最新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。在 `D:\Downloads\muse-wine-worker`、分支 `desktop-app`（GitHub 遠端名稱 `github`）。先讀本節、`DESIGN.TODO.wine-tier2.md`、`DESIGN.wine-opt-layer.md`；第一則回覆一行確認讀過與第一項。執行 `low-context-long-run` 技能（worker）。回覆繁體中文、不夾英文縮寫、結果寫前面、最後一行 `WALLS:`。

**概況**
- **9.26 的「發布回歸」那段作廢**：領導已全部補完並通過，v831 已發布（`5117f6dd0`）。不要再做。
- 本棒完成並推送：成對範例 `glide_like`、`d3d_like`；第二層翻譯兩項（`op.x87_span`、`op.guard_merge`，皆可用 `WINE_OPT=-id` 關）。
- 影片解碼的分支 `claude/wine-indeo-video-988647` 由領導合併；`indeo_host.js`、`tools/indeo-decoder`、`tools/vidc-indeo`、`worker_entry.js`／`host_shims.js` 的影片與協作執行緒部分、`m0_run.js` 的 `__wineCoopHook` 與執行緒切換時機都不要改。本棒的改動只在單一區塊內的產生碼，區塊邊界與燃料扣點沒改，切換點語意不變。
- 未發布、未重嵌 `floating-assistant.js`、未整體建置（等領導）。領導發布要含 `x86_jit.js`、`wine-native/m0_run.js`。

**量測**（i5-2320、GT 720、翻譯器開、離線；整機占用 1～100%，雜訊大）
- 純翻譯碼（`winewasm/tools/x87_cost_bench.js`，三次最小值，奈秒／圈）：四條浮點中間各隔一條整數指令 115 → 46；連續四條 38～49；一次 `fldcw` 約 3～6、`fnstcw` 約 5。區段版本關掉時四條連續約 143。**控制字切換占比小，浮點段被整數指令打斷才是大宗。** 狀態字／控制字／標記字載入存回單獨的占比：**未分開量**（含在逐條路徑的閘門與記憶體鏡像裡）。
- 範例「只算頂點」毫秒／格（40 格，兩輪交替：全關／只開 `x87_span`／兩項都開）：particles 2.77、3.09／1.57、1.40／1.54、1.37；d3d_like 7.53、11.05／5.94、5.14／5.35、4.72；scene 0.98、0.55／0.62、0.66／0.59、0.53（看不出差異）。整格毫秒被占用起伏蓋過，不下結論。`guard_merge` 單獨效果在雜訊內（d3d 約 9%、particles 約 2%）。校驗全部一致。
- **魔法少年大戰同一段劇情前後差異：未量**（第 2 項的完成條件，下一棒第一項）。
- 新成對範例（兩輪，LLVM IR 對 Wine，毫秒／格，改動前）：glide_like 整格 22.6 對 40.7、只算頂點 0.024 對 1.28（第二輪 LLVM IR 端被同時跑的測試污染不採用，Wine 53.9／1.56）；d3d_like 整格 17.5 對 251.7、17.6 對 173.3，只算頂點 0.20 對 10.2、0.18 對 8.9。

**待辦（依序）**
1. 第 2 項收尾：魔法少年離線開場到大戰同一段，`WINE_OPT=-op.x87_span,-op.guard_merge` 對預設，新舊交替各兩次（模擬類取鎖 `.wine-work/SIM.lock`）。先用 `build_web_runtime.js` 重建 `.wine-work/wine_worker_tier2.js`。
2. 可接著做的翻譯器項目：浮點區段再納入 `fldcw`／`fnstcw`／`fild`、`fistp` 64 位元（範例反組譯裡這些仍在打斷）與跨分支；量 `countJitInstr` 的區段／逐條比例看實際遊戲。
3. 遊戲模式盤點表與小模式成對程式（`scan_fill.ll` 先補 Wine 端）。
4. 其餘改寫（`op.copy`、`op.xor`、`op.zspan`、`op.fill`、`entry`）移入登錄表（`x86_jit.js` 在各 `match*Loop` 呼叫前加 `o.opt.enabled`，並併入 `tcacheKey` 的 `mixStr`；`entry` 類在 `m0_run.js` 的 `tryStrcmpAccel`／`tryCrtAccel`／`tryAlphaLoop`）；`.ll` 核心掛進掛點（呼叫前 `rangeCheck`）。登錄規定要有成對範例，copy／xor／zspan 還沒有。
5. 對照表一次開機跑多支。

**工作方式**
- 不發布、不重嵌、不整體建置；領導通知暫停推主線時照做。每項：測試通過、新舊交替各兩次數字（寫明機器與條件）、一個提交推 `github desktop-app`。沒量到寫「未量」，不外推不猜原因。歧義自己決定並記錄。
- 模擬類取 `.wine-work/SIM.lock`（mkdir／rmdir，失敗也要放），影片線也在用，單次盡量一分鐘內。效能量測不要跟其他測試並行。
- 絕不讀、不提交 `desktop-app/builtin-secrets.json`；原遊戲目錄唯讀；不裝套件、不刪 `node_modules`；只停自己開的行程。

**使用者原話（2026-12-23／24，經領導轉達）**
- 「接下來請持續完成，直到可以達到正常運作，順暢的目標。…每次進步都要commit, push, deploy 碰到reset limit必須寫好handoff, commit, push」
- 「讓這個優化可以做到貼近直接用llvm/llir寫」
- 「把目前觀察到的遊戲的pattern,都各別做成llvm ir放到examples，以及wine的example」
- 「像是粒子特效, 3d scene+ 2d overlay, 類glide, 類d3d,」
- 「我想應該可以用這方式做一個第三方的優化，把這邊全部接起來，改善到收斂後，來看遊戲真實可以到什麼程度，有落差就再錄製繪圖指令跟運算指令來檢討跟優化」
- 「我當年是用amd k6-400mhz跑的  可以順暢執行」
- 「啟動接手」

**陷阱與捷徑**
- `E:\Program Files (x86)\nodejs\node.exe` 是 32 位元，多個 CPU 實例會配不到記憶體：翻譯器測試用 electron 的 node（`ELECTRON_RUN_AS_NODE=1 D:/Downloads/videos-嗨投資-desktop-app/desktop-app/node_modules/electron/dist/electron.exe`）。
- `X86Cpu` 的 `jitDisable` 不吃建構參數，要建好後設 `cpu.jitDisable`；量翻譯碼要給 `jit:true`。
- 取樣器期限 90 秒：回合數 `cpu=N` 太大會沒有任何輸出（d3d_like 用 50）。Glide 只能用 `gfx-idiom/gl-run` 跑。
- 跨頁或超界的故障位址，翻譯器與直譯器回報值原本就不同（開關一致），差分測試只比訊號。
- 單跑一支範例：側記夾 `wine-w20-scripts/vx.sh`（第四個參數 `gl` 走顯示卡）、`ab.sh`（開關比較）、`brk.py`（反組譯統計浮點段被什麼打斷）。

### 9.28 接手點（2026-12-25，第二十一棒，翻譯器線；比 9.27 新，最新）

**9.27 待辦第 1 項（領導完成）**：魔法少年大戰純特效段（`seg2.py`，`.wine-work/out/t832-{off1,on1,on2,off2}`，同一個計時版執行器只切 `WINE_OPT`，順序關、開、開、關；i5-2320、GT 720、離線軟體光柵）：
- 關 `op.x87_span`、`op.guard_merge`：180.8、203.4 毫秒/格。開：209.2、188.9 毫秒/格。範圍重疊，看不出差異；四次都沒當掉。
- 其中編譯 20～26 毫秒/格、宿主 29～31 毫秒/格，其餘未細分。
- 結論：小範例的熱點不是遊戲的瓶頸。之後任何優化都要先有大戰取樣的證據才動手。

**第 1 項：大戰純特效段時間分帳（2026-12-25；i5-2320、GT 720、離線軟體光柵、翻譯器開、`WINE_OPT` 預設）**

分帳（`out/p928`，乾淨取樣 415～455 秒，只取 `seg2` 界定的兩段共 198 格；取樣間隔 0.5 毫秒；同時段沒有其他量測）：

| 類別 | 毫秒/格 | 內容 |
|---|---|---|
| 翻譯碼 | 48.1 | `blk_*` 23.4，加上記在轉接層名下的 24.6（邊界計時證明是翻譯碼） |
| 宿主光柵 | 28.4 | 貼圖混色、填滿的三角形核心（`raster_host.js` 整批路徑）；約 1.0 百萬像素/格、840 個三角形與批次/格 |
| 編譯 | 15.9 | `x86_jit.js`、`wasm_emit.js`、`WebAssembly.Module` |
| 閒置 | 8.8 | |
| 呈現（宿主端） | 8.1 | 畫面送出（含取樣工具收畫格的 `postMessage`）、`StretchDIBits` |
| 浮點暫存器鏡像與內容比對 | 7.3 | `fpuMirrorIn`／`Out`、`validateBlock` |
| 分派器與主迴圈 | 6.1 | `runSlice` |
| 伺服器呼叫與系統呼叫 | 5.8 | |
| 直譯 | 4.4 | 約 4100～4200 個指令/格 |
| 量測工具本身 | 3.8 | 產品端沒有 |
| 其他宿主呼叫、垃圾回收 | 4.8 | |
| 合計 | 141.4 | 實際每格牆鐘 140.1（差 -1.3，視窗邊界） |

- 整個 40 秒取樣窗（373 格）：每格編譯 2.8 個區塊、進分派器 2629 次、直譯 1712 個指令。**每格客體指令數、保護檢查數：未量**（開指令計數會讓遊戲變慢、特效段移出取樣窗）。
- 交叉驗證（邊界計時版，只改建置副本；`out/b928`，147 格，165.0 毫秒/格，加總一致）：翻譯碼 57.6、宿主呼叫 48.6（其中光柵 30.5）、直譯器 7.1、比對與鏡像 11.2、分派器含編譯 28.8（編譯 20.1）、切片外 11.6。轉接層內（含其中宿主時間）：`dev_raster` 34.3、`Flip` 12.4、`present` 11.2。
- 取樣器陷阱：`js-to-wasm::i` 的 24.6 毫秒不是「最後建立的模組」那一型（在取樣開始前墊一個空模組後仍是 26.0）。實際是翻譯碼，取樣器認不出是哪個區塊；所以下面的函式表改用邊界計時。

**（下表已作廢，勿引用：按分派器進入點計時，把串接到的後繼區塊都算在進入點名下。見 9.32。）**

客體函式前 20 名（`out/e928b`，逐進入點計時與次數，含串接到的後繼區塊；視窗是整個 415～455 秒共 334 格，含中間平靜段；合計 39.5 毫秒/格）。依模組：`FT.exe` 23.5、`ddraw.dll` 10.5、`ntdll` 2.8、`kernelbase` 0.8、`kernel32` 0.7、其他 1.2。「次」是分派器每格進入次數，不是迴圈圈數。

| # | 毫秒/格 | 次/格 | 函式 |
|---|---|---|---|
| 1 | 5.63 | 612 | ddraw `present` |
| 2 | 5.47 | 338 | FT `sub_573ae0` |
| 3 | 1.47 | 16 | FT `sub_4090e0` |
| 4 | 1.47 | 33 | FT `sub_44b260` |
| 5 | 1.15 | 6 | FT `sub_4675a0` |
| 6 | 1.13 | 21 | FT `sub_44f9c0` |
| 7 | 1.13 | 63 | FT `sub_55b460` |
| 8 | 1.13 | 26 | FT `sub_57dd20` |
| 9 | 1.11 | 5 | ddraw `Dev_Clear` |
| 10 | 1.09 | 77 | ddraw `dev_raster` |
| 11 | 0.96 | 56 | FT `sub_5639e0` |
| 12 | 0.83 | 38 | FT `sub_414100` |
| 13 | 0.74 | 78 | ddraw `memcpy_` |
| 14 | 0.73 | 22 | FT `sub_415510` |
| 15 | 0.64 | 274 | FT `sub_5a46a0` |
| 16 | 0.55 | 89 | ddraw `Surf_Unlock` |
| 17 | 0.54 | 5 | kernel32 `LocalAlloc` |
| 18 | 0.53 | 144 | 匿名頁 `0x330000`（生成碼） |
| 19 | 0.50 | 9 | FT `sub_40faf0` |
| 20 | 0.49 | 12 | FT `sub_413950` |

前 5 名反組譯：
1. `present`（`0x100127c8` 迴圈，`ddraw_shim.c` 565→8888 展開）：逐像素讀 16 位元、位移遮罩合成、寫 32 位元、`cmp esi,[edi+8]`；每像素約 27 個指令，外層逐列。每格像素數＝整個表面（約 640×480）。
2. `sub_573ae0`（`0x574f07`）：走訪 `0x5df620`～`0x74ee20`、步距 `0xc4` 的固定表共 7680 項，逐項 `call 0x574bb1`；該函式先看使用中旗標與 `0x8` 位元，不用就返回，用就更新座標。每格 7680 次呼叫返回（次數由程式碼得出，未用計數器驗證）。
3. `sub_4090e0`（`0x40c01d` 一帶）：除錯建置的浮點幾何運算，區域變數全放堆疊，反覆呼叫正餘弦類函式（`0x408db0`／`0x408dd0`）後做向量組合；不是單一熱迴圈，時間分散在多個區塊。
4. `sub_44b260`（`0x44d5a7`）：逐物件更新：比存活格數，`fild`／`fmul`／`fadd` 累加位置；分散，每格進入 33 次。
5. `sub_4675a0`（`0x467fc9`）：特效物件更新（比較格數 `0x708` 後算顏色與座標）；分散，每格進入 6 次。

結論（依分帳大小）：單一最大可動的客體迴圈是 `present` 的像素展開（約 5～6 毫秒/格，約 4%）；`FT.exe` 本身沒有單一大迴圈，時間分散在大量呼叫返回與浮點。宿主端最大的是光柵 28、編譯 16。

### 9.29 接手點（2026-12-25，第二十一棒交接，翻譯器線；比 9.28 新，最新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。在 `D:\Downloads\muse-wine-worker`、分支 `desktop-app`（遠端 `github`）。先讀 9.28（分帳表）、本節、`DESIGN.wine-opt-layer.md`。第一則回覆一行確認讀過與第一項。以 worker 身分執行 `low-context-long-run`。回覆繁體中文、不夾英文縮寫、結果寫前面、最後一行 `WALLS:`。

**概況**
- 已完成：9.28 分帳表（`c48d0a71c`）；`draw.present565`（`d32ec7a92`，併 v833 後 `2affd290a`，ddraw 轉接層版次 15；顯示卡線的直接呈現用 16 起）。未發布（領導發布）。
- `draw.present565` 驗收（i5-2320、GT 720、離線軟體光柵）：
  - 大戰純特效段開關交替（基礎 `4a6a73d42`，順序關、開、開、關；`out/k565-*`）：每格 152.3、147.7、139.8、153.1 毫秒；`present` 那段 9.57、2.69、2.99、9.54 毫秒/格（`Flip` 10.62、3.60、4.02、10.57）。present 段確定變快約 6.7 毫秒；整格差距與雜訊同級（較早一批四輪實際走同一條路，整格在 173～261 之間，那批核心每格退回、作廢）。
  - 立方體 `cube_d3d7.exe` 25 秒呈現格數（併 v833 後同一執行器，關、開、開、關）：631、899、859、643。
  - 回歸（`wine_worker_m565.js`）：單元測試 5 支通過；Diablo 畫格雜湊全部見過；WinQuake 116 格、14 個雜湊舊兩輪沒有（舊兩輪彼此也差 21 個）、走 8 位元不經本項。
- 陷阱：Wine 的資料堆整片帶執行權限，`rangeCheck(write=true)` 會一律回 `code`，本項改用 `writeCheck`（可寫＋不在已知自我修改頁）。**開關交替前先短跑看 `opt` 命中數**。

**待辦（依序，領導 2026-12-25 指定）**
1. **編譯 16 毫秒/格**（使用者點名要 tcache 持久）：查特效段在編什麼（新位址、自我修改失效重編、門檻升級），為什麼模組快取沒涵蓋（先看 `wine-native/tcache_store.js` 與 `x86_jit.js` 的 `tcacheKey`），讓跨次執行可用；版本或程式內容改變自動失效。已量：取樣 40 秒窗編譯 1047 個區塊、3461 毫秒，每格 2.8 個。
2. 翻譯碼共同成本：分派器每格進入 2629 次、比對與浮點鏡像 7.3 毫秒/格、直譯 4100 指令/格。`FT.exe` 的 `sub_573ae0`（每格約 7680 次呼叫返回）適合驗呼叫返回直接串接。
3. 模式盤點表與成對範例、`scan_fill` 的 Wine 端、9.27 剩下各項。
- 光柵 28 毫秒歸顯示卡線，不用做。

**工作方式**：不發布、不重嵌 `floating-assistant.js`、不整體建置；領導通知暫停推主線時照做。每項：差分測試、大戰同段開關交替各兩次（寫明機器、條件、基礎版本）、一個提交推 `github desktop-app`。沒量到寫「未量」。模擬類取 `.wine-work/SIM.lock`（輪與輪之間放開）。長量測用背景執行。絕不讀、不提交 `desktop-app/builtin-secrets.json`；原遊戲目錄唯讀；不裝套件、不刪 `node_modules`；只停自己開的行程。不改影片線的檔（`indeo_host.js`、`tools/indeo-decoder`、`tools/vidc-indeo`、`worker_entry.js`／`host_shims.js` 影片與協作執行緒部分、`m0_run.js` 的 `__wineCoopHook` 與切換時機）。`host_shims.js` 衝突不要手動併，用合併後的 `ddraw_shim.c` 重編再 `embed_one_shim.py`。協作執行緒產品預設開，大戰量測以最新主線為基礎。

**使用者原話（經領導轉達）**
- 2026-12-23：「接下來請持續完成，直到可以達到正常運作，順暢的目標。…每次進步都要commit, push, deploy 碰到reset limit必須寫好handoff, commit, push」
- 2026-12（經領導）：「編譯時間可以有停頓，但是要做到tcache…persistent…」
- 2026-12-23／24：「讓這個優化可以做到貼近直接用llvm/llir寫」
- 2026-12-24：「把目前觀察到的遊戲的pattern,都各別做成llvm ir放到examples，以及wine的example」
- 2026-12-24：「我想應該可以用這方式做一個第三方的優化，把這邊全部接起來，改善到收斂後，來看遊戲真實可以到什麼程度，有落差就再錄製繪圖指令跟運算指令來檢討跟優化」
- 2026-12-24：「我當年是用amd k6-400mhz跑的  可以順暢執行」
- 2026-12-25：「兩棒都啟動」

**交接程序**：脈絡到 30% 時寫下一節、提交推送、送領導 `HANDOFF READY`。

**捷徑與撞牆**
- 量測腳本副本在側記夾 `wine-w21-scripts/`（`prof1.sh` 取樣一次大戰、`prof4.py` 分類分帳、`mkbk.py`＋`bktab.py`＋`eips.py` 邊界計時）。建計時版：暫存區照抄領導的 `mkprof3.sh`、`prof3.py` 改路徑（node 用 electron 的）。
- 翻譯碼約一半在取樣器裡叫 `js-to-wasm::i`，無法看出區塊；要按函式歸屬就用邊界計時版。
- 開指令計數（`countJitInstr`）會讓遊戲變慢、特效段移出固定秒數的取樣窗。
- `git show` 含 `host_shims.js` 的提交會吐數十 MB。
### 9.30 接手點（2026-12-25，第二十二棒交接，翻譯器線；比 9.29 新，最新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。在 `D:\Downloads\muse-wine-worker`、分支 `desktop-app`（遠端 `github`）。先讀 9.28（分帳表）、9.29（使用者原話、工作方式，全部仍有效）與本節。第一則回覆一行確認讀過與第一項。以 worker 身分執行 `low-context-long-run`。回覆繁體中文、不夾英文縮寫、結果寫前面、最後一行 `WALLS:`。

**概況**：9.29 待辦第 1 項（特效段即時編譯）已做，推在遠端分支 `claude/wine-tcache`（已併 v839 `85bd7ad34`），未併主線、未發布、內嵌產物未重建（領導合併時重建）。
- 持久快取本來就有（檔案後端 `SAMPLER_TCACHE`、產品端 IndexedDB），以前的大戰量測都沒開，所以 9.28 的 16 毫秒是冷跑。
- 特效段在編什麼（冷跑 1027 個區塊）：第一次看到的位址 914、門檻升級 113、自我修改重編 0；`ft.exe` 約九成時間。暖跑 944 個命中 873；沒中的 66 個是上次沒編過的位址、5 個區塊集合不同。
- 改動：`TCACHE_VERSION`＝手動代號＋翻譯器三個模組原始碼的雜湊，程式一改就自動失效（改註解也會）；登錄表所有 `loop` 項目的開關自動入鍵（`opt.loopKey()`）；`SAMPLER_COMPILE_LOG=1` 把逐次編譯事件寫進 `result.json` 的 `compileLog`；產品端預載後背景先編好模組（只動 `worker_entry.js` 建立快取的那一處；`msg.tcachePrecompile=false` 關、`msg.tcachePrecompileBytes` 改上限，預設 256 MB）。測試 `x86_jit_tcache_key_test.js`。
- `x86_subset_test.js` 原本一開頭就誤判中止，後面（含快取）都沒跑；修好後 2705 項通過。
- 舊有失敗、未處理：`seg_movx16_diff_test`、`vma_diff_test`（`b247c8565` 就失敗）。缺測試用 DLL 沒跑：`x86_accel_diff_test`、`x86_accel_f64_diff_test`、`x86_alpha_loop_diff_test`。

**大戰純特效段**（i5-2320、GT 720、離線軟體光柵；翻譯器基礎 `b247c8565`，翻譯器檔案與 v839 相同；`out/tc-*`；預先編譯上限 256 MB）：

| 組別 | 編譯毫秒/格 | 整格毫秒 |
|---|---|---|
| 沒有快取（`tc-cold`、`tc-off3`） | 20.0、16.8 | 142.4、133.2 |
| 有快取（`tc-warm1`、`tc-on2`） | 7.1、8.2 | 145.6、173.2 |
| 有快取加預先編譯（`tc-p1`、`tc-p2`） | 3.5、2.5 | 141.4、132.6 |

- 編譯確定變少；**整格看不出變快，原因未查**。`tc-off2`（44.1、329.4）作廢：另一個 electron 占 137～302% 處理器。
- `tc-off3` 前段與單元測試重疊，全程編譯總秒數不採用。
- 停頓：離線開機後最長 3～5 秒；沒有快取時編譯占 18～36%，有快取 2～7%。**桌面換場景約 7 秒的組成未量。**

**產品路徑**（無視窗 Chrome、真 IndexedDB、先放大戰 7501 條、跑立方體 22 秒）：強制結束 Worker 後快取仍在。渲染程序工作集峰值：不開 1149 MB；上限 64 MB 1142、1215 MB；上限 256 MB 1209、1193 MB（另一輪不開是冷跑 1056 MB，不能比）。首格：不開 3217；64 MB 3219、3188；256 MB 3159、3144 毫秒，沒有延後。64 MB 在第 2.6～11 秒背景編完；256 MB 的完成時刻未量（22 秒內編完約 97%）。立方體編譯：不開 1241，開 776～913 毫秒。預載完成（約 2.3 秒）前開機那段仍會沒命中約 200 個。大戰在瀏覽器裡的記憶體未量。

**回歸**（v839 基礎，第一輪沒有快取、第二輪有快取加預先編譯；都跑滿時間、沒有當機紀錄）：
- WinQuake：忙碌 53.2、49.5 秒；未見過的畫面 16、4 個（各 96、111 種；舊 36 輪彼此最多 11 個）。沒有快取那輪偏多，未查。
- 立方體：忙碌 9.0、8.0 秒；畫面依時間變化，每輪都有約四百多個新雜湊，雜湊不能當判準。
- Diablo：**已知問題，只驗到開場影片**：兩輪都在標題停在 `unsupported opcode 0xd6`（字型對應，w9 已修、待併入），畫面全部見過。主選單與城鎮未驗。

**待辦（依序）**
1. 領導併入 w9 的 Diablo 修正後，接上新主線，用 `reg.sh` 驗 Diablo 到主選單與城鎮（沒有快取、有快取加預先編譯各一次），看結束原因與忙碌時間。
2. 查整格為何沒跟著變快、桌面換場景 7 秒的組成（產品端要能印出停頓期間的編譯毫秒）。
3. 9.29 待辦第 2 項（分派器進入 2629 次/格、比對與浮點鏡像、直譯）、第 3 項。

**使用者原話**：同 9.29，全部仍有效。（經領導，2026-12-25）量測要搶模擬鎖、新舊交替各兩次；不開看得見的視窗、不發布、不碰公開資產倉庫；音訊段不要改；回歸要檢查結束原因與忙碌時間，提早停住就算失敗。

**交接程序**：脈絡到 30% 時寫下一節、提交推送、送領導 `HANDOFF READY`。

**捷徑與撞牆**
- 腳本在側記夾 `wine-w22-scripts/`（路徑指向 `995316062707` 暫存區，照抄改路徑）：`tcrun.sh <名> <快取目錄或 none>` 跑大戰、`clog.py <名> [對照]` 編譯歸因、`stall.py` 停頓、`mem.sh`＋`idb_srv2.js` 產品路徑、`reg.sh`＋`regsum.py` 回歸。
- 量測中不能改 `x86_jit.js`、`x86_subset.js`、`wasm_emit.js`：版本會變，預載對不上。
- 開工先 `git rev-parse HEAD`：這一棒把遠端版本當成本機版本，基礎寫錯過。
- electron 當 node 用時不印主控台，要寫檔。不要對 `floating-assistant.js` 做正規式搜尋。單元測試別和排隊中的量測重疊。

### 9.31 接手點（2026-12-25，第二十三棒交接；比 9.30 新，最新）

**開場白（給下一棒）**：ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。在 `D:\Downloads\muse-wine-worker`、分支 `claude/wine-frame-time`（遠端 `github`，已併 v840）。先讀本節、9.30、9.29、9.28。第一則回覆一行確認讀過與第一項。以 worker 身分執行 `low-context-long-run`。

**概況**：分帳工具與分帳表完成（量測工具提交 `2203e8479`）；浮點鏡像改動量不出改善，已退回；Diablo 驗收由領導做完（v840），不用再做。發布由領導做。

**大戰特效段分帳**（i5-2320、GT 720；`gfx-idiom/gl-run` 隱藏視窗，`WINE_RASTER_GL=lazy`、協作執行緒開、翻譯器開；量測基礎 `0afdec1be`，v840 併入前；毫秒/格；取樣間隔 1 毫秒；有快取＝翻譯快取加預先編譯 256 MB）

| 類別 | 沒有快取（`ft-cold2`，297 格） | 有快取（`ft-warm2`，379 格） |
|---|---|---|
| 翻譯後程式碼 | 29.52 | 24.19 |
| 直譯 | 2.66 | 1.95 |
| 編譯 | 11.32 | 1.18 |
| 系統呼叫 | 4.06 | 3.64 |
| 分派器進出：浮點鏡像與內容比對 | 5.02 | 4.08 |
| 分派器進出：主迴圈 | 3.89 | 3.35 |
| 等待與睡眠 | 8.36 | 7.03 |
| 繪圖提交 | 6.99 | 6.63 |
| 頁面呈現 | 0.07 | 0.09 |
| 垃圾回收 | 3.08 | 0.27 |
| 量測工具自己（產品沒有） | 4.62 | 2.13 |
| 其他宿主呼叫、腳本之外 | 1.22 | 0.87 |
| 合計 | 80.81 | 55.41 |
| 整格牆鐘（客體時鐘） | 82.3（差 1.46） | 55.3（差 -0.15） |

- 頁面呈現在本工具只有取走畫布點陣圖，產品頁面端的貼圖不在內。
- **有快取加預先編譯確實讓整格變快**（交替各兩次）：沒有快取 101.8、82.3；有快取 60.6、55.3 毫秒/格；編譯計時 17.3、14.2 對 3.4、1.8。整格差距大於編譯差距：翻譯碼、垃圾回收、等待也一起變少，原因未查。
- 9.30 的軟體光柵路徑為何整格沒變：本棒沒量軟體路徑，未查。
- 同一版本有快取的另外四輪（`ab-*`）：56.7、54.5、55.0、50.9 毫秒/格（約每秒 18～20 格）。

**換場景慢段**（第 324～340 秒，共 16 秒；是否為場景切換未逐格確認）

| 秒 | 沒有快取 `ft-cold` | 沒有快取 `ft-cold2` | 有快取 `ft-warm2` |
|---|---|---|---|
| 畫出格數 | 150 | 172 | 287 |
| 編譯 | 3.71 | 3.41 | 0.32 |
| 翻譯後程式碼 | 7.03 | 6.58 | 8.09 |
| 繪圖提交（其中貼圖） | 0.67（0.15） | 1.08（0.19） | 1.80（0.27） |
| 等待與睡眠 | 1.38 | 1.29 | 1.50 |
| 系統呼叫 | 0.86 | 0.78 | 1.03 |

- 檔案讀取與解壓在本工具量不出（遊戲檔先整包載入記憶體；解壓混在翻譯碼裡）。**桌面版約 7 秒停頓沒有重現，組成未量。**

**退回的改動**：`fpuMirrorIn` 只重建有變動的暫存器。大戰交替（舊、新、新、舊）整格 56.7、54.5、55.0、50.9；鏡像與比對那項舊 3.54、3.11，新 3.61、3.13 毫秒/格：沒有改善。不要再試同一做法。

**測試**：併 v840 後 `winewasm` 與 `wine-native` 的 84 支測試，有 18 支失敗（程式與主線只差兩個量測工具檔，未另在純主線上重跑）：`addrspace`、`linux_abi_m4`、`prot_off`、`prot`、`samples_fs`、`samples_glibc_dyn`、`samples_glibc`、`samples_pie`、`samples`、`seg_movx16_diff`、`shared_map`、`safety`、`timer`、`vma_diff`（以上結束碼 1）、`x86_accel_diff`、`x86_accel_f64_diff`、`x86_alpha_loop_diff`、`wine-native/abi_layout`（結束碼 2；`abi_layout` 是 `Response is not defined`，系統的 node 版本舊）。原因未逐一查。

**待辦（依序）**
1. 翻譯後程式碼最大（24 毫秒）：取樣器認不出 `js-to-wasm::i` 的區塊，要按函式歸屬用邊界計時版（9.28）。分派器進入次數、呼叫返回直接串接（`sub_573ae0`）。
2. 等待與睡眠 7 毫秒：查是遊戲自己限速還是協作執行緒讓出造成。
3. 內容比對 `validateBlock` 約 1.4 毫秒：`validateSkipped` 從未增加（唯讀碼頁快路徑沒生效），查 `smcProt` 在大戰為何不命中。
4. 桌面版 7 秒停頓：產品端（`fa` 掛載讀檔）要能印出停頓期間的讀檔與編譯毫秒。

**工作方式**（9.29 全部仍有效，另加）：呼叫 `wrap_up` 只填 `recap`，不填 `ask` 與 `actions`；有問題寫在最後訊息裡問領導，不跳卡片給使用者。量測單次盡量約一分鐘；大戰要跑滿，用背景執行。

**使用者原話**：同 9.29。2026-12-23：「接下來請持續完成，直到可以達到正常運作，順暢的目標。包括魔法少年、diablo , winquake, glquake, diablo 2, half life-uplink 要讓裡面認得d3d, opengl, 並讓不支援3d的，可以用ddraw/d2d的優化去改寫，來達到順暢繪圖的目標 要有錄影 要有進步的報告，每次進步都要commit, push, deploy 碰到reset limit必須寫好handoff, commit, push」。2026-12-25：「啟動接手」。

**交接程序**：脈絡到 30% 時寫下一節、提交推送、送領導 `HANDOFF READY`。

**捷徑與撞牆**
- 腳本在側記夾 `wine-w23-scripts/`（路徑指向 `244168537013` 暫存區）：`mkprof.sh` 建計時版、`glbattle.sh <名> <快取目錄|none> 470 [200,464]` 跑大戰、`lock.sh` 取鎖、`split.py <名> battle` 分帳、`split.py <名> stall 起,迄` 看一段、`seg2.py` 每格時間、`ab.sh`＋`abtab.py` 交替。
- 取樣窗要在程式結束前留幾秒（200～464），否則紀錄來不及寫。
- 大戰偶爾卡在讀取進度選單（`seg2.py` 丟例外），重跑即可。
- 顯示卡路徑的 `shot` 圖是黑的，要看 `out/<名>/gpu/`。
- 改翻譯器原始碼會讓快取版本失效，交替前要先暖一輪。
- 改 `fpuMirrorIn` 前注意：`x86_subset_test.js` 的 x87 差分會比對物件的 `m` 與 `mant24`。

## 9.32 進行中（2026-12-25）

守則（領導轉達使用者「甚至有時會有背景的find, grep」）：
1. 不准對整個版本庫、`.wine-work`、暫存區根目錄或整顆磁碟做遞迴 find／grep／du；位置從交接文件或程式碼路徑推出，搜尋限定明確的小資料夾並加檔名條件；追蹤中的檔案用 `git grep -- <路徑>`。
2. 搜尋不放背景、60 秒內逾時；逾時後確認子行程結束，只停自己開的。
3. 計時量測進行中不做任何搜尋。
4. 回合結束前用 Win32_Process 確認沒有留下自己的 find、grep、git 或測試行程（排隊腳本除外）。
5. 模擬鎖每輪取放（放鎖後停 25 秒）；計時的交替整組要在同樣背景條件下跑，並記每輪非自己行程的 CPU 負載。

已知：
- 主迴圈讓出由 `setTimeout(0)`（被夾到 4 毫秒以上）改 `MessageChannel`（`WINE_YIELD_MC=0` 可關回）：大戰顯示卡路徑、i5-2320＋GT720，關 59.9／72.0、開 52.9／57.3 毫秒/格，等待與睡眠 7.5／10.0 → 0.17／0.22。尚未提交，待 dia ft wq 回歸。
- 大戰腳本的第一個確定鍵在 22 秒，電腦忙時啟動設定畫面還沒出現，整輪停在設定畫面（`seg2.py` 報 max() 空序列）；重跑即可。

### 9.32 結果（2026-12-26，重開後整組重跑；**讓出改動已驗證**）

i5-2320＋GT 720，大戰顯示卡路徑、有翻譯快取，新舊交錯六輪（舊＝`WINE_YIELD_MC=0 SAMPLER_MOD_PRECOMPILE_CONC=4`）：

| 輪 | 毫秒/格 | 非自己負載 平均／最高 | 戰鬥每秒 PeekMessage | 啟動首格 秒 | 標題音樂 秒 | 換場景首格 秒 | 停頓≥1 秒（毫秒，不含啟動設定畫面等按鍵那次） |
|---|---|---|---|---|---|---|---|
| off1 | 50.9 | 38／65% | 32 | 16.2 | 68.2 | 204 | 2001、1215、1078 |
| on1 | 49.0 | 37／70% | 35 | 11.9 | 68.1 | 205 | 1642、1166 |
| on2 | 45.3 | 42／75% | 36 | 12.1 | 68.0 | 205 | 1698、1156、1008 |
| off2 | 55.7 | 36／69% | 30 | 13.5 | 68.7 | 206 | 1976、1799、1026 |
| off3 | 50.2 | 37／63% | 32 | 14.1 | 68.1 | 204 | 1921、1266 |
| on3 | 43.1 | 39／69% | 37 | 12.8 | 68.5 | 204 | 1630、1307、1015 |

- 平均：舊 52.3、新 45.8 毫秒/格（少約 12%）；新版每一輪都低於舊版每一輪。距 33 毫秒目標仍差約 13。
- `regress_games.sh fr24-yield3 dia ft wq`：三項全部通過。
- 停頓量測已能在量測工具輸出（顯示卡畫格也算）；停頓時的讀檔與編譯毫秒尚未分析（第 4 項未完）。
- 下一步：superblock 新舊交錯比較（`drive2.sh` 的 sb 段、`sbg.sh`），再做第 3、1、4 項。

### 9.32 superblock 新舊交錯比較（2026-12-26；**維持預設關閉**）

i5-2320＋GT 720，每組先暖快取再 關、開、開、關，開與關各一份翻譯快取。

| 大戰輪 | 毫秒/格 | 編譯 毫秒/格 | 非自己負載 平均／最高 |
|---|---|---|---|
| 關1 | 47.2 | 1.3 | 36／69% |
| 開1 | 54.2 | 2.3 | 46／99% |
| 開2 | 53.8 | 2.3 | 47／98% |
| 關2 | 42.5 | 1.2 | 36／68% |

- 大戰沒有增益（開平均 54.0、關平均 44.9）。開的輪次量到的非自己負載也較高（原因未查），幅度不能當準，但沒有任何一輪開優於關。
- WinQuake（60 秒畫格數；非自己負載 81–95%，只能參考）：關 130、157；開 106、118。
- Diablo（90 秒畫格數／忙碌秒）：關 1402／41.5、1406／41.8；開 1382／41.5、1379／41.1，差不多。wasm 42→61 MB、快取 29→45 MB；冷啟動編譯 4977→6095 毫秒。
- 全部健康檢查通過。
- 微基準（`sub_573ae0` 迴圈 157→64 奈秒/次）的好處在整場量不出來。「只對夠熱的迴圈開」沒有做（未量）。
- 腳本：`.wine-work/fr24-resume/drive7.sh`。

### 9.32 時間分帳更正與第 2、3、4 項（2026-12-26）

- `split.py` 原本把匿名的 `wasm-function[*]`（每個翻譯模組的本體）算進「分派器進出（主迴圈）」，已更正。新版大戰三輪（毫秒/格）：翻譯後程式碼 21.0–25.9、繪圖提交 6.1–6.5、浮點鏡像與比對 3.2–3.8、系統呼叫 3.2–3.6、主迴圈 2.8–3.2、量測工具 1.9–2.4、直譯 1.5–2.0、等待與睡眠 0.16–0.22。
- 第 2 項（等待 7 毫秒）：已解決（見上面讓出改動）。
- 第 3 項（`validateBlock`）：「`validateSkipped` 從未增加」不成立；240 秒一輪的量測版跳過約 730 萬次、實算約 100 萬次（約 88% 命中）。實算的 88% 是陷阱頁 `0x330000` 上 1 個位元組的小區塊，成本主要是呼叫本身而不是雜湊。沒有改。
- 第 4 項：停頓量測（產品端 env `WINE_STALL_LOG=1`，預設關）可用。量測工具裡大戰的停頓：啟動後 1.2–1.8 秒一次、換到大戰附近 1.6–2.0 秒一次，其中編譯 0.1–0.3 秒、讀檔 0（量測工具把檔案全載進記憶體）。其餘時間花在哪裡未查。桌面版約 7 秒的停頓未在桌面版量過。

### 9.32 第 1 項的遊戲內計數（2026-12-26）

計數版執行器（`.wine-work/fr24-resume/mkcnt.sh`、`drive9.sh`、`cnt.py`；`out/y9-cnt`），大戰顯示卡路徑 403 格，每格平均：
- 直接串接 50,671 次、串接落空 1,083 次、分派器進入 1,857 次。
- `sub_573ae0`：迴圈 7680 圈（每格正好跑一次）、呼叫 `0x574bb1` 7683 次、走存活路徑平均 23 次。
- 所以這個迴圈約 7680 × 143 奈秒 ≈ 1.1 毫秒/格。邊界計時表的 6.53 毫秒是**錯誤歸屬**：按分派器進入點計時，串接到的後繼區塊（含返回呼叫端之後的程式）都算在它名下。該表其他列也一樣，不能當各函式的自身時間。
- 換區塊成本上限（微基準 143→57 奈秒、每圈約 3 次換區塊，推得每次約 29 奈秒）：約 1.5 毫秒/格，含返回快取、間接呼叫、燃料檢查與暫存器寫回載入。只做「寫回改過的、載入會用的」估計省不到 0.5 毫秒，低於 1 毫秒門檻，不做。
- 第 3 項補量：量測工具原本沒輸出 `validateSkipped`（已補）；顯示卡路徑整輪 2410 萬次驗證跳過 1407 萬次（58%）。

### 9.32 暫停點（2026-12-26 約 05:52，領導要求一次只跑一條線）

本節的「邊界計時」函式排行（含 9.28 前 20 名、第 1 項前十名）全部作廢。

佇列已停、沒有留下行程或鎖。等領導通知再跑。

1. **保護檢查上限**（關 `pageProt`，只量測不進產品）：不完整，不下結論。已完成 `np-warm` 44.8（暖機，不列入）、`np-off1` 46.6、`np-on1` 45.0 毫秒/格；缺第二組。續跑整組重做（不與上述混用）：`bash .wine-work/fr24-resume/drive10r.sh`。上限 1 毫秒以上才做檢查合併（自我改寫與保護頁例外要差分測試）。
2. **熱區塊歸屬重做**（不含串接後繼）與每格客體指令數、每指令奈秒：`bash .wine-work/fr24-resume/drive11.sh`（量測版 `wine_worker_bc.js` 由 `mkbc.py` 產生，只做過語法檢查；自身時間用帶區塊名稱的新快取 `tc-nm`；分析腳本未寫）。附每區塊每格次數、指令數、奈秒/次，總和與 21–26 毫秒的差距寫明。最熱若是像素／混色迴圈，優先整個迴圈辨識後向量化或交顯示卡。
3. **第一次執行暖機太慢**（領導 2026-12-26；使用者原話「戰鬥這邊就頓一下頓一下  然後我聽到cpu風扇轉起來」）：同一測試頁無快取、有快取各三輪，記進戰鬥後前 40 秒畫格間隔（最長、第 95 百分位）與編譯、直譯、其他毫秒；先分出慢在哪再選做法。之後大戰比較一併報畫格間隔分布。

### 9.32 中斷點（2026-12-26，使用者重開機；歷史紀錄）

程式改動（本次提交）：
- `m0_run.js` `makeYielder`：MessageChannel 讓兩跳、間隔 20 毫秒（`WINE_YIELD_MC=0` 回到 setTimeout＋30 毫秒）。
- `web/worker_entry.js`：翻譯快取背景預編併發 4→16；停頓量測 `WINE_STALL_LOG`（執行過但還沒看到停頓輸出，未驗證）。
- `tools/yield_loop_test/`：`main.js` 讓出正確性測試、`tcache_bench.js` 預載與預編基準。

已量（i5-2320＋GT 720，大戰顯示卡路徑、有翻譯快取）：
- 正確性測試 5 次全過：10 毫秒間隔 3 秒 170–171 次（舊 128–149）、最長間隔 22–27（舊 60）、輸入延遲 20–24（舊 30–31）；資料庫回呼 1085–1233（舊 2034–2294）。
- 預編基準（3000 模組）：舊併發 4＝3.6–5.2 秒；新併發 4＝9.6–10.1、16＝2.85、32＝1.8 秒。
- 修正前版本（單跳、30 毫秒）四輪：舊 65.5／65.3、新 54.3／51.9 毫秒/格（負載 57–64%）。
- 修正後（本次提交的版本）只完成三輪，舊法僅一輪，不能下結論：

| 輪 | 毫秒/格 | 非自己負載 平均 | 每秒 PeekMessage | 啟動首格 | 標題音樂 | 停頓≥1 秒 |
|---|---|---|---|---|---|---|
| off1 | 57.1 | 42% | 29 | 12.8 | 68.2 | 0 |
| on1 | 51.6 | 57% | 33 | 19.6 | 68.6 | 0 |
| on2 | 54.4 | 56% | 31 | 15.5 | 68.6 | 0 |

off2 中斷作廢。還缺：off2、off3、on3、`dia ft wq` 回歸（未修正版跑過一次三項通過，修正版未跑）。通過後單獨回報領導，之後才做 superblock（`drive2.sh` 的 sb 段）與第 1、3、4 項。

續跑（版本庫根目錄，等領導通知；重開後背景負載不同，建議六輪整組重跑）：

    bash .wine-work/fr24-resume/drive6.sh    # 整組六輪＋回歸
    bash .wine-work/fr24-resume/drive6r.sh   # 只補 off2、off3、on3＋回歸

腳本依賴 `.wine-work/games`、`.wine-work/assets`、`.wine-work/tc-y`（不提交）。停佇列時先停自己開的 electron（用輸出名認）再放 `SIM.lock`；TaskStop 不會觸發 trap。

### 9.19 聲音統計行預設關、計時規則（2026-12-26）

- `PCM_AUDIO`／`CD_AUDIO` 統計行只在 `WINE_AUDIO_STATS=1` 時計算與輸出；錯誤一律印。`x86_sampler.js` 自動開（設 `0` 可關）；`page-run` 走產品路徑，要看就在 `XENV` 給 `{"WINE_AUDIO_STATS":"1"}`。
- 頁面負擔量法：`page-run` 加 `TERMUI=1 NOREC=1`（真的 xterm、離屏繪製、不錄影），結果在 `ev.json` 的 `load`（長任務、計時器延遲、畫格時間）與 `cpu`（主執行緒累計秒數）。隱藏視窗不加離屏時每秒只重畫 1～2 次，量不到終端機負擔。
- GLQuake 展示 120 秒、新舊交錯各三輪（舊 → 新）：長任務總時間 23.7～28.7 → 0.05～0.22 秒；主執行緒忙碌 40～44% → 22～26%；畫格間隔第 95 百分位 361～501 → 265～308 毫秒；最長間隔與每秒格數分不出差別。魔法少年戰鬥未量。
- **計時一律經 `wine-native/tools/sim_gate.py`**（共用複本 `.wine-work/tools/sim_gate.py`）：等閒置、避開每日股市更新（06:00、11:30、13:35、18:00；以 `run_daily_update.py` 行程結束後再等 60 秒為準，06:00 那次實測約 21 分鐘）、取鎖、記錄自己與其他程式的負載、判定作廢（結束碼 3 就重跑）。只檢查，絕不停止或延後使用者的排程。
- 計時規則（使用者 2026-12-26：「我想要讓電腦輕鬆一點是因為出來的數據這樣才正確」）：一次只跑一條線、一次一件重工作、每輪之間休息 60 秒；計時中不建置、不比圖、不搜尋、不跑 git；計時輪不錄影不截圖；新舊交錯各至少三輪、每輪都報，兩組範圍重疊就寫「分不出差別」。

### 9.20 Direct3D 8／9 改由顯示卡畫（2026-12-26）

- 客體端 `wine-native/tools/d3d-common/d3d_gpu.inc`（`d3d8.dll`、`d3d9.dll` 共用，版次 2），宿主端 `gfx-idiom/d3d_forward.js`，掛在 OpenGL 的 `gl_forward.js` 上，換頁走同一條直接顯示。關閉：`WINE_GL_GPU=0`（回到軟體畫法）、`WINE_GL_DIRECT=0`（只關直接顯示）。
- 每秒格數（第 10～30 秒，新舊交錯各三輪，全部有效）：`cube8` 0.90／1.00／1.00 → 417／417／436；`cube9` 0.95／0.90／0.75 → 423／414／426。原本約 97% 的時間在轉接層的軟體畫法。
- **上一行「每秒格數」的定義**：頁面每收到並處理一則畫面訊息（`gui_bitmap`／`gui_frame`），`page-run` 的 `present` 就把它畫到頁面畫布並記一次時間，數的是這個次數（`ev.json` 的 `load.frames`，取第 10～30 秒除以 20），**不是螢幕實際更新的格數**。同樣六輪裡：程式自己在主控台印的格數平均每秒 469～502；頁面畫面更新（`requestAnimationFrame`，整輪平均）只有每秒 28～33 次，舊版是 57～58 次。所以使用者看得到的上限是頁面更新率，417～436 只能說明繪圖路徑的產能，對外說明不要用。這種量法是離屏、開著終端機（`TERMUI=1 NOREC=1`），頁面更新率變低是在這個條件下量到的，產品視窗未量。
- 原始輸出：`.wine-work/out/c8-o1…o3、c8-n1…n3、c9-o1…o3、c9-n1…n3/ev.json`（o＝舊、n＝新；`term` 內有程式自報的 `FPS` 行）；彙整紀錄與負載在當時的暫存區 `E:/Temp/claude/s/035578681886/scratchpad/cq.log` 與 `<名>.load.json`（不在版本庫）。
- 畫面驗證：`tools/d3d-common/` 的 `scene_test.c`（25 個場景）、`build_scene_test.py`、`run_reference.py`（在 Windows 的真 Direct3D 上產生標準答案，隱藏視窗）、`cmp_scenes.py`。兩版與真 Direct3D 比：多數場景不同像素在 0.13% 以下；聚光燈 3.4%（色差小）、壓縮貼圖 1.8%（最多差 3）、樣板 0.95%、鎖背景緩衝 0.5%（取樣落在分界）；調色盤貼圖那格這張顯示卡不支援，沒有標準答案。
- 同時修好：D3D9 `GetBackBuffer`、交換鏈 `Present`、`DrawIndexedPrimitive` 少收參數（堆疊錯位會當掉）；D3D8 `GetDeviceCaps` 寫出界；貼圖格式與列距；主控台類型程式的 `GetTickCount` 整場是 0（`m0_run.js`）。
- 還沒做：著色器程式（VS／PS）不執行；列舉顯示模式只有 640x480；16 位元背景緩衝以 32 位元存；子視窗與主控台類型的程式換頁仍走讀回；`ddraw` 的 Direct3D 7 沒有半像素位移。
- 擷取錄影格不要用 `ffmpeg -sseof`（錄影檔沒有索引，會取到開頭空白），用 `-vf fps=N` 逐格抽。
- 回歸 `wq` 的畫格比對有兩組會交替出現的結果（第 63 格 `902025b5`／`6963b3b5`，另有 `7e578265`），新舊執行器都會：遇到「不同」先各重跑一次，看不在基準裡的格是不是這兩個。

### 9.33 主迴圈在哪裡讓出（2026-12-26，修 Diablo II 選單停畫）

- 現象：不帶參數的 Diablo II，標題與選人畫面在輸入後幾秒就不再重畫，音樂照播；舊版本（v838 起查到）都有。
- 原因：遊戲主迴圈（`D2Win.dll` 0x6f8f8980）一圈取兩次 `GetTickCount`，第一次算差、第二次當下一圈的基準。我們固定每 500 道指令停一次、停下才推進時間，停點和這個迴圈對上節拍，永遠落在兩次讀取之間，算出來的經過時間都是 0。
- 修法：規則在 `wine-native/slice_cut.js`，`m0_run.js` 即時執行的迴圈使用。
  - 每 1 毫秒（`CUT_MS`）想停一次，停在主執行緒下一次最外層系統呼叫返回處，時間的跳動因此落在系統呼叫裡。
  - **已經 10 毫秒（`WAIT_MS`）沒有系統呼叫就照舊在切片用完處停**（同樣約每 1 毫秒）；切片長短每次不同，避免固定停在同一處。
  - 無論如何 40 毫秒（`MAX_MS`）內一定停。停下時跑其他執行緒（原本的 40 毫秒節流不變），滿 20 毫秒才讓出事件迴圈並推進時間（不變）。
- 單元測試 `slice_cut.test.js`：純運算、只讀時間、一圈讀兩次時間（有、無系統呼叫，25 種起始位置）、巢狀回呼、系統呼叫很少；舊規則在測試裡重現出 2000 毫秒全看不到。
- 實測小程式（純運算 9 億圈、只讀 `GetTickCount`、只讀 `QueryPerformanceCounter`、一圈讀兩次）：時間推進次數、另一條執行緒醒來次數、按鍵送達，新舊相同。完全沒有系統呼叫又一圈讀兩次時間的，仍會漏約三成（新舊相同：讀時間本身就佔迴圈的一大部分）。
- **`CUT_MS` 為什麼是 1**：第一版用 5。音樂補料的執行緒滿 40 毫秒才輪到，要再等下一個停點就變成 40～45 毫秒（推定），補料次數少約 3%，進大戰時緩衝變薄：舊版 8 輪最低 0.021～0.201 秒，5 毫秒版 8 輪最低 -0.126～0.132 秒（一輪播空）。改 1 毫秒後的重測在使用者要求下中止，當時未驗收；音樂延遲後來已量，見 9.35。
- 「開場到大戰」新舊各五輪（5 毫秒版）：全部成功，都在 419～423 秒進特效段。先前有一輪新版沒等到特效段，輸出被重跑覆蓋，原因無法查證；改動前別的工作階段留下的 36 輪也有 4 輪沒進大戰、1 輪拖到 462 秒。
- 九項回歸（5 毫秒版）健康檢查全過。`wq`、`glq` 的畫格比對不適用：虛擬時鐘隨查時間次數前進，這次改變了次數。
- **以下是 5 毫秒版的結果**（新舊交錯各三輪，`sim_gate.py`，全部有效）：
  - Diablo II 標題：幾秒後 0 格 → 持續每秒約 25 格。
  - 魔法少年大戰，毫秒/格：舊 43.1／43.7／41.8，新 43.1／44.0／42.8；間隔第 95 百分位 舊 144.6／135.0／119.0，新 153.5／146.4／124.4；最長 舊 500／722／577，新 443／628／715。範圍重疊，分不出差別。
  - 大戰整輪的音樂：四段長度新舊相同，沒有播空。進大戰的載入瞬間（約 331 秒）緩衝剩不到 0.05 秒：舊版三輪中一輪（最低 0.021 秒）、新版兩輪（最低 0.004 秒），樣本少，分不出差別。
  - GLQuake 展示 120 秒，每秒處理畫面訊息：舊 9.97／9.79／10.32，新 10.68／10.76／10.93；間隔第 95 百分位 舊 277／298／273，新 265／252／255 毫秒；最長 舊 7010／6523／6705，新 6269／6595／6762（載入段）。聲音佇列每秒取樣最低 舊 0.273／0.127／0.277，新 0.237／0.146／0.318 秒，沒有播空。

### 9.34 中斷點：Glide 直接顯示、Diablo II 三種模式（2026-12-26 13 時）

使用者 2026-12-26：「我們重測的時間成本太大，先來試試wine的checkpoint跟api call dumps」。計時與重測全部停下；存檔功能由 w23 做，期間不改 `m0_run.js`、`wsrv_host.js`、`unix_host.js`。

**已做（原始碼已提交，未重建產物、未驗收）**
- 9.33 停畫修正（1 毫秒停點）。
- Glide 換頁直接顯示（`glide3x.dll` 版次 2、`glide_forward.js` 的 `WINPOS`）：換頁前送出視窗位置，畫布直接交給頁面，不讀回客體；前 10 格與 GDI 更新後照舊讀回。`-3dfx -w` 走完標題、野蠻人、營地走動，7092 格直接顯示，截圖正確。**沒做**：24 項像素驗收用新版重跑、新舊速度比較、上傳 `glide3x.dll`。

**剩下的驗收（存檔做好後改用存檔起跑，不必每輪從開場）**
1. 1 毫秒停點版：Diablo II 標題要持續每秒約 25 格（5 毫秒版已證實；1 毫秒版那輪停在片頭，沒走到標題）；九項回歸；大戰新舊交錯各三輪，每格毫秒與間隔不變差；進大戰（約 331 秒）音樂緩衝最低值不低於舊版（0.021～0.201 秒），補料次數回到約 4310 次（5 毫秒版約 4180）；GLQuake 新舊各三輪。
2. Glide：`glide` 項 24 項、直接顯示對讀回的速度（營地段）。
3. Diablo II 三種模式（無參數、`-3dfx -w`、`-d3d`）同一版、同一組按鍵：交錯各三輪計時（每秒格數、間隔中位／第 95 百分位／最長），各錄一段含聲音影片（標題、野蠻人、營地走動），確認選野蠻人的吼聲（Glide 模式點選瞬間起有 5.79 秒 22050 Hz 立體聲串流、峰值 32767，未和原音比對）。
4. 停畫修正與 Glide 通過後重建產物。

**`-d3d`**：已可用，見 9.35。

**Glide 偏色**：已修，見 9.35。

**頁面更新次數**（對使用者說的「頓一下」）：cube8／cube9 直接顯示後，程式每秒送 400 多張，頁面更新從每秒 57～58 次降到 28～33 次（離屏、開終端機；產品視窗未量）。
1. 先驗證是不是頁面每張都處理、把主執行緒塞滿（假設，未證實）。
2. 成立的話：頁面每次更新只畫最新一張，其餘丟掉並釋放；或換頁等頁面取走上一張。不得增加慢速遊戲的延遲，不影響 ddraw、OpenGL。
3. 驗收：用產品視窗大小，新舊交錯各三輪，頁面更新回到舊版水準，並列間隔分布；GLQuake 不退步。

**捷徑**：腳本在共用筆記夾 `wine-w9-shim/scripts-d2-ft/`（路徑指向暫存區 `035578681886`，要改）。`d2full.sh <名> <執行器> <sw|3dfx|d3d> [截圖秒] [秒數]` 走到營地；`ftb/bq.py` 大戰計時、`ftb/sum.py` 間隔與音樂、`ftb/reach.py` 開場到大戰；`spin.c` 忙碌迴圈。`glide3x.dll` 版次 2 在 `wine-w9-shim/glide3x-rev2/`。

**撞牆**：失敗輪的輸出會被重跑覆蓋，要另存。Python 直接呼叫 `bash` 會找到 WSL 的版本，要寫 Git 的完整路徑。片頭長短會變，固定秒數的 Esc 不一定跳得過，要多留時間。`raster_host.test.js` 要約 90 秒。

### 9.35 Diablo II `-d3d` 可用、停畫修正的音樂延遲（2026-12-26 下午）

**`-d3d`（`e16880827`、`4eeba5378`，只有原始碼，未重建產物）**
- 登錄檔：`game_defaults.js` 補 `VideoConfig` 的 `DeviceName` 與 `dwFlags`＝0x11（位元 0 用主要顯示卡、位元 4 伽瑪控制）。只補缺值，使用者保存的變更之後才套，優先。
- 貼圖不再多配 256KB（`surf_guard`），否則塞滿位址區，Wine 的虛擬記憶體檢查會中止程式。
- 伽瑪：`IDirectDrawGammaControl` 的表由 `SRAP` 的第 11 個參數交給 `raster_webgl.js`，換頁時查表；讀回路徑由轉接層查表。8 位元色盤畫面不套。石框平均亮度：無參數 183、修正前 135、修正後 183。
- `ddraw.dll` 版次 21（149003 位元組，md5 `5b8e51c79babb9e045fc3e0b5c9dcbaf`）在共用筆記夾 `wine-w9-shim/ddraw-rev21/`。**未量**：發行版檔案本身跑遊戲（探路用診斷版）、讀回路徑套伽瑪的畫面。

**停畫修正（1 毫秒停點）多造成多少音樂延遲**：同一輪內記下舊規則會停的時刻與實際停的時刻，相減（`ftb/late-new2.js`、`late4.py`）。
- 整輪 2501 次平均多 1.44 毫秒，20 毫秒以上 4 次（最大 64）；進大戰載入與之後 289 次平均多 2.44。
- 載入段最嚴重的 14 次（92～206 毫秒）修正多造成的都是 0：單一切片（額度 500 道指令）自己就跑這麼久，新舊版都攔不住。有記到的翻譯時間約佔 17%，其餘原因未查；範圍較可能是 `FT.exe` 的 `0x4144xx`～`0x415269`。屬翻譯器線，一頁紀錄在共用筆記夾 `wine-w9-shim/LOAD-LONG-SLICE.md`。
- 音樂緩衝最低 0.093 秒（只有一輪有效）。

**Glide 偏色（已修）**：Diablo II 開 RGBA 視窗；這個格式只管常數色、清除色、霧與色鍵，頂點的 `PARGB` 固定是 ARGB。`glide_forward.js` 原本把 RGBA 也套到頂點色，圖示 `0xFFFF4C4C` 變黃、場景 `0xFF828282` 偏紅。
- `glide_test.c` 加三項（RGBA 視窗的清除色、頂點色、常數色），27 項全過（`glide3x.dll` 版次 2）。
- 營地圖示平均色：無參數 122/46/33、修正前 120/105/47、修正後 117/52/47。
- Glide 暗部較亮、亮部較低是**遊戲本來的設計，不改**：`D2Direct3D.dll` 的對比預設寫死 100、`D2Glide.dll` 是 0。遊戲的曲線是 `(1-c/100)·255·(x/255)^(1/γ) + (c/100)·min(x·γ,255)`；Glide 實際只收到 `guGammaCorrectionRGB(1.55)`，整輪沒呼叫 `grLoadGammaTable`。用 c＝100 推算和 Direct3D 畫面平均差 4.4 階；和無參數模式對不準（平均差約 19，兩張截圖天氣不同，256 色）。
- 規格與公開的 Voodoo2 驅動原始碼：伽瑪表 `255·(x/255)^(1/γ)`，每次設定取代整張表，和我們相同；手冊寫明 `PARGB` 是「Packed ARGB」。驅動的 Glide 3 開窗預設 γ＝1.3，我們是 1.0，只影響從不設定伽瑪的程式，**未改**（手邊沒有這種遊戲可驗）。

**未解**
- 1 毫秒版有一輪「上」鍵多跳一格（按 0.32 秒）。之後在標題選單新舊版各按 10 次（0.28～0.32 秒），兩版都 0 次多跳；沒重現，原因未知。
- 有一輪 Wine 伺服程式載入卡約 77 秒（平常最多約 4 秒），期間處理器幾乎閒置，原因未查。

**撞牆**
- 頁面量測（`page-run`）只保存開頭是 `COOP` 的背景執行緒訊息（寫到 `coop.txt`），其他標籤會丟掉。
- 固定時間的按鍵遇到機器忙就會錯過（啟動視窗、選角畫面都發生過）；要改成等視窗或畫面出現再送。
- 跨輪比延遲受機器負載影響太大，能在同一輪內對照就不要各跑一輪。
- 選角畫面再點一次已選的角色會取消選取；走到營地的按鍵用 `d2slow.sh`（75、96 秒各點一次）。

### 9.36 伽瑪預設、黑底、選單大小、載入顏色（2026-12-26 傍晚）

已提交（原始碼，未重建產物；轉接層檔與檢查碼在筆記夾 `wine-w9-shim/ddraw-rev22/`、`glide3x-rev3/`）：
- Glide 開窗預設伽瑪 1.3；開窗成功先貼黑底（glide3x 版次 3）。`glide_test` 29 項全過，營地亮度不變。
- ddraw 版次 22：全螢幕獨占切換模式時撐大比模式小的視窗（`grow_main_to_mode`），之後跟著模式走；上次切換後大小變過的視窗不再動。限制：程式第一次切換之前就被使用者拉小的視窗分不出來，仍會被撐大。
- ddraw 版次 22：會換頁的 8 位元主畫面，色盤內容改變就立刻重貼（`palette_changed`）。Diablo II 是先換頁再換色盤，之前載入圖示一直用舊色盤。
- 驗收：`regress_games.sh` 新增 `ddmode` 項（`ddraw_mode_test.c`，要先把 exe 放到 `games/ddmode/`），版次 22 八項全過、版次 21 失敗三項。

換色盤成本（640x480，各一輪）：連換 60 次每次 6.3～8.7 毫秒，第一組含編譯 13.5；版次 21 為 0.9～3.2（不重貼）；內容沒變 1.6；單次換頁 7.2。Diablo II 無參數走到營地 219 秒只發生 8～15 次；Diablo 1 開頭 40 秒與魔法少年 75 秒都是 0 次。

**撞牆**
- 執行中的 bash 腳本不能改：`regress_games.sh` 正在跑時被我改了，尾端報語法錯。

### 9.37 頁面更新診斷（2026-12-26 18 時，未改產品）

立方體 8、9（顯示卡直接顯示），每種三輪交錯，取第 15～28 秒。`PRESENT` 選項在 `page-run`；`pres.sh` 在暫存區。
| 頁面處理方式 | 送來張數／秒 | 頁面更新／秒 | 主執行緒 |
|---|---|---|---|
| 每張都畫（現況） | 424～479 | 10.3～21.1 | 13～20% |
| 每次更新只畫最新一張 | 432～469 | 59.5～59.8 | 20～25% |
| 收到就丟（對照） | 573～589 | 59.8～59.9 | 17% |

- 結論：拖慢更新的是「每張都畫」，不是訊息量。`floating-assistant.js` 的 `guiQueueBitmap` 只在前一張還沒處理完才合併，每則訊息各自處理完，所以幾乎不合併。
- 限制：畫到畫布這一步是量測頁自己的（一次 `drawImage`），不是產品的視窗主機；在真的桌面版裡改善多少未量。先前記的每秒 28～33 次是另一次量測，條件不同，不直接相比。
- 建議改法（待領導決定）：`guiQueueBitmap` 改成每個視窗保留最新一張，等 `requestAnimationFrame` 才畫；頁面隱藏時沒有更新，要改用計時器；GDI 畫面、視窗開關與大小變動之前先把待畫的那張畫完，維持先後順序；流量確認在丟棄或畫完時回報。

影片：`diablo2-noargs-20261226.webm`、`diablo2-3dfx-20261226.webm` 已換成版次 22／版次 3 的乾淨版，舊檔加 `-old`。

（9.37 的建議已做成產品原始碼：`0bb82453a`，`_wineFrameGate`。計時還沒補完。）

### 9.38 狀態存檔：標題列按鈕與 `winestate` 指令（2026-12-26 晚，頁面端，未接真的執行器）
- 程式在 `web/state_ui.js`（改完跑 `tools/embed_state_ui.py` 重新內嵌）：`createJobs` 是一個執行中程式的存讀檔工作（送訊息、對編號、逾時、縮圖、啟動方式），標題列按鈕（`create`）與終端機指令（`command`）共用同一個，所以同時只做一件，進度兩邊都看得到。
- `_terminalRunPe` 把每個執行中的程式登記在 `this._wineProcs`（視窗與主控台都登記）。同一頁的任何終端機都能用 `winestate ps／save／load` 操作；另一個瀏覽器分頁或另一個桌面版視窗是不同頁面，看不到。
- 指令：`ps`、`save [編號] <名稱>`、`load [編號] <名稱>`、`run <名稱>`、`list`、`rm <名稱>`。自己決定的細節：同名存檔要 `--force` 才覆寫；`rm` 會先問，不能問的場合（複合指令、AI 呼叫）要 `--yes`；不同程式有同名存檔時用 `程式指紋/名稱`；`run` 讀不到就停掉程式並回 1，讀到了就傳回程式自己的結束碼。
- 存放位置照執行器：瀏覽器私有檔案系統最上層的 `wine-states/<程式指紋>/`，和終端機檔案放哪裡無關。頁面在存完後補兩個檔：`<名稱>.jpg`（縮圖）、`<名稱>.start`（`{v:1, path, args, cwd}`，`winestate run` 用）。原本的 `run.states` 分區已拿掉。
- 送出要求後每 300 毫秒對主視窗送一筆 WM_NULL，直到收到 `busy`、`done` 或 `error`（程式停在等訊息時執行器收不到要求）。
- 主控台程式：執行器目前不送 `ready`，所以 `ps` 看得到、存讀檔會說明不能用。執行器開始送之後不必改頁面。
- 驗收：`tools/state-ui`（假執行器，真的 `_terminalRunPe`）、`web/state_ui.test.js`。
- 還沒做：接真的執行器、快捷鍵（等使用者決定）、`run` 不記終端機 `export` 的 `WINE_*` 設定。

### 9.39 狀態存檔整合：真介面＋真執行器（2026-12-26 深夜）
- 已併入 `claude/wine-savestate-9501f8`（到 `d47df30e3`）。唯一衝突是測試頁 `page-run/main.js`，兩邊功能都保留。
- 驗收工具：`page-run` 加 `SCN=步驟檔`（`tools/page-run/scenario.js`，要同時設 `HOST=real`）：真的滑鼠點標題列按鈕、第二個終端機下 `winestate`、量讀檔時間線、比對畫面指紋。關掉重開用同一個 `PORT` 與 `UDD`。
- 做法重點：讀檔後第一張新畫面的指紋和存檔那一刻完全相同（立方體差 0.0；三條路都是：同視窗讀、`winestate run`、關掉重開）。
- **讀檔遮罩**：執行器開始讀就用那份存檔的縮圖加「讀檔中…」蓋住畫布，讀完後第一張新畫面真的畫出來才拿掉（最長 20 秒）。滑鼠鍵盤照樣進遊戲。
- 整合時修的三個問題：
  - 標題列按鈕在 GLQuake 不見：第一個視窗（啟動畫面）關掉後沒有人接手當主視窗。現在由還開著的最大視窗接手。
  - 程式在「關閉視窗」的回呼裡直接結束自己時，執行器報錯、結束碼 1（WinQuake 按 ×）。和存檔無關，原本就有，關閉鈕修好後才碰得到。`m0_run.js` 的 `keUserCallback` 已補。
  - `winestate run` 的視窗標題變成整條路徑；改成和原本啟動時一樣只有檔名。
- 重建產物要先補兩個子模組（`renderer/src/gpgpu`、`renderer/src/studio-lib`，從本機別的工作樹複製同一個提交即可）；電腦忙時打包可能超過五分鐘，時限要給夠。
- 驗收結果（真介面、真執行器；同視窗存讀、`winestate` 六個指令、關掉重開再讀、刪除；讀檔後的畫面、按鍵或滑鼠、聲音音量）：立方體、WinQuake、GLQuake、Diablo II 無參數、`-d3d`、`-3dfx`、魔法少年戰場全部通過（立方體沒有聲音與按鍵可驗）。Diablo II 與魔法少年用開發書籤當起點。驗收時電腦有其他程式在忙，停頓秒數不能當效能數字。聲音只看錄影音量，沒有人耳聽過。
- 看到但和存檔無關：Diablo II `-d3d` 夜晚地面有斜條紋（未處理）。GLQuake 啟動的前幾秒，按鈕在被遊戲視窗蓋住的啟動小視窗上，它關掉後才移到遊戲視窗。

### 9.40 內建主控台視窗（2026-12-27，設計見 DESIGN.TODO.wine-console.md 步驟 1～3）
- **可行，做法比設計少一層**：伺服端（`wsrv.wasm`）本來就帶主控台裝置，等待、複製代碼、關閉、佇列都是真的。宿主只扮演 `conhost`：kernelbase 要啟動 `conhost.exe` 時攔下 `NtCreateUserProcess`，留一份伺服端代碼；之後每處理完一個伺服端請求，就用 `get_next_console_request` 取出排隊的主控台請求、回答、交回。不需要第二個行程，也不用攔讀寫檔案的系統呼叫。
- 檔案：`console_core.js`（文字格、游標、整行編輯、所有請求）、`console_codec.js`（字碼頁）、`console_view.js`（畫圖）、`console_host.js`（接伺服端、按鍵、結束畫面）；接線在 `m0_run.js` 三處、`unix_host.js` dispatch 一處、`web/worker_entry.js`（`msg.console`、`withConsole`）、`floating-assistant.js` 的 `_terminalRunPe`（`conWin`、`conInput`、`_wineConLinger`）。
- `hello.exe` 送出的請求：`GET_MODE`、`WRITE_CONSOLE`、`WRITE_FILE`；輸入程式另有 `READ_FILE`、`READ_CONSOLE`、`READ_INPUT`、`PEEK`、`GET_INPUT_COUNT`、`SET_MODE`。看請求：`LOG=1` 跑 `tools/con-run/run.js`。
- 什麼時候開視窗：終端機直接執行主控台程式（`wine a.exe`、`./a.exe`）。轉向、管線、`&&`／`||` 的一段、腳本、工具代跑時照舊走終端機文字。`export WINE_CONSOLE=0` 或設定 `terminal.wineConsole='text'` 一律走文字。視窗程式呼叫 `AllocConsole` 也會開，跟著程式一起關。
- 中文：每個 C 執行庫的 `printf` 會把位元組逐一放大成寬字元（C 語系），宿主還原成位元組再解。程式沒設字碼頁時，能解成 UTF-8 的當 UTF-8，否則用程式資源的語言或頁面語言的字碼頁。全形字佔兩格。
- 已知限制：Ctrl+C 直接結束程式（結束碼 0xC000013A），不會呼叫程式自己登記的處理函式；`GetConsoleWindow` 回 0；`Beep` 無聲；滑鼠事件、調整視窗大小、存讀檔是步驟 4、5。只寫西歐重音字母的 `WriteConsoleW` 會被當成位元組照字碼頁解。主控台視窗開著時不能存檔，會說明原因。
- 順帶修正：互動輸入 `wine a.exe > 檔案`、`>>`、`| 指令` 原本沒作用（符號變成程式的參數），現在可用（`_terminalWineOps`）。`<` 還不支援，會說明。
- 工具：`tools/app-run`（真桌面版，README 有用法）、`tools/con-run`（測試程式與不開瀏覽器的執行器；Node 16 配不出 2 GB 記憶體，要用 electron 當 node 跑）。
- 驗收（真桌面版，`tools/app-run` 的 `console.js`、`two.js`、`var.js`）：印字、顏色與中文、整行與單鍵輸入、等輸入時移動＋拖動＋按 ×、Ctrl+C、轉向／管線／串接／單獨轉向、`WINE_CONSOLE=0`、`AllocConsole` 全部通過；立方體的移動、拖動、按鍵、存檔後關閉，以及兩個終端機各開一個，和之前相同。沒有重驗遊戲，沒有計時。
- 後續（不是這次造成，v849 用同一支 `load.js` 也一樣）：重開程式後讀舊存檔，讀完按 × 要 3～8 秒以上才關；同一次執行裡存了再讀約 1.4 秒。原因未查；存讀檔期間輸入會不會漏掉也還沒查。
- 陷阱：驅動送 Ctrl 組合鍵要先送 `Control` 按下，再送帶 `control` 的字母；檔名不可以叫 `con.js`（Windows 保留的裝置名稱），git 開不了，Python 會卡死。

### 9.41 收尾：主控台視窗停在步驟 3（2026-12-27）
- **狀態**：步驟 1～3 完成並在真桌面版測過，程式與產物＝`389acc6d4`（已併入 v849 `447b33046`）。沒有做到一半的東西。沒驗：遊戲、`./程式.exe` 直接執行、計時。
- **可行性證據**：`tools/con-run/run.js` 以 `LOG=1` 跑 `hello.exe`，列出 `GET_MODE`、`WRITE_CONSOLE`、`WRITE_FILE` 全部由宿主回 0，結束碼 7；`input.exe` 的 `READ_FILE`、`READ_CONSOLE`、`READ_INPUT` 也都接得住（結束碼 5）。
- **入口函式**：`console_host.js` 的 `takeConhost`（攔 `conhost.exe`）、`ConsoleHost.pump`（取請求）、`event`（輸入）、`finish`（結束畫面）；`console_core.js` 的 `ioctl`、`serve`、`editKey`、`echo`；頁面 `floating-assistant.js` 的 `_terminalRunPe`（`conWin`、`conInput`）、`_terminalWineOps`、`_wineConLinger`。
- **重跑驗收**（在 `renderer/src/winewasm/wine-native`，先取 `SIM.lock`）：`bash tools/app-run/run.sh console.js <輸出資料夾>`，預期每行「通過」、沒有「★」。測試程式在 `.wine-work/games/wcon`，用 `tools/con-run/build.sh` 重編。單元測試：`node console_core.test.js`，預期「全部通過」。
- **下一步**
  1. 步驟 4：滑鼠事件與調整視窗大小。從 `console_host.js` 的 `event` 加一種輸入（MOUSE_EVENT 記錄），頁面 `conInput` 目前丟掉滑鼠訊息；預期 `ReadConsoleInput` 讀得到座標。
  2. 步驟 5：存讀檔。要存 `ConsoleCore` 的狀態與 `ConsoleHost.handle`；`m0_run.js` 的 `saveReady` 目前遇到 `unix.con` 就拒絕，`worker_entry.js` 的 `onReady` 回報不支援。難點：程式停在讀輸入時回不到可存檔點。預期打到一半的字讀檔後還在。
  3. 讀舊存檔後按 × 要 3～8 秒以上（v849 也有）：`bash tools/app-run/run.sh load.js <輸出資料夾>` 可重現，第一次約 1.4 秒、之後重開再讀的才慢。關閉流程（`wsrv_host.js`、視窗外框）由領導處理，這條線不要改。
- **碰到的牆**：檔名 `con.js` 是 Windows 保留名稱，Python 卡死、git 加不進去；驅動送 Ctrl 組合鍵要先送 `Control` 按下；讀檔後關不掉要和 v849 對照才知道不是回歸；Node 16 配不出 2 GB 記憶體。
- **使用者原話**（經領導轉達，2026-12-27）：「就幫wine內建一個console視窗，所有主控台程式他就開那個console視窗程式，整個process仍是原有的程式」「因為我們儲存的對象是主體，裡面開的subprocess應該不算數」「把錄製指令，關閉做完後就commit, push, deploy, 留下HANDOFF後停止」。
