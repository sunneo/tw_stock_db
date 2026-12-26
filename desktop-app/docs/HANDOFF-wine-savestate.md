# 交接：Wine 即時存檔與呼叫錄製

## 1. 開場提示
ROLE: worker
LEADER: local_49f6c57d-8f18-427b-a8f1-7b1d23efc5f5
THRESHOLD: 60%

從本檔接續。整份讀完，含使用者原話與工作方式，照著做。以 worker 身分執行 `low-context-long-run` 技能：做下一個待辦、接受領導訊息；脈絡到門檻時寫下一份交接、提交推送，再送領導 `HANDOFF READY`。第一則回覆用一行確認讀過，以及開始哪一項。
使用者的話：「我們重測的時間成本太大，先來試試wine的checkpoint跟api call dumps」「快轉這邊更像跳轉，就是整個記憶體dump跟暫存器狀態的讀寫」「以不影響效能的方式實現，能做到嗎」

## 2. 概況
- 目標：在瀏覽器 Worker 內的 32 位元 Wine 做出（甲）呼叫錄製並倒出、（乙）檢查點存檔與讀回，讓大戰不必每輪從開場跑 7～8 分鐘。
- 分支 `claude/wine-savestate-9501f8`，工作目錄 `D:\Downloads\muse-wine-worker\.claude\worktrees\wine-d3d-webgl2-7a455c`。已併 `github/desktop-app`（93ec7c3e，v845）。
- 已做（檔案都在 `renderer/src/winewasm/`）：
  - 可存檔點檢查 `cpu.saveReady()`；宿主狀態盤點表（`DESIGN.wine-savestate.md`「階段 1 盤點」）。
  - 呼叫錄製 `wine-native/call_rec.js`（開始、停止、打包、離線重播，重播不需要 Wine）；統計 `tools/rec_stat.js`；重播核對 `tools/rec_replay.js <檔> verify|interp|jit|time|blocks|sha`。
  - 翻譯碼插入式錄製 `wine-native/jit_rec.js`：翻譯器只在錄製時放區塊記號，事後改寫 wasm；沒開時產生碼相同（目前只用合成程式證明過）。
  - 整機存讀 `wine-native/savestate.js`；顯示卡狀態由各模組登記在 `cpu.saveParts`（`gfx-idiom/gl_state.js`、`gl_forward.js`、`d3d_forward.js`、`raster_webgl.js`）。影片播放中、Glide 視窗開著時拒絕存檔。
- 沒有部署任何東西，沒有開併入請求。

## 3. 待辦（依序）
1. 長切片的修法（等領導決定）：背景執行緒先把新翻好的模組「呼叫一次」，主執行緒之後的首次呼叫就不必編譯。量測見第 8 節與共用筆記 `wine-w9-shim/LOAD-LONG-SLICE.md`。
2. 長切片裡的系統呼叫（45 秒內 16 個切片、約 1.2 秒，最長 298 毫秒）還沒查是哪些呼叫。
3. 從開場不中斷跑到 440 秒的大戰對照，還沒用修好時鐘的執行包（worker11）重跑；順便跑別的驗收時再做。
4. Glide 視窗開著、影片播放中仍拒絕存檔。
5. 工具：`bash .wine-work/savestate/heavy.sh`（取鎖跑重工作）；書籤 `snap/ft10-325.wsave`（325 秒）、`snap/ft10.wsave`（440 秒）、`snap/ft11.wsave`，都是格式第 8 版。凍結的程式在 `tree10`，執行包 `worker11.js`。`SAMPLER_STATE` 的 `clk`、`disp` 找走岔，`play`＋`long` 拆長切片。

