# DESIGN.TODO — Inference idiom pattern（Wine pattern 轉移）

日期：2026-12-28
狀態：pattern 骨架已實作（`renderer/src/offline/inference_idiom.js`，flag 預設全關，未接線）；
分段量測進行中（`DESIGN.TODO.inference-idiom-measurement.md`）。逐 flag 驗收後才開、才改名 DESIGN。

## 想法

矩陣相乘像一台超慢超大的 VM：weights 是塞不進 cache 的 bytecode，activation 是 registers，
KV cache 是 heap，sampler 是 syscall，decode 是 interpreter loop 每 token 重串流整份程式
（batch=1 時每個 weight 搬進來只做一次 multiply-add）。Wine-on-wasm 的優化 pattern 因此可搬：

| Wine | Inference |
|---|---|
| guest hot loop / span 形狀 | transformer layer 的固定 op 形狀 |
| heuristic idiom recognition | 精確 graph pattern matching（graph/shape 已知，更容易做對） |
| superblock / trace | 整層或整個 decode token step 為執行單位，不逐 op dispatch |
| register promotion / lazy flags | activation/KV 留在 register/cache/GPU；lazy dequant/materialize |
| blit batch（submit 101→1） | WebGPU command batch；一個 token 少數 submit |
| tcache（有界、persistent） | shader/kernel/weight-repack cache，key=model+shape bucket+device，總量以 model 為界 |
| guard + fallback + differential test | guard 不過或 logits tolerance/argmax 不過就退 generic |
| PGO / per-machine profile | prefill/decode、context bucket、threads、CPU/GPU/mix 自動選擇 |
| checkpoint/resume | KV/prefix cache |
| speculative 執行 | speculative decoding（draft=branch predictor；小機器上實測反而慢，per-machine 決定） |

## 骨架（已實作，全部 flag 預設關）

`renderer/src/offline/inference_idiom.js`（UMD，node 可測，`self.FaInferenceIdiom`）：

- `observe`：hot shape key（model × phase × seq bucket(2 的冪) × quant × device × thread cap）+ tier 計數/promote/demote 冷卻。
- `idiom`：內建 idiom 表（norm-qkv-rope、attention-kv、silu-mlp、residual-norm、sampler-tail），
  op 別名正規化，match 回 coverage（coverage 只排 tuning 順序，不決定做不做）。
- `specialize`：有界 cache（byte budget + entry cap + LRU + progress 分母），compile 一次、
  guard/verify 把關、失敗淘汰並 demote。
- `batchDispatch`：dispatch 合併計畫，readback/sync/present/sampler 是 barrier。
- `lazyMaterialize`：intermediate 只有 readback/跨 device/debug 才 materialize。
- `profileSelect`：per-machine profile 選 min sec/token，尊重 thread cap（共用機器別搶滿）。
- differential：logits tolerance + argmax 一致，不要求 bit-identical。

測試：`renderer/src/offline/inference_idiom_test.js`（node 直接跑，12 項）。

## 量測證據（insydesp1-build-server1，i9-12900K，CPU-only，llama.cpp fb64e15）

注意：該機有 docker BMC 測試共用，load1 約 2.6–7.5，數字 provisional；threads 已控制 ≤8、prio -1。

Qwen3-0.6B Q4_K_M decode tg128：

- threads 1/2/4/8：31.7 / 51.6 / 81.9 / 108.3 tok/s（31.6 / 19.4 / 12.2 / 9.24 ms/token）
- threads 12/16：108.2 / 110.5 tok/s（已飽和）；threads 24 崩到 20.7 tok/s——同步成本爆炸的實例，
  也是 thread cap 與 profileSelect 存在的理由。
- t16 粗算有效頻寬約 53 GB/s（461MB model × 110 tok/s），貼近記憶體頻寬量級：
  decode 主成本偏 weight streaming，dispatch 優化要先證明佔比。
- depth（t8）：d0 9.24、d512 11.76、d2048 21.05、d4096 31.57 ms/token。
  斜率約 5.5 µs/(context token)，長 context 時 attention/KV 成為主段（load 上升有混雜，待乾淨重測）。
- depth2048 flash-attn off 反而較快（16.40 vs 21.05 ms/token，load 不同，待 A/B 交錯驗證）：
  CPU 上 flash-attn 不是必勝，idiom 要 per-device/per-shape 選。

## 接線順序（逐 flag，一個一個開）

1. `observe` + `idiom`：先在既有 qwen_gpu / transformers.js 路徑記 hot shape 與 coverage，不改行為。
2. `profileSelect`：用 bench_profile 思路產 per-machine profile（含 thread cap），取代寫死 threads。
3. `batchDispatch`：WebGPU 路徑 submit 計數（已有 qwen_gpu_submit_count.test.js 可對照），合併到 barrier 為止。
4. `specialize`：shape bucket 專門化 kernel/pipeline，有界 cache，differential 驗證後才預設開。
5. `lazyMaterialize`：logits 只讀回 token id、intermediate 不落 host。

每步驗收：同條件 A/B 秒/token（不是 mock 毫秒）、coverage、counters、fallback 原因分佈；
未驗收不翻預設、不改名 DESIGN。

## 方向（2026-12-29 使用者）

專職 0.6B，不選 1.7B（除非 1.7B 記憶體能壓到超級低）。先把 0.6B 量測衝到極限；
tok/s 快到有餘裕後，餘裕拿來換準確率：訓練各種 LoRA（eval gate 先行，held-out 驗證），
再往外擴張——(LoRA + 0.6B kernel + LoRA) 合併成新的 kernel/weights，
基於這個核心訓練參數更大的模型。

對應到 pattern：0.6B 是 microkernel，LoRA 是 hot patch／idiom 專門化，
merge 是 AOT，擴張（widen/deepen、function-preserving init）是把程式重編到更大的 VM，
多個 LoRA 也可當 MoE experts 由 router 選。速度餘裕是準確率的預算：
同樣的秒數，可以花在更多 token 的思考、self-consistency 投票、或更大的有效模型上。

## 有沒有戲（2026-12-29 量測判定，insydesp1 t4 上限、prio -1、BMC 共用）

有，但打點跟 Wine 不完全一樣：

- 記憶體頻寬天花板（stream copy，t4）54.2 GB/s；decode 有效頻寬 Q8_0 49.4、Q4_0/IQ4_XS 約 45.5、
  Q4_K_M 42.9 GB/s，已達天花板 79–91%。純串流再榨的空間有限。
- quant 尺寸 vs ms/token 回歸（t4 八種 quant）：邊際 61.5 GB/s、截距約 2.9 ms。
  截距是與 bytes 無關的固定成本（dispatch/同步/dequant 計算/norm/attention/sampler），
  佔 Q4_K_M decode 約 26%。idiom/fusion/threadpool 若砍掉一半截距，約 +13% tok/s——這是主要戰場。
- quant/layout 選擇本身已有戲：decode Q4_0/IQ4_XS 比 Q4_K_M 快約 10–14%、Q2_K 快 32%（品質待 eval）；
  prefill 則 Q4_K_M 最快。per-phase profile 選擇是 pattern 的第一個實證。
- 長 context：attention/KV 成主段（t4 d4096 fa1 44.5 ms/token），flash-attn 在 CPU 長 depth 反而慢
  （d2048 fa0 18.8 vs fa1 28.2），shape bucket 專門化（fa on/off、KV layout）有明確收益。
- cpu-mask 綁 P-core 一核一 thread 略贏（10.72 vs 11.14 ms/token），E-core only 明顯慢（14.90）；
  poll100 略贏 poll0。threadpool/affinity 是 Wine 同步成本經驗的直接對應。
- 結論：pattern 成立，但優先序是 profileSelect（quant/fa/affinity per shape）→ 截距削減
  （fusion、dispatch batch、threadpool）→ KV/attention layout；不是先寫新 matmul kernel。

## quant × 準確率（2026-12-29，perplexity，Gutenberg 1342，ctx512×20 chunks，t4）

