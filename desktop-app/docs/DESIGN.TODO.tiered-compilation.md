# DESIGN.TODO.tiered-compilation — tiered compilation

狀態：未完成議題（TODO，§2.284 BFS 骨架）。開關 `jitEnable`（sampler：`SAMPLER_JIT_ENABLE`），
預設關、關時 byte-identical（x86_jit_bfs_skeleton_test 驗證）；骨架期開啟只計 counters
（stats.jitBfs，analysis-only、不改 bytes、saved=0），tune 階段一次一項：差分測試＋截圖
無雜訊/上色正確＋秒數 A/B（同條件 median+p90+busy）全過才翻預設開並改名 DESIGN.<topic>.md。
終態：全部 flag 預設開。靜態 counters 以複合區塊為單位、未以執行次數加權（排名訊號）。

開關：`jitEnable=tiered`。骨架 counters（q346bfs2）：composites 1209，small(<32 指令) 446、
med 480、large(>=256) 283。§2.283：defer 門檻 interp=500 入口佔 top25 中 21 個、3.29/5.37 秒；
defer0/deferThr100 反而慢（compile bytes 126/109MB）——baseline/optimizing 分層解此兩難。

## 設計
baseline：小模組/低最佳化快速編譯（少 collect、線性分派、need-gating 全開），先離開
interpreter；profile：入口 hits＋執行指令歸屬（entryDiag/JITCOUNT）累計；optimizing：
熱入口以完整複合區塊＋idiom/superblock 重編並換表，舊版保留至串接表更新完成。
重編門檻以 compile bytes/modMs 與預估省下秒數比決定，不固定次數一刀切。

## 驗收
compileMs/bytes 不增（或啟動到 menu 秒數不退）、demo/town median 秒數 A/B、重編期間
SMC/accel 登記 flush 語意不變、tcache key 含 tier。

## 對應檔案區塊
x86_jit.js makeFactory（defer 判斷、tcache）、x86_subset.js X86Cpu tryCompile/hits、
wine-native/tools/x86_sampler.js threshold/defer env。