## 4. 工作方式
- 回覆用繁體中文，句中不夾英文縮寫；結果寫前面；最後一行 `WALLS:`。`wrap_up` 只給摘要，不放問題或按鈕。
- 沒在錄、沒在存時，熱路徑不可增加負擔。每步都提交並推到自己的分支；提交訊息結尾加 `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`。
- 先用短的程式（立方體、WinQuake，單次一分鐘內），大戰只在關鍵驗收跑。慢的測試拆開並行，不要讓電腦過載。
- 模擬要拿 `.wine-work/SIM.lock`，只放開自己的；計時用 `.wine-work/tools/sim_gate.py`，不計時加 `--no-idle`。每個數字寫明數的是什麼，沒量到寫「未量」。
- 超過約 10 秒的滿載工作（離線重播、微基準、差分測試）也要先拿 `SIM.lock`：`bash .wine-work/savestate/heavy.sh <名> <預計秒> [--timed] -- <指令>`（領導 2026-12-26；沒拿鎖的重播曾讓主線回歸作廢）。
- 避開 06:00、11:30、13:35、18:00 的股市更新，絕不停止或修改它。
- 絕不讀、不提交 `desktop-app/builtin-secrets.json`。原遊戲目錄唯讀；遊戲檔、存檔、錄製檔只放 `.wine-work/`，不提交、不上傳。不安裝套件，不刪 `node_modules`，只停自己開的行程。不開會跳到使用者桌面的視窗。
- 不併主線、不發布、不重嵌 `floating-assistant.js`、不做介面按鈕；由領導決定。
- 不要大範圍遞迴搜尋（版本庫、`.wine-work`、整顆磁碟）。

## 5. 使用者原話（2026-12-26，經領導）
- 「我們重測的時間成本太大，先來試試wine的checkpoint跟api call dumps」
- 「我希望是做到模擬可以真實反映，就像錄製，甚至理想上最好是實現一個特別的wine是具備類似MAME的那種即時儲存的能力」
- 「快轉這邊更像跳轉，就是整個記憶體dump跟暫存器狀態的讀寫」
- 「以不影響效能的方式實現，能做到嗎」
- 「比方說在jit翻譯的指令內插入要錄製的訊息，然後開始錄，再跑一下停止，然後就dump。以及一個是jit翻譯期間插入一個要checkpoint，像是makecontext/setjump，存下裡面狀態，包括texture, shaders，opened files，應該顯卡音效卡等要先存入如何init的seq，然後resume時就依序載入跟重新初始化」
- 「但沒有人實現在wine，我希望這可以實現」

領導給的任務順序與驗收（同日）：
1. 可行性：立方體與 WinQuake 每秒可存檔點次數與最長間隔；程式穩了再量大戰；宿主狀態盤點成表。
2. 呼叫錄製：開始、停止、倒出；離線可讀的格式與統計工具；再做翻譯碼插入式錄製，沒開時產生碼一個位元組都不能變，用測試證明。
3. 簡單版檢查點：客體記憶體（只存用到的頁）、每條執行緒暫存器與浮點、兩塊宿主 wasm 記憶體；系統呼叫改餵錄製結果。驗收：同一點跑出的暫存器與記憶體雜湊和原本那輪一致。
4. 完整版：立方體 → WinQuake → GLQuake → 大戰。驗收：讀回後固定時鐘跑 300 格，畫面雜湊和不中斷的對照輪逐格相同；換行程讀回也要過。

## 6. 交接程序
以 worker 身分執行 `low-context-long-run` 技能（ROLE、LEADER、THRESHOLD 同第 1 節），每次批次結束查脈絡用量，到 60% 就重寫本檔、提交、推送、送領導 `HANDOFF READY`。

## 7. 陷阱與捷徑
- 「兩塊宿主 wasm 記憶體」其實只有一塊是分開的：Unix 端 wasm 與客體**共用**同一塊，另一塊是伺服端 `srv.mem`。
- 本機 node 太舊，用 electron 當 node：`ELECTRON_RUN_AS_NODE=1 "/d/Downloads/videos-嗨投資-desktop-app/desktop-app/node_modules/electron/dist/electron.exe"`。
- 重建執行包：上面那個 electron 跑 `wine-native/tools/build_web_runtime.js D:/Downloads/muse-wine-worker/.wine-work/savestate/worker.js`。改了 `m0_run.js` 等執行期檔案要重建；取樣器本身不用。
- 量可存檔點（在 `D:/Downloads/muse-wine-worker` 執行）：
  `python .wine-work/tools/sim_gate.py --no-idle --name sp-cube --secs 60 -- bash .wine-work/savestate/savepts.sh cube cubes cube_3d.exe 40 10`（輸出名、遊戲資料夾、執行檔、秒、起算秒；結果在 `.wine-work/savestate/out/<輸出名>/`）。