| quant | decode tok/s (t4) | PPL | 判定 |
|---|---:|---:|---|
| Q8_0 | 61.9 | 29.30 | 品質基準，太慢 |
| Q6_K | 79.1 | 29.73 | |
| Q5_K_M | 88.9 | 30.04 | 速度同 Q4_K_M、品質更好 |
| Q4_K_M | 89.8 | 31.28 | prefill 最快 |
| Q4_0 | 98.1 | 32.15 | +9% 速度、PPL +2.8% |
| IQ4_XS | 102.1 | 32.28 | +14% 速度、PPL +3.2% |
| Q3_K_M | 100.1 | 34.75 | PPL +11%，不划算 |
| Q2_K | 118.2 | 60.30 | 品質崩塌，排除 |

decode 首選 IQ4_XS 或 Q4_0（看任務容忍），品質優先 Q5_K_M，prefill Q4_K_M。
perplexity 只是代理指標，下一步配任務型 eval（tool call / 分類 / build log）驗證。

## 任務型 eval（2026-12-29，排程里程碑 1）

固定 24 題（tool-call JSON 8／分類 8／build-log 抽取 8），greedy（temp 0、seed 42、/no_think），
t4、prio -1、load1 約 2.6–4.7；腳本與結果在量測工作區 `run_task_eval.py`、`results/task_eval.jsonl`
（resumable）。嚴格分 = 格式完全照要求（只回 label／code）；lenient 分 = 答案含正確內容即可
（tool 題兩者同為 JSON parse + tool/args 檢查）。

| quant | 嚴格 | lenient | tool | 分類 | build-log | decode 中位 |
|---|---:|---:|---:|---:|---:|---:|
| Q5_K_M | 13/24 | 14/24 | 6/8 | 4/8 | 3/8 | 11.53 ms/token（86.7 tok/s） |
| Q4_K_M | 16/24 | 18/24 | 8/8 | 3/8 | 5/8 | 10.9 ms/token（91.8 tok/s） |
| Q4_0 | 12/24 | 14/24 | 7/8 | 3/8 | 2/8 | 9.77 ms/token（102.3 tok/s） |
| IQ4_XS | 14/24 | 17/24 | 7/8 | 4/8 | 3/8 | 9.8 ms/token（102.0 tok/s） |

判讀（24 題小樣本，差 1–2 題在噪聲內，不做強結論）：

- PPL 最好的 Q5_K_M 任務分沒有贏；Q4_K_M 嚴格/lenient 都最高、tool 8/8，但比 IQ4_XS 慢約 11%。
  IQ4_XS 速度與任務分居中，是 decode 預設的合理候選；Q4_0 同速但任務分最低。
- 7 題四種 quant 全錯（中性情緒、科學/體育主題互換、中文語言判 EN、TS code 格式、
  file:line 被範例 a.cpp:1 帶偏、undefined symbol 格式）：是 0.6B 本體/prompt 偏誤，不是 quant 問題，
  也是 LoRA eval gate 的現成弱點清單。分類題 label 順序已輪換，仍有首選/先驗偏誤。
- build-log 多題「內容對、格式多字」（TS2304、8080、render_frame 都出現在答案裡）：
  client 端應做容錯抽取（regex/JSON salvage），不要只靠模型守格式——這比換 quant 便宜。
- 下一步（里程碑 2）：profileSelect 接線，per-phase/depth 選 quant（prefill Q4_K_M、decode IQ4_XS）、
  flash-attn、affinity、poll，產可重現 profile 並 A/B 秒/token。

## profileSelect 接線（2026-12-29，排程里程碑 2）

可重現 profile 產生器在量測工作區 `profile_gen.py`：讀 `results/matrix2.jsonl`（c4 cells）、
`results/ppl.jsonl`、`results/task_eval.jsonl`，先過品質 gate（PPL ≤ 1.05×Q4_K_M 且
任務嚴格分 ≥14/24，未量測不擋），再選 min 秒/token，產 `results/profile_qwen3_06b.json`。
gate 擋下 Q5_K_M（任務 13/24）、Q4_0（12/24）、Q3_K_M/Q2_K（PPL）。產出：

- decode：IQ4_XS、t4、cpu-mask 0x55 strict、poll 100、fa depth<512 開 / ≥512 關
  （512 是近 tie 14.15 vs 14.34 ms/token，門檻 provisional）。
- prefill：Q4_K_M、ubatch 256（pp512 量測 ub256 1.15 < ub128 1.21 ms/token）。
- qualityAlt / taskBest 都是 Q4_K_M（gate 內 PPL 最低且任務 16/24 最高）。

JS 接線：`inference_idiom.js` 新增 `selectProfileForShape(profile, shape)`
（phase 選 quant/ubatch、depth 選 fa；threads 超 threadCap 或 profile 缺欄位回 null 退 generic），
runtime 以 `profileSelect` flag 把關，預設仍關。測試 13 ok（VM 與 insydesp1 node 都跑過）。

組合 A/B（`profile_ab.py`，tg128 r2、t4、prio -1、A B B A 交錯、load1 2.4–3.4；
baseline = Q4_K_M fa1 無 mask/poll 預設，profile = 上面 decode 組合）：

| depth | baseline | profile | 差 |
|---|---:|---:|---:|
| 0 | 10.52 ms/token（95.0 tok/s） | 9.74 ms/token（102.7 tok/s） | −7.5% 秒/token |
| 2048 | 27.80 ms/token（36.0 tok/s） | 17.97 ms/token（55.6 tok/s） | −35% 秒/token |

d2048 大部分收益來自 fa0（單項量測 fa0 18.8 vs fa1 28.2），quant/mask/poll 是小項；
mask/poll 單項是在 Q4_K_M 上量的，組合不假設可加，A/B 是組合實測。
下一步（里程碑 3）：截距削減——affinity+poll+fa 已組合驗證，續量 threadpool 參數
與 sampler/logits 路徑，同條件 A/B 秒/token。


## 截距削減實驗（2026-12-29，排程里程碑 3）

IQ4_XS decode tg128 r2、t≤4、prio -1、fa on、d0，profile 組合為基準
（mask 0x55 strict poll100），每組交錯兩輪（A B C C B A），load1 4.0–5.9
（BMC 共用，組內比較有效、絕對值 provisional）。腳本 `intercept_ab.py`、
結果 `results/intercept_ab.jsonl`（量測工作區）。平均 ms/token：

| 組 | 結果 | 判讀 |
|---|---|---|
| poll 0 / 50 / 100 | 10.34 / 10.40 / 10.28 | 噪聲內（組內漂移約 ±0.3），poll 不是截距來源 |
| mask none / 0x55 / 0xF | 10.04 / 10.06 / 12.40 | 無 mask 與 P-core mask 同速；0xF（2 顆 P-core 的 HT 兄弟）慢 23%，affinity 只需避開 HT 擠壓 |
| strict 0 / 1 | 10.36 / 10.33 | 無差 |
| load-mode auto / none / mmap+mlock | 10.02 / 10.27 / 9.90 | 噪聲內，mlock 無可分離收益 |
| threads 2 / 3 / 4 | 15.99 / 12.11 / 10.37 | t4 仍在縮放（t3→t4 −14%），平行段未飽和 |
| sampler（llama-cli n128）：greedy / default chain / temp0.8+topk40 | 10.64 / 10.47 / 10.57 | sampler chain 差異噪聲內；cli 整體約 10.6 vs bench 約 10.1–10.3（load 較高時段），sampler/logits/detok 合計 < 約 0.4 ms/token、不可分離 |

判讀：2.9 ms 截距不在 threadpool 等待（poll/strict）、不在 sampler/logits、
不在 load mode；affinity 的價值是避 HT 而非綁核本身。截距剩下的是
dequant 計算、norm/attention 等小 op 的 dispatch 與不可平行段——
這正是 observe/idiom 記帳（里程碑 4）要先量 coverage、再談 fusion 的理由；
不要再花輪次調 poll/mask/strict。profile 維持 mask 0x55 + poll100
（無害、避 HT），不宣稱其單獨收益。
下一步（里程碑 4）：observe+idiom 接線只記帳——hot shape 與 coverage counters。

## observe+idiom 記帳接線（2026-12-29，排程里程碑 4）

