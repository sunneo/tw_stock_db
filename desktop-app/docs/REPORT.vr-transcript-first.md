# 影片報告：逐字稿優先（2026-12-07）

## 查證（以程式碼為準）

- **命令列 Python 後端**（`renderer/video-report/pipeline.js`）舊流程：場景偵測 → 轉錄 → `core.buildPlan(sceneTimes, duration, segments)`。投影片邊界先由場景變化與聲音段決定，逐字稿段落再依開始時間塞進對應區間。結果：一句話可能被切到兩頁（前後段落落在不同影格區間），也會出現只剩一兩字的頁。
- **內建後端**（`renderer/src/media/video_report_inapp_run.js`）舊流程：每一段 whisper 段的起點都當候選影格（`minGap 0.5`，不限頁數）。每個 whisper 片段變成一頁，所以碎片化的段落會得到一兩字的頁。

## 改動

- `renderer/video-report/video_report_core.js` 新增純函式 `buildTranscriptPlan(segments, durationSec, opts)`，兩端共用（來源模組；嵌入與根目錄副本由 `build-assistant.js`、`scripts/embed-video-report.js` 產生）。規則：
  - 段落不拆：換頁只在段落邊界。
  - 超過 160 字才換頁；少於 8 字的段落併入目前頁，不單獨成頁。
  - 影格 ＝ 該頁第一段的起點。
  - 無聲超過 30 秒：補無字影格（每 30 秒一張，可用 ±15 秒內的場景變化挑時間點），並視為段落邊界。
- `pipeline.js`：探測 → 場景（僅補充）→ 轉錄 → `buildTranscriptPlan` → 取影格。
- `video_report_inapp_run.js`：改用 `reportCore.buildTranscriptPlan`；舊 `buildPlan` 保留（既有測試仍在）。
- 測試：`video_report_core.test.js` 新增 6 項（段落不拆、短段併入、影格＝首段起點、隨機長度無一字頁、無聲補影格、無段落補影格）；`video_report_inapp_run.test.js` 的假逐字稿改為每段約 88 字（新規則下才會多頁）。core 20 項、inapp_run 10 項、pipeline 4 項全綠。

## 實測（樣本：`E:\Temp\video-report-test\work\transcript.json`，12 段，35.67 秒）

| 規則 | 頁數 | 有字頁 | 每頁字數 最小／中位／最大 | 一字頁 | 少於 8 字頁 |
|---|---|---|---|---|---|
| 舊 A：Python 舊版實際 plan.json | 2 | 1 | 69／69／69 | 0 | 0 |
| 舊 B：內建舊規則（每段起點） | 13 | 12 | 2／3／33 | 0 | 11 |
| 新：逐字稿優先 | 1 | 1 | 69／69／69 | 0 | 0 |

新規則的文字完整保留（與逐字稿全文一致）。這份樣本只有 12 段、總字數 69，所以合併成一頁是規則的正常結果。

## 未做／限制

- 沒有跑真桌面版或 Python 實跑，也沒有跑長影片（依任務範圍）。
- `SKILL.md`（`C:\Users\sunneo\.claude\skills\video-to-report\SKILL.md`）沒有改：Edit 被 hook 擋下（該檔被視為另一個 checkout 的專案設定，hook 要求留給使用者自行修改）。SKILL 第 11 行仍寫舊的「每張投影片＝一個關鍵影格＋該段逐字稿」，需要使用者自行更新。
- 字數上限 160、下限 8 是起點值，未在長影片上量過，之後可依實際頁面調整。
- 一頁 160 字以內會併入；短影片可能只剩一頁，這是規則本意，不是錯誤。
