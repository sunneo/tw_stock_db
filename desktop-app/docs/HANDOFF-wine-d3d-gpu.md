# 交接：Direct3D 由顯示卡畫並直接呈現

## 1. 開場提示
ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。讀本檔全部，跑 low-context-long-run 技能的 worker 守則；第一則回覆一行確認讀過與正在做哪一項。分支從 `claude/wine-d3d-present-w4-2b5711` 的最新提交切出（工作樹起點不含它就併進來）。回覆繁體中文，最後一行 `WALLS:`。
使用者原話：「繪圖加速還沒接上去?」「絕對不會有什麼顯示卡的問題」「我們不要軟體光柵  要讓runtime jit把idiom抓出來動態改寫做dynarec 去改寫成openg或d3d」

## 2. 概況
目標：真遊戲大戰由顯示卡畫並直接顯示、畫面正確、可合併發布。分支 `claude/wine-d3d-present-w4-2b5711`（已併 `github/desktop-app` `a9fef7840`，推到 `github`；未合併、未發布）。
- `a95797ce6` 量測工具（gl-run）呈現時每格取出點陣圖。
- `61ee76566` 產品端直接呈現接線（gui_bitmap → 畫進 @gui 視窗畫布；設定 `terminal.wineRasterGl`、終端機 `export WINE_RASTER_GL=lazy`；預設關）。**尚未在真應用程式驗證。**
- `b7441abb5` 縮放與來源色鍵搬移改顯示卡（指令 `SRAX`）；修 32 位元清除與呈現紅藍互換。像素測試過（`electron tools/raster-replay/runtime_gl.test.js`），遊戲未實跑。
- `a4340c870` 內嵌 ddraw.dll 版次 14 與 FA_WINE_CONSOLE_SRC（只重嵌 Wine 那段；`scripts/embed-code-ui.js` 在工作樹缺 `renderer/src/gpu/kernel_gen.js` 會中斷）。

實測（本機 i5-2320＋GT 720；第一輪，單次；worker＝上述接線前的計時版）：
- 同一段劇情（特效段：紅色流星開始到「怎、怎麼會」對話前）：軟體每格 231 毫秒、顯示卡 154；畫圖 35.5→8.1、翻頁含送出 12.0→8.7、清除 1.1→0.1、翻譯器編譯 24→20。兩版該段牆鐘時間相近（約 14 秒），特效跟著時間走。起訖用 2 秒一張截圖與 2 秒一段的計時對齊，誤差約 ±2 秒。指令：`python -I seg.py w4_gpu1 437 449`、`... w4_sw1 438 450`（版本庫根目錄 `D:/Downloads/muse-wine-worker`）。
- 436–456 秒固定秒數（顯示卡）：每格 103.4（畫圖 5.9、翻頁含呈現 5.8、GetDC 2.5、編譯 9.6）。**固定秒數含對話畫面，不可拿來跨版本比。**
- 380–416 對話段（顯示卡）：17.5 格／秒；每格 1 次 `GetDC` 整張讀回約 11 毫秒。
- `Surf_Blt` 整張讀回 4874 次全在開場：320x240→640x480 放大（旗標 0、無色鍵），198 秒後沒有。大戰沒有。
- 合併／不合併各三次交替（離線重播、每格強制等顯示卡）：中位 6.5/5.8/5.9 對 6.1/6.1/6.1，看不出差別，維持合併。
- 畫面：顯示卡版特效、對話框、文字、頭像看過，與軟體版同幕一致（目視，未逐像素）。文字前的方框是缺字，原版對照也有。
- 第二輪（交替順序 顯示卡→軟體，同 worker）同一段劇情：軟體 227.9、顯示卡 132.3（畫圖 35.2→7.3、翻頁含送出 12.2→6.8）。兩輪合計：軟體 231／228，顯示卡 154／132。指令 `seg.py w4_gpu2 437 449`、`seg.py w4_sw2 437 449`。兩邊截圖在共用筆記夾 `wine-d3d4-scripts/battle_{gpu,sw}_round2.png`。

