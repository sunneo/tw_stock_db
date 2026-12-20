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

## §2.290 heuristic 功能本體：形狀評分 fill 家族已實作（預設關，未翻預設、未改名；部分完成）
`jitEnable=heuristic` 開時，self-loop 區塊以通用形狀特徵評分（滿分 14、門檻 12）：
self-loop 2＋單一記憶體 store 3＋induction advance 且 stride＝store 寬度 3＋count dec
為最後旗標寫者 2＋值來源 loop-invariant 2＋disp 與 store/advance 順序一致 2。
涵蓋 byte/word/dword、inc/add advance、store/advance 兩種順序、imm/r8/r 值來源；
guard（n 8..256K、ptr 範圍不回繞、逐頁寫權限、word/dword 值 uniform-byte）全過才
memory.fill bulk，任一不過落回原迴圈、fault 語意不變。結尾 PTR/CNT/旗標精確還原
（alu advance 最後 add 無回繞 CF=0；inc advance 保留 CF）。counters：matched/saved、
heuristicScore、declineShape（近失 score>=6）。TCACHE_VERSION 25→26。
未完成：span 定點鏈（add→adc）/palette-colormap lookup/affine span 等形狀家族、
x87/mov 大宗形狀、動態加權評分——本檔維持 TODO，tune 階段逐家族補。
差分：x86_jit_heuristic_diff_test（9 變體含 2 decline 形狀×cnt/val/dst 423 案、
bulkHits 194、直譯/heuristic 全狀態+PF+記憶體一致）；skeleton（fill 形狀真 codegen、
非 fill 程式 byte-identical）；subset 2705、lazyflags/tiered/superblock/regpromo/pgo、
copy/xor/zspan/chain/shd/alu16/bitscan/shift8 全綠。
秒數（WinQuake 40 秒 thr50/defer250/worker352，demo >28 秒 median/p90、busy）：
off 冷 0.706/1.380 busy30.86 compileMs9.93秒（q352a1）→ heuristic 冷 0.919/2.178
busy29.67 compileMs9.49秒（q352b1，matched 13/heuristicScore 268/selfLoops 410）
→ off 暖 0.530/0.810 busy28.80 compileMs5.01秒 hits1333（q352a2）。tcache 冷暖與
進度段差大於效應，不宣稱加速/退步；tune 階段同溫度同進度窗 A/B。
q352b1 q36 截圖 demo+HUD 乾淨無雜訊；wav RMS 中位 42 小聲未關。
下一步 BFS：blocklto 功能本體（第七項，七項全實作後逐項開）。


## §2.298 tune 結論：fill 家族不翻預設
疊 tiered+regpromo 交替 A/B：WinQuake demo >28 秒 median
0.409/0.430→0.433/0.428 秒/幀、busy 28.75/27.55→29.16/28.05 秒；
Diablo town >40 秒 median 0.086→0.070（單對）、busy 15.06→14.96 秒。
matched/saved WinQuake 15/15、Diablo 16/16，覆蓋極小。本檔維持
TODO；span 定點鏈/palette-colormap/affine span、x87/mov 形狀家族補齊
後再重新 tune/驗收。
