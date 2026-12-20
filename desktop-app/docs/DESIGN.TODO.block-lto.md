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

## §2.291 blocklto 功能本體：call-ret inline 已實作（預設關，未翻預設、未改名；部分完成）
`jitEnable=blocklto` 開時，call 目標在複合內、<=24 指令、以 ret（pop=0）結尾、
本體全為不碰 esp 的白名單簡單指令（op/gx 子類白名單＋運算元深掃 esp/段暫存器）
時，callee 本體 inline 在 call 點，連 ret 一起消（與 superblock 拉直分工：
superblock 拉直後 ret 仍回分派）。語意精確：返回位址照常壓棧，inline 後載入
[esp] 與 fall 比對，callee 以 alias 改寫返回位址時走原 CUR 分派；esp 結尾 +4。
guard：trace 深 <=3、累計 inline <=96、visited 防循環、多 call-site（>2）只准
<=8 指令。counters：saved/inlinedCalls/inlinedInstrs、decline* 分因。
TCACHE_VERSION 26→27。
未完成：跨複合（跨入口）relink、constant propagation、guard hoisting、
多 block callee inline（WinQuake declineNotRet 5078 為最大宗）——本檔維持 TODO，
tune 階段逐項補。
差分：x86_jit_blocklto_diff_test（7 變體含 push/pop、ret imm、過大三 decline，
50 案直譯/off/blocklto 全狀態+PF+記憶體一致，alias 改寫返回位址專測）；
skeleton（call 小 callee 真 codegen、無 call 程式 byte-identical）；
subset 2705、lazyflags/tiered/superblock/regpromo/heuristic、
copy/xor/zspan/chain/shd/alu16/bitscan/shift8 全綠。
秒數（WinQuake 40 秒 thr50/defer250/worker353，demo >28 秒 median/p90、busy）：
off 冷 0.480/1.016 busy30.98 compileMs9.40秒（q353a1）→ blocklto 冷
0.870/1.427 busy29.45 compileMs9.54秒（q353b1，inlinedCalls 42/inlinedInstrs 158、
declineNotRet 5078/declineMultiSite 460/declineEsp 240）→ off 暖 0.427/0.707
busy28.69 compileMs4.70秒 hits1366（q353a2）。tcache 冷暖與進度段差大於效應，
不宣稱加速/退步；tune 階段同溫度同進度窗 A/B。
q353b1 q36 截圖 demo+HUD 乾淨無雜訊；wav RMS 中位 54 小聲未關。
七項概念功能本體至此全實作（預設全關）；下一步 BFS tune：一次只開一項
A/B 量秒數、tune、驗收，通過才翻預設開並改名 DESIGN。


## §2.299 tune：multi-block chain 入碼，blocklto 不翻預設（部分完成，維持 TODO）
原單 block 版交替 A/B 兩遊戲皆混合（WinQuake median
0.411/0.411→0.453/0.406、Diablo town >40 0.055/0.049→0.115/0.054 秒/幀）。
chain tune：沿 jmp/limit 無條件邊追到 ret（<=4 block、總 <=24 指令、
全程 esp-free、每 block fuelCheck、ret alias 比對不變），counters
inlinedBlocks/chainInlined，TCACHE v30。冷跑 chainInlined WinQuake 2／
Diablo 1（inlinedCalls 57/85、declineNotRet 3886/5742），覆蓋極小；
chain 版 A/B median 表面兩對皆優但與覆蓋量級不相稱，判定漂移，
不翻預設、本檔不改名。未完成：跨複合 relink、constant propagation、
guard hoisting、條件邊 callee（需分支 profile）、動態 call-site 權重。
差分 blocklto 82 案（含 jmpchain/condchain/chainesp/chainbig）、
七概念＋subset 2705 全綠，截圖乾淨。詳 HANDOFF §2.299。

