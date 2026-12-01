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

## 領導規矩（使用者 2026-12-01 確認）

- 新開的 worker 一律用 Haiku 5.5、effort high（領導是 Sonnet 時的既定對照）；不得自行升級模型。worker 卡住時依序：先送明確指引、再拆小任務重派、再換新的 Haiku worker 接手；不用「換更強的模型」解決。
- 偏離這個規矩要先告訴使用者；本輪唯一例外（擴散移植 session 用 Sonnet 5.5）已獲使用者確認維持到它做完手上的事為止。

## 已驗證可行的做法

- 窮舉／束搜尋用指令數當分數，不受 CPU 競爭影響；時間量測才需要量測鎖。
- 評量底線（隨機、貪婪、固定序列、窮舉）先做，再訓練模型與之比較。
- diffusers：原樣引入放 `python/vendor/diffusers_port/`（附授權與 PATCHES.md），pip 版當對拍標準答案。