`inference_idiom.js` 新增只記帳、不改行為的 observer（flag `observe`/`idiom` 預設仍關）：

- `decoderOps(layers)`：decoder op 模板（每層 rmsnorm→gemm(qkv)→rope→attention→kv→
  gemm(o)→residual→rmsnorm→gemm→silu_mul→gemm→residual，尾段 rmsnorm→gemm(lm_head)→sampler）。
  layers 由 caller 給；Qwen3-0.6B GGUF metadata `qwen3.block_count=28`（實機讀 header 確認），
  共 339 ops/token。
- `createObserver({flags, maxShapes})`：per hot-shape 聚合 count/tokens/sec/secPerToken、
  idiom hits、covered/total ops；條目有界（預設 128，滿了只計 overflow 不長大）；
  `snapshot()` 依 sec 排序並給總 coverage 與 idiomTotals。runtime `observe(shape, opSeq, sample)`
  串接 tier+observer，`observerSnapshot()` 讀帳；flag 全關時 record no-op、generic 結果不變
  （differential 測試涵蓋）。
- coverage 量測發現：原 idiom 表蓋 311/339=0.917，唯一未蓋是每層 o-proj gemm；
  新增 idiom `attn-out-residual`（kv→gemm→residual，o-proj+residual fusion 候選）後 coverage=1.0。
  每 token hits：norm-qkv-rope/attention-kv/attn-out-residual/silu-mlp 各 28、residual-norm 56、
  sampler-tail 1。coverage 滿不代表可全 fusion——它只排 tuning 順序，收益仍要逐 idiom A/B 秒/token。
- 記帳 overhead（insydesp1 node v20、nice 10、單 thread；`observe_bench.js` 在量測工作區）：
  每 record 全掃 339 ops match 約 18.6 µs（decode 9.8 ms/token 的 0.19%）；同 opSeq 參考
  重用 match 結果（template immutable）後 0.42 µs/record（0.004%），shape-only 0.19 µs、
  disabled 0.12 µs。結論：observe 可常開記帳，成本可忽略；專門化決策仍逐 flag 驗收。
- 測試 16 ok（VM 與 insydesp1 node 都跑過）。

下一步（里程碑 5）：連續 pattern 預測可行性——early-exit/speculative/trace cache 先設計
guard+fallback 與 differential，再小步量測（注意小機器 speculative 曾實測反而慢，per-machine 判定）。

## 連續 pattern 預測可行性（2026-12-29，排程里程碑 5）

量測對象是 llama.cpp 內建 ngram speculative（trace cache 的現成形狀：draft 幾乎免費、
target 一次 batch 驗證多 token，guard=target 本人、fallback=逐 token generic）。
IQ4_XS、t4、mask 0x55、poll100、fa on、greedy、n=192、ignore-eos，三種 prompt
（repetitive=build log 續寫／prose=蒸汽機 essay／code=BST 實作），每組交錯兩輪，
load1 2.5–6.2；腳本 `pattern_ab.py`/`pattern_ab2.py`、結果 `results/pattern_ab.jsonl`
（66 列，量測工作區）。下表為相對同組 none 的 ms/token 變化：

| config | repetitive | prose | code |
|---|---:|---:|---:|
| none（基準） | 10.99 ms/token | 10.47 | 10.45 |
| ngram-simple 預設 | +9.9% | +0.6% | +0.4% |
| ngram-mod | +1.7% | −0.2% | +0.1% |
| ngram-cache | −19.7% | +7.5% | +20.0% |
| ngram-simple n2 m16 | −24.3% | +35.2% | +77.5% |
| ngram-simple n2 m16 min-hits3 | −22.6% | +40.1% | +72.1% |
| ngram-simple n3 m12 min-hits2 | **−31.8%**（7.46 ms/token，約 134 tok/s） | +2.0% | +15.2% |
| ngram-simple n4 m16 | −13.5% | −0.2% | +15.4% |

判讀：

- **有戲，但只在重複型 workload**：build log 續寫這類連續 pattern 強的生成，
  n3m12-h2 砍掉約三分之一秒/token；這正是 trace cache／idiom 專門化的形狀，
  且 draft 免費、驗證即 guard，不改模型。
- **無 guard 必倒退**：n=2 在 prose/code 假 draft 氾濫，驗證成本反噬
  （+35%/+78%），min-hits 擋不住（自然文本 2-gram 本來就常重複）。
  n≥3 prose 近中性（+2% 內）但 code 仍 +15% 以上——靜態參數選不出全域安全點，
  guard 必須是**線上 acceptance 記帳**：observe 層追蹤 draft 接受率 EMA，
  高接受率才 promote 開啟、低於門檻 demote 關閉（接里程碑 4 的 tier 機制），
  或由任務型別提示（log 續寫／結構化重複）預先開啟。profile 預設維持關。
- ngram-mod／預設 simple 全域中性但重複型也無收益（lookup 太嚴），不採用。
- differential：repetitive/code 下 ngram-simple 輸出 hash 與 none 完全相同；
  prose 下部分 config hash 不同（batch 驗證的浮點路徑差異翻轉近 tie 的 argmax）——
  驗收 guard 要用 tolerance／任務分，不能要求 bit-identical（與骨架 differential 設計一致）。
- early-exit：llama-cli 表面沒有 layer-logit 出口，要模型手術＋訓練才有，
  優先序低於 LoRA eval gate；draft-model speculative 無更小同 vocab draft
  （Q2_K 同尺寸 draft 成本高、未量測），免費 ngram draft 先行。

下一步（里程碑 6）：LoRA eval gate 準備——held-out 題目與 baseline 分數，
用里程碑 1 的 7 題全 quant 全錯弱點清單起頭，未過 gate 不訓練。
pattern guard 的 acceptance 記帳接線排在 gate 之後（observe tier 已備）。

## LoRA eval gate 結果（2026-12-29，排程里程碑 6）

held-out 題組 36 題（tool 12／classify 12／buildlog 12，與里程碑 1 的 24 題
完全不重疊、同格式），greedy、t4、prio -1、load1 1.6–3.0；腳本
`run_lora_gate.py`、結果 `results/lora_gate.jsonl`（量測工作區，resumable）。
translate target=fr 計分 bug 已修正重算（原 harness 只認 ja）。

| quant | 總分 | tool | classify | buildlog | median ms/token |
|---|---:|---:|---:|---:|---:|
| Q4_K_M | 22/36 | 10/12 | 5/12 | 7/12 | 10.73 |
| Q5_K_M | 22/36 | 11/12 | 4/12 | 7/12 | 11.44 |
| IQ4_XS | 21/36 | 11/12 | 4/12 | 6/12 | 9.82 |

判讀：

- **classify 失敗幾乎全是 label 位置偏誤**：10 題全 quant 全錯中 7 題是
  classify，且答案一律是 prompt 裡**第一個列出的 label**（與內容無關）。
  里程碑 1 的 classify 題 label 順序恰好多讓正確答案排前面，所以當時分數
  高估。換 quant 修不了（Q5_K_M 同樣 4/12）——這正是 LoRA／client 格式
  訓練的目標形狀：hot shape（固定 label 集合）專門化。
- buildlog 全錯 3 題：file:line 格式被範例 `a.c:1` 帶偏、DISK 誤判
  NETWORK、expected/got 數字抓反——內容抽取弱點，訓練資料要覆蓋
  「範例不照抄、對照數字選邊」。
- tool 已 10–11/12，LoRA 訓練配比應以 classify+buildlog 為主、tool 只做
  防遺忘回歸。

Gate 判準（未過不訓練、過了才准合併）：

1. 訓練資料不得含 held-out 36 題與里程碑 1 的 24 題（原文與近改寫都算）。
2. LoRA 版在 held-out 36 題總分 ≥ 28/36（baseline 最佳 22），且 classify
   ≥ 9/12、buildlog ≥ 9/12、tool ≥ 10/12（防單科灌分／遺忘）。
3. label 順序置換複測：classify 12 題 label 順序輪換後分數掉幅 ≤ 2 題，
   證明修的是內容判斷不是位置記憶。