## §2.303 tune：條件邊多出口 inline＋esp delta 追蹤（部分完成，維持 TODO）
callee CFG 樹探索（jcc 雙臂追到 ret、diamond merge 複製、join block
收斂 fall、每出口 ret alias 比對）＋esp/ebp delta 靜態追蹤
（push/pop/frame/leave 放行、未知 esp 寫入 decline），TCACHE v32。
冷跑覆蓋 WinQuake inlined 57→159/5173（3.1%）、Diablo 85→129/6967
（1.9%，tcache hits 部分低估）；主 decline 轉巢狀 call
（1463/2755）與 external（1841/2134）。未完成：巢狀 call 遞迴
inline、external on-demand collect、跨複合 relink、constant
propagation、guard hoisting。差分 blocklto 154 案＋七概念＋
subset 2705 全綠，截圖乾淨。詳 HANDOFF §2.303。

## §2.304 tune：巢狀 call inline＋leaf-exit（部分完成，維持 TODO）
callee 內 call 遞迴 build inner 樹（baseDelta/retFall 一般化、
深度<=2、cycle decline、多出口 pop 不一致 decline）；cont 追不到
ret 時 leaf-exit 回分派（第一版整段 cont 要求使 nested 成功 0，
leaf-exit 後 WinQuake nested 56、Diablo 29，全為 leaf-exit）。
展開上限 total<=64/blocks<=16/conds<=5，TCACHE v33。冷跑覆蓋
WinQuake inlined 159→186（4.2%）、Diablo 129→158（2.2%）；
主 decline 轉 external（ChainExternal+External 2275/2980）與
esp（997/1285）。未完成：external on-demand collect（collect
階段 call target 優先，tcache key 完整性）、declineEsp 子因、
跨複合 relink、constant propagation、guard hoisting。差分
blocklto 212 案＋七概念＋subset 2705 全綠，截圖乾淨。
詳 HANDOFF §2.304。

## §2.305 tune：external on-demand collect（部分完成，維持 TODO）
collect 第二階段（jitEnable=blocklto）：缺席 call target 優先、
缺席 jcc/limit 後繼次之，有界 probe 整包 CFG（<=12 區塊/<=64
指令、call fall 超限改 leaf probe）完整才併入，每複合新增
<=8 區塊/<=64 指令（初版 24/192 併入過大、compile 膨脹後收緊）、
probe 總量 <=160；accel/SMC/decode 排除同 BFS。tcache key 含
區塊集合故 collect 階段做、不 bump TCACHE_VERSION。冷跑覆蓋
WinQuake inlined 186→199（4.9%）、Diablo 158→140（2.3%，hits
部分低估、進度段不一）；External+ChainExternal 2275→2002、
2980→2162。未完成：declineEsp 子因、declineCondTree 拆解、
ext budget 同溫度 A/B、跨複合 relink、constant propagation、
guard hoisting。差分 blocklto 220 案＋七概念＋subset 2705 全綠，
截圖乾淨。詳 HANDOFF §2.305。

## §2.306 tune：declineEsp 子因分桶＋esp-neutral 白名單（部分完成，維持 TODO）
ltoStep 回傳子因（declineEsp_<reason>、declineCondTree_<真因>），
揭露 declineEsp 大頭是白名單未完成：x87/str/sse/muldiv/cmpxchg/
bswap/xlat/lahf/sahf/cdq/cwde/rdtsc/cmpxchg8b 不碰 esp 卻被誤歸
esp 未知寫入。放行 esp-neutral 形狀（dst=esp 仍 decline）＋
pushf/popf delta 追蹤，TCACHE v34。冷跑 WinQuake inlined
199→600/4647（12.9%，neutral 417/600）、declineEsp 850→266
（seg 182 為主）；declineCondTree 真因 ChainExternal 1287/
Cycle 382/Size 242。未完成：seg 放行、ext budget A/B、cycle
loop inline、跨複合 relink、constant propagation、guard
hoisting、同溫度 A/B 翻預設定案。差分 blocklto 284 案＋七概念
＋subset 2705 全綠，截圖乾淨。詳 HANDOFF §2.306。

