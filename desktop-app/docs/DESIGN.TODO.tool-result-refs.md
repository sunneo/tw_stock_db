# DESIGN.TODO.tool-result-refs — 對話引擎工具結果 ref 化強化（五步已完成）

狀態：第 1 步（stash 索引持久化，HANDOFF §2.114）、第 2 步（瘦身主動門檻＋回寫，§2.115）、第 3 步（ref 偵測→工具注入，§2.116）、第 4 步（跨對話提及，§2.117）、第 5 步（結構化指標記號＋UI 卡片，§2.120）已實作＋測試。檔名保留 TODO 是因 HANDOFF 歷史章節與 big_input.js 註解引用此名，改名會斷歷史參照。

## 現況（2026-12-18 檢視）

- 已有：`_truncateToolResultForContext` 把超大工具結果換成 bc_N 指標（原文進 big_stash）；
  `planShrink`（big_input.js）僅在請求超約 60k 字元時把舊訊息瘦身進 stash；
  `big_content` 工具 paged reader＋grep 讀 bc_N；UI 訊息持久化（指標跟著訊息存）。
- 缺口：stash 是純記憶體 Map＋seq，落盤的 chunk_store 位置也只在記憶體 → 重啟後指標懸空、
  seq 從 1 重數會撞號（新筆蓋掉舊指標語意）；瘦身門檻太晚且不回寫 this.messages，每輪重 stash；
  domain/subagent 工具集組裝不看 bc_ 指標，可能沒帶 big_content；跨對話提及舊內容找不到；
  指標是純文字，UI 無卡片。

## 檔案區塊對照

| 區塊 | 檔案 | 角色 |
|---|---|---|
| 暫存策略 | `renderer/src/agent/big_stash.js` | bc_N 編號、落盤/淘汰、（第 1 步）索引持久化與 restore() |
| 磁碟層 | `renderer/src/agent/chunk_store.js` | stage JSONL 分塊寫讀；（第 1 步）describe()/restore() 落盤描述 |
| 接線 | `renderer/src/floating-assistant.js` `_bigStoreObj/_bigStash`、`FaLlm.guardRequest` | 注入 stage backend、（第 1 步）localStorage 索引＋chatId＋啟動 restore；（第 2 步）guardRequest 送出前主動瘦身＋回寫 h.messages |
| 瘦身 | `renderer/src/chat/big_input.js` `planShrink`／`planProactiveShrink`／`writebackShrink`／`isRefPointer` | （第 2 步）主動門檻＋回寫；嵌入走 `scripts/embed-big-input.js` → FA_BIG_INPUT_SRC |
| 工具組裝 | `renderer/src/floating-assistant.js` `_bigRefIds/_getRootToolNamesBase/_intentFilter/_runSubAgentTask`、`big_content` 工具定義 | （第 3 步）歷史/prompt 有 bc_ 指標就強制注入 big_content |
| 對話索引 | `renderer/src/floating-assistant.js` `_chatIndex`／`_crossChatRefNote`、`renderer/src/chat/big_input.js` `matchCrossChatRefs`／`formatCrossChatNote`／`injectedCrossChatIds` | （第 4 步）標題/關鍵詞比對＋`[跨對話參照 chat=…]` system 注入＋去重 |
| UI | `renderer/src/floating-assistant.js` `_renderMarkdownWithMath`、`renderer/src/chat/big_input.js` `formatRefToken/parseRefTokens/splitRefSegments/refCardHtml` | （第 5 步）`[[fa-ref:bc_N chars=…]]` 結構化記號＋卡片渲染，舊純文字指標相容解析 |
| 嵌入 | `scripts/embed-code-ui.js`（BIGSTASH/CHUNKSTORE 區段）→ `build-assistant.js` | 改 big_stash/chunk_store 後重跑，更新 FA_BIG_STASH_SRC/FA_CHUNK_STORE_SRC 與打包檔 |
| 測試 | `renderer/src/agent/big_stash.test.js`、`chunk_store.test.js`（run-core-tests 已登錄） | 每步附測試 |

## 第 1 步設計（已實作）

- `createBigStash({ index, chatId })`：index＝`{ load(), save(idx) }` 由呼叫端注入
  （桌面/網頁都用 localStorage key `fa.bigStashIndex.v1`；文字本體仍在 stage 檔，索引只存位置）。
