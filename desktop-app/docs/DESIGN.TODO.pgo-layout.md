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

## §2.289 profile 加權分派 layout 功能本體已實作（預設關，未翻預設、未改名；部分完成）
`jitEnable=pgo` 開時，translate 依權重做分派 layout：權重＝1＋profile hits
（factory 由 cpu.hits 入口計數＋宿主持久 profile cpu.pgoProfile Map 合併傳入
o.pgoWeights）＋8×複合內 in-edge 數（結構熱度代理）。線性分派（<=8 區塊）熱區塊
前排；二元樹（>8）依累計權重切分取代 §2.241 純數量中點。guard：profile 只是佈局
提示，任何權重（含錯誤/過期 profile）下每區塊仍以 CUR 全等比對命中、side-exit
完整；預期比較成本 Σw·cost/Σw 未改善不套用（declineLayout）。counters：
saved＝每分派預期省比較次數×100 累計、layoutTrees/layoutLinear、profileWeight。
TCACHE_VERSION 24→25；tcache 命中沿用舊 layout 仍正確。
未完成：分支方向 profile、間接目標分佈、profile 隨 tcache 持久化、熱方向拉直
（與 superblock 條件邊 decline 銜接）——本檔維持 TODO，tune 階段補。
差分：x86_jit_pgo_diff_test（27 區塊複合、極端偏斜權重 bytes 不同 saved 298、
直譯/off/pgo 全狀態+PF 一致）；skeleton（pgo 真 codegen、其餘骨架 byte-identical）；
subset 2705、lazyflags/tiered/superblock/regpromo、copy/xor/zspan/chain/shd/alu16/
bitscan/shift8 全綠。
秒數（WinQuake 40 秒 thr50/defer250/worker351，demo >28 秒 median/p90、busy）：
off 冷 0.749/1.312 busy31.09 compileMs10.02秒（q351a1）→ pgo 冷 0.493/1.431
busy29.99 compileMs9.83秒（q351b1，layoutTrees 734/layoutLinear 277/
declineLayout 114、saved 56470、profileWeight 3116867）→ off 暖 0.425/0.709
busy29.12 compileMs4.98秒 hits1337（q351a2）。tcache 冷暖（compileMs 10→5 秒）
與進度段差大於效應，不宣稱加速/退步；tune 階段同溫度同進度窗 A/B。
q351b1 q36 截圖 demo+HUD 乾淨無雜訊；wav RMS 中位 48 小聲未關。
下一步 BFS：heuristic/blocklto 功能本體逐項實作。

## §2.297 tune：hot-first 入碼，pgo 不翻預設（部分完成，維持 TODO）
二元樹分派加 hot-first（最熱入口先比，成本模型優於加權樹才套用，
counters layoutHot；knob cpu.pgoHot／SAMPLER_PGO_HOT 預設 1、=0 回
§2.289，入 tcache key，TCACHE v29）。疊 tiered+regpromo 交替 A/B：
WinQuake demo median +pgo 兩對皆劣（0.358/0.377→0.397/0.496 秒/幀）、
Diablo town 兩對皆優（0.073/0.054→0.066/0.049）；hot vs no-hot 兩遊戲
皆混合。分派比較省額（約 0.45 次/分派）太小、被 code layout 擾動抵銷，
pgo 不翻預設、本檔不改名。未完成：分支方向 profile（superblock
declineCond 熱邊拉直的前提）、間接目標分佈、profile 隨 tcache 持久化。
差分 x86_jit_pgo_diff_test 新增 layoutHot/pgoHot=0 斷言，七概念＋
subset 2705 全綠，截圖乾淨。詳 HANDOFF §2.297。