4. 里程碑 1 的 24 題回歸不退步（Q4_K_M 基準 16/24 嚴格分）。
5. 秒/token 退步 ≤ 5%（同 quant、同條件 A/B）；LoRA 合併後 quant 流程
   不變，IQ4_XS 仍是 decode 速度選、Q4_K_M 品質選。

下一步：里程碑清單 1–6 全數完成。後續候選（需使用者確認方向再開新排程
或續跑）：(a) LoRA 訓練資料產生＋訓練（過上 gate 才合併）；(b) pattern
guard 的 acceptance 記帳接線（里程碑 5 遺留）；(c) 截距 dequant/dispatch
深挖（里程碑 3 遺留，需改 llama.cpp 原始碼）。本排程里程碑已完，建議停用
或改指向 (a)/(b) 之一。

## LoRA 訓練資料 v1（2026-12-29，使用者選定方向 (a) 後第一輪）

程式化合成（非手抄 gate 題），產生器 `gen_lora_data.py`、資料
`lora/data/train_v1.jsonl`、統計 `lora/data/train_v1.stats.json`
（皆在量測工作區 `/home3/Shared/hungfu.lee/llama-qwen-measure`，大檔不進 git）。
格式對齊 eval：user = prompt + ` /no_think`，assistant = 精確答案
（只回 label／code／JSON），messages JSONL，chat template 於訓練時套用。

- 總計 1690 筆（去重移除 6）：classify 1262、buildlog 316、tool 104、general 8。
  classify 佔比高是刻意的：它是 gate 最弱科（4–5/12）且失敗形狀是位置偏誤。
- classify：sentiment/topic/language(EN/ZH/JA)/intent/urgency/spam + 兩組通用
  label 集；每則文本以全部 label 置換出現，正確答案位置分佈
  pos0/1/2 = 428/426/408（近平衡），直接訓練「看內容不看位置」。
- buildlog：TS error code、file:line（範例格式輪換 x.rs:9/foo.py:3/… 防照抄）、
  cannot-import/missing-module、passed/failed 雙向計數、undefined symbol/reference、
  port、五類 category（label 置換）、make/exit code、required/found version 雙向、
  expected/got 雙向、function/line/missing-file/undeclared 抽取；實體與數字皆與
  gate 不同。
- tool：同 8 個 tool 的格式表頭（格式對齊所需），request 內容全新
  （城市/日期/路徑/指令/代號皆避開 gate 值），只做防遺忘。
- 洩漏檢查（對 held-out 36 + 里程碑 1 的 24 = 60 題，剝除指令表頭後比內容）：
  exact content match = 0；5-gram token 重疊列 63/1690、最大重疊 8 個 5-gram，
  來自標準 log 格式字串（如 `listen EADDRINUSE: address already in use :::port`，
  port 不同）——是抽取形狀本身，非題目內容複製；如需更嚴可再改寫表面格式。
- train_v1.jsonl sha256
  `efac324b74f40706664fd63b2a3ead74fcfad49dd50d95c1b18187ff05c2afa6`（479244 bytes），
  本地 VM 與 insydesp1 產生結果 hash 一致（seed 固定、可重現）。
- 環境預探（load1 2.4）：torch 2.9.1+cu128、transformers 5.9.0、accelerate 1.12.0
  已有；peft/datasets 缺——下一輪決定 pip 裝 peft 或手寫 LoRA（只訓
  attention+mlp 投影，手寫可避依賴），並確認 base model 權重取得
  （HF Qwen3-0.6B 下載到 home3 工作區）、小步 smoke 量秒/step 與記憶體。
  訓練仍守 t4 上限、nice、load>8 只做文件、60 秒 exec 分段 checkpoint。

## LoRA 訓練環境 + 訓練 v1 進行中（2026-12-29，排程里程碑 2–3）

- 環境：insydesp1 torch 2.9.1+cu128（CPU）、transformers 5.9.0、accelerate 1.12.0、
  safetensors 0.7.0；peft/datasets 缺——採手寫 LoRA（`train_lora.py`，量測工作區）
  避依賴，直接產 peft 格式 adapter（`adapter_config.json` +
  `adapter_model.safetensors`，key 為 `base_model.model.model.layers.*.lora_A/B.weight`），
  llama.cpp `convert_lora_to_gguf.py` 可直接吃（需 `--base <本地 base 目錄>`，
  否則它把 `base_model_name_or_path` 當 HF repo id 解析而失敗；且 sandbox python
  須 `-I`，converter 以 runpy + sys.path 注入方式跑，`convert_adapter.py`）。
- Base model：HF `Qwen/Qwen3-0.6B` 官方權重下載到
  `/home3/Shared/hungfu.lee/llama-qwen-measure/lora/base/Qwen3-0.6B`
  （model.safetensors 1,503,300,328 bytes，sha256
  `f47f71177f32bcd101b7573ec9171e6a57f4f4d31148d38e382306f42996874b`；HF cache 原只有
  refs/main、無 snapshot）。大檔不進 git。
- 格式對齊（重要）：eval 的 ` /no_think` 經 llama.cpp 設 enable_thinking=false，
  prompt 尾為 `<|im_start|>assistant\n<think>\n\n</think>\n\n`；訓練 template 必須
  `enable_thinking=False`，否則首 token loss 16.2（模型在等 `<think>`），對齊後
  0.29–0.63。loss 只算 assistant 答案 + `<|im_end|>`。
- Smoke（batch16、t4、nice 10）：token 長 min/med/p95/max = 25/51/108/135；
  約 4.3–5.2 秒/step（長 batch 130+ token 時 11–14 秒），RSS 12–24 GiB
  （94 GiB 機器可承受）。196 個 LoRA 模組（28 層 × q/k/v/o/gate/up/down）、
  rank 16、alpha 32、可訓 10.09M。
- 正式訓練 v1：train_v1.jsonl 1690 筆、batch 16、lr 1e-4（warmup 3% + cosine 到 10%）、
  2 epochs = 212 steps、AdamW、clip 1.0、seed 42、長度分組 batch 減 padding、
  load1>9 自動暫停。背景 detached 程序不跨 MuseLink exec sandbox 存活（pid namespace
  拆除即死，已實測），改分段前景：每段 `--max-seconds 50` 約 8–9 steps、段尾存
  `state.pt`（optimizer+LoRA）可續跑，adapter 每段更新。
- 進度（本輪 checkpoint）：step 50/212，loss 前 5 步平均 0.475 → 最近 5 步平均 0.050，
  平均 5.79 秒/step，load1 全程 <7.3。adapter 在
  `lora/adapter_v1/`（safetensors 40.4MB），loss 曲線 `train_log.jsonl`。
- 轉換管線提前驗證：step 50 adapter 已成功轉 `lora/adapter_v1.gguf`
  （20,212,000 bytes，f16，sha256
  `4bdc65b96ca4a57cf350b300ecaf4b099dcf32eeee65a9316829df25323af35a`，此為中途快照，
  訓練完成後重轉）。尚未掛載跑 gate——準確率未量測，不宣稱改善。
- 下一步：續跑分段至 step 212（約 18 段），重轉 GGUF，掛 IQ4_XS 與 Q4_K_M
  跑 gate 全套（held-out 36 + label 置換 + 里程碑 1 回歸 24 + 秒/token A/B）；
  過 gate 才 merge。

## LoRA v1 訓練完成 + gate 結果：內容過、格式尾不一致（2026-12-29）

訓練 v1 已跑完 212/212 steps（loss 首步 0.289、末段約 0.0002–0.001，
`lora/adapter_v1/train_log.jsonl`）；最終 adapter 重轉
`lora/adapter_v1.gguf`（20,212,000 bytes，sha256
`fc8214bfa0e836b7ff708aaa39053b3bded0736af22d529c6f3d70bd945f4d31`）。
結果檔 `results/lora_gate_adapter.jsonl`（量測工作區，resumable，
runner `run_gate_adapter.py` 支援 mode=heldout/permute/m1、scale、reasoning）。

