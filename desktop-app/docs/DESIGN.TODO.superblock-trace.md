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

## §2.287 功能本體已實作（預設關，未翻預設、未改名）
`jitEnable=superblock` 開時，無條件邊（jmp／limit fall／call 目標）指向複合內
區塊者，把後繼本體拉直 inline 在前驅末端（emitBody 抽出共用，分派表原區塊保留
給 ret/jmpi/chain 動態入口），省 CUR 二元分派樹比對＋br 回 loop。guard：後繼在
複合內（accel/SMC 已被 collect 排除）、trace 深 <=4、後繼 <=48 指令、trace 累計
inline <=96 指令、visited 防循環、多前驅後繼只准 <=6 指令防複製爆炸。燃料語意
不變：inline 前原地 fuelCheck 扣 1（耗盡 RES=後繼起點離開），與原 br 回 loop 頭
扣燃料逐次等價。條件 jcc 先 decline（declineCond，WinQuake 冷跑 22186 為最大
decline 項）——等 PGO 方向 profile 再做熱方向拉直＋冷方向 side-exit。
counters：saved/straightened＝拉直邊數、inlinedInstrs、decline* 分因（靜態、
inline 副本重計）。TCACHE_VERSION 22→23。
差分：x86_jit_superblock_diff_test（call/jmp/jae/jae-not-taken 五組初值
直譯/off/superblock 全狀態＋PF＋記憶體一致、straightened 6、declineCond 5；
jmp $ translate 不無限 inline）；skeleton（superblock 真 codegen、其餘骨架
byte-identical）；subset 2705、lazyflags、tiered、copy/xor/zspan/chain/shd/
alu16/bitscan/shift8 全綠。
秒數（WinQuake 40 秒 thr50/defer250/worker349，demo >28 秒 median/p90）：
冷 tcache off 1.630/2.544（q349a1）→ superblock 1.295/2.583（q349b1，
straightened 5628、inlinedInstrs 35870、compileMs 10.09 秒）→ 暖 tcache off
0.443/0.946（q349a2，hits 1244）→ superblock 0.962/1.416（q349b2，hits 1252）。
冷暖與 demo 進度段組成差大於效應，不宣稱加速/退步；tune 階段（七項全實作後
逐項開）再以同 tcache 溫度、同進度窗 A/B 定奪，並評估條件邊拉直（需 PGO）。
q36 截圖 demo+HUD 乾淨無雜訊；wav RMS 中位 58-59 小聲未關（peak 1297-1746）。
下一步 BFS：regpromo/pgo/heuristic/blocklto 功能本體逐項實作。

## §2.295 tune 結論（疊 tiered）

同 tcache 溫度交替 A/B（各暖機後 a/b/a/b，tiered 產品預設為基線）：
WinQuake demo >28 秒 median tiered 0.455/0.437、tiered+superblock 0.439/0.337
秒/幀，busy 均值 28.08→27.74 秒，jitCalls -5%（straightened 冷跑 5248、
inlinedInstrs 34621），但 p90 與進度段漂移同量級，不單宣稱。
Diablo town >40 秒 median tiered 0.059、tiered+superblock 0.057/0.050 秒/幀，
busy 15.18→15.68/15.62 秒（不降反升），compileMs/optimizingBytes 上升
（複製多前驅小區塊的編譯成本抵銷 dispatch 省額）。
tune knob：cpu.sbMultiMax（sampler SAMPLER_SB_MULTI_MAX，預設 6＝原行為，
入 tcache key）；sbMultiMax=0（只拉直單前驅、不複製）WinQuake median 0.386
busy 24.91 vs 同段 tiered 0.353 busy 23.86；Diablo median 0.051 busy 14.08
vs tiered 0.046 busy 13.73——關複製亦無增益。結論：無條件邊拉直的 dispatch
省額已被 tiered baseline 出口與二元分派攤薄，條件邊（declineCond 冷跑
22663 為最大 decline）才是主體，需 PGO 分支方向 profile 才能做熱方向
拉直＋冷方向 side-exit；superblock 不翻預設、DESIGN.TODO.superblock-trace
不改名，待 pgo tune 後回頭。差分七概念＋subset 2705 全綠；q36/town 截圖
乾淨無雜訊。下一步 BFS tune 第四項 regpromo（疊 tiered 量增量）。
