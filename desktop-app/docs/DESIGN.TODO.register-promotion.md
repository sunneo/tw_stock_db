# DESIGN.TODO.register-promotion — 跨 block register promotion

狀態：未完成議題（TODO，§2.284 BFS 骨架）。開關 `jitEnable`（sampler：`SAMPLER_JIT_ENABLE`），
預設關、關時 byte-identical（x86_jit_bfs_skeleton_test 驗證）；骨架期開啟只計 counters
（stats.jitBfs，analysis-only、不改 bytes、saved=0），tune 階段一次一項：差分測試＋截圖
無雜訊/上色正確＋秒數 A/B（同條件 median+p90+busy）全過才翻預設開並改名 DESIGN.<topic>.md。
終態：全部 flag 預設開。靜態 counters 以複合區塊為單位、未以執行次數加權（排名訊號）。

開關：`jitEnable=regpromo`。骨架 counters（q346bfs2）：無記憶體運算元指令 128669、
mem 指令 80010（38.4%）、exits 10552。現況：8 暫存器已是 wasm local（複合區塊內），
成本在離開寫回/進入讀回、escape 前後同步、以及 mem 運算元的 EA 計算重複。

## 設計
跨複合區塊串接時暫存器留在 local 不寫回狀態區（chain call 傳參或共享 local 約定）；
escape/系統呼叫前才同步。EA promotion：同 base+disp 重複存取的位址計算 CSE，
guard 含 base 暫存器未被改寫、頁權限檢查不可省（inline guard 語意保留）。
與 superblock 共用熱路徑資訊；先做 EA CSE（局部、安全），再做跨區塊不寫回。

## 驗收
差分測試（escape 前後狀態、SMC、fault eip 精確性）、秒數 A/B、截圖回歸。

## 對應檔案區塊
x86_jit.js reloadRegs/寫回、dynChain 串接、nullGuard/EA 計算、emitGx 運算元載入。
