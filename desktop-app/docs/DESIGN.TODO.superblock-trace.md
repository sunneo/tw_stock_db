# DESIGN.TODO.superblock-trace — superblock / trace

狀態：未完成議題（TODO，§2.284 BFS 骨架）。開關 `jitEnable`（sampler：`SAMPLER_JIT_ENABLE`），
預設關、關時 byte-identical（x86_jit_bfs_skeleton_test 驗證）；骨架期開啟只計 counters
（stats.jitBfs，analysis-only、不改 bytes、saved=0），tune 階段一次一項：差分測試＋截圖
無雜訊/上色正確＋秒數 A/B（同條件 median+p90+busy）全過才翻預設開並改名 DESIGN.<topic>.md。
終態：全部 flag 預設開。靜態 counters 以複合區塊為單位、未以執行次數加權（排名訊號）。

開關：`jitEnable=superblock`。骨架 counters（q346bfs2）：internalEdges 405581（含 ret/calli
保守後繼灌水，僅排名）、exits 10552、jcc 區塊 20440、call 5752、ret 5286、selfLoop 376。

## 設計
沿熱路徑把跨 block 序列拉直：jcc 熱方向 fall-through 化、call/ret 串接改直接 br、
消除 CUR 分派比對與重複 guard；冷方向 side-exit 回分派器並保留完整狀態寫回。
前置：PGO 分支方向 profile（無 profile 時只做靜態 selfLoop/單後繼拉直）。
guard：SMC 頁、accel 入口、燃料檢查點不得被拉直跨越而改變停止語意。

## 驗收
差分測試（隨機分支方向）、燃料/停止點語意測試、秒數 A/B、截圖回歸。

## 對應檔案區塊
x86_jit.js collect/successorsOf、emitBlock 分派樹（§2.241 二元分派）、fuelCheck。
