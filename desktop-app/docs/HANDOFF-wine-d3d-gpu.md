# 交接：Direct3D 由顯示卡畫並直接呈現

## 1. 開場提示
ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。讀本檔全部，跑 low-context-long-run 技能的 worker 守則；第一則回覆一行確認讀過與正在做哪一項。分支從 `claude/wine-d3d-present-w3-5d9630` 的最新提交切出（工作樹起點不含它就併進來）。回覆繁體中文，最後一行 `WALLS:`。
使用者原話：「繪圖加速還沒接上去?」「絕對不會有什麼顯示卡的問題」「我們不要軟體光柵  要讓runtime jit把idiom抓出來動態改寫做dynarec 去改寫成openg或d3d」

## 2. 概況
目標：Windows 遊戲在 Wine 編成的 wasm 上順暢執行，Direct3D 由顯示卡畫。程式在 `desktop-app/renderer/src/winewasm/`。
分支 `claude/wine-d3d-present-w3-5d9630`（已併 `github/desktop-app` `58ddedf59`，推到 `github`；合併與發布由管理者做，尚未合併、未發布）。
- `17a4200d4` 轉接層拿掉 `Lock`／`Unlock` 的除錯整張快照與比對（可單獨上主線；省多少未量）。
- `468a66291` 宿主端直接呈現、繪圖累積佇列、`tools/raster-replay/direct_{main,page}.js`。
- `83655d0c0` 轉接層同步點與清除／搬移／呈現指令。
- `14964dae5` 各同步點讀回次數統計（`raster.stats.sync`）；`gfx-idiom/gl-run` 可接手呈現存圖（`FA_RASTER_PRESENT=<目錄>`）。
- `4d4ecc3b4` 內容遺失時不讀回＋退路測試。

做法：`WINE_RASTER_GL=lazy`（預設仍關）。宿主在 `0x00f011a4` 寫旗標；轉接層在 `0x00f011a8` 自報 `SYNC` 才真正省讀回，舊轉接層仍每次繪圖後讀回。指令版面見 `raster_host.js` 的 `command()`。呈現要有人掛 `globalThis.__wineRasterPresent(canvas, rect)`，沒掛就回 0、客體照舊用 GDI 呈現。

實測（i5-2320＋GT 720，離線重播同一份 201 格錄製）：
- 逐格比對 208 格：直接呈現與舊讀回路徑的色差統計完全相同（色差超過 2 的 2734147、超過 16 的 2709／6390 萬像素）；每格讀回 0.38 次（舊路徑 3.12 次）。剩下的 0.38 是錄製裡客體自己寫 80 列／480 列。
- 每格毫秒中位數（隱藏視窗，624 格）：每格強制等顯示卡 10.0（舊路徑 18.3）；不等、連續送 1.9（平均 5.4）。可見視窗：每格等＋讓出事件迴圈 11.6；跟著螢幕更新回呼（requestAnimationFrame）15.0（受更新率限制）。
- 不合併繪圖（`--no-merge`）每格等 6.1，比合併的 10.0 快；只跑一次、沒記省電狀態，**未定論**。
- 退路：沒有顯示卡內容（`runtime_gl.test.js`）弄丟後指令回 0、客體記憶體不被改、退回軟體逐像素相同。「完全沒有 WebGL2」沿用舊分支（未另測）。
- 軟體核心測試 `raster_host.test.js`（含 1500 組）通過；`raster_fast_test.c` 19955 組 0 失敗。

真遊戲（魔法少年，`gl-run`，120 秒完整短跑）：畫布存圖 20 張，看過一張開場畫面正確；2996 格全是 2D（0 個三角形），`Surf_Blt` 造成 2994 次整張讀回（每格呼叫 2 次同步＝來源與目的，屬於不能走 `gpu_copy` 的那條：有色鍵或縮放），讀回平均約 4.1 毫秒一次（`readMs` 12193／2995）；`GetDC` 2996 次只造成 1 次讀回；清除與顯示卡搬移各 2996。錯誤 0。**大戰、有三角形的場景未跑；每格總毫秒未量；與軟體畫面逐格比對未做。**

