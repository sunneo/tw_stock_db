# 交接：Direct3D 三角形（軟體核心＋WebGL2）

## 1. 開場提示
ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。讀本檔全部，跑 low-context-long-run 技能的 worker 守則；第一則回覆一行確認讀過與正在做哪一項。分支從 `claude/wine-d3d-webgl2-w2-59a721` 的最新提交切出（工作樹起點不含它就併進來）。回覆繁體中文，最後一行 `WALLS:`。
使用者原話：「我們不要軟體光柵  要讓runtime jit把idiom抓出來動態改寫做dynarec 去改寫成openg或d3d」「絕對不會有什麼顯示卡的問題  目前他連要做到30fps的畫面長出來再去送給顯卡都沒辦法辦到」

## 2. 概況
程式在 `desktop-app/renderer/src/winewasm/wine-native/`。分支 `claude/wine-d3d-webgl2-w2-59a721`（推到 `github`；合併與發布由管理者做）。
- `raster_host.js`：宿主畫三角形；`collect()` 供顯示卡路徑；`WINE_RASTER_GL=1|lazy` 開顯示卡（預設關），`WINE_RASTER_GL_FAST`（預設 `spec,zpos,hwtex`）；量測掛鉤 `globalThis.__wineRasterGl`、`__wineRasterTick`。
- `tools/raster-kernel/raster_kernel.c` → `raster_kernel.js`：軟體向量核心。建置要用 Electron 當 node（系統 node 16 不行）：`ELECTRON_RUN_AS_NODE=1 YOWASP_BUNDLE=D:/Downloads/muse-wine-worker/ai-temp/clang-toolchain/yowasp-clang/x/package/gen/bundle.js <electron.exe> build.js`，再跑 `raster_host.test.js`。
- `raster_webgl.js`：顯示卡畫法。`opts.fast`（spec／zpos／hwtex／flt）、`opts.exp`（只供實驗）、`present()`（畫面直接貼到畫布）。
- `tools/raster-replay/`：`bench_sw.js`（軟體每像素成本，`--kernel=` 換版本、`--nocov`、`--dump=`）、`exp_main.js`／`exp_page.js`（顯示卡路徑對照實驗，參數：draws.bin、輸出 json、變體清單）、`gl_main.js`（軟硬逐格比對，`--fast=`）。
- `gfx-idiom/gl-run`：Electron 的 Web Worker 裡跑真遊戲取樣器；`WINE_RASTER_GL`、`FA_RASTER_LOG=<檔>`。
- electron：`D:/Downloads/videos-嗨投資-desktop-app/desktop-app/node_modules/electron/dist/electron.exe`。錄製：`D:/Downloads/muse-wine-worker/.wine-work/out/d3dgpu/ft1/draws.bin`（唯讀、不提交）。

已提交：`7059f69f0`（快速著色器）、`a744e59d0`（gl-run 掛鉤）、`8292e0eb3`（對照實驗）、`3eded8cdb`（軟體核心 4 像素，已請管理者優先合併）。管理者回報：核心兩個檔已放進 `desktop-app`（`e9dbf10cf`），排進 v827 發布；`bench_sw.js` 留在本分支。其餘未合併、未發布。

實測（i5-2320＋GT 720，離線重播 201 格，每格中位數毫秒）：
- 軟體核心：改前 40.6 → 改後 20.0（每通過像素 54.3 → 26.7 奈秒），畫面與深度逐位元組相同；三角形設定約 0.56。
- 顯示卡路徑（原版著色器）：P8 省電狀態 18.9；拉到 P0 後 11.6（等待 4.4）。原先「等顯示卡 16.4」是整段停在 P8 量的。P0 下裁成 1 像素 9.4、固定色著色器 9.4、特化＋深度＋硬體取樣 10.1。逐次繪圖 timer query：原版 2.7、特化 1.1。
- 同步 0／1／2／4／8 次：3.5／6.0／7.2／8.4／10.4；只同步 3.2；只上傳不畫 5.3（上傳 CPU 2.0）。
- 不讀回直接貼畫布（隱藏視窗）：3.0（約 260 格/秒）。
- 穿插軟體的重播（`gl_main.js`）：特化版 15.6、色差超過 16 的像素 2278（原版 2041），差異圖看過無接縫缺塊。
未量／未驗證：真遊戲開顯示卡；`flt` 修正取樣後的速度與差異；讀回路徑為何不升 P0；軟體核心內雙線性／混色／565 各自占比。

