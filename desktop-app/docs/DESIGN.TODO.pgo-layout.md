# DESIGN.TODO.pgo-layout — PGO block layout

狀態：未完成議題（TODO，§2.284 BFS 骨架）。開關 `jitEnable`（sampler：`SAMPLER_JIT_ENABLE`），
預設關、關時 byte-identical（x86_jit_bfs_skeleton_test 驗證）；骨架期開啟只計 counters
（stats.jitBfs，analysis-only、不改 bytes、saved=0），tune 階段一次一項：差分測試＋截圖
無雜訊/上色正確＋秒數 A/B（同條件 median+p90+busy）全過才翻預設開並改名 DESIGN.<topic>.md。
終態：全部 flag 預設開。靜態 counters 以複合區塊為單位、未以執行次數加權（排名訊號）。

開關：`jitEnable=pgo`。骨架 counters（q346bfs2）：條件分支區塊 17478、call 5752、
indirect（calli/jmpi）1794。骨架期只有靜態計數；profile 收集是本項第一步。

## 設計
profile：分支方向、入口 hits、間接目標分佈（有界表，溢出丟棄）；layout：熱區塊
相鄰排、分派樹依熱度加權（取代 §2.241 純位址二元樹）、冷區塊移出熱路徑。
profile 可隨 tcache 持久化（key 含 binary hash，過期自然 miss）。
guard：profile 只是佈局提示，任何方向都必須正確（side-exit 完整），不得依賴預測正確性。

## 驗收
profile 開銷 counters（每分支額外指令）、秒數 A/B（冷啟動與暖 tcache 分開報）、
差分測試、截圖回歸。

## 對應檔案區塊
x86_jit.js emitDispatch 分派樹、tcacheKey/translationCache、x86_sampler.js entryDiag。