**根因（更正上一節的格式對齊敘述）**：llama-cli 預設**不會**因 prompt 內的
`/no_think` 文字就設 `enable_thinking=false`；GGUF chat template 只有在
enable_thinking 明確為 false 時才把 `<think>\n\n</think>\n\n` 放進 prompt 尾，
預設 prompt 尾只有 `<|im_start|>assistant\n`，空 think 是 base model 自己
依 `/no_think` 吐出來的。訓練卻假設 prompt 已含空 think（loss 只算答案），
所以 adapter 在預設條件下把答案吐進 think 區塊再解釋
（`[Start thinking] POSITIVE\n\nOkay, let's see...`），內容對、格式全崩。
實測 `--reasoning off`（或 `--chat-template-kwargs '{"enable_thinking": false}'`）
時同一 adapter 乾淨輸出 `POSITIVE<|im_end|>`。

| 條件（held-out 36，greedy、t4、nice 10） | 總分 | tool | classify | buildlog | median gen tok/s |
|---|---:|---:|---:|---:|---:|
| IQ4_XS + LoRA 預設 reasoning | 9/36 | 9/12 | 0/12 | 0/12 | 89 |
| IQ4_XS + LoRA scale 0.25 預設 | 26/36 | 12/12 | 5/12 | 9/12 | 88 |
| IQ4_XS base `--reasoning off`（對照） | 22/36 | 11/12 | 5/12 | 6/12 | 99 |
| IQ4_XS + LoRA `--reasoning off` | **34/36** | 11/12 | 12/12 | 11/12 | 89 |
| Q4_K_M + LoRA `--reasoning off` | **35/36** | 12/12 | 11/12 | 12/12 | 79 |

- label 置換複測（`--reasoning off`）：IQ4_XS 11/12、Q4_K_M 11/12
  （held-out classify 12/12、11/12，掉幅 1、0 ≤ 2，過）。
- 里程碑 1 回歸 24 題（`--reasoning off`）：IQ4_XS 24/24、Q4_K_M 24/24
  （baseline 嚴格分 14/24、16/24，不退反進，過）。
- 殘錯（rOff）：IQ4_XS 錯 `etc/hosts` 少前導 `/`、DISK 仍誤判 NETWORK；
  Q4_K_M 錯 intent QUESTION→COMPLAINT。
- 速度：未合併 adapter 每 token 多算 LoRA 分支，gen 89 vs base 99 tok/s
  （秒/token 約 +11%），超過 gate 的 5%——這是 adapter 掛載成本，
  merge 後應消失，merge 後必須同條件 A/B 驗證，不先宣稱。
- 判定：**原 gate 條件（預設 reasoning + `/no_think`）未過，不合併**；
  內容學習本身已遠超 gate 門檻（34–35 ≥ 28、各科 ≥ 9/9/10）。
  修法二選一或並行：(a) client 明確設 reasoning off（正確的 llama.cpp 用法）；
  (b) v2 雙格式訓練——同一資料一半 prompt 含空 think、答案直接接；
  一半 prompt 尾只有 assistant、target 為
  `<think>\n\n</think>\n\n` + 答案 + `<|im_end|>`，讓模型在兩種 prompt 尾都守格式。
  採 (b) 為下一輪迭代（不動 gate 條件、不移門柱），(a) 記為 client 建議。
  v2 過原條件 gate 全套後才 merge + 量化 + 速度 A/B。

## LoRA v2 雙格式訓練 + gate 全過 + merge 量化重跑（2026-12-29）

v2 = 同一份 train_v1 資料（1690 筆）、dual-format（每列兩種 prompt 尾：
enable_thinking=false 空 think 已在 prompt／bare assistant + target 前綴空 think），
rank 16、alpha 32、lr 1e-4、batch 16、1 epoch、212/212 steps 跑完
（末 loss 約 0.0002，`lora/adapter_v2/train_log.jsonl`）。adapter 轉
`lora/adapter_v2.gguf`（20,212,000 bytes，sha256
`4bf37bfe5965bb646dd83e4948edfde1b948e1c54f876d9b09f764815f9101e5`）。
gate 結果檔 `results/lora_gate_v2.jsonl`（原條件：預設 reasoning + `/no_think`、
greedy、t4、nice 10、load1 約 2.2–3.9）：

| 條件 | held-out 36 | tool/classify/buildlog | permute classify | m1 回歸 24 | median gen tok/s |
|---|---:|---|---:|---:|---:|
| IQ4_XS + v2 adapter | **36/36** | 12/12/12 | 11/12 | 24/24 | 89.1 |
| Q4_K_M + v2 adapter | **36/36** | 12/12/12 | 11/12 | 24/24 | 83.8 |

判定：held-out ≥28、各科 ≥9/9/10、label 置換掉幅 1 ≤2、m1 不退——
準確率 gate 全過（v1 預設 reasoning 9/36 的格式崩已由雙格式修掉）。
未合併 adapter 速度含 LoRA 分支成本，秒/token 判準以 merge 後 A/B 為準。

已 merge 196 個模組（max|delta| 0.00205）成 `lora/merged_v2`
（fp32 safetensors 2,384,234,968 bytes），轉 `lora/merged_v2-f16.gguf`
（1,198,182,240 bytes）後 llama-quantize（t4）量化回兩種 quant
（大檔不進 git，存 home3 量測工作區）：

- `lora/merged_v2-IQ4_XS.gguf`：369,283,648 bytes，sha256
  `ff78afe7494a6b5aa4487f397d84fda08b00c315662bc8642a72078ff265bc19`
- `lora/merged_v2-Q4_K_M.gguf`：396,710,464 bytes，sha256
  `b1540948c6b79d81f338a7b55692483330475f634e28707bc4d95d7854cc0d71`

merge 量化後重跑 gate 全套（`results/lora_gate_v2merged.jsonl`，
原條件預設 reasoning + `/no_think`、greedy、t4、nice 10、load1 1.5–2.8；
runner `run_gate_merged.py`）：

| 條件 | held-out 36 | tool/classify/buildlog | permute | m1 回歸 24 | median gen tok/s |
|---|---:|---|---:|---:|---:|
| merged IQ4_XS | **35/36** | 11/12/12 | 11/12 | 23/24 | 101.9 |
| merged Q4_K_M | **35/36** | 11/12/12 | 11/12 | 24/24 | 93.6 |

殘錯：IQ4_XS held-out `h-tool-read2` JSON 格式壞（缺 "args" 鍵名）、
m1 `tool-read` 同型；Q4_K_M held-out `h-tool-search2` 誤選 read_file；
permute 兩 quant 都錯 `h-cls-intent2`（QUESTION→COMPLAINT）。
相對 adapter 版 36/36 各掉 1 題 tool，是量化擾動量級，不影響判準：
held-out 35 ≥28、各科 ≥11、置換掉幅 1 ≤2、m1 23–24/24 不退（baseline 14–16/24）。

速度 A/B（`results/lora_merged_speed_ab.jsonl`，llama-bench tg128 r2、t4、
nice 10、A B B A 交錯、load1 2.0–2.8）：

| quant | base | merged | 秒/token 差 |
|---|---:|---:|---:|
| IQ4_XS | 103.86 tok/s（0.00963 s/token） | 104.52 tok/s（0.00957 s/token） | −0.6% |
| Q4_K_M | 95.84 tok/s（0.01043 s/token） | 95.60 tok/s（0.01046 s/token） | +0.3% |

兩者都在噪聲內、遠低於 gate 的 5% 退步上限——adapter 掛載成本
（89.1/83.8 tok/s）merge 後消失。注意 merged GGUF 比下載的 base GGUF 小
（369/397 MB vs 450/484 MB，量化配方不同：本地 quantize 對 embedding/output
的精度選擇與上游不同），速度比較是「交付檔案 vs 交付檔案」同條件實測，
不宣稱純 LoRA 本身的加速。

**最終判定：LoRA v2 merge 版 gate 全套通過**（準確率、置換、回歸、速度）。
交付物 = 上面兩個 merged GGUF（home3 量測工作區 `lora/` 下，hash 如上）；
client 建議仍為明確設 reasoning off 或等效 enable_thinking=false
（雙格式已讓預設條件也守格式，但顯式設定更穩）。
下一步候選（未授權自動執行）：把 merged 模型接進 offline client 的
profileSelect（decode 選 merged IQ4_XS）、或擴資料修 tool JSON 殘錯再訓 v3；
是否繼續由使用者決定，本排程的 LoRA 里程碑到此完成。