## §2.307 tune：seg 形狀放行（部分完成，維持 TODO）
fs/gs 記憶體放行入 inline 樹：emit EA 每次從 state slot 載段
基底（gs S+60、fs S+80）、inline 每指令重置 eaCacheKey、
movseg 仍 decline、alias 返回位址由 ret 葉比對攔截，TCACHE
v35，counters segInlined/segInstrs。冷跑 WinQuake inlined
600→641/4837（13.3%）、declineEsp 266→87（seg 子因歸零），
Diablo 236/5922（hits 部分）；seg 入樹僅 5/26 棵，多數含 seg
callee 還被 ChainExternal 擋。未完成：ext budget A/B、cycle
loop inline、MultiSite 上限、跨複合 relink、constant
propagation、guard hoisting、同溫度 A/B 翻預設定案。差分
blocklto 308 案＋七概念＋subset 2705 全綠，截圖乾淨。
詳 HANDOFF §2.307。


## §2.308 tune：ext budget knob＋放寬 A/B（部分完成，維持 TODO）
cpu.ltoExtBlocks/ltoExtInstrs（預設 8/64、入 tcache key、sampler
env）。WinQuake 冷跑交替 a/b/a/b（8/64 vs 16/128）：extBlocks
近翻倍、extDeclineBudget -1600，但 inlined 比例 13.1-13.2%→
13.1-13.6% 不升，compileMs/busy 漂移不宣稱秒數。定案預設維持
8/64；瓶頸轉 per-seed probe cap（extDeclineBig 4.3-4.8k）與
ChainExternal。未完成：probe cap 放寬、cycle loop inline、
MultiSite、跨複合 relink、constant propagation、guard
hoisting、同溫度 A/B 翻預設定案。差分 blocklto 310 案＋七概念
＋subset 2705 全綠，截圖乾淨。詳 HANDOFF §2.308。


§2.309 probe cap knob（cpu.ltoProbeBlocks/ltoProbeInstrs/
ltoProbeScan 預設 12/64/160、sampler env、knob 入 tcache key、
TCACHE v35 不變；VM 差分先行 310→313 綠才送回整合）。WinQuake
冷跑交替 a/b/a/b（probe+budget 同步加倍 24/128/320+16/128）：
extDeclineBig -1270、extCallCollected 1040→1508，但 decline
轉移 extDeclineBudget +1650，inlined 13.2%→13.5-13.6% 微升，
busy 差在同設定漂移內不宣稱秒數。定案預設維持 probe
12/64/160＋budget 8/64；collect 放寬兩輪證明不是門，真門在
inline 展開側（ChainExternal 約 1.5k、declineCycle 約 0.5k、
declineSize/展開上限、MultiSite）。未完成：cycle loop inline、
MultiSite 上限、展開上限 knob、跨複合 relink、constant
propagation、guard hoisting、同溫度 A/B 翻預設定案。差分
blocklto 313 案＋七概念＋subset 2705 全綠，截圖乾淨。詳
HANDOFF §2.309。


§2.310 cycle loop inline（back-edge 回祖先區塊改 loopBack 葉、
wasm loop 包 loop-head 子樹、燃料每圈檢查；delta/ebp/frame
guard、declineCycle_trace/frame/delta/ebp 子因；TCACHE v36；
VM 差分先行 313→371 綠）＋展開/MultiSite knob（ltoMaxTotal/
Blocks/Conds 預設 64/16/5、ltoMultiSites/MinTotal 預設 2/8、
入 tcache key）。WinQuake 冷跑預設上限 inlined 15.9-16.4%
（§2.309 13.2%）、loopInlined 143/159、declineCycle
460-509→152（trace 95、frame 57）；Diablo loopInlined 107
跨應用成立。展開放寬（conds10 單獨或全放寬）guest stall
（busy 1.14/7.96 秒、無 demo 幀），深 cond 樹疑既有 inline
語意/br 問題未定位，定案維持預設上限、knob 保留 bisect。
未完成：深 cond stall 定位、declineCycle_frame 放行、跨複合
relink、constant propagation、guard hoisting、同溫度 A/B
翻預設定案。差分 blocklto 371 案＋七概念＋subset 2705 全綠，
截圖乾淨。詳 HANDOFF §2.310。


