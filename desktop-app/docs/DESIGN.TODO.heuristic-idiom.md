# DESIGN.TODO.heuristic-idiom — heuristic idiom recognition

狀態：未完成議題（TODO，§2.284 BFS 骨架）。開關 `jitEnable`（sampler：`SAMPLER_JIT_ENABLE`），
預設關、關時 byte-identical（x86_jit_bfs_skeleton_test 驗證）；骨架期開啟只計 counters
（stats.jitBfs，analysis-only、不改 bytes、saved=0），tune 階段一次一項：差分測試＋截圖
無雜訊/上色正確＋秒數 A/B（同條件 median+p90+busy）全過才翻預設開並改名 DESIGN.<topic>.md。
終態：全部 flag 預設開。靜態 counters 以複合區塊為單位、未以執行次數加權（排名訊號）。

開關：`jitEnable=heuristic`。骨架 counters（WinQuake q346bfs2，1209 composites/208679 指令靜態）：
span 定點鏈（add→adc/sbb 相鄰）hit 2361（1.13%）、x87 指令 21394（10.3%）、mov 51193（24.5%）、
selfLoop 區塊 376。與 §2.283 動態 n-gram 一致：span 覆蓋率低，x87/mov 為大宗。

## 設計
通用形狀評分匹配：指令序列特徵＋資料流（loop-carried accumulator、induction variable、
memory access pattern）評分，guard（pitch/stride/format/bounds/transparent/aliasing）全過才
recompile 成 wasm SIMD/host/GPU 路徑，任一不過 fallback JIT/interpreter。公開原始碼
（Quake GPL）只作形狀對照驗證 guard 語意，不得寫死位址/函式名/常數、不得整段 hosting。
優先序依 counters：x87 快路徑（PC 設定分佈、f32/f64 影子）與 mov 群先於 span；span 覆蓋率
若動態加權後仍低，轉 GL 路線評估不硬做。

## 驗收
每 idiom：differential test（隨機輸入 vs interpreter 逐 byte）＋guard decline 路徑測試＋
截圖無雜訊＋秒數 A/B。decline 必須落回原迴圈且 fault 語意不變（copy/xor/zspan idiom 前例）。

## 對應檔案區塊
x86_jit.js translate 內 idiom matcher（matchCopyLoop/matchXorLoop/matchZSpanLoop 旁）、
emitBlock selfLoop 掛點、§2.284 counters 區；x86_subset.js decode 形狀欄位。