## 3. 轉接層
敲門改法已併入第十三棒的繪圖佇列設計（需求見 4b）。**不要改 `ddraw_shim.c`、`d3d6.inc`**（第十三棒在改，版次 12）。版次 11 在 `github/desktop-app`（`b24cb99ed`），可併入本分支，尚未併。

## 4. 待辦（依序；管理者 2026-12-24 最新指示）
目標數字（離線重播，i5-2320＋GT 720）：直接呈現約 3.0 毫秒一格（顯示卡逐次繪圖 2.7），對比軟體 41.8（改核心前；改後 20.0）。
P8／P0 只是量到的狀態差異，原因未明；不要拿來解釋真遊戲的慢。

0. 軟體核心收尾（開 alpha 測試也先比深度、擋掉的不取貼圖、深度寫入等 alpha 測試通過；該狀態一次 4 像素）：**已在 `3eded8cdb` 做完並通過逐位元組比對**，該狀態 80.4 → 41.3 奈秒/通過像素，整體 54.3 → 26.7。不必重做。
1. **直接呈現（主要目標）**：畫面平時留在顯示卡，只有客體真的要讀寫像素才同步。
   - 清畫面、清深度、Flip、表面對表面的 Blt 要在顯示卡上做，否則每格都被迫讀回。
   - 對話段每格會 `GetDC` 寫字一次，2D 與 3D 交錯：客體寫的區域只上傳有變動的部分，不要因此整張讀回；列出真遊戲每格被迫讀回的次數與觸發者。
   - 呈現要在真實視窗量（不只隱藏視窗），註明是否受畫面更新率限制。
   - 先用重播工具把宿主端做完。現有 `present` 變體只是速度上限：客體寫入列只比對影子，清成同色不會上傳，畫面正確性未比對。
2. 轉接層：`ddraw_shim.c` 要等第十三棒收完 `GetDC` 並推送後，**由管理者通知才可動**；屆時實作 4b 節的佇列與同步點。
3. 特化著色器與硬體取樣（2.7 → 1.1 毫秒）效益小，排在直接呈現之後。
4. 真遊戲實跑：**先不排**，等管理者通知。屆時含魔法少年熱閃彈／雷魔法段：每格三角形、像素、批次、軟體與顯示卡毫秒。
5. 全部通過才建議合併顯示卡路徑，預設仍關。

## 4b. 繪圖佇列需求（給第十三棒；轉接層敲門併入佇列）
- 每次繪圖要快照的狀態（參數字組）：0..5（畫面位址、pitch、bpp、深度位址、比較、寫入）、6..13（貼圖位址、pitch、格式、寬高、夾邊 U/V、濾波）、14..19（貼圖混合、alpha 模式、混色、alpha 測試、參考值、函式）、42（畫面寬）、57（畫面高）。
- 整批頂點：46..56（頂點、步距、個數、索引、數量、類型、顏色／貼圖／鏡面位移、是否已轉換、剔除）、58..71（視埠、裁剪、矩陣）。指標指向的內容（頂點、索引、矩陣）必須在入列時複製。
- 貼圖：需要「識別碼＋內容版本」。現在 `texture()` 每次繪圖比對整張內容；佇列在貼圖被寫（Lock/Unlock、Blt 目的、Load）時遞增版本即可省掉。寫貼圖前要先送出引用它的繪圖，或複製內容。
- 必須同步（送出並讀回）：客體讀寫畫面或深度緩衝前（Lock、GetDC、Blt/BltFast 的來源或目的、present 從客體記憶體取畫面、表面釋放或重新配置、客體自己的像素迴圈）。清除（Clear）若做成佇列指令就不必同步。Flip 由顯示卡直接呈現時不必讀回。
- 獨立執行緒：WebGL2 可在專用 Worker 用 OffscreenCanvas（`gl-run` 已在 Worker 裡建立內容）。`x86_subset.js` 有 `opts.shared`（SharedArrayBuffer 記憶體，需跨來源隔離；產品端是否開啟未查）；共享時繪圖執行緒可直接讀，讀回用 `Atomics.wait`。沒有共享記憶體要有單執行緒退路。整套未實作、未量。