- 索引格式 `{ v:1, seq, entries:[{ id, label, chars, createdAt, chatId, disk:{ id, chunks, total, desc }|null, recsMeta }] }`；
  `desc` 是 chunk_store.describe() 的可序列化落盤描述（file＋每塊 start/bytes/chars/off）。
- add／落盤完成／remove／淘汰刪筆都 persist；有 index 時 add 一律背景落盤（小筆也不懸空）。
- `restore()`：啟動呼叫一次，chunk_store.restore(desc) 登錄回來、Map 只放中繼資料（text=null，讀取時取回）、
  seq＝max(索引 seq, 最大 bc_N) 續編；沒落盤描述的筆回報 lost 並從索引移除，不假裝還在。
- `list()` 回索引 entries（跨對話查詢第 4 步用，含 chatId）。
- 邊界：add 後、落盤完成前就關閉 → 該筆索引 disk=null，重啟列 lost（明確回報）；flush() 等落盤＋索引存檔完成。
  網頁版無 stage backend → 全部 lost，但 seq 續編不撞號。

## 後續步驟（依序）

2. （已實作，§2.115）瘦身主動門檻＋回寫：`planProactiveShrink` 舊工具結果（最近 4 則以外）合計超 8000 字、最舊先換 bc_N 指標（單則 >1000 字才換、已是指標跳過＝冪等、stash 失敗留原文）；`writebackShrink` 依 role+content 配對回寫 host messages（相同內容依序配、掛不可枚舉 `_faRef`、對不上跳過）；guardRequest 在 60k planShrink 之前先跑，planShrink 的結果也回寫。UI 指標展開留第 5 步。
3. （已實作，§2.116）ref 偵測→工具注入：big_input.js `scanRefIds`（掃非 system 訊息/prompt 的獨立 bc_數字、去重保序、識別字不誤判）＋`ensureRefTools`；根層級 `_getRootToolNamesBase`（off 壓縮隱藏與領域閘門兩條路）與 `_intentFilter`（keep＋cache key 帶 ref 有無）強制保留 big_content；子agent `_runSubAgentTask` 組 allowedToolNames 時掃 userPrompt，有指標就補 big_content（唯讀，不擴權；pipeline 階段亦補，讀不到指標就做不了該階段）。`_promoteMentionedTools`（本輪工具結果提到工具名才補）覆蓋不到歷史指標，這步補的是組裝時主動偵測。
4. （已實作，§2.117）跨對話提及：`matchCrossChatRefs` 比對 chat index 標題/摘要＋stash label（標題整串命中，或關鍵詞重疊 ≥3 且比例 ≥0.34，或 ≥2＋label 命中；通用標題不比對、無 stash 指標的對話不注入、排除目前對話與已注入）；`executeChat` 送出前（原文、截斷前）算 `_crossChatRefNote`，命中在 user 訊息前注入`[跨對話參照 chat=<id>]` system 訊息（標題＋摘要≤240 字＋最新 5 筆 bc_N 指標/ label/字數）；`injectedCrossChatIds` 掃標記去重（重載後有效）；`_bigRefIds` 額外掃帶標記的 system 訊息，big_content 工具注入照常觸發；big_content 本來就跨 chatId 讀全域 stash。邊界：標題是首則訊息前 28 字、摘要多數對話沒有，比對是文字啟發式，寧缺勿濫——提法跟標題差太遠就抓不到，不假裝有跨對話記憶。
5. （已實作，§2.120）指標結構化記號 `[[fa-ref:bc_12 chars=…]]`＋UI 卡片渲染：big_input.js `formatRefToken/parseRefTokens/splitRefSegments/refCardHtml`（純函式）；`defaultPointer` 與 `_truncateToolResultForContext` fallback 產生端嵌入記號（舊標題/句式保留，模型可讀）；`splitRefSegments` 相容解析舊純文字指標（【…暫存為 bc_N】、「完整內容已暫存，代號 bc_N。」），散文提到 bc_N 不切卡，新格式記號＋舊標題相鄰同 id 只切一張卡；`_renderMarkdownWithMath` placeholder 還原卡片（同 KaTeX 模式，呼叫端過 DOMPurify），預覽仍是記號後的前段預覽文字。邊界：code block 內的記號也會被換卡（同 KaTeX stash 的既有取捨）；`_bigPage` 記錄索引文字未嵌入記號。

## 驗證原則

每步附測試：既有 test 檔新增對拍（第 1 步＝重啟模擬：新 store＋新 stash 共用 backend 與索引，
restore 後逐字讀回、seq 不撞號、lost 明確回報），數字寫 HANDOFF。