- 為了省脈絡：盤點表已寫好變數與位置，不必再整檔讀 `m0_run.js`、`unix_host.js`、`wsrv_host.js`；用 `grep -n` 跳到要改的地方。整檔讀一次約用掉 12 萬字元。
- 撞牆紀錄：第一棒讀完全部宿主程式就用到 29% 脈絡，錄製還沒開始寫。
- 存讀驗收（取樣器）：`SAMPLER_VCLOCK=0.05 SAMPLER_STATE='{"from":起秒,"frames":格數,"diff":1,"save":"檔"}'` 同行程存讀各跑一段並比對；換行程用 `{"from":,"frames":,"load":"檔","expect":"檔.json"}`。`diff` 會列出最後狀態不同的位元組。現成批次在 `.wine-work/savestate/batch*.sh`；用顯示卡的程式走 `ggl.sh`（隱藏視窗）。
- 錄製：`SAMPLER_REC='{"from":起秒,"traps":400,"ms":60000,"file":"檔.wrec"}' SAMPLER_REC_END=1`。停止一定要在最外層切片返回之後（`opts.tick`）。
- 畫面比對不同時，先懷疑「漏存的時間變數」：`m0_run.js` 的 `lastYield` 漏存過，讀檔後時鐘倒退，伺服端時間停了一段。
- `gfx-idiom/gl_state.gltest.js` 要真的 WebGL2：設 `FA_GL_TEST`、`FA_GL_LOG`，用 electron 跑 `gl-run x x x 30 x`。

## 8. 量測結果（2026-12-26，i5-2320、GT 720，機器同時有其他程式在跑）
可存檔點（數的是主迴圈最外層切片返回且 `saveReady()` 為空的次數）：
| 程式 | 每秒 | 最長間隔 | 區間 |
|---|---|---|---|
| 立方體 | 1487.7 | 375 毫秒 | 3.5～11.7 秒 |
| WinQuake 計時展示 | 968.3 | 472 毫秒 | 20～60 秒 |
| 大戰 | 10201.6 | 179 毫秒 | 380～440 秒 |

存讀後逐格比畫面（固定時鐘；A＝不中斷續跑，B＝讀回後跑同樣格數）：
| 程式 | 方式 | 相同格數 | 切片數 | 最後狀態 |
|---|---|---|---|---|
| 立方體 | 同行程（併入 v846 後） | 30／30 | 157＝157 | **逐位元組相同** |
| WinQuake | 同行程、換行程（併入 v846 後） | 300／300 | 5704＝5704 | **逐位元組相同** |
| GLQuake（真的 WebGL2） | 同行程、換行程（併入 v846 前） | 300／300 | 817700＝817700 | **逐位元組相同** |
| 大戰（讀 440 秒存檔，跑 120 格後再存） | 同行程、換行程（併入 v846 後） | 300／300 | 26357＝26357 | **逐位元組相同** |

檔案大小：立方體 55.6 MB、WinQuake 63.3 MB。立方體存 224 毫秒、讀 122 毫秒；WinQuake 存 539 毫秒、讀 475 毫秒。

條件：固定時鐘；存檔時兩段都清掉翻譯與門檻計數，持久翻譯快取同一份。大戰先前走岔有兩個原因：`fsin`／`fcos`（已修），以及存檔動作本身推動了驗收用的虛擬時鐘（d7252177b 已修，只影響驗收，不是客體狀態漏存）。

`fsin`／`fcos` 每次耗時（鎖內）：修正前精度 24、53 位元 28～47 奈秒，64 位元約 9970 奈秒；修正後一律 195～209 奈秒。大戰每格約 1.6 次。

長切片（大戰 325 秒書籤，讀回後用真實時鐘跑 45 秒；翻譯全部從冷開始，所以比實際遊玩多）：超過 20 毫秒的切片 195 個、合計 9128 毫秒。翻譯好的區塊第一次執行 7424 毫秒（81%）、系統呼叫 1149、我們的翻譯 333、其餘執行 185、直譯 38。
原因：瀏覽器引擎把 wasm 函式延後到第一次呼叫才編譯。真實模組 60 個共 3989 KB：建 Module 41 毫秒、首次呼叫 442 毫秒（約每 100 KB 11 毫秒）、第二次 0.4 毫秒。另一個執行緒先對同一份 Module 呼叫過，主執行緒的首次呼叫降到 0.2 毫秒（`.wine-work/savestate/firstcall.js`）。

