# 交接：Direct3D 三角形改由顯示卡（WebGL2）畫

## 1. 開場提示
ROLE: worker。LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5。THRESHOLD: 30%。讀本檔全部，跑 low-context-long-run 技能的 worker 守則；第一則回覆一行確認讀過與正在做哪一項。回覆繁體中文，最後一行 `WALLS:`。

## 2. 概況
分支 `claude/wine-d3d-webgl2-7a455c`（推到 `github`；合併與發布由管理者做）。程式在 `renderer/src/winewasm/wine-native/`：
- `raster_host.js`：`collect()` 供顯示卡用同一套頂點轉換與剔除；環境變數 `WINE_RASTER_GL=1`（每次繪圖後讀回）或 `lazy`（敲門才讀回，需轉接層配合）開啟；預設關。
- `raster_webgl.js`：畫面／深度／貼圖快取與影子比對同步；不支援或出錯退回軟體。
- `tools/raster-replay/`：`recorder.js`（`node -r` 預載、`RASTER_REC=<資料夾>`）、`verify_sw.js`（軟體重播比雜湊）、`gl_main.js`（Electron：軟體與顯示卡逐格比對、量時間，`--mode=each|lazy --per-draw`）、`gen_synth.js`、兩個測試 `recorder.test.js`、`runtime_gl.test.js`。
- electron 用 `/d/Downloads/videos-嗨投資-desktop-app/desktop-app/node_modules/electron/dist/electron.exe`（`ELECTRON_RUN_AS_NODE=1` 當 node）。
已驗證（魔法少年錄製 `.wine-work/out/d3dgpu/ft1/draws.bin`，2166 次繪圖、深度清除分格約 201 格）：軟體重播與當時畫面／深度雜湊零不符；顯示卡版比對 1.17 億像素，有差異 1.87%、色差超過 16 的 2041 個（0.0017%），零退回。GT 720（ANGLE D3D11）每格中位數／p90 毫秒：軟體 41.5／57.4；`lazy` 24.7／37.1（上傳 2.0、送出 0.5、讀回 21.1）；`each` 41.4／63.5（上傳 8.8、讀回 31.3，沒有比較快）。`lazy` 數字是重播模擬（只在客體寫緩衝處敲門）；客體只讀不寫的敲門（`present()` 每格讀畫面）在重播中由分段比對的讀回代替。
未驗證：真遊戲開 `WINE_RASTER_GL` 跑（畫面與速度）；轉接層敲門尚未實作。

## 3. 轉接層建議改法（`ddraw_shim.c`，尚未改，由管理者排給第十二棒）
理由：預設模式每次繪圖後都同步讀回畫面與深度，顯示卡要等畫完才回傳，一格有多少批就停多少次；宿主無法得知客體何時讀緩衝，只能由客體通知。改了之後才能用 `lazy`（只在客體要碰緩衝前讀回一次）。
```c
#define FLUSH_MAGIC 0x59415253u                      /* 'SRAY' */
#define FLUSH_HOSTFLAG (*(volatile DWORD*)0x00f011a4) /* 宿主只在 lazy 模式寫 FLUSH_MAGIC；舊宿主不寫，客體就不敲 */
static DWORD g_nil[1];
static void gpu_sync(void){ if(FLUSH_HOSTFLAG==FLUSH_MAGIC) HOST_CALL(FLUSH_MAGIC,g_nil); }
```
呼叫點（客體讀或寫畫面／深度緩衝之前）：`Surf_Lock`、`Surf_GetDC`、`Surf_Blt`（`BltFast` 走同一支；來源或目的）、`present()`、`Dev_Clear`、`dev_tri_raw` 中 `dev_tri_fast` 回 0 之後的通用迴圈、線與點的繪製、`dev_zbuf` 重新配置與 `Dev_Release` 的 `free_(zbuf)`、表面像素記憶體釋放前。`d3d6.inc` 是否有直接讀寫像素的路徑未查。漏一個呼叫點：lazy 模式畫面缺三角形或被舊內容蓋掉；預設模式不受影響。

## 4. 待辦
1. 轉接層加敲門（第 3 節，第十二棒），之後真遊戲用 `WINE_RASTER_GL=lazy` 驗證。
2. 真遊戲開 `WINE_RASTER_GL=1` 確認畫面：模擬器的 node 沒有 WebGL2，要在應用程式或 Electron 畫面端的 worker 裡跑。
3. 讀回仍占大宗（含等顯示卡畫完），可試 `PIXEL_PACK_BUFFER`＋`fenceSync` 或讓畫面直接呈現不經客體記憶體。
重播工具用法：`electron gl_main.js <draws.bin> <輸出> --mode=lazy|each`；量測前取 `SIM.lock`。

## 5. 作法
不改 `x86_jit.js`、`x86_subset.js`、`x86_sampler.js`、`ddraw_shim.c`、`d3d6.inc`；絕不讀、不提交 `desktop-app/builtin-secrets.json`；遊戲檔、錄製檔、貼圖、影片不提交；不安裝套件、不刪 `node_modules`；只停自己開的行程；腳本先寫成檔案再執行；只跑動到的測試；長工作放背景；每步提交並推送。

## 6. 使用者原話
- （2026-12-24）「繪圖加速還沒接上去?」「我們不是有錄很多繪圖指令  可以有個地方先動工?」
- （2026-12-22）「我們不要軟體光柵  要讓runtime jit把idiom抓出來動態改寫做dynarec 去改寫成openg或d3d」「就像即使是跑half-life uplink 在wine on wasm，也要錄製/trace出繪圖，然後改寫。甚至要做到一個橋接driver讓wine那層認為裝置支援d3d, opengl」「我們要讓wine裡面看得懂d3d，而且要優化到趨近直接寫原生」
- （2026-12-23）「每次進步都要commit, push, deploy」；加速一律要有退路，顯示卡不支援就退回軟體。

## 7. 交接程序
跑 low-context-long-run 技能的 worker 守則；脈絡到 30% 時改寫本檔、提交推送、傳 `HANDOFF READY` 給管理者後停下。

## 8. 陷阱與捷徑
- 565 透明混合不要扣偏移模仿軟體截位（差異像素 19%→67%）；混合時保留 8 位元、不混合時截位，實測最接近。
- 著色器沒貼圖時也要綁整數貼圖（`dummy`），否則取樣器型別不符。
- `WALLS:`：上述偏移嘗試一次。
