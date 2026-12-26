# Wine-on-wasm 交接（接手從這裡開始）

更新：2026-12-27，v850。舊的入口索引（2026-12-22，r770）在 git 歷史裡。

## 1. 開場提示
> 接手 Wine-on-wasm。先整份讀完 `desktop-app/docs/HANDOFF-wine-wasm.md`（含使用者原話與工作方式），照著做。使用者已要求在 v850 之後停止，**他說要繼續才開工**，開工時從第 3 節第一項做起。若以領導身分做，執行 `low-context-long-run` 技能。第一則回覆用一行確認讀過，以及準備開始哪一項。

## 2. 概況
**目標**：讓老 Windows 遊戲與一般 32 位元程式在瀏覽器裡的 Wine 順暢執行。路線圖與不支援清單見 `DESIGN.wine-roadmap.md`。

**狀態**：v850 已發布（2026-12-27）。單元測試除已知舊失敗外全過，九款迴歸全過，真桌面版的關閉、讀檔、雙程式、主控台視窗全過

**v850 做了什麼**
| 項目 | 原因 | 結果 |
|---|---|---|
| 輸入一到就交給程式（`wsrv_host.js` `feedLive`，由 `m0_run.js` 主迴圈每 20 毫秒讓出時呼叫） | 一直重畫的程式先看共用的佇列旗標，沒有新訊息就不問伺服端，最多 3 秒才問一次；我們以前只在它來問時才交輸入。滑鼠、鍵盤、關閉都可能晚到最多 3 秒 | 立方體按 × 到視窗消失：1.8～2.9 秒 → 0.11～0.18 秒；重開讀舊存檔後按 ×：3～8 秒 → 0.1～0.3 秒 |
| 程式結束先收視窗，翻譯快取在背後落盤（`gui_over` 訊息） | 落盤最多等 2 秒 | 視窗不等落盤；終端機提示字元仍要等它 |
| 翻譯器補上無條件跳躍漏掉的跳回分派（`x86_jit.js` `case 'jcc'` 的 `ins.cc === -1`） | `e0d266c66` 改二元樹分派時漏的；結果正確但每圈離開模組一次 | 40 個區塊的鏈：編譯 34 次 → 1 次。大戰重播（w23 量）：工作指令 −5.2%、記憶體讀寫 −22%、模組進出 −46%。**是指令數，沒有計時** |
| 內建主控台視窗（步驟 1～3） | 使用者要求；行程仍是原程式 | 印字、顏色、中文、整行與單鍵輸入、`>`、`>>`、管線。細節 `HANDOFF-wine-dynarec-gpu.md` 9.40、9.41 |
| 錄製指令並用 LLVM 重建比較 | 找出翻譯器多做了什麼 | `REPORT.wine-jit-vs-llvm.md`，工具 `wine-native/tools/llvm-cmp/` |

**位置**
- 主線：GitHub `sunneo/tw_stock_db` 的 `desktop-app`；這台的遠端名稱是 `github`，`origin` 是本機另一個資料夾。
- 工作者分支都已併入主線並推送：`claude/wine-savestate-9501f8`（工作目錄 `.claude/worktrees/wine-d3d-webgl2-7a455c`）、`claude/wine-d3d89-gpu`（`.claude/worktrees/wine-gpu-fs-w9-0eb5af`）、`claude/wine-frame-time`（主目錄，設計文件）。
- 本機資料：`D:/Downloads/muse-wine-worker/.wine-work/`（素材、遊戲、書籤、打包好的執行器），不可提交。
- 線上轉接元件版本：ddraw 22、glide3x 3、dsound 3、opengl32 3、d3d8／d3d9 2（v850 沒有變）。

**分項文件**
| 主題 | 檔案 |
|---|---|
| 顯示卡、檔案系統、主控台視窗 | `HANDOFF-wine-dynarec-gpu.md`（第 9 節最新） |
| 即時存檔、錄製、LLVM 比較 | `HANDOFF-wine-savestate.md`、`DESIGN.wine-savestate.md` |
| 主控台視窗後續 | `DESIGN.TODO.wine-console.md` |
| Direct3D、3dfx、影片 | `HANDOFF-wine-d3d-gpu.md`、`HANDOFF-wine-glide.md`、`HANDOFF-wine-video.md` |
| 更早的紀錄 | `HANDOFF-wasm-wine.md`（很長，需要時才查） |