呼叫錄製（400 次呼叫，含記憶體）：
- 立方體：直譯與翻譯重播都全部一致（800 個事件、15690416 道客體指令）。
- WinQuake：原本重播走偏，原因是翻譯器的 `fsin`／`fcos` 把結果捨入到精度控制的位數，直譯器則保留 64 位元尾數。**已修（f5d7d5ca3，單獨一筆，領導會排進下一版）**：兩邊共用 `x87.js` 的 `trigCore`。修正後重錄，直譯與翻譯重播 400 次呼叫都全部一致。
  - 核對：`x87_prec_diff_test.js`（38160 組）、`x87_trig_fast_test.js`（快速路徑對 400 位元算法，16 萬筆）、`tools/x87_trig_repro.js` 都是 0 個不同。
  - 耗時：**未量到可引用的數字**。先前的數字是滿載下量的，要在鎖內用 `tools/x87_trig_bench.js` 重量。
  - 指令數不能拿來判定走偏：翻譯碼中途退回直譯的指令會重複計數，數字隨翻譯門檻變。
  - 浮點物件與鏡像來回 6000 組隨機狀態沒有失真（`fip`、`fdp` 不在鏡像裡，已另外存；存檔格式第 6 版，舊存檔不能讀）。
- 沒錄製時翻譯產物與改動前（93ec7c3e）逐位元組相同：立方體 66 個模組、WinQuake 714 個模組，不同 0 個（`rec_replay.js <檔> sha <舊的 x86_jit.js>`，舊檔在 `.wine-work/savestate/oldjit/`）。

## 背景暖機的實測結論（2026-12-26 晚）：這一版不能開，預設維持關閉

325 秒書籤、45 秒、暖快取，兩對方向一致（平均格 68.2→92.4、65.0→86.3 毫秒）。長切片超過 50 毫秒的第 1 對 69→21，但 20 毫秒級的變多。先前的「冷快取」那對不可比（舊版作廢重跑時用了已填的快取）。

**直接原因：主執行緒的 JavaScript 長時間拿不到最佳化版本。**
- 剖析（同一段 20 秒，舊／新）：`texture` 621／5214 毫秒、`draw` 174／2818、`guiHash` 130／298、記憶體回收 441／501（不是回收）、翻譯碼 11438／4040。
- 引擎紀錄（只有新版一輪）：載入書籤後約第 30～67 秒，最佳化過的 JavaScript 幾乎沒有產生（Maglev 2 份、TurboFan 2 份），同期 wasm 最佳化碼一直以每 2 秒約 3～5 MB 產出；wasm 排隊清空後，第 68 秒 JavaScript 一口氣補齊。
- 同期 `gl_raster` 的 `texture()` 貼圖比對迴圈在結束條件 `i === cur.length` 退回 5273 次（原因「比較缺少型別回饋」）：每次進來都退回慢版本，重新最佳化的工作排不到。
- 模組：整輪基礎版 9853 份、最佳化 1271 份（228 MB／91 MB，含重複發布）；同一函式從基礎版到最佳化相隔中位 17.1 秒、九成 39.0 秒。這是產生量，不是同時存在量（未量）。

**推論（未證實）**：wasm 最佳化工作占滿引擎共用的背景執行緒，JavaScript 排不到。舊版沒有引擎紀錄，所以「為什麼新版排隊比較長」還沒確認。

**可試的方向（都未做）**
1. `texture()` 的比對迴圈與 `guiHash` 拆成獨立小函式，避免退回後整個大函式重編。不開暖機也可能有好處。
2. 減少送去最佳化的 wasm 量（大區塊的大小或數量），或只暖真的會造成長切片的模組（提高 `min`）。
3. 換上延遲：等待中的區塊改成下一兩次執行就再問（原本 16 次），已寫好，遊戲中未量。
