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

## 4. 待辦（依序；管理者 2026-12-24 指示：「真遊戲要由顯示卡畫，而且要明顯比軟體快」）
**對照實驗（2026-12-24，GT 720，同一份錄製只重播顯示卡路徑，`exp_page.js`／`exp_main.js`，201 格）**
取代先前「瓶頸是 GT 720 畫像素」的推論。量到的事實：
- 原本的量測（`gl_main.js`，軟體與顯示卡穿插）重跑：每格 24.2 毫秒、等待 16.4，整段顯示卡在 P8 省電狀態（nvidia-smi 每 200 毫秒取樣；P0 只出現在開始載入時）。
- 只重播顯示卡路徑、原版著色器、每格中位數毫秒：P8 時 18.9（等待 10.6）；先連續滿載拉到 P0 後 11.6（等待 4.4）。
- P0 下：裁剪成 1 像素 9.4（等待 2.3）；固定顏色著色器 9.4（等待 2.8）；特化＋深度＋硬體取樣 10.1（等待 3.7）。即像素工作約占 2.3 毫秒。
- `EXT_disjoint_timer_query_webgl2` 支援；逐次 `drawElements` 計時加總：原版每格 2.7 毫秒（P0）、特化版 1.14。整格包一個查詢量到的是經過時間（含閒置），不要用。
- 同步：3.22 次 1 像素同步（不畫不上傳）3.2 毫秒；畫圖但只同步 0／1／2／4／8 次：3.5／6.0／7.2／8.4／10.4 毫秒（第一次約 2.5，之後每次約 0.6；量時 P0，0 次那輪前段在 P8）。
- 只上傳不畫（含 3.22 次同步）5.3 毫秒；上傳的 CPU 時間每格約 2.0。
- 不讀回、直接貼到畫布（隱藏視窗）：每格 3.0 毫秒、約 260 格/秒，10 遍穩定。這是這台機器此路徑的上限。
- 顯示卡為何在讀回路徑上不升到 P0：未查明。改驅動程式電源管理設定屬使用者的系統設定，未動。

1. 減輕顯示卡負擔（下一步，先做）：`raster_webgl.js` 的片段著色器現在每像素整數運算＋雙線性 4 次 `texelFetch`＋寫 `gl_FragDepth`（關掉提早深度測試）。試：依狀態編出特化著色器（避免大量分支）、改用硬體取樣（`texture()`，重疊邊與環繞接縫會有小差異，用比對工具量）、深度改由 `gl_Position.z` 輸出（z 在 0..1 時）。每項單獨量、看差異像素。
2. 讀回：遊戲沒用 Lock／Blt 讀畫面時直接從顯示卡呈現不讀回；必須讀回時只讀變動區（目前已按三角形外框）；評估像素緩衝＋`fenceSync` 非同步讀回。統計真遊戲每格幾次真的需要讀回、由誰觸發（轉接層敲門時帶呼叫點代號）。
3. 不改轉接層，用 `WINE_RASTER_GL=1`（`each`）在 Electron 畫面端或應用程式的 worker 跑真遊戲：確認畫面、量每格時間。node 沒有 WebGL2；可試隱藏視窗 `nodeIntegration` 內 `require` `tools/x86_sampler.js`（同步編 WebAssembly 在畫面主執行緒可能被擋，擋了就放進 worker）。
4. 轉接層敲門（第 3 節）：**先等第十三棒的轉接層版次 11（對話框半透明）提交並推送到 `github/desktop-app`**，併進本分支後才改 `ddraw_shim.c`（版次加 1）、重新編譯嵌入、跑回歸。在那之前不動該檔。
5. 預設保持關閉；真遊戲畫面正確、量到變快、不支援時確認能退回軟體後，才回報建議合併。
模擬與離線計時都要持 `SIM.lock`（與第十二棒輪流，每次一輪，量完立刻刪）。量測腳本樣本：筆記夾 `measure2.sh`（錄製用 `record.sh`）（等鎖→`electron gl_main.js <draws.bin> <輸出> --mode=lazy --split-wait --every=100000 --max-png=0`→放鎖）。

## 4b. 繪圖佇列需求（給第十三棒；轉接層敲門併入佇列）
- 每次繪圖要快照的狀態（參數字組）：0..5（畫面位址、pitch、bpp、深度位址、比較、寫入）、6..13（貼圖位址、pitch、格式、寬高、夾邊 U/V、濾波）、14..19（貼圖混合、alpha 模式、混色、alpha 測試、參考值、函式）、42（畫面寬）、57（畫面高）。
- 整批頂點：46..56（頂點、步距、個數、索引、數量、類型、顏色／貼圖／鏡面位移、是否已轉換、剔除）、58..71（視埠、裁剪、矩陣）。指標指向的內容（頂點、索引、矩陣）必須在入列時複製。
- 貼圖：需要「識別碼＋內容版本」。現在 `texture()` 每次繪圖比對整張內容；佇列在貼圖被寫（Lock/Unlock、Blt 目的、Load）時遞增版本即可省掉。寫貼圖前要先送出引用它的繪圖，或複製內容。
- 必須同步（送出並讀回）：客體讀寫畫面或深度緩衝前（Lock、GetDC、Blt/BltFast 的來源或目的、present 從客體記憶體取畫面、表面釋放或重新配置、客體自己的像素迴圈）。清除（Clear）若做成佇列指令就不必同步。Flip 由顯示卡直接呈現時不必讀回。
- 獨立執行緒：WebGL2 可在專用 Worker 用 OffscreenCanvas（`gl-run` 已在 Worker 裡建立內容）。客體記憶體在 `x86_subset.js` 有 `shared: true` 的路徑（條件未細查）；共享時繪圖執行緒可直接讀，讀回用 `Atomics.wait`。沒有跨來源隔離的網頁沒有共享記憶體，要有單執行緒退路。整套未實作、未量。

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
- 重播工具分兩種「格」：比對段（整張改寫前比一次）與計時格（深度清除或新的一段）；不要混用。
- 迴圈量測前先確認鎖；`lazy` 數字是重播模擬。
- 硬體取樣要自己對環繞座標取 `fract` 再夾邊，直接用 REPEAT 會有 18 萬像素色差（修正後 2278）。
- 量顯示卡時間一定要同時記 P 狀態；穿插 CPU 工作或頻繁讀回時 GT 720 停在 P8。
- `WALLS:`：565 偏移嘗試一次（撤掉）；計時分格定義錯一次（已修）；「瓶頸是畫像素」未經實驗就寫入文件（本次推翻）；整格計時查詢量到經過時間一次。
