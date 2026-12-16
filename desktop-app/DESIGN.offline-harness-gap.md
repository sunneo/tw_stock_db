# 離線 harness 差距比對：參考設計 vs 我們現況

日期：2026-12-16
參考檔：`D:\Downloads\ar-app\.llama-qwen\DESIGN.harness.md`（只讀，186 行，第 0–12 節）
本檔性質：只做比對與採用建議，不含實作、不改任何程式。判定依據一律附檔案路徑；沒查到的寫「未查到」。

查證範圍說明：
- 讀過全文：`docs/HARNESS.md`、參考檔、`DESIGN.offline-harness.md`、`DESIGN.colu.md` 的目錄與第七、十三節。
- 只看標題與關鍵段落：`DESIGN.offline-intent-pipeline.md`、`DESIGN.offline-plans.md`、`DESIGN.offline-trainer.md`、`DESIGN.offline-trainer-roadmap.md`、`DESIGN.offline-text.md`、`DESIGN.offline-recipes.md`、`DESIGN.offline-training-studio.md`。
- 程式以 Grep 找字與抽函式註解，未逐行讀。`renderer/src/floating-assistant.js` 只用限定輸出的搜尋，未整檔讀。
- 「未查到」代表本次沒找到證據，不代表不存在。

---

## 總表（機制 → 我們現況 → 建議）

| # | 參考機制（參考檔節） | 我們現況 | 判定 | 建議 |
|---|---|---|---|---|
| M0 | 核心六原則與「結構→字典→嵌入→模型填槽」順序（§0） | 原則層面等價：程式切封閉步驟、模型只答封閉題 | 已有 | 不採用新東西，只補「推論順序」註記到 `DESIGN.offline-harness.md` |
| M1 | 傻瓜入口、靜默補環境（§1） | 桌面版是 Electron，沒有 `ask.bat` 型入口 | 不適用 | 不採用 |
| M2 | 語言正規化層、改寫一致性檢查（§2） | 有子句切割與領頭字剝除；同義詞散在工具說明與測試中，沒有獨立正規化表，沒有改寫一致性測試 | 部分有 | **建議 R1** |
| M3 | 題型歸類先行、否決詞、留出規則、每類新範式上限（§3） | 有理解閘與「都不是」強迫選擇；留出規則在訓練工作室老師迴圈已有；否決詞與每類上限沒有 | 部分有 | **建議 R2** |
| M4 | UML 遞迴切割、狀態機、深度與節點上限、類別去重（§4） | UML 模型與驗證已有；計畫狀態機已有；遞迴切割的深度與節點上限未查到 | 部分有 | 不單獨採用，待 R2 之後再看 |
| M5 | Choice harness：選項產生、去重、截斷、過濾模型建議、統一 trace（§5） | 有強迫選擇與決策記錄，trace 格式各模組各自定義；去重與模型建議選項過濾未查到 | 部分有 | **建議 R5** |
| M6 | Practice 單元與 CoLU 接線、缺口偵測、adopt／reject 回饋（§6） | CoLU 接線、缺口探索、反思已有；練習單元（pattern／skeleton／variations）沒有；adopt／reject 回饋未查到 | 部分有 | **建議 R7** |
| M7 | 嵌入混合層：字典命中即回，嵌入只處理未命中，建議經確認才寫回（§7） | 有嵌入檢索，但是「字面＋向量」融合，不是階梯；寫回有確認閘（使用者確認的說法才進記憶） | 部分有 | **建議 R4** |
| M8 | 案例庫：錯誤日誌骨架正規化、案例繼承根因與修法（§7 後半） | 經驗紀錄有任務形狀簽名與去重，但只收成功案例；錯誤骨架正規化、根因繼承沒有 | 部分有 | **建議 R3** |
| M9 | Server 層（HTTP API） | 有 `harness_host.js` 混進宿主原型，沒有獨立 HTTP 服務；桌面版不需要 | 不適用 | 不採用 |
| M10a | Code template：parser 轉節點、行為簽名匹配、patch 回寫（§9） | 未查到等價實作；`DESIGN.ast-nodes.md`、`DESIGN.code-repair.md` 存在，本次未讀 | 沒有（待確認） | 列為 R9，先讀那兩份文件再定 |
| M10b | 退化階梯 L0／L1／L2 與 level 標記（§9） | 未查到 | 沒有 | 併入 R8 |
| M11a | 三方合併 merge3：自動解可證明安全的衝突，語意衝突留標記（§10） | harness、scripts 內未查到 merge3 或三方合併實作 | 沒有 | 暫緩（R11），先確認是否有合併需求 |
| M11b | Port upgrade／backport harness（§10） | 未查到 | 沒有 | 列為 R10，依賴 R9 |
| M11c | generated 檔不合併慣例與偵測（§10） | 未查到合併策略；發佈清單由建置產生，見 `.claude/skills/publish-live-update-patch`（只看到流程，未確認有偵測規則） | 沒有 | 列為 R12，依賴 R11 |
| M12 | 老師迴圈：卡關分類（route／intent／wiring／match／depth／leaf）、留出不可教、重試與停止（§11） | 留出拒收、只看通過率、no_improvement 停止已有（`renderer/src/studio-lib/core/teacher_core.js:4,61,62`）；卡關分類沒有 | 部分有 | **建議 R6** |

