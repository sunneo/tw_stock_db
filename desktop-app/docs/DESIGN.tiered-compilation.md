# DESIGN.tiered-compilation — tiered compilation

狀態：已實現並驗收，產品預設開（§2.294 改名；原 §2.284 BFS 骨架、§2.286 功能本體、§2.293/§2.294 tune 定案）。開關 `jitEnable`（sampler：`SAMPLER_JIT_ENABLE`），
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

## §2.286 功能本體已實作（預設關，未翻預設、未改名）
`jitEnable=tiered` 開時，大複合（>=deferInstr）hits 未到 deferThreshold 不再純
直譯延後：先編 baseline＝capped composite（collect BFS 前綴、指令預算
max(24, deferInstr/8)；只編 entry block 實測後繼入口爆炸 compiled 974→3077、
bytes 27→67MB，故加預算，capped 後 compiled 2638），不發佈 chain/return
cache（分派器計 baseline 入口 hits，x86_subset tierBaseline/tierUntil）；
hits 到 deferThreshold 刪 baseline 重編 optimizing＝完整複合換表（同 slot
覆蓋）。預設關＝§2.275 defer 原行為（差分測試驗證 deferred 路徑不變）。
tcache key 含區塊集合，baseline/optimizing 自然分 key，不 bump TCACHE。
counters：stats.jitBfs.tiered baseline/optimizing＋各自 bytes、saved=baseline 數。
差分：x86_jit_tiered_diff_test（indirect call 隔離大複合入口，直譯/off/tiered
全狀態＋PF 一致；baseline 2/optimizing 1、compiled 6、interp 53）；subset
2705、skeleton（七概念）、lazyflags、copy 363、xor 213、zspan 81、chain 25、
shd 1500、alu16 1500、bitscan 4000、shift8 6720 全綠。
秒數 A/B/A（WinQuake 40 秒 thr50/defer250/worker348，demo >28 秒 median）：
off 0.089（q348a1，frames 31.7 秒後停、host 100%、tcache 冷）/ tiered 0.698
（q348b1，busy 28.15 秒、host 約 19%）/ off 1.343（q348a2，busy 27.84 秒）——
漂移與進度差大於效應，不宣稱加速/退步。counters 定量：tiered interp
1.48M vs off 2.71/3.48M（baseline 確實早離直譯），但 compiled 2638 vs
974/1296、compileMs 8.82 vs 8.83/6.98 秒、bytes 68.9MB——編譯量仍是代價，
tune 階段（七項全實作後逐項開）再調預算/門檻（候選：預算依 bytes/指令、
baseline 只給 entry 佔比高者、optimizing 門檻依 compile bytes 攤提）。
q36 截圖 demo+HUD 乾淨無雜訊；wav RMS 中位 73 小聲未關（max 1202）。
同輪 block-lto 第七概念骨架落地（DESIGN.TODO.block-lto.md、jitEnable=blocklto
analysis counters hit=跨 block 邊/decline=出口邊、JIT_BFS 七項）。
下一步 BFS：superblock/regpromo/pgo/heuristic/blocklto 功能本體逐項實作。

## §2.293 tune：WinQuake 交替 A/B 收益方向一致，cap 加倍無效，待 Diablo 驗收

同溫度交替（off/tiered 各暖機後 a1/b1/a2/b2，WinQuake 40 秒 demo >28 秒
median）：off 0.621/0.451、tiered 0.454/0.487 秒/幀（均值 0.536→0.471）；
busy 28.15/28.43→27.97/27.39 秒；interp 3.62/3.72M→1.60/1.59M（-57%）；
compileMs 4.99/4.64→4.59/3.58 秒（compiled 1363/1411→2955/2931 由 tcache
命中吸收）；jitCalls/escapes 近倍是 baseline 出口回分派器代價。進度段與
host load 漂移仍混淆，不單宣稱定案。
baseline cap tune：cpu.tierCapShift knob（sampler SAMPLER_TIER_CAP_SHIFT，
預設 3＝cap31）。capShift2（cap62）vs 3 交替 median 均值 0.427 vs 0.426
秒/幀、busy 無差、baselineBytes 近倍——cap 加倍無收益，預設維持 3。
翻預設前置：Diablo town 同溫度交替 A/B（town median/p90+busy+compileMs+
截圖）＋產品端 jitEnable 預設接線；通過才改名 DESIGN.tiered-compilation.md。
差分 tiered/skeleton＋subset 2705 綠；q36 截圖乾淨，wav 小聲/爆音未關。

## §2.294 Diablo town 驗收通過，翻產品預設開（改名 DESIGN）

同溫度交替（off/tiered 各暖機後 a1/b1/a2/b2，Diablo 50 秒 town >40 秒
median/p90）：off 0.064/0.170、0.057/0.173 → tiered 0.046/0.141、0.045/0.127
秒/幀；busy 均值 18.31→15.34 秒；interp 6.07M→2.19M（-64%）；compileMs
5.29/4.85→4.38/3.83 秒不增（tcache 吸收 compiled 近倍）；jitCalls/escapes
小幅上升為 baseline 出口代價。與 WinQuake §2.293 雙場景方向一致。
預設接線：m0_run JIT_ENABLE 預設 'tiered'（opts.jitEnable／M1_JIT_ENABLE
覆寫，空字串全關），worker_entry 透傳 msg.jitEnable，X86Cpu opts.jitEnable；
裸 CPU 預設全關保留差分 off 對照；sampler 空字串強制全關 A/B。
tcache key 含 jitEnable，不 bump TCACHE v28。
預設路徑實跑（d356def，無 SAMPLER_JIT_ENABLE）：baseline2685/optimizing349、
busy15.26 秒、town >44 秒 median 0.040 秒/幀。差分七概念＋subset 2705 綠；
town 截圖乾淨、wav RMS 中位約 1.4-1.6k 無靜音回歸。
