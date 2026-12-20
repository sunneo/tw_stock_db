# DESIGN.TODO.block-lto — block link-time optimization

狀態：未完成議題（TODO，§2.286 骨架）。開關 `jitEnable=blocklto`
（sampler：`SAMPLER_JIT_ENABLE=blocklto`），預設關、關時 byte-identical
（x86_jit_bfs_skeleton_test 驗證）；骨架期開啟只計 counters
（stats.jitBfs.blocklto，analysis-only、不改 bytes、saved=0），tune 階段
一次一項：差分測試＋截圖無雜訊/上色正確＋秒數 A/B（同條件
median+p90+busy）全過才翻預設開並改名 DESIGN.block-lto.md。
終態：全部 flag 預設開。靜態 counters 以複合區塊為單位、未以執行
次數加權（排名訊號）。

骨架 counters：hit＝複合內跨 block 邊（linkable object 間可 LTO 的邊）、
decline＝出口邊、callBlocks/selfLoops 機會量。

## 設計（使用者 2026-12-20 11:14 定調）
byte-by-byte lifting 成 SSA（disassembly→IR→codegen，binary lifting；
LLVM 無官方 lifter，MC 只有 disassembler，lifting 在 RetDec/McSema/
rev.ng 等研究專案）；VirtualBox/QEMU binary translation 後端換 LLVM
的論文結論：執行優化有、但要克服 recompile 時間成本——以
tiering＋persistent cache＋背景編譯攤提。概念：每個 JIT block 視為
linkable object，做 link-time optimization：跨 block inline、constant
propagation、dead-flag elimination、guard hoisting、register
promotion、PGO layout；SMC 以 relink／版本化 object 處理（patch 後
object 版本遞增、依賴邊 relink 或 fallback）。與 superblock-trace／
regpromo／pgo 的分工：block-lto 是跨複合區塊（跨入口）的連結期
最佳化，前三者是單複合內；guard：SMC validate／accel 登記／chain
slot 換表語意不變，任一 guard 不過 fallback 現行分派。

## 驗收
差分測試（隨機輸入 vs 直譯逐 byte）、截圖無雜訊/上色正確、秒數 A/B
（同條件 median+p90+busy）、recompile 秒數攤提後不退、tcache key
含 object 版本。

## 對應檔案區塊
x86_jit.js collect/translate/makeFactory（block object、chain slot）、
x86_subset.js X86Cpu blocks/slotIdx/setSlot/validateBlock/evictSmcPages。