## merged kernel 接入 profileSelect 里程碑 1：profile v2（2026-12-29）

使用者 2026-12-29 選定 merged LoRA v2 IQ4_XS 為 profileSelect 預設 kernel。
量測工作區 `profile_gen.py` 已納入 merged kernel 並重產
`results/profile_qwen3_06b.json`（version 1 → 2）：

- decode 預設 kernel = `merged_v2-IQ4_XS`
  （`lora/merged_v2-IQ4_XS.gguf`，369,283,648 bytes，sha256
  `ff78afe7…bc19`，生成時實算 hash 相符）；profile 內附 gate 證據
  （held-out 35/36、tool/classify/buildlog 11/12/12、permute 11/12、
  m1 23/24、秒/token vs base −0.6%）與證據檔路徑
  （`results/lora_gate_v2merged.jsonl`、`results/lora_merged_speed_ab.jsonl`）。
  fallback = base IQ4_XS（`models/Qwen_Qwen3-0.6B-IQ4_XS.gguf`，
  sha256 `87c112e5…1341`）；merged 檔缺失或 hash 不符時 profile 生成端
  直接選 base 並在 `kernel.reason` 寫明，client 端 guard 見里程碑 2。
- prefill kernel = `merged_v2-Q4_K_M`（不維持 base Q4_K_M）：與 decode
  同一份 LoRA v2 內容，gate 35/36、permute 11/12、m1 24/24、decode
  秒/token +0.3%（噪聲內）；若 prefill 選 base，依 prefill 載入的 client
  會默默失去 LoRA。prefill 證據 ms/token（1.206、ub256）仍是 base 量測，
  merged prefill 速度未量，留里程碑 4 E2E 補；caveat 已寫入 profile。
- decode/prefill 是不同檔案：單次載入的 client 應以 decode kernel 跑
  兩 phase，除非量測證明 reload 划算（caveat 已寫入 profile）。
- 舊 profile 保留為 `results/profile_qwen3_06b.v1.json` 可回退；
  `profile_gen.py` 重跑冪等、不覆蓋 v1（已驗證）。
- `modelFile` 路徑相對量測工作區；client 以自己的 model 目錄解析，
  載入前必須重驗 sha256（guard 規格寫在 profile `kernel.guard`）。

下一步里程碑 2：`inference_idiom.js` 的 `selectProfileForShape` 回傳
kernel/model 欄位，merged 缺失/hash 不符 fallback base 並計數，測試補齊。

## merged kernel 接入 profileSelect 里程碑 2：selectProfileForShape kernel guard（2026-12-29）

`inference_idiom.js` 的 `selectProfileForShape(profile, shape, opt)` 現在回傳
kernel/model 欄位：`kernel`、`modelFile`、`modelSha256`（預設 merged：
decode `merged_v2-IQ4_XS`、prefill `merged_v2-Q4_K_M`）、
`fallbackKernel/fallbackModelFile/fallbackModelSha256`（base）、
`kernelFallback`、`kernelFallbackReason`（`missing`|`hash-mismatch`|null）、
`kernelUnavailable`、`kernelVerified`。

- guard 介面：純函式不碰 fs，caller 以 `opt.kernelCheck(candidate)` 回報實檔
  狀態（`true`=已驗 / `false|null`=缺檔 / `{exists, sha256}`）；checker throw
  視同缺檔。merged 缺檔或 hash 不符 → 選 base fallback（quant 同規格，
  profile 生成端保證）；fallback 也不可用 → `kernel=null` +
  `kernelUnavailable=true`，caller 不得載入、退 generic。
- 沒給 kernelCheck 時回 merged 但 `kernelVerified=false`：載入前必須重驗
  sha256（profile `kernel.guard` 規格），不假裝驗過。舊 profile v1（無
  kernel 欄位）`kernel=null`，其餘行為不變。
- runtime 計數（`profileSelect` flag 把關，關閉時回 null 且不計）：
  `kernelSelections/kernelFallbacks/kernelMissing/kernelHashMismatch/
  kernelUnavailable`。
- 測試 17 ok（新增 kernel guard 全分支：merged 預設、未驗證、缺檔、hash
  不符、checker throw、雙缺、v1 相容、runtime 計數；VM 與 insydesp1 node
  都跑過）。整合驗證（insydesp1，load1 ~1.0）：真 profile v2 + 真檔
  sha256 kernelCheck，decode 選 `merged_v2-IQ4_XS` verified、prefill 選
  `merged_v2-Q4_K_M` verified、模擬 merged 缺檔 → `base-IQ4_XS`
  （depth 2048 fa=0 不受影響），counters kernelFallbacks=1。

下一步里程碑 3：desktop-app offline client 接線——盤點
`renderer/src/offline/` 實際選模型位置，`profileSelect` flag 開時以 profile
選 kernel（帶 kernelCheck），flag 關行為不變（differential 證明）。
不 deploy、不 push。

## merged kernel 接入 profileSelect 里程碑 3：client 接線 seam（2026-12-29）

盤點結果（先盤點再動）：desktop-app 目前**沒有 GGUF / llama.cpp 載入點**——
renderer 離線聊天走 `gpu/qwen_models.js` + `gpu/qwen_chat.js` 的 ONNX q8
WebGPU 路徑，`offline/` 只有 dialogue_act / intent_gate / webnn_device /
inference_idiom，且 inference_idiom 未被任何 client 引用。把 merged GGUF
硬塞進 ONNX 路徑只會壞事，所以接線做成 seam：
`renderer/src/offline/profile_kernel_client.js`（UMD 純邏輯，
`self.FaProfileKernelClient`），未來的 llama.cpp client 只呼叫
`createProfileKernelClient({flags, profile, kernelCheck, legacySelect}).select(shape)`，
flag 與 guard 在這裡收口。ONNX 路徑不經過這支，行為不受影響。

行為契約：

- flag `profileSelect` 關（預設）：直接回 `legacySelect(shape)` 原結果，
  不讀 profile、不呼叫 kernelCheck——differential 證明（測試以 Proxy trap
  profile + kernelCheck 計數驗證，legacy 回同一參考）。
- flag 開：經 inference_idiom runtime `selectProfileForShape` 選 kernel，
  merged 預設、缺檔/hash 不符退 base 並計數；雙缺、profile guard 不過、
  v1 profile 無 kernel 欄位 → 退 legacy（generic），不硬載。
- `singleLoad`（預設 true）：decode/prefill 是不同檔案，單次載入 client 以
  decode kernel 跑兩 phase（profile caveat），prefill 的 ubatch/fa 仍取
  prefill 選型；會 reload 的 caller 可關。注意 singleLoad prefill 會多做
  一次 decode 選型，runtime `kernelSelections` 計兩次。
- 沒給 kernelCheck 時 `kernelVerified=false` + `verifyBeforeLoad=true`，
  caller 載入前必須重驗 sha256，不假裝驗過。

驗證：新測試 6 ok（flag 關 differential、merged 預設、缺檔/hash fallback
計數、雙缺/guard/v1 退 legacy、singleLoad 開/關、未驗證標記）+ 既有
inference_idiom 17 ok，VM 與 insydesp1 node 都跑過。整合驗證
（insydesp1，真 profile v2 + 真檔 sha256 kernelCheck）：flag 關回 legacy；
flag 開 decode depth0/2048 選 `merged_v2-IQ4_XS` verified（fa 1→0）、
prefill singleLoad 用 ubatch256 + decode kernel verified、模擬 merged
缺檔 → `base-IQ4_XS` verified，counters 正確。不 deploy、不 push。

下一步里程碑 4：E2E——insydesp1 以 profile 選出的 merged IQ4_XS 跑 gate
子集（held-out classify+buildlog 各至少 6 題）與秒/token，和 base 同條件
對照，結果 JSONL。

## merged kernel 接入 profileSelect 里程碑 4：E2E driver 就緒，量測待 load（2026-12-29）