## 3. 待辦（依序）
1. （兩輪對照已完成，見上。）顯示卡兩輪差 22 毫秒，原因未查（翻譯器編譯 20 對 17.5，其餘差在客體運算）。
2. 對話段 `GetDC` 讀回（管理者指定依序評估並附數字，全部未動手）：(a) 只讀會被寫到的區域（用上一格 GetDC 期間變動的矩形預測，超出補讀；結果須與整張讀回逐像素相同。注意：GDI 寫完才知道超出，屆時區域外是舊內容，要想清楚怎麼補）；(b) 畫面沒變就不讀（例如比對本格繪圖指令流與上格相同）；(c) 非同步／送出佇列後立刻開始讀。**不要**用填特殊色再疊上去（會弄壞文字邊緣混色），除非證明結果相同。先量：等顯示卡與搬資料各占多少（`raster_webgl.js` 的 `opts.splitWait`），決定哪個有用。
3. 用遊戲實跑新轉接層（版次 14）確認開場放大搬移在顯示卡上、`Surf_Blt` 讀回歸零、畫面與軟體一致。
4. 真 Electron 應用程式驗證接線：獨立 `--user-data-dir`、換預設埠；視窗移動／最小化／改大小／關閉、對話視窗與選單蓋回；無 WebGL2 與內容遺失的退路。node_modules 用 `D:\Downloads\videos-嗨投資-desktop-app\desktop-app\node_modules`（`NODE_PATH`）；要先 `node build-assistant.js`。
5. 回歸 WinQuake、Diablo；轉接層除錯快照移除（`17a4200d4`，已在分支）一起上。
6. 回報「建議合併」：檔案清單、開關 `terminal.wineRasterGl`／`WINE_RASTER_GL`、建議預設與理由。

## 4. 工作方式
- 第十四棒在主要工作目錄改翻譯器：不改 `x86_jit.js`、`x86_subset.js`、`x87.js`、`x86_sampler.js`、`m0_run.js`；要接線就把改法傳給管理者。`ddraw_shim.c`、`d3d6.inc`、`raster_*`、`worker_entry.js` 歸本線。
- 絕不讀、不提交 `desktop-app/builtin-secrets.json`；原遊戲目錄唯讀；遊戲檔、錄製檔、貼圖、影片不提交；不安裝套件、不刪 node_modules；只停自己開的行程；腳本先寫成檔案再執行；只跑動到的測試；長工作放背景；命令盡量一分鐘內結束。
- 模擬鎖 `D:/Downloads/muse-wine-worker/.wine-work/SIM.lock`（`mkdir` 取、`rmdir` 放），每次一輪，量完立刻放。
- 每步提交並推送到 `github` 的自己分支；合併與發布由管理者做。只寫實測、標機器，未量寫「未量」，歸因要有對照。

## 5. 使用者原話
- （2026-12-22）「我們不要軟體光柵  要讓runtime jit把idiom抓出來動態改寫做dynarec 去改寫成openg或d3d」「就像即使是跑half-life uplink 在wine on wasm，也要錄製/trace出繪圖，然後改寫。甚至要做到一個橋接driver讓wine那層認為裝置支援d3d, opengl」「我們要讓wine裡面看得懂d3d，而且要優化到趨近直接寫原生」
- （2026-12-23）「每次進步都要commit, push, deploy」；加速一律要有退路，顯示卡不支援就退回軟體。
- （2026-12-24）「繪圖加速還沒接上去?」「我們不是有錄很多繪圖指令  可以有個地方先動工?」
- （2026-12-24, via leader）「如果每一次的繪圖都這麼忙  runtime可以做到定期累積繪圖指令送出?」
- （2026-12-24, via leader）「為什麼會得到認為是顯卡壓力大的猜測? 這台在很早期很爛的顯卡可以100fps」
- （2026-12-24, via leader）「絕對不會有什麼顯示卡的問題  目前他連要做到30fps的畫面長出來再去送給顯卡都沒辦法辦到」
- （2026-12-24, via leader 開場）「我當年是用amd k6-400mhz跑的  可以順暢執行」「目前他連要做到30fps的畫面長出來再去送給顯卡都沒辦法辦到」
- （2026-12-23, via leader）「甚至要做到一個橋接driver讓wine那層認為裝置支援d3d, opengl」「每次進步都要commit, push, deploy」

## 6. 交接程序
跑 low-context-long-run 技能的 worker 守則（ROLE: worker、LEADER 同上、THRESHOLD 30%）；到門檻改寫本檔、提交推送、傳 `HANDOFF READY` 給管理者後停下。不自己開工作階段。

## 7. 陷阱與捷徑
- 腳本在共用筆記夾 `wine-d3d4-scripts/`（暫存路徑與工作樹路徑要改成自己的）。`mkprof.sh` 建計時版 worker（含 `Surf_Blt` 種類統計 `BL` 行）。
- `battle.sh` 一輪約 8 分鐘，走 `gfx-idiom/gl-run`（取樣器一般 node 模式沒有 WebGL2）。
- 指令魔數 `SRAB` 已是整批三角形；新指令別重用（搬移是 `SRAX`）。
- 整張清除要同步影子；表面釋放或搬移要先丟棄顯示卡副本（`SRAD`）。
- 遊戲若快取 `lpSurface` 指標、`Unlock` 後直接寫，偵測不到（本遊戲未查）。
- `WALLS:` 歷史：模擬鎖等待約 6 分鐘；32 位元紅藍互換由像素測試抓到；`embed-code-ui.js` 缺 `kernel_gen.js`。