判定統計（共 16 列）：已有 1 列（M0）；部分有 8 列（M2、M3、M4、M5、M6、M7、M8、M12）；沒有 5 列（M10a、M10b、M11a、M11b、M11c）；不適用 2 列（M1、M9）。

---

## 各機制判定與證據

### M0 核心原則
- 參考的六原則與「程式先、模型只填封閉問題」一致。證據：`DESIGN.colu.md` 第三節「六條設計原則」；`DESIGN.offline-harness.md` 開頭「讓程式把需求切成小而封閉的步驟，模型只在歧義時選一個字母」；`DESIGN.offline-intent-pipeline.md` 第 10.1 節「程式路由、模型只答封閉題」。
- 判定：已有（原則等價，未逐條比對）。

### M1 入口層
- 參考的 `ask.bat` 靜默補環境是獨立命令列工具的需求。桌面版沒有這個場景。
- 判定：不適用。

### M2 語言正規化層
- 有：`renderer/src/harness/intent_harness.js:28` 用 `clauseSplit` 切子句，`LEAD` 剝領頭字；`DESIGN.offline-harness.md` 的領域 `unitIntents` 白話說明（中英）。
- 有同義詞推導：`scripts/offline-gate-open.test.js:102,109` 寫明推導靠工具說明與同義詞。
- 缺：獨立的同義詞正規化表（可擴充）；「同組改寫必須得到同一意圖」的一致性測試。`DESIGN.offline-intent-pipeline.md` 第 14 節也寫「補同義詞組（使用者回答後自動擴充，尚未做）」。
- 判定：部分有。

### M3 題型歸類先行
- 有：理解閘（`DESIGN.offline-intent-pipeline.md` 第 3.1 節）；「都不是」強迫選擇（同檔第 14 節，qwen3-0.6b 16 句中 14 句選它）；訓練工作室的留出拒收（`teacher_core.js:61,62`）。
- 缺：否決詞（veto）防搶題；「同類兩個乾淨留出失敗才准新範式、每類上限 3」。未查到。
- 判定：部分有。

### M4 UML 遞迴切割
- 有：`renderer/src/uml/uml_core.js` 的 `parseDsl`、`validateModel`（第 57、116 行）；計畫狀態機 `DESIGN.offline-plans.md` 第 3 節；訓練器規劃與執行 `DESIGN.offline-trainer.md` 第 3 節。
- 缺：遞迴切割到葉節點的狀態機（pending／splitting／leaf…）、深度與節點上限、類別去重。未查到。
- 判定：部分有。

### M5 Choice harness
- 有：`DESIGN.offline-intent-pipeline.md` 第 14 節強迫選擇；`renderer/src/uml/uml_edit_core.js` 的 candidates（只是候選，不直接寫入）。
- 缺：選項去重與截斷的統一函式；過濾模型「建議的新選項」；統一的 choice trace 格式（現在各模組各寫各的，決策記錄見 `DESIGN.offline-recipes.md` 第 2 節 ⑤）。未查到統一實作。
- 判定：部分有。

### M6 Practice 單元與 CoLU 接線
- 有：`renderer/src/catalog/catalog_core.js`（CoLU 單元目錄）；接線 `catalog_bind`（0 次模型呼叫，`DESIGN.offline-harness.md` ④）；缺口探索 `catalog_discover`（`DESIGN.colu.md` 第六節）；反思 `reflect_core.js`（同節）。
- 缺：練習單元（pattern／keywords／skeleton／variations）。`renderer/src/` 內搜「practice」只出現在 `floating-assistant.js` 與 `deck/deck_tools.js`，未確認為練習單元用途，視為沒有。adopt／reject 回饋排名未查到。
- 注意：我們的「單元」就是 CoLU 單元，不是練習題，名稱不同。
- 判定：部分有。

### M7 嵌入混合層
- 有：`renderer/src/catalog/embed_core.js`（單元文字、向量存檔、餘弦排名、倒數排名融合 RRF，檔頭註解引用實測 73.7%→84.2%）；`DESIGN.offline-intent-pipeline.md` 第 15 節語意向量檢索。
- 有寫回確認閘：`DESIGN.offline-intent-pipeline.md` 第 15 節「向量的選擇不自動寫進記憶」；使用者確認過的說法才累積成記憶。
- 缺：字典命中即回、嵌入只處理未命中的階梯。現況是字面與向量一起融合，每次都算嵌入。
- 判定：部分有。

