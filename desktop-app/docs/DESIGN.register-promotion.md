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

## §2.288 EA CSE 功能本體已實作（預設關，未翻預設、未改名）
`jitEnable=regpromo` 開時，RMW 指令（gx alu/incdec/unary/shift/shd/xadd/cmpxchg/xchg，
cmp/test 只讀不 arm）內同形狀（base/index/scale/disp/seg）EA 只算一次、local.tee 存
EA local，第二次 addrEmit 改 local_get(EA)；簡單形狀（[ebx]/[disp] 單運算元）不快取。
guard：emit 攔截任一 guest reg（local 0..7）或 EA 本身 local_set/tee 即失效
（xadd [esi+16],esi 來源寫回後目的 EA 以新 esi 重算，差分測試覆蓋）；emitSafe/emitBody
每條客體指令邊界重置，不跨指令/控制流；nullGuard 每次存取照跑（頁權限語意不省）；
只在 RMW arm，一般 mem 存取不付 tee 成本（未 arm 版 q350b1 eaComputed 53937 vs
eaCse 902 靜態比 60:1，arm 後差分 eaComputed=eaCse=12）。counters：saved/eaCse、
eaComputed、eaSimple。TCACHE_VERSION 23→24。
差分：x86_jit_regpromo_diff_test（add [ebx+ecx*4+16]/inc/xadd 失效/cmpxchg 雙路徑/
not/shl cl/xchg/alu16，四組初值直譯/off/regpromo 全狀態+PF+0x3000..0x3300 記憶體
一致、eaCse 12）；skeleton（regpromo 真 codegen、其餘骨架 byte-identical）；subset
2705、lazyflags、tiered、superblock、copy/xor/zspan/chain/shd/alu16/bitscan/shift8 全綠。
秒數（WinQuake 40 秒 thr50/defer250/worker350，demo >28 秒 median/p90、busy）：
off 冷 0.402/0.720 busy32.37（q350a1，compileMs 9.82 秒）→ regpromo 未 arm
0.969/2.002 busy29.35（q350b1，eaCse 902/eaComputed 53937）→ off 暖 1.443/2.124
busy27.38（q350a2）→ regpromo arm 0.886/2.553 busy27.95（q350b2，tcache 多為 b1
條目命中、僅 39 新複合 eaCse 26）。demo 進度段組成/host load（4.5-32.8%）差大於
效應，不宣稱加速/退步；tune 階段同溫度同進度窗 A/B。跨複合不寫回（chain 傳參）
仍未做，留 tune/後續；本項先完成 EA CSE 局部版。
q350b2 q36 截圖 demo+HUD 乾淨無雜訊；wav RMS 中位 30-40 小聲未關。
下一步 BFS：pgo/heuristic/blocklto 功能本體逐項實作。

## §2.296 BFS tune 4 regpromo：跨指令 EA CSE，驗收翻產品預設開（2026-12-20 15:xx 輪）

原 regpromo 只 arm RMW 指令內、每指令重置，WinQuake 冷跑 eaCse 686／
eaComputed 3180，覆蓋太小。tune 改跨指令 EA CSE：同 block 直線全 arm、
不重置；失效改只看 base/index/EA 被寫（無關暫存器寫入不失效）；段形狀
（gs/fs 基底在記憶體 slot，store alias 無法排除）不快取；非白名單指令
（條件路徑/內部迴圈，tee 可能沒執行）後斷 cache；block 入口重置；
loop head 指令處重置（第二圈 EA local 是上一圈末端 tee 值——差分 p3
hazard 案例實證，loop head 在 block 中段 collect 未切分時亦擋）。
knob cpu.rpCross（SAMPLER_RP_CROSS，預設 1，=0 舊行為，入 tcache key）。
冷跑 counters：WinQuake eaCse 686→1899（eaCseCross 1342、eaComputed
51530 tee 成本）、Diablo eaCse 2444（cross 1462）。
同溫度交替 A/B（tiered vs tiered+regpromo，各暖機後 a/b/a/b）：
WinQuake demo >28 秒 median 0.537/0.383→0.433/0.346 秒/幀、busy
27.49/26.27→26.33/25.70 秒，兩對皆優；Diablo town >40 秒 median
0.042/0.082→0.065/0.054（均值 0.062→0.060）、busy 14.08/13.10→
13.38/13.20（均值 13.59→13.29），進度段漂移內不劣。結論翻產品預設：
m0_run JIT_ENABLE 預設 tiered,regpromo（opts/M1_JIT_ENABLE 覆寫、空字串
全關不變），DESIGN.TODO.register-promotion 改名 DESIGN.register-promotion。
差分七概念（regpromo 新增跨指令/base 失效/self-loop hazard 三組）＋
subset 2705 全綠；q36/town 截圖乾淨無雜訊；wav RMS WinQuake 中位
123-136 小聲未關、Diablo 349-1295。下一步 BFS tune 第五項 pgo
（疊 tiered+regpromo 量增量；superblock 條件邊亦待其分支 profile）。
