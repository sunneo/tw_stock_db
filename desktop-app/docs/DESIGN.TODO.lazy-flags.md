# DESIGN.TODO.lazy-flags — lazy flags（symbolic 延遲求值）

狀態：未完成議題（TODO，§2.284 BFS 骨架）。開關 `jitEnable`（sampler：`SAMPLER_JIT_ENABLE`），
預設關、關時 byte-identical（x86_jit_bfs_skeleton_test 驗證）；骨架期開啟只計 counters
（stats.jitBfs，analysis-only、不改 bytes、saved=0），tune 階段一次一項：差分測試＋截圖
無雜訊/上色正確＋秒數 A/B（同條件 median+p90+busy）全過才翻預設開並改名 DESIGN.<topic>.md。
終態：全部 flag 預設開。靜態 counters 以複合區塊為單位、未以執行次數加權（排名訊號）。

開關：`jitEnable=lazyflags`。骨架 counters（q346bfs2）：flagWrites 53408，其中 dead
（need=0）26869（50.3%）、partialNeed 16614、flagReads 22118。gxflags need-gating
（§2.273）是第一步；lazy flags 處理「need 非 0 但讀取點遠/可合併」的剩餘部分。

## 設計
旗標改 symbolic 表示（來源運算＋運算元快照 local），讀取點（jcc/setcc/cmov/pushf/
adc/sbb/離開寫回）才物化；連續覆寫直接丟棄舊 symbolic（dead 已由 need-gating 擋，
lazy 目標是 partialNeed 與跨 block 傳遞）。PF 物化成本最高優先延遲。
guard：escape/int/離開點一律物化全部活旗標；未定義旗標語意與直譯器一致。

## 驗收
旗標差分測試（每 cc × 邊界運算元）、pushf/lahf/sahf 語意、秒數 A/B、bytes 變化記錄。

## 對應檔案區塊
x86_jit.js 活性分析（reads/writes/liveOut）、setFlags/emitGx need 參數、condEmit。

## §2.285 功能本體已實作（預設關，未翻預設、未改名）
PF 延遲物化：`jitEnable=lazyflags` 開時 pfEmit 只存結果低位元組 snapshot＋pending
位元（PFT bit8，5 ops 取代 17 ops xor 摺疊），物化點＝jp/jnp（jcc/setcc/cmov）、
pushf、lahf、escape 寫回、離開寫回；PFL 寫具體值處（sahf/popf/comis/bitscan/
copy/xor/zspan idiom/reload）清 pending。預設關 byte-identical（骨架測試驗證其餘
五概念亦然）。counters：saved/pfDeferred＝靜態 pfEmit 延遲站點數（tcache hit 不計）。
差分：x86_jit_lazyflags_diff_test 13 邊界值 × 直譯/off/lazy 全狀態＋PF slot 一致；
subset 2705、copy 363、xor 213、zspan 81、shd 1500、bitscan 4000、alu16 1500、
shift8 6720、chain 25 全綠。TCACHE_VERSION 21→22（骨架期 lazyflags 快取不得誤用）。
秒數 A/B/A（WinQuake 40 秒 thr50/defer250/worker347、各自 tcache 暖機後量測、
demo >28 秒 median）：off 0.646 / lazy 0.838 / off 0.924 秒/幀，busy 28.22/28.36/
28.59 秒——host 漂移大於效應，不宣稱加速也不宣稱退步；tune 階段（六項全實作後
逐項開）再以更多重複定案。q36 截圖 demo+HUD 乾淨無雜訊；wav RMS 中位 71 小聲未關。
下一步 BFS：其餘五概念功能本體（tiered/superblock/regpromo/pgo/heuristic）逐項
實作（預設關＋差分），全完成後才逐項開關 tune。

## §2.292 tune 結論：延遲不翻預設，PF popcnt 落預設路徑

need-gating 已擋 dead PF，延遲的 PF 終究物化，snapshot+branch 純 overhead。
微基準（wasm 30M 次）：摺疊 PF +1.03 ns/次、popcnt +0.30 ns、lazy snapshot+物化
+1.43 ns。故 pfEmit/pfMaterialize 改 i32_popcnt（wasm_emit 新增 0x69，7 ops 取代
17 ops，TCACHE v28），預設路徑全員受益；lazyflags 開關保留預設關，本檔不改名。
WinQuake 同溫度交替 A/B（off/lazy 各暖機後 a1/b1/a2/b2，demo >28 秒 median）：
off 0.628/0.664、lazy 0.772/0.549 秒/幀，漂移內無 lazy 收益。差分低位元組
256 值窮舉（261 值三模式）＋subset 2705 綠。若日後重試旗標延遲（OF/partialNeed），
先量路徑覆寫率：物化率 <40% 才 break-even。
