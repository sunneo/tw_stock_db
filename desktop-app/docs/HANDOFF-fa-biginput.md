# HANDOFF: floating assistant 大輸入分輪讀取（big input）

日期：2026-12-14　來源：Redmine AI Chat 的 docs/AUDIT-large-input.md 與 app/models/redmine_ai_chat/big_input_reader.rb

## 狀態

- 已完成：共用純函式模組 `renderer/src/chat/big_input.js` 與單元測試 `renderer/src/chat/big_input.test.js`（10 項，`node renderer/src/chat/big_input.test.js` 全部通過；50 MB 測試約 55 ms、4320 次 map 呼叫、19 根針全部找到、complete=true）。
- 未完成：**尚未接上**任何真正的模型呼叫、貼上、檔案、工具結果入口。原因：`renderer/src/floating-assistant.js` 有 187k 行（含超長行，單行可到 1 MB），其中嵌入了多個 `FA_*_SRC` 字串模組，改動後必須跑 `build-assistant.js` 重產 `renderer/floating-assistant.js` 與 `.min.js`，且要跑 `npm start` 的 prestart 驗證。這一步本輪沒有做完。
- 沒有發佈 live-update patch、沒有 deploy、沒有 push。

## 模組 API（`renderer/src/chat/big_input.js`，UMD，無相依）

| 函式 | 用途 |
|---|---|
| `notice({name,size,limit,losesIfCut,tool})` | 推回訊息：大小、上限、截斷會丟什麼、請改用哪個工具。不會說「已截斷」。 |
| `chunkLines(text,{chunkChars,overlapChars})` | 依行邊界切塊；超長單行硬切；相鄰塊重疊（預設 400）。回傳 `{index,start,end,text}`。 |
| `requestSize(messages)` | 請求字元數（圖片段估 2000 字）。 |
| `sendGuarded(call,messages,{requestMaxChars})` | 超過上限拋 `OVER_LIMIT` 且**不呼叫 call**。這是「不送出超限請求」的唯一關卡。 |
| `mapReduce(text,{buildMap,buildReduce,call,budget:{maxCalls,deadlineMs},resume,concurrency,...})` | 有界平行 map、預算停止、續跑權杖、樹狀 reduce。回傳 `{complete,value,unread_ranges,resume,calls,errors,stopped}`。 |
| `treeReduce(parts,{buildReduce,call,groupChars})` | 分組合併直到一份；無法縮小時拋錯，不無限迴圈。 |

預設值：`requestMaxChars` 60000、`chunkChars` 12000、`overlapChars` 400、`groupChars` 12000、`concurrency` 3。

## Step 1 盤點（唯讀，部分完成）

已確認的入口（行號為 `renderer/src/floating-assistant.js`，即可編輯原始碼）：

1. **共用模型呼叫點**：`const FaLlm = {...}`（約 116414 行）的 `FaLlm.fetch`。`/chat/completions` 的呼叫點至少 17 處（136988、146548、146617、146678、146880、148475、168088、168621、168673、168779、178664、179451、180025、180968、181167、182021，皆為 `FaLlm.fetch(...)`；136988 是 Python 橋接路徑）。**最適合的接線點是 `FaLlm.fetch` 之前的一層守門**，但要先確認它是否所有呼叫都經過，以及每個呼叫點傳入的 body 是否已含整份內容。
2. **貼上**：`ta.addEventListener('paste', ...)` 在 49027、53377、59633 行（貼的是檔案 `clipboardData.files`）。貼上的「純文字」大小沒有上限檢查（未驗證 ta 的文字貼上路徑）。Redmine 的 PasteGuard（30k 以上存成附件＋分頁讀）在這裡**不存在**。
3. **檔案讀取**：`reader.readAsText(file)` 在 151935、152092 行，讀完整份文字，無大小上限。已有 `readLargeFile`（173807 行附近的 `M.chat.readLargeFile` 用法）與 `FA_JSONL_PAGER_SRC`（4983）、`FA_CHUNK_STORE_SRC`（4989）、`FA_BIG_STASH_SRC`（4992）、`FA_READ_LEDGER_SRC`（4980）、`FA_WEB_BLOCKS_SRC`（4986）。**應優先重用這些**，不要另寫第二套分頁器。
4. **工具結果**：源碼中沒有 `result_page` / `result_grep` 工具，也沒有 ResultGuard（60k 以上換成預覽＋分頁指標）。`FA_TOOL_RUN_SRC`（5008）只是把工具呼叫收進執行紀錄框，不限大小。
5. **歷史／上下文**：沒有 ContextGuard 等價物（Redmine 的 275k 字上限與「最後手段截斷＋標記」）。`_faBuildCodingSystemPrompt`（920）等系統提示不限大小。`send(text, meta)`（5084）是訓練回饋，不是聊天主入口，聊天主入口未定位。
6. **Redmine 機制對照（在這份原始碼中的命中數）**：PasteGuard 0、ContextGuard 0、ResultGuard 0、OversizeNotice 0、BigInputReader 0、result_page/result_grep 0。

**沒有完成的盤點**：`executeChat` 主迴圈、ToolLoop 的歷史累積、每個工具的回傳大小、`FaLlm.fetch` 內部是否有大小檢查、`web-lazy/` 的版本是否也要接。這些需要下一輪逐一追蹤。

## 下一步（建議順序）

1. 在 `renderer/src/floating-assistant.js` 找到 `executeChat` 與 ToolLoop 的訊息組裝處，列出每個 body 的大小來源。
2. 在 `FaLlm.fetch` 包一層 `FaBigInput.sendGuarded` 思路的守門：超限時不送，改回推回訊息（用 `notice()`），並讓呼叫端改走分輪（`mapReduce`）。注意 `FaLlm.fetch` 可能是流式呼叫，需要先確認。
3. 把 `big_input.js` 以 `FA_BIG_INPUT_SRC` 字串方式嵌入（依既有 `FA_*_SRC` 慣例），或由 build-assistant.js 直接讀取；選一種並寫進 build 腳本的測試。
4. 貼上與檔案讀取：超過 `requestMaxChars` 的文字改為附件＋分頁讀取（重用 `FA_CHUNK_STORE_SRC`）。
5. 工具結果：超過 60k 時存入 chunk store，回傳預覽＋分頁工具（需要新增 `result_page` 類工具，參考 Redmine 的 `result_tools.rb`）。
6. 跑 `npm start`（prestart 會重產 bundle）與 `node renderer/src/chat/big_input.test.js`，然後依 publish-live-update-patch 規則處理發佈（本輪未做）。

## 注意

- 來源檔超大（187k 行），`grep` 會因超長行而輸出爆量：用 `grep -n -F` 固定字串、或 `awk 'NR==n{print substr($0,1,200)}'` 只讀片段。
- `ugrep` 對複雜正規表示式會回報 complexity 錯誤，改用 `-F` 或簡單模式。
- 不要 `git add -A`，只用 pathspec。