E2E driver 已寫好並上傳量測工作區 `run_profile_kernel_e2e.py`（可續跑、
分段）：選型經真 client seam（`profile_kernel_client.js`、flag
`profileSelect` 開、真檔 sha256 kernelCheck）取得 merged kernel，base
對照臂取 profile fallback 檔，兩臂 sha256 都先驗；held-out classify 前 6 +
buildlog 前 6 題、merged/base 交錯、greedy、profile decode 參數
（t4、cpu-mask 0x55 strict、poll 100、depth0 fa on、prio -1），結果
append `results/profile_kernel_e2e.jsonl`（含每列 load1 與秒/token）。
driver 內建紀律：load1>8 拒跑（exit 3）、中途 load 衝破 8 停下保留已寫列。

本輪（09:19 起）insydesp1 load1 實測 42.2 → 20.8 → 40.2 → 30.4
（BMC 共用負載），全程 >8，依紀律只做文件/程式、未跑量測——在這種
load 下跑出的秒/token 與 gate 都不可信。profile v2、merged/base 兩檔
大小與存在已複核（369,283,648 / 450,456,992 B）。

下一步：load1 ≤8 的輪次直接跑 driver 分段（每段 ≤8 列）至 24 列齊，
彙總兩臂 classify/buildlog 分數與 median 秒/token，再進里程碑 5
（DESIGN 收尾 + commit + 停用排程）。

### 里程碑 4 續（09:34 輪）：load 仍高，driver dry-run 驗證通過

insydesp1 load1 本輪實測 35.6 → 40.1 → 44.5（BMC 共用），仍遠超 8，
依紀律未跑量測，`results/profile_kernel_e2e.jsonl` 仍 0 列。
本輪新增 driver `dry` 模式並實跑通過（不跑推論）：held-out classify
6 題（h-cls-sent-pos2/neg2/neu2、h-cls-topic-sci2/sport2/fin2）+
buildlog 6 題（h-log-ts2/file2/module2/failed2/symbol2/port2）題目
載入正確；經 client seam 選型 `merged_v2-IQ4_XS`
（lora/merged_v2-IQ4_XS.gguf，sha256 ff78afe7…，kernelVerified=true，
t4/mask 0x55 strict/poll 100/fa on/prio -1），fallback
`base-IQ4_XS`（models/Qwen_Qwen3-0.6B-IQ4_XS.gguf）存在，
counters kernelSelections=1、fallbacks=0。load1 ≤8 時直接跑
`run_profile_kernel_e2e.py 8` 分段至 24 列，無需再驗選型路徑。

### 里程碑 4 續（09:49 輪）：load 仍高，driver 時間護欄 + 彙總器就緒

insydesp1 load1 本輪實測 20.2 → 17.7，仍 >8，依紀律未跑量測，
`results/profile_kernel_e2e.jsonl` 仍 0 列。本輪程式工作：
(1) driver 加 40 秒時間預算護欄——60 秒 exec cap 內主動停、已寫列
保留、重跑續接，避免 chunk 被 cap 切在 llama-cli 中途；median 改
statistics.median（偶數列取中間兩值平均）。
(2) 新增獨立彙總器 `summarize_profile_kernel_e2e.py`（量測工作區）：
不跑推論即可彙總兩臂 classify/buildlog 分數、median 秒/token、
load1 範圍與錯題，24/24 齊回 exit 0、未齊 exit 2；VM 合成 24 列
測試通過（11/12、median 正確），insydesp1 對現況回報 0/24
INCOMPLETE 正確。driver dry 模式遠端重跑通過（merged_v2-IQ4_XS
sha256 ff78afe7… kernelVerified=true、counters kernelSelections=1、
fallbacks=0）。

下一步不變：load1 ≤8 的輪次跑 `run_profile_kernel_e2e.py 8`
分段至 24 列，`summarize_profile_kernel_e2e.py` 彙總後進里程碑 5。

### 里程碑 4 完成 + 里程碑 5（10:04 輪）：E2E 24/24，merged 12/12 vs base 5/12

insydesp1 load1 降至 3.98（量測期間 2.78–3.58），本輪以
`run_profile_kernel_e2e.py 8` 三段跑完 24 列（merged/base 各 12：
classify 6 + buildlog 6，交錯同條件、t4/mask 0x55/poll 100/prio -1），
結果 `results/profile_kernel_e2e.jsonl`，彙總器 exit 0 COMPLETE。

- merged_v2-IQ4_XS（profile 選型、sha256 ff78afe7… 驗證通過、
  kernelSelections=1、fallbacks=0）：**12/12**（classify 6/6、
  buildlog 6/6），median 104.2 tok/s ≈ **0.00960 秒/token**
  （範圍 95.1–106.1 tok/s）。
- base-IQ4_XS（同條件對照）：**5/12**（classify 2/6、buildlog 3/6；
  錯 h-cls-sent-neg2、h-cls-topic-sci2/sport2/fin2、h-log-ts2/
  file2/failed2），median 101.95 tok/s ≈ **0.00981 秒/token**
  （範圍 86.6–106.9 tok/s）。
- 秒/token 差約 −2.2%，兩臂範圍大幅重疊，視為噪聲內、無速度代價；
  準確率差（12/12 vs 5/12）與 held-out gate（35/36）方向一致。

里程碑 1–5 至此完成：profile v2 decode 預設 merged_v2-IQ4_XS
（prefill merged_v2-Q4_K_M）、selectProfileForShape kernel 欄位 +
missing/hash-mismatch fallback 計數、client 接線（flag 關行為不變）、
E2E 驗證如上。未 push、未 deploy。排程 inference-06b 依計畫停用，
等使用者定下一步（LoRA v3 或其他）。

## 接手查證 + LoRA 槽版交付（2026-12-29 下午，insydesp1）

下午查證修正里程碑 3 的盤點敘述（原述「沒有 GGUF / llama.cpp 載入點」不完整）：

- **離線 LoRA 槽存在且已接線**：qwen3-0.6b 在 `gpu/qwen_models.js` 標 `lora: true`；
  槽版 ONNX 由 `lora-slot-build.js` / `make_lora_onnx.py build` 產生（196 目標、
  rank 16 槽、`lora.bin` 固定 40,370,176 bytes），桌面版經 `nr-engine.js`
  externalData 載入，`main-ext.js` 有 `lora_apply_set` 多 adapter rank 串接合併
  （超容量整個拒絕、不截斷）。insydesp1 本機已有槽版快取
  （`~/.config/floating-assistant-desktop/native-lora/slot-model/ccf8734e…/`，
  layout rank 16 / total_bytes 40,370,176）。
- **GGUF 推論存在但進不了 merged 檔**：`local-proxy.js` 有 node-llama-cpp 3.22.4
  路線（`LLAMA_MODELS`），但只吃白名單 modelId、只從 HF 官方 repo 下載 Q8_0、
  runtime 只支援 Windows x64；merged_v2-IQ4_XS（本地量化、369MB）沒有載入點，
  要接需改白名單/本地檔來源 + 散布 369MB 檔。profileSelect seam 的 GGUF 選型
  因此仍是未來 caller 用，不是現行產品路徑。
- **線上是老師角色**：studio 有 teacher pane / teacher_core，線上模型產樣本、
  驗證後餵離線訓練；離線 0.6B 是學生/執行端，不是線上模型的替代品敘事。

據此交付走槽版（40MB adapter，不散布 369MB merged）：`adapter_v2` 以
`make_lora_onnx.pack_bytes`（onnx 套件缺席，stub import 後用原碼；pack 路徑只需
numpy+safetensors）打包成量測工作區 `lora/adapter_v2.lora.bin`
（40,370,176 bytes，sha256
`6ff8bbea396494d785b94d66e42e197267eceedda02895547611289629e9e5b5`，
effective_rank 16/16；抽查 q_proj/down_proj/gate_proj 三張量，
slot A@B 與 scale·B_peft@A_peft 最大差 ≤2.9e-10）。

槽版 gate 子集（`run_slot_gate.py`，量測工作區；held-out classify 6 +
buildlog 6 + tool 4，greedy、t4、load1 2.2–3.4、onnxruntime 1.23.2 CPU、
prompt 尾 enable_thinking=False 空 think + `/no_think` 文字，
結果 `results/lora_slot_gate.jsonl`）：

