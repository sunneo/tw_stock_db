# 交接：Wine 繪圖改寫（執行期翻譯器→顯示卡）

## 1. 開場提示

ROLE: worker
LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5
THRESHOLD: 30%
依 `desktop-app/docs/HANDOFF-wine-dynarec-gpu.md` 接手（先整份讀完，含使用者原話與工作方式），以 worker 身分跑 low-context-long-run 技能；
分支 `desktop-app`，工作目錄 `D:\Downloads\muse-wine-worker`（2026-12-22 起；舊工作樹只當唯讀來源）。
第一則回覆用一行確認讀過文件與要做的第一個待辦。回覆與文件一律繁體中文（中文句子裡不夾英文縮寫術語）。

## 2. 概況

第 1–4 步完成：資產與三個遊戲取得、WinQuake 與 GLQuake 固定輸入基準、熱點量測、設計文件
`desktop-app/docs/DESIGN.TODO.wine-dynarec-gpu.md`。第 5 步（打通最大占比樣式到顯示卡）尚未開始。
未推送、未部署。提交見 `git log`（本輪提交訊息以 `wine:` 開頭）。

本機工作目錄 `.wine-work/`（已被自己的 `.gitignore` 排除，勿提交、勿刪）：
`assets/wine`（wine-v3 下載 63 檔 81,685,929 位元組，加上 12 個自編程式庫）、`games/{diablo,quake,glquake}`、`dl/`、`run.sh`、`wine_web_worker.js`、`winquake.asm`、`out/`。

## 3. 待辦（依序）

0. 先做：比較並實查橋接驅動甲、乙兩案（設計文件「追加目標」一節），沒查證的不寫成可行；依量測與比較決定第一條要打通的路，理由寫進設計文件。下列步驟不取消。
1. 量「繪圖清單→WebGL2 整數著色器→讀回」單次成本（640x384、8 位元、GT 720；先確認不是軟體 GL，入口參考交接索引的 `FA_EVAL_GL=gpu`）。把結果寫進設計文件；不划算就停下向領導回報並建議改做 GL 呼叫轉送。
2. 掃描線比對器（只比對與計數，開關預設關），接點 `x86_jit.js` 約 5242 行 `matchCopyLoop`／`matchZSpanLoop` 旁；附差分測試。
3. 清單與畫面同步、著色器；開關開啟時畫面序列與基準相同；秒數關／開對照。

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

### 5.1 追加工作（領導轉達，尚未開始；併入待辦 0–3）

- Half-Life: Uplink（取代先前「不要下載」）：本機已有先用；否則抓官方免費試玩版（不抓完整版）。記網址、檔名、大小、SHA256，有公開檢查碼就比對；放新的空資料夾、不提交；安裝檔不直接執行，用解壓工具取檔，解不開就回報；明顯超過約 200 MB 或來源可疑就停下回報。回報能不能跑、卡在哪、繪圖呼叫追蹤結果；部分畫面不算通過。
- 魔法少年（`D:\Downloads\Softwares\Elemental Arts\Elemental Arts`，約 379 MB）：原目錄唯讀、一個位元組都不改，複製到自己的空資料夾，遊戲檔不提交，任何裡面的程式都不在本機原生執行。先直接跑 `FT.exe`（1999，匯入 DDRAW、DINPUT、DSOUND；3D 是經 DirectDraw 取得的 Direct3D 立即模式，介面版本待確認）。`ft.log`（cp950）要求硬體「Direct3D HAL」、全螢幕 640x480x16、多重紋理 2、紋理格式 565／1555／4444／332／PAL8／L8／AL88、顯示記憶體約 14 MB。橋接驅動完成判準加一項：裝置列舉把橋接認成硬體 HAL，以遊戲新寫出的 `ft.log` 為證。3D 呼叫在橋接錄；2D（DirectDraw 搬移／鎖定畫點）兩條路都看。
- 把分支 `claude/wine-gfx-idiom-02fa5c` 的提交 `69b0920bd`（HANDOFF §2.619）併進本分支，先確認只有文件與原始碼。該節列的暫存資料夾有 Diablo、Quake 分享版可唯讀複製。
- 領導提到缺 WinQuake／GLQuake 的 Windows 執行檔：本分支已取得（見第 7 節雜湊，`.wine-work/games/`），不必再找；`QUAKE.EXE` 是 DOS 程式不能用。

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