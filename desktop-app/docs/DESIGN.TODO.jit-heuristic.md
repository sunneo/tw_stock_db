# DESIGN.TODO.jit-heuristic — heuristic idiom／tiered JIT 路線（BFS）

狀態：未完成議題（TODO）。每項先骨架＋feature flag（預設關、關時 byte-identical、附 counters），
再依 coverage×payoff 一次調一項，驗收後翻預設開；完成項移入 DESIGN.wine.md 對應章節。
終態：全部 flag 預設開。形狀只認通用結構（指令序列特徵＋資料流評分＋guard 全過才 recompile，
任一不過 fallback JIT/interpreter），不得寫死特定程式位址/函式名/常數；公開原始碼只作形狀對照。
每項附 differential test（隨機輸入 vs interpreter 逐 byte）＋截圖無雜訊/上色正確＋秒數 A/B。

## 進度表（2026-12-20 §2.283）

| 概念 | flag | 狀態 | coverage/payoff 證據 |
|---|---|---|---|
| f64 純函式 host accel（floor/ceil/fabs） | M1_ACCEL（既有 accel 總開關） | 骨架完成、差分綠；WinQuake/Diablo hits=0 | 兩遊戲皆靜態 CRT、不呼叫 msvcrt/ucrtbase 匯出；待其他程式驗證再翻預設 |
| span/z/colormap heuristic idiom | （未建） | 量測完成、覆蓋率低，暫緩 | add/adc/sbb 定點鏈 dyn 約 0.41-0.48M，x87 bigram 3.27M、gx.mov 3.07M；單入口最高約 1% |
| x87 快路徑擴大（PC24/53、f32/f64 影子） | （未建） | 下一優先評估 | x87 x87 dyn 3.27M 為第一 n-gram；x87^4 2.55M |
| tiered compilation（baseline→profile→optimizing） | （未建） | 下一優先評估 | defer 門檻 interp=500 入口佔 top25 中 21 個、3.29/5.37 秒；defer0/deferThr100 反而慢（compile bytes 126/109MB） |
| superblock/trace、lazy flags、跨 block register promotion、PGO layout | （未建） | 路線圖 | 借鑑 LLVM lli：IR 語意＋原生 backend；heuristic idiom 是從 x86 byte 還原語意 |
| GL 路線（GLQuake→WebGL） | （未建） | 待評估 | span 覆蓋率低時的替代：guest 渲染整體換 host GPU，而非逐 span idiom |

## 量測口徑注意
- hot fn 名稱是最近匯出符號歸屬：ntdll!floor/fabs 的 eips 1652/961，是一整段區間不是該函式本身；
  不得據此選 accel 目標（§2.283 更正 §2.282 的 floor/fabs 次要目標說法）。
- pattern n-gram dyn 以入口 jit 次數加權，複合區塊內迴圈迭代低估，屬排名訊號非絕對指令數。
- 小函式 dispatch：0x116c0（mov eax,[esp+4];ret）jit 80605 次、338.6ms，約 4.2us/次；
  0x11680/0x11710 同類 getter——call/return 串接與 inline 是獨立 payoff 面。

## 分項文件（§2.284）
DESIGN.TODO.heuristic-idiom.md、DESIGN.TODO.tiered-compilation.md、DESIGN.TODO.superblock-trace.md、
DESIGN.TODO.lazy-flags.md、DESIGN.TODO.register-promotion.md、DESIGN.TODO.pgo-layout.md。
骨架 counters 見 DESIGN.wine.md §2.284；開關 jitEnable/SAMPLER_JIT_ENABLE，預設全關。