## 5. 工作方式
- 不改 `x86_jit.js`、`x86_subset.js`、`x86_sampler.js`、`m0_run.js`、`ddraw_shim.c`、`d3d6.inc`；`raster_host.js` 與 `raster_kernel.*` 歸本棒。
- 絕不讀、不提交 `desktop-app/builtin-secrets.json`；原遊戲目錄唯讀；遊戲檔、錄製檔、貼圖、影片不提交；不安裝套件、不刪 node_modules；只停自己開的行程；腳本先寫成檔案再執行；只跑動到的測試；長工作放背景。
- 模擬鎖 `D:/Downloads/muse-wine-worker/.wine-work/SIM.lock`（`mkdir` 取、`rmdir` 放），**第十三棒優先**，每次不超過一兩分鐘；計時量測一律持鎖。
- 每步提交並推送到 `github`；合併與發布由管理者做。只寫實測數字，未量寫「未量」，標明機器。
- 報告與文件不要寫「顯示卡太慢」這類說法，只寫量到的項目與數字。

## 6. 使用者原話
- （2026-12-22）「我們不要軟體光柵  要讓runtime jit把idiom抓出來動態改寫做dynarec 去改寫成openg或d3d」「就像即使是跑half-life uplink 在wine on wasm，也要錄製/trace出繪圖，然後改寫。甚至要做到一個橋接driver讓wine那層認為裝置支援d3d, opengl」「我們要讓wine裡面看得懂d3d，而且要優化到趨近直接寫原生」
- （2026-12-23）「每次進步都要commit, push, deploy」；加速一律要有退路，顯示卡不支援就退回軟體。
- （2026-12-24）「繪圖加速還沒接上去?」「我們不是有錄很多繪圖指令  可以有個地方先動工?」
- （2026-12-24, via leader）「為什麼會得到認為是顯卡壓力大的猜測? 這台在很早期很爛的顯卡可以100fps」
- （2026-12-24, via leader）「絕對不會有什麼顯示卡的問題  目前他連要做到30fps的畫面長出來再去送給顯卡都沒辦法辦到」
- （2026-12-24, via leader）「如果每一次的繪圖都這麼忙  runtime可以做到定期累積繪圖指令送出?」

## 7. 交接程序
跑 low-context-long-run 技能的 worker 守則（ROLE: worker、LEADER 同上、THRESHOLD 30%）；到門檻改寫本檔、提交推送、傳 `HANDOFF READY` 給管理者後停下。不自己開工作階段。

## 8. 陷阱與捷徑
- 量顯示卡時間一定同時記 `nvidia-smi --query-gpu=timestamp,pstate --format=csv -lms 200`；穿插 CPU 工作或頻繁讀回時 GT 720 停在 P8。要固定在 P0 就先跑 `presentLong` 變體。
- 整格包一個 timer query 量到的是經過時間；要逐次 `drawElements` 計時（`exp.timerExt`）。
- 硬體取樣要自己對環繞座標取 `fract` 再夾邊，直接 REPEAT 有 18 萬像素色差。
- 565 透明混合不要扣偏移模仿軟體截位；著色器沒貼圖時也要綁相符型別的貼圖。
- 重播工具分兩種「格」：比對段與計時格（深度清除或新的一段），不要混用。
- `WALLS:` 歷史：565 偏移嘗試一次（撤掉）；計時分格定義錯一次；「瓶頸是畫像素」未經實驗就寫入文件（已推翻）；整格 timer query 量錯一次；硬體取樣環繞色差（已修）。