### M8 案例庫
- 有：`renderer/src/harness/experience_core.js` 的 `signature()`（第 43 行，數字換 `#`、引號內容換 `"_"`，即形狀正規化）；去重累計 `count`；去識別 `redact`；大小上限（`LIM`，第 14 行）。
- 缺：錯誤日誌的骨架正規化（路徑、行號、引號名、數字抽象後的錯誤行）；用骨架找最近案例、繼承根因與修法；未命中才交給模型。
- 注意：`gate()`（第 49 行）只收 `verdict === 'ok'` 的成功案例；失敗案例只走 `toUmlEdit` 成候選。這與參考的「失敗案例也要建庫」不同，是設計選擇，不是缺漏。
- 判定：部分有。

### M9 Server 層
- 我們的 harness 是純函式加宿主混入（`harness_host.js`），不需要 HTTP。
- 判定：不適用。

### M10 Code template
- 未查到等價實作。`DESIGN.ast-nodes.md`、`DESIGN.code-repair.md` 存在，本次未讀，不下判斷。
- 退化階梯（L0 完整、L1 部分、L2 純 token，帶 level 標記）未查到。
- 判定：沒有（待確認）。

### M11 三方合併與 port
- merge3：`renderer/src/harness`、`scripts` 內搜不到 merge3、三方合併、衝突分類。判定沒有。
- port upgrade／backport：未查到。
- generated 慣例：未查到合併規則。`DESIGN-liveupdate.md` 談發佈與清單，但本次未讀其合併規則。
- 判定：沒有。

### M12 老師迴圈
- 有：`renderer/src/studio-lib/core/teacher_core.js`：只收 `split:'train'`（第 61 行）、留出內容相同的列拒收（第 62 行）、老師只看通過率（第 78 行）、no_improvement 就停止（系統提示第 4 條）。
- 有：`DESIGN.offline-trainer.md` 第 5.1 節（客觀驗證、重做、回歸、回滾）；eval 門檻沿用 `eval_gate.py`（`DESIGN.offline-training-studio.md` 第 15 節「上線門檻」）。
- 缺：卡關分類（route／intent／wiring／match／depth／leaf）。未查到。
- 判定：部分有。

---

## 採用建議（依價值排序，共 12 項）

每項格式：價值與理由｜放哪裡｜改動大小｜怎麼驗證｜依賴。

**R1 語言正規化層（M2）**
- 價值：同題型不同說法要得到同一目標，是目前離線理解最常見的漏洞；參考證明詞表擴充不動目標。
- 放哪裡：新增 `renderer/src/harness/normalize_core.js`（UMD、純函式）加 `renderer/src/harness/normalize.json`。
- 改動：小到中。
- 驗證：新增 `scripts/harness-normalize.test.js`，用改寫組（至少 5 組、每組 3 句）斷言同一意圖；`node --check` 與 `node scripts/harness-normalize.test.js`。
- 依賴：無。是 R2、R4 的前置。

**R2 否決詞與歸類先行（M3）**
- 價值：防止新題搶走既有題型；留出規則讓新範式不靠看過的題目驗收。
- 放哪裡：`renderer/src/harness/intent_harness.js` 的 `registerDomain` 加可選 `veto` 欄位（不改現有領域）。
- 改動：小。
- 驗證：測試檔斷言「含否決詞的句子不進該領域」，並斷言「同類兩次乾淨留出失敗前不新增範式」（以計數模擬）。
- 依賴：R1。

**R3 錯誤骨架的案例庫（M8）**
- 價值：讓同類錯誤不同行號、不同路徑也能對到同一案例，是參考最具體的可用做法。
- 放哪裡：`renderer/src/harness/experience_core.js` 加 `errorSkeleton(line)`，失敗案例另存；只新增函式，不改 `gate()`。
- 改動：小。
- 驗證：測試斷言兩行只差路徑與行號時骨架相同，差錯誤碼時不同。
- 依賴：無。

**R4 字典優先的嵌入階梯（M7）**
- 價值：減少不必要的嵌入運算，並讓結果可追溯（字典命中是確定的）。
- 放哪裡：`renderer/src/catalog/embed_core.js` 與 `catalog_core.js` 的呼叫端；新增「字典未命中才嵌入」的分支。
- 改動：中（要動接線順序，需要實測）。
- 驗證：計數測試，字典命中的句子嵌入呼叫數為 0；未命中才 1；真 Electron 的命中率需用 `scripts/eval/offline-open-embed.electron.eval.js` 重跑，附前後數字。
- 依賴：R1。