## 3. 待辦（依序）
1. 查每格那一次 `Surf_Blt` 是什麼（在 `gpu_sync` 分支記旗標、來源與目的矩形）。色鍵／縮放的搬移改在顯示卡上做（來源表面當貼圖、色鍵丟棄像素），或確認只需讀回部分矩形。
2. 合併與不合併交替量（`merge.sh` 已寫好，含 `nvidia-smi` 省電狀態）；合併若較慢就改預設不合併（`opts.noMerge`）。
3. 大戰實跑：`ftgl.sh <名> 456 lazy present` 對照 `ftgl.sh <名> 456 0 frames`（軟體）。要先 `mkworker.sh`（需要 `shim/ddraw.dll`：`python tools/ddraw-shim/build_ddraw_shim.py <輸出夾>`）。量每格毫秒、讀回次數與觸發者（`raster.jsonl` 的 `sync`），比對畫面。注意取樣器的 `frames.txt`／PNG 是 GDI 路徑，直接呈現時看 `gpu/`。
4. 產品端接線：`web/worker_entry.js` 掛 `__wineRasterPresent`（把畫布 `transferToImageBitmap` 傳回主執行緒），主執行緒收 `gui_frame` 的地方加一種點陣圖訊息、按視窗位置畫上去；之後的 GDI 畫面要能蓋回來。`m0_run.js` 目前不需改。`worker_entry.js` 已轉送 `WINE_RASTER_GL`。
5. 改過轉接層：跑 WinQuake／Diablo 回歸（未跑）。`host_shims.js` 尚未內嵌新 DLL（發布時用 `tools/embed_one_shim.py`，由管理者決定）。
6. 之後：另一個執行緒畫圖、特化著色器。

## 4. 工作方式
- 第十四棒在主要工作目錄改翻譯器：不改 `x86_jit.js`、`x86_subset.js`、`x87.js`、`x86_sampler.js`、`m0_run.js`。`ddraw_shim.c`、`d3d6.inc`、`raster_*` 歸本線。
- 絕不讀、不提交 `desktop-app/builtin-secrets.json`；原遊戲目錄唯讀；遊戲檔、錄製檔、貼圖、影片不提交；不安裝套件、不刪 node_modules；只停自己開的行程；腳本先寫成檔案再執行；只跑動到的測試；長工作放背景。
- 模擬鎖 `D:/Downloads/muse-wine-worker/.wine-work/SIM.lock`（`mkdir` 取、`rmdir` 放），第十四棒優先，量完立刻放；發布時也會占用。
- 每步提交並推送到 `github`；合併與發布由管理者做；可單獨上主線的小進步分開提交並告訴管理者。
- 只寫實測數字、標明機器，未量寫「未量」，歸因要有對照實驗。不寫「顯示卡太慢」這類說法。不自行縮小範圍。

## 5. 使用者原話
- （2026-12-22）「我們不要軟體光柵  要讓runtime jit把idiom抓出來動態改寫做dynarec 去改寫成openg或d3d」「就像即使是跑half-life uplink 在wine on wasm，也要錄製/trace出繪圖，然後改寫。甚至要做到一個橋接driver讓wine那層認為裝置支援d3d, opengl」「我們要讓wine裡面看得懂d3d，而且要優化到趨近直接寫原生」
- （2026-12-23）「每次進步都要commit, push, deploy」；加速一律要有退路，顯示卡不支援就退回軟體。
- （2026-12-24）「繪圖加速還沒接上去?」「我們不是有錄很多繪圖指令  可以有個地方先動工?」
- （2026-12-24, via leader）「如果每一次的繪圖都這麼忙  runtime可以做到定期累積繪圖指令送出?」
- （2026-12-24, via leader）「為什麼會得到認為是顯卡壓力大的猜測? 這台在很早期很爛的顯卡可以100fps」
- （2026-12-24, via leader）「絕對不會有什麼顯示卡的問題  目前他連要做到30fps的畫面長出來再去送給顯卡都沒辦法辦到」

## 6. 交接程序
跑 low-context-long-run 技能的 worker 守則（ROLE: worker、LEADER 同上、THRESHOLD 30%）；到門檻改寫本檔、提交推送、傳 `HANDOFF READY` 給管理者後停下。不自己開工作階段。

## 7. 陷阱與捷徑
- 腳本在共用筆記夾 `wine-d3d3-scripts/`（`direct.sh` 持鎖跑重播、`ftgl.sh` 真遊戲、`mkworker.sh`、`merge.sh`、`scan.js` 看錄製檔結構）；裡面的暫存與工作樹路徑要改成自己的。
- 模擬鎖常被第十四棒占幾分鐘：量測一律背景跑。這台機器上連 `git commit && push` 都可能超過 60 秒。
- 取樣器在一般 node 模式沒有 WebGL2，真遊戲開顯示卡只能走 `gfx-idiom/gl-run`。
- 量顯示卡時間同時記 `nvidia-smi --query-gpu=timestamp,pstate --format=csv -lms 200`（省電狀態影響讀數，原因未明）。
- 整張清除要同步影子，否則客體先前寫的內容會被當成新改動傳上去。
- 表面釋放或搬移要先丟棄顯示卡副本（`SRAD`），不能讀回到已釋放的記憶體。
- 遊戲若快取 `lpSurface` 指標、`Unlock` 後直接寫，偵測不到（本遊戲是否如此未查）。
- `WALLS:` 歷史：前兩棒見 git 紀錄；本棒：`timeout 50` 砍掉超過 50 秒的像素測試一次（改背景跑通過）；模擬鎖等待一次超過 110 秒。