## 3. 待辦（依序）
1. **計時（機器閒置時）**：書籤 `ft battle`，v849 與 v850 交錯各至少三輪：`bash D:/Downloads/muse-wine-worker/.wine-work/tools/wsnap.sh ft battle 10 --timed --worker D:/Downloads/muse-wine-worker/.wine-work/wine_worker_rel849.js`（再換 `rel850`）。要回答：補了跳躍之後每格快多少。書籤讀完的頭十幾秒是首次編譯（每秒只有 1～5 格，v849、v850 相同），要用 `--after` 跳過；但這個書籤的大戰約 15～20 秒就結束，得先另存一個快取已熱、離結束更遠的書籤。粗看 14 秒內 v849 畫 20、22 格，v850 畫 23、30 格（使用者在用電腦，只能確認沒有退步）。範圍重疊就寫「分不出差別」。
2. **翻譯器差異清單的下一項**（`REPORT.wine-jit-vs-llvm.md`）：第 4 項浮點區段（`x87Plan` 的 `stale`）→ 第 2、3 項權限檢查 → 第 5 項換區塊改 `br_table`。每項先用 `tools/llvm-cmp` 確認 11 組輸出逐位元組相同，再計時。改了翻譯器，程式碼指紋會自動讓舊快取失效，不必改代號。
   - 開工前最好先做回測：用已知答案的 `present565`、`x87_span` 檢查「指令數變少」能不能預測「變快」。
3. **主控台視窗步驟 4、5**：滑鼠與調整大小、存讀檔。
4. **舊帳（機器閒置才量）**：只畫最新一張的效果（v848 沒量就發布）、玩久之後的停頓、系統呼叫停頓（最長 298 毫秒）、GLQuake 某次存檔停 2.4 秒（原因未明）。
5. **擱置**：Diablo II 載入黑畫面過久、三種模式的速度、`-d3d` 夜間地面斜紋；Diablo 1 重錄影片；Half-Life: Uplink；Direct3D 著色器；多行程；授權聲明（`THIRD-PARTY-NOTICES.md` 沒有 Wine 條目）。
6. **等使用者**：審查不支援清單；路線圖的遊戲名單、過關數字、最低硬體。

**沒驗過的**
- 使用者還沒在自己的桌面版確認 v849／v850：關閉、`/mnt`、「編輯路徑」按鈕（從沒實際按過）、存讀檔後的聲音。
- 輸入變即時之後，遊戲的操作手感沒有真人試過。
- 主控台視窗只用自己寫的測試程式驗過；`./程式.exe`（不加 `wine`）沒有單獨驗。

## 4. 工作方式
- 一律用繁體中文回報，句子裡不夾英文縮寫；先講結果。工作者的數字沒有自己驗過就說是它的報告；說錯要公開更正。
- 支援度第一，再求效率；正確優先於快，畫面或行為變了就退回。首次編譯停頓可接受，看的是玩久之後的速度。
- 原遊戲目錄唯讀；遊戲檔、影片、存檔與錄製檔（含遊戲記憶體）都不提交、不上傳。
- 絕不讀、不提交 `desktop-app/builtin-secrets.json`。不裝套件、不刪 `node_modules`。
- 只停自己開的程式；不碰使用者的瀏覽器、正在用的桌面版、排程工作。會在他桌面跳出視窗的事先說。
- 使用者的授權資料夾絕不刪；重置只重置終端機裡的虛擬檔案系統。
- Wine 這條線的提交、推送、發布有常設授權（第 5 節）；其他介面改動要他說「發布」。上傳素材到 `wspi-wasm-assets` 要先問。
- 使用者用電腦時不計時、不跑重負載。避開股市更新：06:00、11:30、13:35、18:00，各約 10 分鐘。
- 計時一次只跑一個，新舊交錯；超過約 10 秒的滿載工作先拿 `.wine-work/SIM.lock`（`mkdir` 取得，只移除自己的）。