**R5 Choice harness 統一（M5）**
- 價值：去重、截斷、過濾模型建議三件事各模組都要重寫，統一後可以量。
- 放哪裡：新增 `renderer/src/harness/choice_core.js`（UMD）。
- 改動：中。
- 驗證：假模型測試：重複選項被去重、超過上限被截斷、模型建議的新選項被過濾並記 trace；`node scripts/<新測試>.js`。
- 依賴：無。

**R6 卡關分類（M12）**
- 價值：老師迴圈失敗時知道該補哪一層（詞、意圖、接線、比對、深度、葉節點），不再整體重來。
- 放哪裡：`renderer/src/harness/teacher_check_core.js` 旁新增純函式 `classifyStuck(trace)`；studio 老師迴圈只讀不改。
- 改動：小。
- 驗證：六類各一個樣本的單元測試。
- 依賴：無。

**R7 練習單元（M6）**
- 價值：把常見工具組合做成可重用的步驟範本，減少每次從零接線。
- 放哪裡：`renderer/src/catalog/` 新增練習單元資料檔與匹配函式；不改既有 CoLU 單元格式。
- 改動：中。
- 驗證：匹配測試（關鍵字或類別命中才匹配）；接線測試顯示範本接成鏈。
- 依賴：R2（需要歸類先行）。

**R8 退化階梯與 level 標記（M10b）**
- 價值：部分解析失敗時仍能用，並明確標示不可信的節點。
- 放哪裡：與 R9 同檔。
- 改動：小（只做標記與降權規則）。
- 驗證：壞掉的輸入仍回傳結果，且每個節點帶 level；單元測試。
- 依賴：R9。

**R9 Code template（M10a）**
- 價值：讓「改名、改常數」這類修改可以套用固定樣式，不靠模型自由產生。
- 放哪裡：先讀 `DESIGN.ast-nodes.md` 與 `DESIGN.code-repair.md` 決定是否重用；新檔不放進 floating-assistant.js。
- 改動：大（需要 parser 與 tree-sitter，依賴未查到的現況）。
- 驗證：單一語言（先 JavaScript）的節點抽取與回寫，回寫後 `node --check` 通過。
- 依賴：先確認 `DESIGN.ast-nodes.md` 的現況。

**R10 Port upgrade／backport（M11b）**
- 價值：版本間套用 patch 是發佈時常做的事，但目前未查到自動化。
- 改動：大。
- 驗證：未定。
- 依賴：R9。

**R11 三方合併（M11a）**
- 價值：未確認。參考的 130 次合併驗證來自 git 歷史，我們沒有同類需求證據。
- 改動：大。
- 判定：暫緩。先問使用者是否有合併場景，沒有就不做。這裡不主動追問，列為待確認。

**R12 generated 檔慣例（M11c）**
- 價值：避免 manifest 與 bundle 被錯誤合併；只有 R11 做了才有用。
- 改動：小（只做偵測函式）。
- 驗證：檔名與內容標記偵測的單元測試。
- 依賴：R11。

---

## 不採用與理由

- M1 入口層、M9 Server 層：桌面版架構不同，不採用。
- M0 原則：已等價，不重做。
- M4、M5 的細部（深度上限、類別去重）：等 R2、R5 做完再判斷，不先做。

## 下一批可派工的任務清單

每項是獨立檔案範圍，可以各自驗收。

1. 新增 `renderer/src/harness/normalize_core.js` 與 `normalize.json`，加 `scripts/harness-normalize.test.js`（5 組改寫、每組 3 句）。驗收：測試通過，`node --check` 通過。
2. 在 `renderer/src/harness/intent_harness.js` 的領域註冊加可選 `veto`，加對應測試。驗收：舊測試全過，新測試斷言否決詞生效。
3. 在 `renderer/src/harness/experience_core.js` 加 `errorSkeleton`，加測試。驗收：只差路徑或行號的兩行骨架相同。
4. 新增 `renderer/src/harness/choice_core.js`（去重、截斷、過濾、trace），加假模型測試。驗收：測試通過。
5. 在 `renderer/src/harness/teacher_check_core.js` 旁新增 `classifyStuck`，加六類測試。驗收：六類各一例全過。
6. 讀 `DESIGN.ast-nodes.md` 與 `DESIGN.code-repair.md` 後寫一頁現況（只寫文件，不改程式）。驗收：文件存在並附檔案路徑證據。

## 驗證原則（給後續派工）

- 每項先跑純函式測試，再跑相關的真 Electron 評估；評估要附前後數字，沒量到寫「未量」。
- 改 `renderer/src/` 下的來源模組，不改嵌入後的 `renderer/floating-assistant.js`；嵌入由建置覆蓋。
- 不改任何預設值，新功能預設關閉，由使用者決定。