| 臂 | 總分 | tool | classify | buildlog |
|---|---:|---:|---:|---:|
| 槽版 q8 + adapter_v2.lora.bin | **16/16** | 4/4 | 6/6 | 6/6 |
| 槽版 q8 + 全零 lora.bin（base 對照） | 3/16 | 2/4 | 1/6 | 0/6 |

判讀：LoRA v2 內容經 ONNX 槽版路徑完整生效，與 GGUF merged gate
（35/36）方向一致；zero 臂 classify 仍是 label 位置偏誤、buildlog 格式多字，
與里程碑 6 診斷相同。速度不可與 GGUF 比：ONNX q8 CPU 每題
sec/token（含 prefill 攤提、短答案）約 0.076–0.12，是產品現行路徑的成本，
不是 adapter 成本（兩臂同量級）。下一步候選：(a) 把 adapter_v2.lora.bin
做成 LoRA 登錄資產（build-lora-asset 流程）供產品套用；(b) v3 修 tool JSON
殘錯；(c) GGUF 本地檔載入點（改 LLAMA_MODELS 白名單）讓 merged IQ4_XS
進桌面版。未 push、未 deploy。

## (a)(b)(c) 全做（2026-12-29 晚，insydesp1，使用者指定 a→b→c）

### (a) LoRA 登錄資產

`adapter_v2.lora.bin` 以既有 `scripts/build-lora-asset.js` 打成工作室可匯入資產：
量測工作區 `lora/release_v2/out/inference-idiom-v2.fatrain`
（40,375,696 bytes，sha256
`a86c232f81ba5b0ada2d7efe2988d228a1e121f7005df1a8f9478a98f0af5437`；
descriptor/model_card 在 `lora/release_v2/`，data_sha256 由 train_v1 內容實算
`efac324b…`，readAsset 讀回驗證通過、warnings 空）。

### (b) LoRA v3 修 tool JSON 殘錯

診斷：v2 adapter 未量化 gate 36/36，殘錯是量化擾動下 tool margin 不足。
v3 = 從 adapter_v2 續訓（trainer 新增 `--init-adapter`，`train_lora_v3.py`），
資料 `lora/data/train_v3.jsonl` 642 筆（tool 254：read/search 對照對、
read_file 8 種問法 × 30 路徑、search 4 種問法；classify 220 + buildlog 160 +
general 8 replay 防遺忘；exact gate prompt 洩漏 0），dual-format、lr 5e-5、
81/81 steps。merge + 量化（大檔在量測工作區 `lora/`）：

- `merged_v3-IQ4_XS.gguf` 369,283,648 B，sha256 `62aa7140…797d9`
- `merged_v3-Q4_K_M.gguf` 396,710,464 B，sha256 `f568bcbf…57609`

gate 全套（`results/lora_gate_v3merged.jsonl`，原條件、load1 3.1–4.1）：

| 條件 | held-out 36 | tool/classify/buildlog | permute | m1 24 |
|---|---:|---|---:|---:|
| merged v3 IQ4_XS | 35/36 | **12/12**/12/11 | 11/12 | **24/24** |
| merged v3 Q4_K_M | **36/36** | 12/12/12/12 | — | — |
| （對照 v2 IQ4_XS / Q4_K_M） | 35/36、35/36 | 11/12/12、11/12/12 | 11/12 | 23/24、24/24 |

tool 殘錯修掉（h-tool-read2、h-tool-search2、m1 tool-read 全過）；
IQ4_XS 新殘錯 1 題 buildlog 格式（h-log-version 答 `python 3.11` 多前綴，
內容對、嚴格格式不過）——量化 margin 洗牌，總分不退、Q4_K_M 滿分。
槽版 ONNX 子集 v3 為 15/16（tool-run2 誤路由，GGUF 同題正確）：
**槽版交付維持 v2（16/16），GGUF 交付用 v3**，兩條路徑量化形狀不同，
不宣稱單一 adapter 全路徑最佳。v3 資產亦已打包
`lora/release_v3/out/inference-idiom-v3.fatrain`（40,375,285 B，
sha256 `f7041b83…517`，lora.bin sha256 `251feb17…fe9e`），
known_limits 已註明槽版子集差異。

### (c) GGUF 本地檔載入點

`desktop-app/local-proxy.js` 新增本地 merged 模型條目
`qwen3-0.6b-merged-v3-iq4` / `qwen3-0.6b-merged-v3-q4km`
（`local:true`、釘選 bytes+sha256、無 repo 不下載）：
使用者把檔案放進 `llama-models/<id>/<file>`，`llamaEnsureModel` 走
`llamaVerifyLocalModel` 驗大小+sha256 全對才寫 `.complete`，
缺檔/不符明確報錯並給期望路徑，不靜默退回其他模型；
`llamaStatus` 暴露 local/file/bytes，install plan 不把本地模型算下載量，
prompt 走既有 qwen3 空 think 分支，`llamaLoadModel`/`llamaGenerate`
不需改（modelId 查表即得 file）。測試
`scripts/local-proxy-llama-local.test.js` 10 ok；真檔（symlink 進暫存
userData）兩顆 GGUF 都通過 ensure 驗證。未驗：node-llama-cpp runtime
只支援 Windows x64，insydesp1（Linux）跑不了實際生成——模型本身已由
llama-cli gate 驗證，桌面 Windows 實機生成待驗。UI 模型清單
（vlm_core）未加這兩個 id，避免網頁 ONNX 路徑誤選；目前經
`/llama/model` + `/llama/generate` 以 modelId 使用。

未 push、未 deploy。

## ngram acceptance guard 接線（2026-12-29 晚，insydesp1）

里程碑 5 的 guard 從設計變成 code：`inference_idiom.js` 新增 flag
`speculativeGuard`（預設關，關時完全 no-op/differential）與
`createSpeculativeGuard` / `repetitionScore`，runtime 新增
`speculativeDecision` / `recordSpeculative` / `speculativeSnapshot` + counters。

狀態機（per key，key 可為 hot shape 或 workload 類別，有界 128）：
`off →（repetition ≥0.35）probe 開 →（接受率 EMA ≥0.35 且秒/token 不輸
baseline，≥2 樣本）on 常開 →（接受率 EMA <0.18、或秒/token 輸 baseline
>2%、或連續 2 次壞樣本）cooldown 冷卻 16 tick → off 可再 probe`。
hysteresis 靠冷卻而非 EMA 遲鈍。spec 沒開的生成只更新 baseline EMA，
不記壞帳。預設 config = 里程碑 5 量到的最佳組 ngram-simple n3/m12/min-hits2。
`repetitionScore` 是 ngram draft 接受率的純函式代理（模擬 lookup+verify），
真接受率（accepted/drafted）有來源時優先用真值。

線上模擬驗證（量測工作區 `run_spec_guard.js`，merged_v3-IQ4_XS、llama-cli、
t4、load1 2.5–6.0，原始數據 `results/spec_guard.jsonl`）：repetitive/prose/code
交錯 2 輪、每步 guard 決策 + 配對 none baseline：

| workload | guard 決策 | guard ms/token | baseline ms/token | 答案一致 |
|---|---|---:|---:|---|
| repetitive | probe→on（2/2 開） | **6.99** | 10.66 | 是 |
| prose | off（0/2） | 10.33 | 10.31 | 是 |
| code | off（0/2） | 10.49 | 10.42 | 是 |

重複型 −34% 秒/token、散文/程式碼不開所以不吃 +2~15% 罰則，輸出與
baseline 逐字相同（greedy speculative 本應等價，hash 驗證）。
測試 `inference_idiom_test.js` 21 ok（新增 4 項 guard 測試）。

未接：產品 `local-proxy.js` 的 node-llama-cpp 路線目前沒有暴露 ngram
speculative 參數（`llamaGenerate` 無 spec 選項），guard 現在是決策 seam +
llama-cli 驅動驗證；要進產品生成路徑需 node-llama-cpp 支援 spec 參數
或改走 llama-server 子行程，屬下一步。flag 預設關，未 push、未 deploy。