**發布步驟**：乾淨副本 `pub818` 與腳本在 `E:/Temp/claude/1845096e089295dd/e49cfb73-b239-407d-a0c7-0036bc8d60d4/scratchpad`（重開機或清理後可能不見；不見就重新複製主線，照下列步驟做）。
1. 併入分支；產物衝突一律取自己的再重建，不要手工解。
2. `tools/build_web_runtime.js` 打包執行器；`node scripts/embed-code-ui.js && node build-assistant.js`（約 3 分鐘，放背景）；五個檔案 `node --check`。
3. 單元測試 `utrun850.sh`；九款迴歸 `r850.sh`（`tools/regress_games.sh`）；真桌面版 `tools/app-run`（`var.js`、`load.js`、`two.js`、`console.js`）。
4. 推主線，`lockpub850.sh` 發布。看到「遠端檔案一致」、`PUBLISH_DONE`、遠端 `manifest.v2.json` 版本正確，才能說發布了。
5. 做下一版時用 `sed` 把 `v850`、`rel850`、`ut850`、`k850`、`publish850`、`u850_` 各自換掉，不可直接換 `850`；發布腳本裡的提交編號與說明要改。

## 5. 使用者原話
- 2026-12-23：「接下來請持續完成，直到可以達到正常運作，順暢的目標。包括魔法少年、diablo , winquake, glquake, diablo 2, half life-uplink 要讓裡面認得d3d, opengl, 並讓不支援3d的，可以用ddraw/d2d的優化去改寫，來達到順暢繪圖的目標 要有錄影 要有進步的報告，每次進步都要commit, push, deploy 碰到reset limit必須寫好handoff, commit, push 接下來都要自動產生接手的任務，不要特別過問」
- 2026-12-22 前後：「我們不要軟體光柵  要讓runtime jit把idiom抓出來動態改寫做dynarec 去改寫成openg或d3d」「支援度，availability第一，接著必須優化效率到playable…」「編譯時間可以有停頓，但是要做到tcache…persistent…」
- 2026-12-24／25：「fap的不要刪  重置只重置terminal裡面的虛擬檔案系統」
- 2026-12-26：「應該要做到錄製中間的呼叫，在llvm直接寫出類似的場景的code，來比較兩邊產出wasm的差異」「挑需要的地方來錄製指令，再去分析跟重建模擬程式，再來優化演算法來看效果」
- 2026-12-26：「第一次編譯的時間還能接受，本來編譯就有overhead，隨著玩的過程變順還是可以接受」「一般windows也支援更好」「但僅限我們wine的範圍」「不支援的原因我會review看是否合理」
- 2026-12-27：「快捷鍵沒有沒關係  因為他們是標準程式」
- 2026-12-27：「就幫wine內建一個console視窗，所有主控台程式他就開那個console視窗程式，整個process仍是原有的程式 因為我們儲存的對象是主體，裡面開的subprocess應該不算數」
- 2026-12-27：**「把錄製指令，關閉做完後就commit, push, deploy, 留下HANDOFF後停止」**（目前有效：不自動接棒）

## 6. 交接方式
執行 `low-context-long-run` 技能。領導不交棒；工作者門檻 60%（Opus）。目前沒有工作者在跑，也沒有啟動接手者。

## 7. 陷阱
- **測關閉與輸入要像真人**：先在畫面上移動、拖動再按 ×。v848 就是測試直接點按鈕，沒發現關不掉。
- **結果正確不代表翻譯正確**：漏掉的跳回分派結果全對，只是慢；`b2_test` 還因為它才會通過。新測試 `x86_jit_jmp_dispatch_test.js` 改看進模組的次數。
- `floating-assistant.js` 很大，`grep` 會當成二進位：加 `-a` 並限制時間；裡面有假的衝突標記。
- 存檔相容：格式版本、執行檔、伺服端與轉接協定版本要一致；多了沒登記的欄位會拒絕讀。改轉接元件或存檔碼後要跑 `state_compat.test.js`。
- 已知的舊失敗（不是退步）：`terminal_fastpath`、`terminal_progress`、`linux_abi_m4`、`samples*`、`seg_movx16_diff`、`abi_layout`、`node_vm_test`、`x86_accel_diff`、`x86_accel_f64_diff`、`x86_alpha_loop_diff`；`timer_test`、`prot_test`、`shared_map_test` 時好時壞。
- 檔名不可叫 `con.js`（Windows 保留名稱）。
- 畫面格數受機器忙碌影響很大，新舊版要交錯比，不能拿不同時段的數字比。
