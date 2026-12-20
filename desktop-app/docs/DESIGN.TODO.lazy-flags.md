# DESIGN.TODO.lazy-flags — lazy flags（symbolic 延遲求值）

狀態：未完成議題（TODO，§2.284 BFS 骨架）。開關 `jitEnable`（sampler：`SAMPLER_JIT_ENABLE`），
預設關、關時 byte-identical（x86_jit_bfs_skeleton_test 驗證）；骨架期開啟只計 counters
（stats.jitBfs，analysis-only、不改 bytes、saved=0），tune 階段一次一項：差分測試＋截圖
無雜訊/上色正確＋秒數 A/B（同條件 median+p90+busy）全過才翻預設開並改名 DESIGN.<topic>.md。
終態：全部 flag 預設開。靜態 counters 以複合區塊為單位、未以執行次數加權（排名訊號）。

開關：`jitEnable=lazyflags`。骨架 counters（q346bfs2）：flagWrites 53408，其中 dead
（need=0）26869（50.3%）、partialNeed 16614、flagReads 22118。gxflags need-gating
（§2.273）是第一步；lazy flags 處理「need 非 0 但讀取點遠/可合併」的剩餘部分。

## 設計
旗標改 symbolic 表示（來源運算＋運算元快照 local），讀取點（jcc/setcc/cmov/pushf/
adc/sbb/離開寫回）才物化；連續覆寫直接丟棄舊 symbolic（dead 已由 need-gating 擋，
lazy 目標是 partialNeed 與跨 block 傳遞）。PF 物化成本最高優先延遲。
guard：escape/int/離開點一律物化全部活旗標；未定義旗標語意與直譯器一致。

## 驗收
旗標差分測試（每 cc × 邊界運算元）、pushf/lahf/sahf 語意、秒數 A/B、bytes 變化記錄。

## 對應檔案區塊
x86_jit.js 活性分析（reads/writes/liveOut）、setFlags/emitGx need 參數、condEmit。
