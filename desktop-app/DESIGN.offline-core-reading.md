# 離線核心：讀懂文章、拆解複雜問題、嵌入統一入口（現況比對與採用建議）

狀態：只有設計，沒有實作。2026-12-17 由子層 worker 撰寫。本文件不改任何程式、不改其他文件。
所有「現況」都是讀程式與設計檔得到，沒有實機重跑。查不到的一律寫「未查到」，不猜。

## 0. 使用者原話與設計目標（2026-12-17）

> 「設計上我希望跟那個一樣，offline就把qwen3-0.6b+embedding當成一個機器人的核心，裡面就是小老鼠，金絲雀，邏輯都在外面harness。設法讓核心可以讀懂文章。然後所有複雜問題都可以被拆解，以及用embedding達到統一入口，來正規化語句，以便找到題型」

參考實作：`D:\Downloads\ar-app\.llama-qwen\`（唯讀）。對照的是 `ask.py`（讀檔與報告）與 `agent.py`（拆解與審查）的結構，不抄程式。

三件事分三節：第 1 節讀懂文章，第 2 節複雜問題拆解，第 3 節嵌入統一入口。第 4 節是採用建議（依價值排序，最多 8 項），第 5 節是可派工任務清單。

---

## 1. 讀懂文章：現況流程

### 1.1 參考實作怎麼做（`ask.py`，只看結構）

| 環節 | 位置 | 做法 |
| --- | --- | --- |
| 讀檔 | `ask.py` `load_attachment` 第 160–185 行 | 回傳 `path`（絕對路徑）、`name`、`size`（位元組）、`sha256` 前 12 碼、`docs=[(來源, 文字)]` |
| 壓縮檔內層 | `ask.py` `read_archive` 第 107–156 行 | zip／tar／7z 內每個文字檔的來源名稱是 `壓縮檔名!內層路徑`（第 121 行） |
| 分段 | `ask.py` `chunk_text` 第 189–206 行 | 依行切，每行加行號 `i: 內容`，超過 `max_chars` 就換段；單行超長硬切。每段回傳 `(起始行, 結束行, 內容)` |
| 每段分析 | `ask.py` 第 855–865 行 | 每段各問一次同一個問題，提示要求「引用這一段的內容與行號作為證據」，不接受空泛的「無相關內容」 |
| 段數上限 | `ask.py` 第 800–801 行、第 803–814 行 | `--max-chunks` 截斷並在報告寫明「只分析前 N 段」；`--dry-run` 先列出來源與段落 |
| 報告來源標示 | `ask.py` 第 822–845 行 | 報告表頭列「報告來源檔案」，每個章節再標一次 `path（size bytes, sha256）`；略過的內層檔也列出 |
| 合成 | `ask.py` 第 866 行起 | 單段直接用段答案；多段再合成 |

### 1.2 我們現況

我們有三條相關路徑，彼此沒有接成「逐段讀完再合成」的流程。

1. **知識庫（藏書閣）的讀入與切分**
   - `renderer/src/knowledge/knowledge_core.js`：`ingest(opts)` 第 93–112 行。先經 `normalize`（依格式轉純文字），用 `Outline.outline` 抓章節，依行切成 chunk（`CHUNK_CHARS`，章節邊界優先換段），每個 chunk 記 `line_start`、`line_end`、`section`、`section_n`、`loc`（頁、投影片、工作表等定位標籤）。
   - 檢索：`buildIndex`（第 138 行）、`search`（第 143 行）、`searchHybrid`（第 175 行，關鍵字加向量）；`denseKeep` 第 161 行。
   - 出處：`cite`（第 117 行）與 `pinpoint`（第 126 行）輸出「來源、行號範圍、章節」。
   - 摘要：`sentencesOf`（第 191 行）與 `summarize`（第 200 行）只做「挑原句、附出處、不改寫」的詞頻摘要。`verifyQuote`（第 216 行）、`verifyAll`（第 222 行）逐句核對原文。
   - 讀入格式：`renderer/src/knowledge/knowledge_host.js` 用 JSZip 讀 docx、xlsx（第 125–200 行附近），音訊與影片是轉錄文字；`knowledge_host.js` 內的 zip 只看到影像與 Office 內部檔，**未查到**「使用者上傳的壓縮檔，內層逐檔標示 `壓縮檔!內層`」的程式。
   - 來源 sha256：`knowledge_host.js` 只在磁碟寫入與搬家時核對 sha256（約第 855–880 行），**來源記錄本身沒有 sha256 欄位**（`knowledge_core.js` 的來源結構中未查到 sha256）。
   - 逐層壓縮（map-reduce 式摘要）：`DESIGN.knowledge-inventory.md` 第 104 行寫了設計（約 2400 字一段、每 6 段再摘一次、每層存行範圍、摘要數字必須在來源找得到）。**尚未實作**，該文件第 58–59 行把「摘要的模型壓縮」列為第 4 階段（尚未做）。

2. **離線 AI 的「讀文字」**
   - `DESIGN.offline-intent-pipeline.md` 第 56–60 行的「逐步核對」寫了 `has_more` 續讀、上限 5 頁、「只讀了前 N 字」的結論標示。這是設計；實作狀態在 `floating-assistant.js` 的離線讀取路徑中**未查到**（本次只用限定輸出搜尋，沒有整檔讀）。

3. **網頁與文字的摘要**
   - `floating-assistant.js` 內 `_faSummarize`（第 3071、3862 行）是 TextRank 機械摘要，設計文件第 52 行列為「註明是機械摘要」。

### 1.3 差距（讀懂文章）

| 參考做法 | 我們 | 判定 |
| --- | --- | --- |
| 依行切、帶行號、段落可引用行號 | `knowledge_core.ingest` 依行切、附行號與章節 | 已有 |
| 每段各問一次、要求引用行號、段內不接受「無相關」敷衍 | 有檢索（取前幾段）與原句摘要；**沒有「每段各跑一次模型」** | 沒有（逐段讀） |
| 來源標示含 path、size、sha256 | 有 `line_start`／`loc`／章節；**來源沒有 sha256 與 size** | 部分有 |
| 壓縮檔內層標示 `壓縮檔!內層` | 未查到（只看到 Office 內部檔） | 沒有（或未查到） |
| 段數上限與截斷聲明、dry-run | 未查到 | 沒有（或未查到） |
| 多段合成 | 未查到離線合成程式（`summarize` 只挑原句） | 沒有 |
| 分段摘要逐層壓縮 | 設計有，未實作（知識庫第 4 階段） | 設計有、未實作 |

---

## 2. 複雜問題拆解：UML 遞迴切割 vs `agent.py`

### 2.1 參考實作（`agent.py`）

- `build_tree`（第 467–600 行）：根 → 領域 → 階段（template phases）→ 類別，逐層切；切不動的節點就是葉。`max_depth`、`max_nodes` 在第 500 行檢查（`node.depth >= max_depth or Node._counter >= max_nodes` 就不再切）。節點有 `state`（pending／splitting／split／leaf／executing／done／failed）與 `weight`。
- `execute_tree`（第 1630–1665 行）：DFS 走葉。每個葉收到 `context`：祖先路徑（每層 `title: question[:120]`，第 1637–1639 行）與已完成兄弟的摘要（最近三個，每個 `result[:200]`，第 1640–1643 行）。執行有工具證據的葉，權重乘 1.5（第 1658–1659 行）。
- `critique`（第 1595–1613 行）：審查者回傳 `{ok, issues, redo}`，要求「證據是否標明來源」。`solve` 第 1696–1710 行依 `redo` 重做葉（我只看到重做的分支，未逐行核對是否嚴格限一次）。
- 權重排序：最終 synthesize 前，葉依權重排序（第 1712–1714 行）。

### 2.2 我們現況

- `renderer/src/harness/intent_harness.js`（FaHarness）：`decompose` 是**一次性**分解，句子依標點與連接詞切子句（`DEFAULT_SPLIT`），每個子句交給領域的 frames（第一個命中的 frame 建意圖，沒命中就記 `沒讀懂這句:` 到 gaps）。沒有遞迴，沒有深度與節點上限。
- `toUml`（同檔第 65 行起）把意圖寫成 UML 使用案例文字；`harness_host.js` 的 `_harnessRun`（第 20–50 行）接上 CoLU 單元目錄的接線（`_unitCatalogBind`）。
- `DESIGN.uml-framework.md` 第 57–58 行的 `reworkModel`：由上而下 `findIssues` 找出「哪一區」有問題，**只重做有問題的那一區**，最多 2 輪，沒有問題就零次模型呼叫，每輪記錄原因。這是我們最接近 critic 退回的做法，但它用在 UML 設計（架構與類別），不在離線 harness 的意圖拆解。
- 深度與節點上限：`renderer/src/harness` 下 `depth` 相關字樣只出現在 `teacher_stuck_core.js`（卡關分類），**未查到**離線拆解的深度或節點上限。
- 祖先脈絡與兄弟摘要：未查到。
- 葉權重：`intent_harness` 的意圖有 `derived[]` 與 `gaps[]`，沒有權重欄位。未查到。
- critic 退回一次：離線路徑未查到。

### 2.3 逐項對照

| 項目 | 參考 | 我們 | 判定 |
| --- | --- | --- | --- |
| 遞迴切割（根→領域→階段→類別） | `build_tree` | `intent_harness` 一次分解；UML 設計有 `packagesOf` 與 `reworkModel` 分區，但不遞迴切離線句子 | 部分有 |
| max-depth／max-nodes 上限 | 第 500 行 | 未查到（離線） | 沒有 |
| 狀態機節點（pending…failed） | 第 451 行 | 意圖沒有狀態；`teacher_stuck_core.js` 有卡關分類 | 部分有 |
| 葉節點注入祖先路徑 | 第 1637–1639 行 | 未查到 | 沒有 |
| 葉節點注入已完成兄弟摘要 | 第 1640–1643 行 | 未查到 | 沒有 |
| 葉權重（有工具證據乘 1.5） | 第 1658–1659 行 | 未查到 | 沒有 |
| critic 審查並退回重做 | 第 1595、1696–1710 行 | UML 設計的 `reworkModel`（最多 2 輪）；離線句子無 critic | 部分有 |
| 退回只重做指定區 | `redo` 清單 | `reworkModel` 只重做有問題的區 | 已有（UML 設計層） |

---

## 3. 嵌入作為統一入口：現況順序與接點

### 3.1 離線入口的實際順序（由上而下，讀程式得到）

**外層（`renderer/src/floating-assistant.js` 第 78768–78791 行，離線 AI ①②③）**

1. ① 離線訓練器的學習做法：`this._otPlan(text)`（第 78771 行）。
2. ② 計畫模板：`TP.expand(text, spec)`（第 78781 行）。
3. ③ 通用 harness：`this._harnessRun('video', text, spec, …)`（第 78787 行）。只有 ①② 都沒有出 edits 才會走到這裡。

**`_otPlan`（`floating-assistant.js` 第 133302 行起）內部順序**

1. 完全一樣的句子：`fp`（正規化後的雜湊）查解法快取（第 133310–133313 行），命中就重放之前成功的工具呼叫。
2. 規則：正規表示式與關鍵字（`_faOtMatchRule`，第 133314–133327 行）；語意型範例（`type === 'semantic'`）先只放進候選。
3. 之後的語意比對、重排與決策（第 133330 行之後，本次只看到開頭，未逐行核對）。

**通用 harness 內部（`renderer/src/harness/harness_host.js` 與 `intent_harness.js`）**

1. `FH.decompose`：句子依標點切子句，frames 建意圖；有否決詞先擋（`vetoHit`）。
2. 原句分解不出意圖時，才用 `FaHarnessNorm.normalizeProblem` 重試一次（`harness_host.js` 第 24–30 行）。
3. 字典優先（`FaEmbedLadder.dictDecision`，預設關，`harness_host.js` 第 32 行 `offlineDictFirst`）：字典命中的查詢不嵌入（第 41–46 行）。
4. 其餘查詢才嵌入：`_unitCatalogDenseFor(qs)`（第 46 行）。嵌入模型是 multilingual-e5-small，與知識庫共用（`DESIGN.knowledge-inventory.md` 第 55 行）。
5. CoLU 接線：`_unitCatalogBind(uml, { dense })`（第 49 行）。

**意圖閘（`renderer/src/offline/intent_gate.js` 與 `floating-assistant.js` 第 133630–133704 行）**

- 有自己的「打開種類」表 `KIND_VOCAB`（`intent_gate.js` 第 24 行起），以及 `FaIntentGate.embedQuery`、`rankEmbedded`、`deriveTool`、`pickEmbedded`（第 133630–133679 行）。也就是說，**意圖閘另外有一條嵌入路徑**，與 harness 的 `_unitCatalogDenseFor` 不是同一個入口。

### 3.2 `normalize_core.js` 與 `embed_ladder_core.js` 該接在哪裡

- `renderer/src/harness/normalize_core.js`（`normalizeProblem`，第 36–52 行）：全形轉半形、同義詞單次替換（長變體優先）、切子句、剝填充詞。**目前接在 harness 內部、原句失敗後的重試點**（`harness_host.js` 第 27–30 行）。
- `renderer/src/catalog/embed_ladder_core.js`（`dictDecision` 第 37 行、`runLadder` 第 56 行）：**目前接在 harness 的嵌入前**（`harness_host.js` 第 41–46 行）。
- 建議的新接點：把 `normalizeProblem` 提到 `_otPlan` 的最前面，產生 `fp` 之前（`floating-assistant.js` 第 133305 行的 `norm` 那一行）。這樣快取、規則、harness 三條路共用同一個統一說法。但這會改變規則比對的輸入，**風險高**，見第 4 節第 3 項的做法（先 shadow 模式）。

### 3.3 「同題型不同說法」目前怎麼收斂

| 機制 | 位置 | 收斂的是什麼 | 狀態 |
| --- | --- | --- | --- |
| 同義詞表 | `normalize.json`（22 條，由 normalize_core 的 `buildPairs` 讀） | 說法 → 標準詞 | 已有 |
| 解法快取 | `_otPlan` 第 133310 行 | 完全一樣的句子 | 已有（只能完全相同） |
| 語意範例（rule type semantic） | `_otPlan` 第 133325 行 | 語意相近的句子 → 規則 | 已有 |
| 打開種類詞彙 | `intent_gate.js` `KIND_VOCAB` 與 `gate_memory`／`set_synonyms` | 使用者確認過的新說法累積 | 已有 |
| 嵌入字典 | `embed_ladder_core.js` | 正規化後查詢 → 單元 id | 已有，預設關 |
| 練習單元 | `harness_host.js` 第 9 行（`FaPractice.matchPractices`，只放建議） | 接不上時給建議 | 已有，不自動執行 |
| 題型歸類（frames 名稱） | `intent_harness.js` 的 `frames[i].name` | 子句 → 意圖種類 | 部分有（沒有獨立的題型表與題型計數） |

**結論**：收斂目前分散在五、六處，沒有單一的「題型」欄位。`_otPlan` 的快取是完全相同才命中；同義詞表只在 harness 的重試點生效；嵌入字典預設關閉。

---

## 4. 採用建議（依價值排序，最多 8 項）

### 項目 1：逐段讀完再合成（讀懂長文）
- 放哪裡：`renderer/src/knowledge/knowledge_host.js` 新增一個唯讀工具（暫名 `knowledge_read_all`），以 `knowledge_core.ingest` 產生的 chunk 為段，每段各問一次封閉問題（回傳「引用行號」），最後合成。段數上限與「只讀了前 N 段」聲明照搬 `ask.py`。
- 改動大小：中。純函式部分可放 `knowledge_core.js`，宿主只接模型呼叫。
- 怎麼驗證：單元測試用假模型，確認段數、行號範圍、截斷聲明；測「無相關」回答被要求重答。真機驗證另列，不放 TODO。

### 項目 2：來源標示補齊（path、size、sha256、壓縮檔內層）
- 放哪裡：`knowledge_core.js` 的來源記錄（`ingest` 的 opts 與來源 record）加 `size`、`sha256`（前 12 碼）；壓縮檔內層的 `loc` 用 `壓縮檔!內層` 格式。sha256 可用 `crypto.subtle`，已有先例（`floating-assistant.js` 第 4669 行附近的 `sha256(bytes)`，是另一個模組）。
- 改動大小：小到中。
- 怎麼驗證：單元測試比對已知檔案的 sha256；報告表頭輸出快照測試。

### 項目 3：統一入口的正規化接點（先 shadow 模式）
- 放哪裡：`_otPlan` 開頭（`floating-assistant.js` 第 133305 行附近）算出 `normalizeProblem(text).text`，**只記錄到 `out.stages.normalize`**，不改 `fp`、不改規則輸入。
- 改動大小：小（記錄）。之後再決定是否切換成正式輸入。
- 怎麼驗證：先跑一批既有句子，統計「正規化後規則命中變化」有幾條。切換前要有數字，不憑感覺。

### 項目 4：同題型收斂，字典優先的量測與開啟
- 放哪裡：`harness_host.js` 第 32 行的 `offlineDictFirst` 目前預設關。先量測（同一批句子，開與關的嵌入呼叫數與接線結果），結果寫進 `DESIGN.offline-harness-gap.md` 的 R4 段。
- 改動大小：小（只改預設值，前提是量測通過）。
- 怎麼驗證：`scripts/harness-dictfirst.test.js` 已存在；加一組「開啟後接線結果不變、嵌入呼叫數下降」的斷言。真機命中率目前寫「未量」（`embed_ladder_core.js` 第 15 行）。

### 項目 5：UML 遞迴切割加上限，葉節點注入祖先與兄弟摘要
- 放哪裡：新純函式 `splitTree(domain, intents, { maxDepth, maxNodes })` 放在 `intent_harness.js` 旁。先只對 `gaps` 與無法 frames 解的子句遞迴；葉執行時的 context 格式照 `agent.py` 第 1637–1643 行。
- 改動大小：中大。
- 怎麼驗證：純函式測試（深度上限、節點上限、祖先路徑字串、兄弟摘要只取最後三個）。不改現有單層行為，先以旗標關閉。

### 項目 6：葉權重與 critic 退回一次
- 放哪裡：意圖加 `weight` 欄位（有 `derived` 或命中多個關鍵字的意圖權重較高），排序 `suggestions` 與 `gaps`；critic 只做一次「退回重做指定意圖」，沿用 `reworkModel` 的「只重做一區、最多 2 輪」寫法。
- 改動大小：小到中。
- 怎麼驗證：排序測試；critic 測試要斷言「最多一次」。

### 項目 7：分段摘要逐層壓縮（知識庫第 4 階段）
- 放哪裡：`DESIGN.knowledge-inventory.md` 第 104 行的設計，實作放 `knowledge_core.js`（摘要層）與 `knowledge_host.js`（模型呼叫）。摘要數字與專有名詞必須在來源找得到，核對不過的句子丟掉（沿用 `verifyAll`，第 222 行）。
- 改動大小：大。依賴項目 1。
- 怎麼驗證：核對函式的單元測試（數字、英文名稱、指令的出處）；壓縮後每段都有一則摘要（沒有句子留下時改存原文開頭）。

### 項目 8：把推論順序寫進設計文件（只改文件）
- 放哪裡：`DESIGN.offline-harness.md`，補一段「離線推論順序」：快取 → 規則 → 字典 → 嵌入 → 模型（只在封閉選擇題）。對應 `DESIGN.offline-harness-gap.md` 的 M0。
- 改動大小：小（文件）。
- 怎麼驗證：文件中每個順序都附檔案與行號，由讀者對照程式確認。

---

## 5. 可派工任務清單

1. 項目 2：來源標示補 size、sha256、壓縮檔內層（`knowledge_core.js`，單元測試）。獨立，可先做。
2. 項目 3：`_otPlan` 開頭正規化的 shadow 記錄（`floating-assistant.js` 第 133305 行附近；只加記錄欄位，不改行為）。注意 `floating-assistant.js` 有數 MB 超長行，**只用 Edit 工具的精確字串替換，不做整檔 grep -n**。
3. 項目 4：字典優先的量測（同一批句子跑開與關），寫入 gap 文件。獨立。
4. 項目 1：`knowledge_read_all` 純函式與假模型測試（依賴 1）。
5. 項目 5：`splitTree` 純函式與測試（獨立，旗標關閉）。
6. 項目 6：葉權重與 critic 一次退回（依賴 5）。
7. 項目 7：分段摘要逐層壓縮（依賴 1 與知識庫第 4 階段）。
8. 項目 8：`DESIGN.offline-harness.md` 補推論順序段（只改文件，可與 1–6 並行）。

每項派工時都要附：只改該項指定的檔案、不 push、不發布、不啟動 GUI。