§2.311 decline 一次審計（guard 未完成／本質限制＋樣本形狀＋
預估增量，表見 HANDOFF §2.311）＋批次一 side-exit：callee
臂後繼不在複合改 exit leaf（CUR=外部 eip br 回分派，root
external 仍 decline；knob ltoSideExit 入 tcache key、TCACHE
v37、counters sideExits/sideExitInlined）。WinQuake 冷跑
交替 A/B inlined 16.0-16.5%→41.9%、ChainExternal 1598-1796
→0；Diablo 29.4%。同輪修 baseNest br 深度（巢狀 call 在
cond 臂內 inner dispatch br 漏算外層 cond nest，alias/fuel/
leaf-exit 同病）。VM 差分先行 371→389 綠。未完成依審計
批次：partial collect root、MultiSite 成本模型、深 cond
stall bisect、NestedDepth knob、Cycle_frame、unknown-delta
esp、movseg/x87state、indirect profile、跨複合 relink、
同溫度 A/B 翻預設定案。詳 HANDOFF §2.311。


§2.312 partial collect root（審計批次二）：collect 整包
probe/budget decline 只併 root 單區塊、臂走 side-exit
（root 非 accel/SMC、指令 <= probeInstrs、仍受 ext budget、
ProbeBudget 不 partial；knob ltoPartialCollect 入 tcache
key、TCACHE v38）。WinQuake 冷跑交替 A/B inlined
41.9-42.3%→45.1-45.5%、declineExternal -128/-137、partial
roots 3775/3827；extDeclineBudget 反升＝partial root claim
排擠整包種子，claim 順序/成本模型待調。Diablo 31.8%。
VM 差分先行 389→394 綠。未完成依審計批次：MultiSite 成本
模型、深 cond stall bisect、NestedDepth knob、Cycle_frame、
unknown-delta esp、movseg/x87state、indirect profile、跨
複合 relink、同溫度 A/B 翻預設定案。詳 HANDOFF §2.312。


§2.313 partial defer claim 順序＋MultiSite 成本分桶：
collect 四段 claim call-whole→call-partial→succ-whole→
succ-partial（knob ltoPartialDefer 入 tcache key、TCACHE
v39）。WinQuake 冷跑交替 A/B 整包 claim call +131/+157、
succ +847/+990，partial -1433/-1574，extDeclineBudget
-1073/-1259，inlined 只 +5/+7（45% 持平）、無回歸，defer
預設定案開。MultiSite 分桶：WinQuake 671-706 中
totalLe16 約 54%、Diablo 437 中 totalGt32 242；下一步
sites×total 成本上限放行小複製。VM 差分先行 394→401 綠。
未完成依審計批次：MultiSite 成本模型、深 cond stall
bisect、NestedDepth knob、Cycle_frame、unknown-delta esp、
movseg/x87state、indirect profile、跨複合 relink、同溫度
A/B 翻預設定案。詳 HANDOFF §2.313。


§2.314 MultiSite 成本模型：sites×total<=cpu.ltoMultiCostCap
（預設 128、knob=0 回 sites 一刀切、sampler
SAMPLER_LTO_MULTI_COST、入 tcache key、TCACHE v40）。
WinQuake 冷跑交替 A/B 覆蓋 45.1/44.7%→56.6/56.8%、
declineMultiSite 689/706→110、multiCostInlined 610/640，
busy/median 漂移不宣稱秒數，128 預設定案。Diablo
32.0%→35.9%、declineMultiSite 437→153。VM 差分先行
401→407 綠。未完成依審計批次：深 cond stall bisect、
NestedDepth knob、Cycle_frame、unknown-delta esp、
movseg/x87state、indirect profile、跨複合 relink、同溫度
A/B 翻預設定案。詳 HANDOFF §2.314。
