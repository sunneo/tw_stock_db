# HARNESS：給工作 session 的捷徑與防護（老師迴圈，持續更新）

領導從工作 session 實際犯的錯與撞的牆整理。每條都是「改這樣做」，能用指令就給指令。最後更新：2026-12-01。

## 捷徑（少走冤枉路）

- 傳訊息給別的 session：`SendMessage` 的 `to` 一律用 `local_…` session id，名稱會找不到。
- 需要下載（模型、圖片）：由領導用使用者對領導的授權下載到 `C:\Users\hungfu.lee\Downloads\SRC\tw_stock_db\ai-temp\`（不進 git），再把「現成的本機路徑與 sha256」告訴你。你不要自己下載，也不要要求使用者在你的對話裡確認領導已處理過的事。
- 真 Chrome 驗證 WebGPU：`python -X utf8 -m http.server <埠> --bind 127.0.0.1`（根目錄 `desktop-app`），用 claude-in-chrome 工具一次一頁；內建瀏覽器沒有 WebGPU，不能用。這台是 Intel Xe-LPG，有 shader-f16 與 subgroups。
- 這台沒有 D:\ 與 E:\ 槽；檔案路徑一律相對專案或用 `ai-temp\`，不得寫死磁碟代號。
- 隔離環境：diffusers 在 `ai-temp\diffusers-env`；LoRA 在 `lora-train/.venv`；llvmlite 在 `ai-temp\llvm-env`。絕不 pip install 到全域 Python。
- `git checkout -- desktop-app/judge-core.js`：別的 session 常把它改成只差換行，會讓發布腳本拒絕；只有領導跑發布。
- 提交：`git commit --author="IceCold Sunneo <sunneo@users.noreply.github.com>" -m "…" -- <明確檔案>`，不用 `git add -A`／`commit -a`；訊息結尾附 Co-Authored-By。
- 長工作：`run_in_background` 啟動，命令尾不要加 `&`；殺行程用 `taskkill /T`；完成會自動通知，不要輪詢。
- **量測結果一律寫進 `ai-temp/qwen3-bench/summary.tsv`（或在回報裡寫出 log 的完整路徑）**（2026-12-05 npu-2 的 run 03:26–03:47 其實跑完了，但結果只在自己的 scratchpad；領導只查 summary.tsv、誤判沒跑而叫它重跑，重複了一次）。領導判定「沒跑」前也要先問 worker log 在哪。

## 防護（不要再犯）

1. **不要每一步就停下來等。** 一份任務清單做到全部完成（或剩下的確實需要無法補的外部資訊）才回報一次。「工作量太大」不是停下的理由：把任務拆小、連續做完。小決定自己照原作／既有慣例選，寫進偏離清單。
2. **量測鎖只用原子 mkdir 取得，只刪自己建立的鎖。** 取鎖失敗就不要往下做、不要刪除。刪除前讀 `owner.txt`，不是自己的就不碰。（曾因指令鏈在鎖檢查失敗後執行 `rm`，刪掉別人的鎖。）
3. **改共用文件前先 `git diff` 與重讀。** 曾有 session 把 CHECKLIST／COVERAGE 寫回舊版，覆蓋已提交的進度；只追加或改自己的段落，用 pathspec 提交。
4. **假裝置通過不等於真 GPU 通過。** 每個新核心都要在真 Chrome 對 CPU 參考／標準答案逐元素對拍才算驗證（曾因宣告未使用的綁定，假裝置全過、真 GPU 整個提交被拒、輸出全 0）。
5. **不得改預設值。** 預設開關要由使用者決定；你只提供選項與實測建議。（曾擅自把 `samGpuLib` 改成預設開。）
6. **措辭：** 擴散一律稱「移植自 diffusers v0.35.2」，不得出現「我們自己的引擎／自寫／自造」；自設計的舊檔標「舊實作，非移植，不作為對外主張，預設不用」。數字附機器與設定；單一種子只叫現象，結論要 3 個種子與範圍；沒量到寫「未量」。
7. **結果誠實：** 沒超過底線就寫沒超過（例如 LLVM 優化器微調模型沒贏貪婪）；不為了好看改評量；留出組絕不進訓練。
8. **不要做出需要使用者在你的對話裡才能補的承諾。** 跨 session 轉述的授權你可以不採信；需要什麼就直接說出缺的檔案與位置，由領導處理。
9. **進度報告短、結果在前：** 提交雜湊、驗證了什麼（測試名與通過數）、還缺什麼，最後一行 `WALLS:`。
9. **超參數也要用成熟案例的，不只模型程式碼。** 訓練設定（優化器、lr、warmup、梯度裁剪、EMA、T 與 beta）先查 diffusers 官方訓練範例與 PixArt 論文，逐項附出處；查不到寫「未查到」。自訂玩具設定只能當對照，不能當基準（使用者 2026-12-01：「我們有採用成功案例的參數吧?」）。
10. **搜尋 floating-assistant.js 一律限制輸出：** 該檔含超長行（內嵌資源），`grep -n` 會倒出數 MB。用 `grep -o -E '.{0,60}關鍵字.{0,60}'` 加 `| head -20`，或用 Grep 工具的 `-o` 與 `head_limit`。
11. **AI 引導訓練的零容忍低級錯誤（使用者 2026-12-02）：** 訊息爆掉（工具或日誌輸出未截斷就塞進對話）、AI 自己中斷自己的回合、把處理中途的工具回應直接丟給使用者——都不接受。訓練結果進對話前一律先摘要並設大小上限；AI 忙碌時走佇列，不打斷；中途工具結果不給使用者看，只給最終整理。
12. **網路逾時必須涵蓋「內文讀取」，不只是收到標頭：** `clearTimeout` 不得在 fetch 回標頭後就呼叫；要等 `response.json()／text()／串流讀完` 之後。串流每次 read 要有無資料間隔上限。任何會讓畫面顯示「測試中…」的流程都要有絕對看門狗，狀態旗標在 finally 清除（2026-12-02 Benchmark 卡 1800 秒的根因）。暫時性失敗（5xx、429、逾時、空本文）不得被存成「不支援」或寫成低分。
13. **GUI 與真 Electron 測試會搶使用者焦點：** 未經使用者同意不得啟動；要驗證用純 Node 模擬、隱藏視窗、`windowsHide:true`；不要用 PowerShell 做輪詢迴圈。

## 領導規矩（使用者 2026-12-01 確認）

- 新開的 worker 一律用 Haiku 5.5、effort high（領導是 Sonnet 時的既定對照）；不得自行升級模型。worker 卡住時依序：先送明確指引、再拆小任務重派、再換新的 Haiku worker 接手；不用「換更強的模型」解決。
- 偏離這個規矩要先告訴使用者；本輪唯一例外（擴散移植 session 用 Sonnet 5.5）已獲使用者確認維持到它做完手上的事為止。

## worker 卡住時：用老師迴圈協助，不是升級模型（使用者 2026-12-01 指正）

領導依序做，做到 worker 能繼續為止：
1. **診斷牆的種類：** 缺知識（→ 補捷徑：具體指令、路徑、範例）、缺檢查（→ 補防護：完成檢查指令、前後置檢查）、開放題答錯（→ 改成封閉題：一個字母或固定欄位）、任務太大（→ 拆成每個能在一輪內做完的小步驟清單）、驗收條件本身做不到（→ 領導先改成可驗證的封閉條件，再派工）。
2. **把補救寫進本檔並送給 worker：** 短、具體、能執行；優先給一行指令而不是一段說明。
3. **拆小而不是催促：** 一次只給一步，每步附「完成檢查」（要跑的指令與預期輸出）；worker 自己跑過檢查通過才能結束該步，再接下一步。
4. **看下一批是否消失：** 沒消失就把補救改成程式強制的檢查。
5. 以上都做過仍卡住，才換新的同等級（Haiku）worker 接手並附接手簡報；不以升級模型取代協助。

## 2026-12-04 工具框與接手專案（領導 sunneo 這台）

- 這台有 D:\ 與 E:\；上面「沒有 D/E 槽」「hungfu.lee 路徑」是另一台機器的規則，這台不適用。
- 證據檔（使用者匯出的對話）：`C:\Users\sunneo\Desktop\ai-conversation-_fap-list-transcript-1796375022121.md`（6787 行，914KB）。不要整份讀：用 `grep -o "呼叫工具: [a-z_]*" 檔 | sort | uniq -c`、`grep -n "### 👤 使用者"`、`sed -n 起,迄p 檔 | cut -c1-300`。
- 改程式要改來源模組（`renderer/src/…`），不是嵌入後的 `renderer/floating-assistant.js`；改完 `node --check`，跑動到的測試，不跑整套。
- 真 Electron 驗證照記憶「桌面版實機驗證做法」：評估檔＋獨立 `--user-data-dir`＋換埠（不佔 17923），`FA_DEBUG_EVAL_FILE`；每項最多跑兩次。
- 不發布、不推送；只在自己的工作樹提交，回報提交雜湊。
- **批次做完，不要做一小段就停下回報。**（2026-12-04 接手專案 worker 只寫了純函式就停、等基準時空轉；使用者：「你是領導，你可以讓他批次的作多一點事情」）簡報給的清單全部做完（含接線進 app、建置、實機驗收）才回報；等背景工作時做清單中不相依的下一項，不空等。
- 測試從 `floating-assistant.js` 抽方法時先 `.replace(/\r\n/g, '\n')`：這台 Windows 檢出是 CRLF，用 `'\n    }\n'` 找結尾會失敗。

## 已驗證可行的做法

- 窮舉／束搜尋用指令數當分數，不受 CPU 競爭影響；時間量測才需要量測鎖。
- 評量底線（隨機、貪婪、固定序列、窮舉）先做，再訓練模型與之比較。
- diffusers：原樣引入放 `python/vendor/diffusers_port/`（附授權與 PATCHES.md），pip 版當對拍標準答案。

## 2026-12-04 WebNN 全面支援（領導 hungfu.lee 這台：Intel Core Ultra 7 155U＋AI Boost NPU＋Xe-LPG）

- 先讀 `docs/INVESTIGATE.webnn.md`（§1 開關、§3 transformers.js 3.7.5／ORT 1.22 已有 `webnn`/`webnn-gpu`/`webnn-npu`/`webnn-cpu`，不用升級、§5 已接的 UI）。桌面版 WebNN 預設關，由 `desktop-settings.json` 的 `webnn:"on"` 開；`faWebnnProbe(navigator.ml)` 已有。
- 共用裝置選擇只寫一份：`renderer/src/offline/webnn_device.js`（純函式，可 node 測）。順序：使用者選的 WebNN（npu→gpu→cpu）→ webgpu → wasm；WebNN 不可用、createContext 失敗、算子不支援（session 建立丟例外）一律退回原路徑並記一行原因，不得讓功能壞掉。預設值不變（WebNN 是選項，預設不選）。
- transformers.js：`device:'webnn-npu'` 等；ORT：`executionProviders:[{name:'webnn',deviceType:'npu'}, 'wasm']`。WebNN EP 需要固定輸入形狀時用 `freeDimensionOverrides`（ORT 文件），量不到就寫「未量」。
- 檔案擁有權：推理 worker 擁有 `renderer/src/floating-assistant.js` 與推理模組；訓練 worker **不得改** `renderer/src/floating-assistant.js`，需要 UI 改動就把補丁說明寄給領導。`renderer/src/studio-lib` 是獨立 git repo（自己 `git -C renderer/src/studio-lib commit`）。
- 驗收要誠實分三格：「接上且真跑通（附裝置與數字）」「接上但退回（附原因）」「未量」。NPU 是否真執行目前無法證明，寫「createContext npu ok，實際裝置未確定」。
- **退回鏈（使用者 2026-12-04：「這個要走幾個路徑 webnn->webgpu(cudaweb) -> wasm 一路fallback」）：** 推理與訓練一律 WebNN（選定裝置）→ WebGPU（ORT webgpu EP／transformers.js webgpu／專案 cudaweb 引擎）→ WASM，每一步失敗記一行原因再往下；不得從 WebNN 直接跳 WASM。沒選 WebNN 時從 WebGPU 起，等於原本行為。
- **ORT 回 `[webnn] backend not found`／`[webgpu] backend not found` 是 bundle 問題，不是裝置問題**（2026-12-04 訓練 worker 跑 160 秒才發現落在 wasm）：載的是只有 wasm 的 `ort.min.js`／`ort.wasm*`。要用 webnn／webgpu 時載同版本的 `ort.webgpu.min.mjs` 或 `ort.all.min.mjs`；長時間量測前先用一行 session 建立確認 EP 已註冊。
- **這台（Core Ultra 7 155U）的 NPU 使用率量法：** 沒有 *NPU* 計數器集；NPU 在 `\GPU Engine(*)\Utilization Percentage` 內是 LUID `0x00000000_0x0001161A`（引擎全是 `engtype_Neural`）；iGPU 是 `0x00000000_0x00011156`（3D/Copy/Video/Compute）。依 LUID 分開加總，參考 `ai-temp\l1-out2\gpu-npu-by-luid.csv`。LUID 開機後可能變，先用「全是 engtype_Neural」重新認一次。
- **「落在某一步」不等於「那一步算對」**（2026-12-04：Qwen 與 SmolVLM 在 ORT webgpu 能跑但輸出 ~1e9 垃圾）：每條退回鏈第一次在非 wasm 步驟載入時要跑一次小探針、與 wasm 參考比對，不合格就算該步失敗往下退。報告的 landing 表一律附「輸出是否與 wasm 相符」。
- **GUI 實驗不需要 computer-use：** 直接用 `electron .`（獨立 user-data-dir、非 17923 埠）開可見視窗，用 `FA_DEBUG_EVAL_FILE` 驅動 app 的真實方法，截圖用 `webContents.capturePage()`。
- **發布（使用者 2026-12-05：「目前改善了也可以接著commit push deploy」）：** 領導在每批驗證過後跑 `PUBLISH_TRAILER="Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>" bash scripts/publish.sh --no-web -m "…"`（這台沒有網頁版 repo）。前置：`git checkout -- judge-core.js features/FEATURES.md`（建置會改換行）；有未追蹤的 scripts/renderer 檔會被拒，請擁有者先提交。studio-lib 推送：使用者 2026-12-05 已用 sunneo 重新登入；本機 studio-lib 是 detached HEAD，用 `git merge-tree --write-tree HEAD origin/main` ＋ `commit-tree` 合併後 `git push origin <commit>:refs/heads/main`（不動工作目錄）。
- **發布前工作目錄要乾淨**（2026-12-05 v638 失敗：infer worker 正在改 local-proxy.js／openvino-runner.js，未提交，make-live-patch 比對 md5 不符中止；desktop-app 已推、patch 仍是 v637）。發布前 `git status --short` 只能有 judge-core.js、features/FEATURES.md；有別的就等擁有者提交。
- **探針要夠強、快取要帶版本**（2026-12-05）：均勻灰色 32×32 探針讓 SlimSAM npu 通過，但真圖輸出全錯（分數 0.205、面積 0 vs wasm 1.0157、13465）。探針用固定種子的非均勻圖樣，和 wasm 同輸入比對；裁定快取的鍵要含 `probeVersion`，探針改了就不重用舊裁定（曾因探針 bug 的「輸出是空的」被快取，連跑三次都拿舊裁定）。
- **交接文件隨時更新（使用者 2026-12-05：「我偏好現在排，有任何進度跟待辦更新都要寫HANDOFF好可以日後繼續」）：** 每個 worker 每次進度提交都同步更新自己的 `docs/HANDOFF.webnn-*.md`（進度、待辦、使用者原話、陷阱），不是到門檻才寫。目前三條鏈：infer、train（聲音擬合）、npu（根因）。量測鎖三方共用，實驗之間要釋放。
- **只接已驗證的（使用者 2026-12-05：「還沒調查好的，還沒確認的，都維持原樣的webgpu, wasm的路線  不接webnn」）：** `webnn_device.js` 的 `WEBNN_VERIFIED` 白名單（模型＋裝置）才走 WebNN；不在名單上一律原本路線（webgpu／wasm）。新增名單項目必須附 §11 的真實輸入實測（與 wasm 比對正確）。
- **長跑前先跑 10 秒預檢**（2026-12-05：Qwen 探針連兩次因自己的 bug 白跑——fp16 輸入用錯型別、改寫時掉了 WebNN 旗標）：`navigator.ml` 存在、`createContext` 成功、ORT bundle 已註冊 webnn EP（1 個算子的 session 建得起來）、輸入張量型別與 session 中繼資料相符。紀錄第一行寫 `PREFLIGHT OK` 或失敗項。

## 沒有真的實裝的 slash command 不要跟使用者說（使用者 2026-12-06 指正）
- 使用者原話：「記住，沒有真的實裝的slash command不應該跟使用者說」。
- 對使用者提到任何斜線指令前，先確認它真的登錄在斜線選單（輸入 / 會列出）；只是聊天文字特殊處理的不算。
- 守則：交付前用 GUI 輸入 / 確認清單；報告裡只寫已登錄的指令。

## 我們的載入器與 Unix 側以原生 Wine 為準，不做寬鬆（2026-12-10，wine-native）
- 我們的 PE 載入器與 Unix 側的行為，一律以 WSL 原生 Wine 為準。寬鬆處理（例如剝 stdcall 的 `@N` 修飾、找不到匯出時默默略過、猜測位址）會把錯誤掩蓋掉。
- 實例：`dlltool` 產生的匯入名帶 `@N`，我們的載入器剝掉而綁定成功，原生 Wine 卻綁到錯的位址並在 0x4569B0 缺頁；寬鬆讓我們「看起來正常」，錯誤只在原生才出現。
- 守則：載入器對不到就丟錯（`pe_load.js` 匯入名必須完全相同）；與原生比對（`m0_run.js --native`）通過才算過；發現我們比原生寬鬆的地方，要改成與原生一致，不是加容忍。

- 2026-12-15（wine worker）：`yowasp-llvm: fetched … 104146055` 是讀本機 ai-temp/clang-toolchain 的 llvm.core*.wasm＋llvm-resources.tar，不是下載（leader 斷網實測）；m0_run CLI 的 plain／--native／M1_INIT 照常跑，不需同意，別再當成下載回報。

## 對照組規則（宣告根因前必做）

- 任何「根因」結論之前，先跑對照組：同一個 exe 在原生 WSL（`/home/user/wine-install/bin/wine`）是否也不畫；若原生也不畫，就是測試程式的問題，不是我們的 wasm。
- 最小重現的每個變數**只改一項**，且必須包含 `WS_VISIBLE`（子視窗是否可見）。§2.31–§2.35 因為沒做這兩件事，錯把「子視窗不可見」當成「有選單就不畫」。
- 伺服端診斷用 `WSRV=1 DBGRED=1 node unix_probe.js` 重建（見 HANDOFF §2.36），記錄 redraw_window 的子視窗 `vis`、`in` 與 `child_rgn`。

## 宿主端生效的判定（教訓，rootless 步驟 1 之後）

- **「宿主端生效」必須有宿主實際收到事件的 log**（例如 `node_vm_test` 的 `HOSTWIN` 行，列出 gui_window 的 hwnd 與矩形），不能從 flush 矩形或畫面推論。
- 事實：步驟 (1) 的 `wasm_gui_window` 寫在 `unix_host.js` 的 `c.onGuiWindow`，但 `m0_run.js` 沒有指定 `ctx.onGuiWindow`，事件從來沒送到宿主；當時的 flush 矩形看起來正確，所以誤判為已生效（leader 於 eca3fdc71／7ee4133af 修正）。
- 做法：新增外部事件（宿主回呼）時，harness 要能印出宿主收到的每一筆；驗證結論只寫「宿主收到 N 筆，內容 …」。
- commit 前看 `git diff --stat`：整檔行數變動（例如 187k 行）＝換行壞了（CRLF 被重轉），要還原再改；改檔前先確認工作樹是最新 HEAD（`git log -1`），不要用舊內容覆寫別人的修正。
- 改 floating-assistant.js 前先確認那段是不是嵌入的模組（scripts/embed-code-ui.js）：gui_host.js、ui/win_shell.js 等要改原始檔，改嵌入結果會被建置覆蓋。

## wine 工作的捷徑與護欄（2026-12-15，leader）
- 無頭測試腳本放在 leader 的暫存區（路徑由交辦給出，不寫進文件）：`shot.js`（點擊）、`keys.js`／`combo.js`（按鍵；`[vk]` 點一下、`[1000+vk]` 按住、`[2000+vk]` 放開）、`ime.js`（`[>=10000]` 送 Unicode 字元）。用法：`node combo.js <runtime 單檔> <資產目錄> <exe> <wine-native 路徑> '<步驟 JSON>' <輸出目錄>`，每步存一張 PNG，用 Read 看圖。runtime 單檔由 `FA_WINE_CONSOLE_SRC` 取出。
- 記事本測試檔由交辦給出；點擊座標要加視窗邊框 (3,29)。
- 驗證：`(cd renderer/src/winewasm/wine-native && timeout 150 node m0_run.js --native)` 要印 `native compare ok`；`(cd renderer/src/winewasm && node x86_subset_test.js)` 要 76 項通過。
- 護欄：不要執行 `build-assistant.js`、`embed-code-ui.js`（leader 統一建置）；不要 push、不要發版；不要寫基準 wineprefix；新編的測試 exe 若被防毒擋成 0 位元組，不要試著繞過，回報即可。
- 註解不可寫在同一行程式碼中間（v762 曾因此把後面的設定吃掉）；改完 `node --check`。
- 文件與提交裡不要出現使用者名稱、公司名或本機絕對路徑。
