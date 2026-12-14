# HANDOFF: floating assistant 大輸入分輪讀取（big input）

更新：2026-12-14（第三輪，步驟 2–5 完成）　來源：Redmine AI Chat 的 docs/AUDIT-large-input.md、app/models/redmine_ai_chat/big_input_reader.rb

## 已完成

| commit | 內容 |
|---|---|
| 225c09ecc | `renderer/src/chat/big_input.js`（共用純函式）＋ `big_input.test.js`（第一輪） |
| 5bd6f0162 | 步驟 1：`FaLlm.fetch` 大請求守門 |
| 42d4c68ab | 交接文件（第二輪） |
| （本輪，見 final message） | 步驟 2–5：貼上入口、歷史累積、測試、build |

### 步驟 1（5bd6f0162）

- `renderer/src/floating-assistant.js`（**可編輯原始碼**；`build-assistant.js` 產生 `renderer/floating-assistant.js` 與 `.min.js`）
  - `/* BIGINPUT-BEGIN */ … /* BIGINPUT-END */` 區塊（`const FA_BIG_INPUT_SRC`），由 `scripts/embed-big-input.js` 寫入（只改這一段）。**改了 `renderer/src/chat/big_input.js` 之後一定要重跑 embed，再跑 build。**
  - `FaLlm.bigInputMod()`、`FaLlm.guardRequest(init, h)`：chat 請求超過 `requestMaxChars`（60000，`window.FA_REQUEST_MAX_CHARS` 可覆蓋）時，`BI.planShrink` 把內容換成指標、移出的完整內容進暫存；仍超限就回 notice，**不送出**。
  - `FaLlm.fetch` 頂部：`if (k === 'chat' && h && h._bigStash) { const g = this.guardRequest(init, h); … }`。

### 步驟 2（本輪）：貼上入口

- `faBigPasteText(ev, ta, stash)`、`faBigPasteStash`、`FA_PASTE_BIG_CHARS = 30000`：緊接在 BIGINPUT 區塊之後（不在嵌入區塊內）。
- 超過 30000 字的純文字貼上：全文進暫存（`FaLlm.host._bigStash`，與 big_content 工具同一個暫存），輸入框改成指標＋推回說明（代號、字數、`big_content` 的 read 用法）；有圖片檔的貼上、暫存不可用時照常貼上。
- 接上的位置（`grep -c -F "faBigPasteText("` = 5：定義 1、三個編輯器 `ta` 監聽、主聊天輸入框 1）：
  - 工作表／學習單 IIFE（原 49027 行附近）、網站 IIFE（原 53377）、第三個編輯器（原 59633）：`ta.addEventListener('paste', …)` 開頭加 `if (faBigPasteText(ev, ta, faBigPasteStash)) { return; }`。
  - 主聊天輸入框 `_wirePasteAttachment`（`ai-input-text`）：第一行加 `faBigPasteText(e, inp, (t,l)=>this._bigStash(t,l))`。
- **未接上**：試算表區塊貼上（`scrollEl.addEventListener('paste'` 約 62016 行，Tab 分欄，走 `ctx.apply` 逐格寫入，不是請求的文字）。大表格貼上目前沒有守門；下一輪若要處理，要改成先算格數、超過就推回。

### 步驟 3（本輪）：檔案讀取

- 檢查結果：`readAsText` 只剩兩處（RAG 記錄匯入、設定匯入，約 151986、152143 行），**都是本機 JSON 匯入，結果不進模型請求**，沒有改。
- 上傳的附件進模型的路徑是 `parse_uploaded_file`（已有 offset 分段），每則工具結果由 `_truncateToolResultForContext` 單則上限截斷＋暫存，本來就分輪。

### 步驟 4（本輪）：測試

- `renderer/src/chat/big_input.test.js`：14 項（含新增的歷史累積兩項）。`node renderer/src/chat/big_input.test.js` → 14 passed。
- `renderer/src/chat/floating_big_paste.test.js`（新）：9 項。直接從 `floating-assistant.js` 抽出 `FA_BIG_STASH_SRC`、`FA_BIG_INPUT_SRC`、`faBigPasteText` 用 vm 跑：短貼上不攔、60k 貼上全文暫存＋指標小＋請求 ≤ 上限、5 MB 貼上 needle 頭中尾可讀回、暫存不可用不丟字、圖片貼上不攔、5 MB 內容進請求 ≤ 上限、60 則 9 萬字工具結果累積每一輪 ≤ 上限且被移出的都能讀回。→ `node renderer/src/chat/floating_big_paste.test.js` → 9 passed。
- **沒有做**：瀏覽器內的真實 e2e（需要起 Electron／瀏覽器實際貼上、點 big_content 的 UI 路徑）；node 測試覆蓋的是守門函式本身，不是 DOM 事件流。

### 步驟 5（本輪）：歷史累積

- 追蹤結果：每則工具結果在 `_buildToolResultMessage` → `_formatToolResult` → `_truncateToolResultForContext` 已有單則上限（約 8000／16000 字，依自動模式）。缺的是「很多則加起來」：`planShrink` 原本只會由大到小移出，對 60 則各 9 萬字的歷史會逐則把最大的換成指標，不會先處理舊的。
- 改動（`renderer/src/chat/big_input.js`，`planShrink`）：先處理 `role: 'tool'` 的舊結果（最近 `keepRecentTools`＝4 則保留原樣），指標開頭只留 200 字（否則幾十則指標加總就超過上限，這是測試抓到的真問題）；之後才依大小由大到小處理其餘非 system 訊息。`tool_call_id` 保留。
- `executeChat` 本身沒有改：每次送出前 `FaLlm.fetch` 的守門都會跑，所以歷史累積由守門處理。

## 驗證結果（本輪）

- `node --check renderer/src/floating-assistant.js` 通過；`node scripts/embed-big-input.js` 後再 `node build-assistant.js` exit 0。
- `big_input.test.js` 14 passed；`floating_big_paste.test.js` 9 passed。
- `node scripts/run-core-tests.js --full`：跑中（pid 1869116，由前一個 worker 啟動），結果與各失敗原因見 final message。

## 搜尋提示（原始碼巨大）

- 檔案約 187k 行，有 1MB 級的單行。用 `grep -n -F`（固定字串）；用 `awk 'NR==n{print substr($0,1,200)}'` 只看片段。
- 貼上守門的位置：`grep -n -F "faBigPasteText("`。

## 不要做

- 不發佈 live-update patch、不 deploy、不 push。
- 不 `git add -A`；只用 pathspec。
- 不修改 `video-report-py.js`、`renderer/update-manifest.json`（build 會改，與本功能無關；不納入 commit）。
