# HANDOFF: floating assistant 大輸入分輪讀取（big input）

更新：2026-12-14（第二輪）　來源：Redmine AI Chat 的 docs/AUDIT-large-input.md、app/models/redmine_ai_chat/big_input_reader.rb

## 已完成（已 commit）

| commit | 內容 |
|---|---|
| 225c09ecc | `renderer/src/chat/big_input.js`（共用純函式）＋ `big_input.test.js`（第一輪） |
| 5bd6f0162 | 步驟 1：`FaLlm.fetch` 大請求守門（見下） |

### 步驟 1（5bd6f0162）接上的位置

- `renderer/src/floating-assistant.js`（**可編輯原始碼**；`build-assistant.js` 由此產生 `renderer/floating-assistant.js` 與 `.min.js`）
  - `/* BIGINPUT-BEGIN */ … /* BIGINPUT-END */` 區塊（`const FA_BIG_INPUT_SRC`），由 `scripts/embed-big-input.js` 寫入（只改這一段）。
  - `FaLlm.bigInputMod()`、`FaLlm.guardRequest(init, h)`：chat 請求超過 `requestMaxChars`（60000，可用 `window.FA_REQUEST_MAX_CHARS` 覆蓋）時，最大的非 system 訊息用 `h._bigStash` 暫存，換成指標（前段預覽＋`big_content` 分頁讀取）；仍超限就回 notice，**不送出**。
  - `FaLlm.fetch` 頂部呼叫：`if (k === 'chat' && h && h._bigStash) { const g = this.guardRequest(init, h); … }`。
- 驗證：`node --check renderer/src/floating-assistant.js` 通過；`node build-assistant.js` 成功（exit 0）；`node renderer/src/chat/big_input.test.js` 12 項通過。

## 還沒做（依序）

### 步驟 2：貼上（`ta.addEventListener('paste'` 在 49027、53377、59633）
- 超過 30000 字的貼上文字 → `h._bigStash(text,'paste')`，輸入框改成指標＋notice，全文用分頁讀取（`big_content`）。
- 需要先確認：這三處是哪三個輸入框（聊天、子對話、其他），以及貼上的文字目前是否只看 `clipboardData.files`（純文字貼上可能走瀏覽器預設，沒有攔截點）。

### 步驟 3：檔案讀取（`reader.readAsText(file)` 在 151935、152092）
- 超過門檻的檔案：改用 `_bigStash` 或 `readLargeFile` 路徑（173807 附近的 `M.chat.readLargeFile` 已有分段讀取用法），不要整份一個字串進請求。

### 步驟 4：build＋全部測試＋端到端測試
- `node build-assistant.js` 已做過；步驟 2、3 之後要再跑。
- 要加一個測試：從 60k 字貼上、5 MB 檔案讀取兩條入口跑下去，斷言 (a) 送出的每個請求都 ≤ 上限，(b) 全文可以用分頁讀回來（`big_content` read 逐頁拼起來＝原文）。目前 `FaLlm` 是瀏覽器腳本的 const，node 測試需要用 vm 載入或抽出 `guardRequest` 片段；尚未寫。
- 全部測試：`node scripts/run-core-tests.js --full`（專案規定：完整測試只在使用者明說時跑；這一輪因為上游明確要求而跑）。結果見 final message。

### 步驟 5：追蹤 `executeChat`／ToolLoop 歷史、每個工具結果大小
- 已確認存在：`_truncateToolResultForContext(text,label)`（約 147297 行）：工具結果超過 `_toolResultBudgetChars()` 就 `_bigStash` 並回傳分頁開頭＋`big_content` 指標；讀取帳本 `_readLedger` 會記錄 `big_content`。這是工具結果的守門，已在用。
- **未追蹤**：`executeChat` 主迴圈（ToolLoop 每一輪把歷史加進 messages）、`_pushAssistantMessage` 的歷史累積、`_persistChatHistory`。歷史增長要靠 `FaLlm.guardRequest` 的縮減兜底（它會把最大的舊訊息移出），但這只能處理「單則很大」的情況，不處理「很多則中等大小」的情況。
- 下一步：找 `executeChat` 中組 `messages` 的位置，確認是否已有 history budget；若沒有，在 `guardRequest` 之前先做 `ConversationCompactor` 式的舊訊息壓縮（Redmine 的 `conversation_compactor.rb`）。

## 搜尋提示（原始碼巨大）

- 檔案 187k 行，有 1MB 級的單行。用 `grep -n -F`（固定字串）；用 `awk 'NR==n{print substr($0,1,200)}'` 只看片段；不要用含 `\x80-\xbf` 的複雜正規式（ugrep 會報 complexity 錯誤）。
- `FaLlm.fetch` 位置：約 116609 行（已加守門，行號往後移約 40 行）。

## 不要做

- 不發佈 live-update patch、不 deploy、不 push。
- 不 `git add -A`；只用 pathspec。
- 不修改 `video-report-py.js`、`update-manifest.json`（build 會改，與本功能無關；未納入 commit）。
