# DESIGN.TODO — Inference idiom pattern 分段量測（第一條路線）

日期：2026-12-28
狀態：量測計畫已備妥，尚未在實機執行。執行前需確認目標機器無 Wine 排程或其他高負載工作，否則秒/token 會被污染。

遠端執行（2026-12-28 使用者指定）：insydesp1-build-server1 有一份相同的 code（tw_stock_db，branch `desktop-app`），本計畫先 commit 進 repo 再在該機執行。該機 baseline 未知，不套用 DESKTOP-Q0R4M94 的數字：先記錄 CPU/RAM/GPU、跑 per-machine profile（bench_profile 思路），再跑下方矩陣。Commit 時只收本檔；該機 working tree 其他未 commit 變更（submodule 指標、DESIGN.edit-*、HANDOFF.edit-remote.md）不屬於本計畫，不得一併 commit。

## 選定路線

**llama.cpp CPU + Qwen3-0.6B Q4_K_M decode**，機器 DESKTOP-Q0R4M94（i5-2320，AVX only）。

理由：

- 已有 harness、模型與 baseline：pp128 約 70.3 tok/s、tg48 約 14.4 tok/s，即 decode 約 **0.069 秒/token**（2026-12-16 實測，threads=3、threads-batch=4、flash-attn on、ubatch=256、ctx=8192、f16 KV）。
- 小 model、batch=1 decode 是 dispatch / thread 同步固定成本占比最高的情境，假說最容易被證偽或證實。
- 無瀏覽器、GPU driver、WebGPU pipeline 等額外變因；方法驗證後再搬到 Transformers.js WebGPU。
- 對照組現成：Qwen3-1.7B Q4_K_M，tg 約 7.35 tok/s，即約 **0.136 秒/token**。

## 核心假說

把 inference 看成超慢超大的 VM：weights 是塞不進 cache 的 bytecode，activation 是 registers，KV cache 是 heap，sampler 是 syscall。Decode 每 token 重串流整份 weights，可能是 instruction-fetch（memory bandwidth）bound，也可能被 interpreter dispatch（op dispatch、graph build、thread 同步）吃掉可觀比例。先分段量測，再決定打哪裡；不先寫 kernel。

待驗證假說：

- H1：op dispatch + graph build + threadpool 同步佔 decode 秒/token 的可觀比例。
- H2：weight streaming 已接近該機 memory bandwidth 上限，dispatch 只是零頭。
- H3：attention/KV 成本隨 context depth 線性成長，長 context 時成為主段。
- H4：真實 client 裡 sampling/logits 處理不可忽略（llama-bench 不含 tokenization 與 sampling，需另量）。
- H5：prefill 的 weight 重用曲線（ubatch 大小）決定 compute-bound 與 dispatch-bound 的分界。

## 分段定義

| 段 | 內容 | 量法 |
|---|---|---|
| A. Client 端到端 | tokenize、prefill、decode eval、sampling、detokenize/stream、unaccounted | llama_perf_context / sampler timings + client wall clock |
| B. 純 model | pp（prefill）、tg（decode）、不同 depth 的 tg | llama-bench JSON 輸出（不含 tokenization/sampling） |
| C. Scaling probes | threads、depth、model size、ubatch、flash-attn、KV type | 黑箱差分，見下 |
| D. Instrumentation | graph build、graph compute、per-op-type 聚合、threadpool wait、sampler | 僅在黑箱結果含糊時才 patch，見下 |
| E. Bandwidth ceiling | 有效 GB/s = model bytes / 秒/token，對照同 thread 數的 copy/stream 類基準 | llama-bench JSON 的 model_size + 獨立 copy bench |

## 第一輪黑箱矩陣（最小集合）

執行前先以該機 binary 的 `--help` 核對選項存在（build commit 3f380df，選項以實機為準），並記錄 model 檔實際路徑與大小。每個 cell 一條指令、結果 append 成 JSONL，可中斷續跑；單指令控制在 MuseLink 60 秒 exec 上限內。

1. **Baseline**：0.6B，tg64，depth 0，threads 3，flash-attn on，repetitions 5。
   估計 64 × 0.069 ≈ 4.4 秒/rep，加 load 約 25 秒內。
2. **Threads scaling**：0.6B，tg64，depth 0，threads 1 / 2 / 4，repetitions 3。
   看同步成本：thread 增加但秒/token 不等比下降的落差，就是同步 + bandwidth 飽和的合併訊號，再用 E 段拆開。
3. **Depth scaling**：0.6B，tg64，threads 3，depth 512 / 2048，repetitions 3，逐 rep 分開跑。
   depth 2048 的 prefill 約 2048 / 70.3 ≈ 29 秒/rep，必須單獨一條指令。
   以秒/token 對 depth 作線性擬合：斜率 = 每增加一個 context token 的 attention/KV 邊際成本；截距 = weight streaming + dispatch 等固定成本。
4. **Prefill 重用曲線**：0.6B，pp256，ubatch 32 / 64 / 128 / 256，repetitions 3。
5. **Model size 對照**：1.7B，tg48，depth 0 與 512，threads 3，repetitions 3，逐 rep 分開跑（depth 512 prefill 約 512 / 24.7 ≈ 21 秒/rep）。
   與 0.6B 比較秒/token 對 model bytes 的關係；注意兩者 layer 數與維度不同，截距外推只能當方向證據，不能當精確 dispatch 值。
6. **Client sampling 段**：固定 prompt、greedy 或固定 seed，生成 128 token，記錄 prompt eval / eval / sampling / unaccounted 四段秒數。
7. **Bandwidth ceiling**：同 thread 數跑 copy/stream 類基準（例如大 buffer memcpy 重複），得到該機有效 GB/s；與 E 段公式比較。

可選（第一輪結果出來再決定）：`--poll` 0/50/100（threadpool 等待策略）、flash-attn off 在 depth 2048 的對照、KV type q8_0 的速度對照（僅量測；品質面已知 q4 KV 傷 tool calling，不因速度直接採用）。

總實機時間粗估：約 10 分鐘量級（不含 load 與等待機器空閒），拆成多條 60 秒內指令。

## Instrumentation（第二階段，僅在需要時）

黑箱差分若無法拆開 H1/H2，再 patch 一份獨立 build（不動現有 harness binary）：

- 計時點：graph build、graph compute、sampler；per-op-type 聚合（mul_mat、flash_attn、rms_norm、rope、glu/silu、add、get_rows、softmax 等），同時記每 token 次數。
- Threadpool wait/barrier 時間與次數。
- 全部聚合在記憶體、結束才印出；不做 per-token IO。先量空 timer overhead 並扣除。
- Flag 控制，關閉時行為與原版一致；以固定 prompt greedy 輸出逐 token 比對驗證未改語意。

## 控制條件

- 機器空閒才量：Wine 排程或其他高負載工作運行中不執行；量測前記錄當下負載。
- 同一電源/散熱條件；warmup 後才計；repetitions 至少 3–5，報 median 與 stddev。
- 主要單位 **秒/token**，附 tok/s；A/B 交錯跑以抵消 drift，不把 drift 誤讀成改善。
- 固定 prompt 與 token ids；client 段用 greedy/固定 seed。

## 決策門檻（提案值，量完可修）

- dispatch + graph build + 同步 ≥ 15% 秒/token → whole-token capture、kernel fusion、threadpool 改造值得做。
- mul_mat ≥ 70% 且有效 GB/s 接近 copy ceiling → 主攻 weight layout repack、quantization、batching/speculation，不打 dispatch。
- depth 斜率使 attention 在 4k context 佔比過高 → KV layout、flash-attn、shape bucket 優先。
- sampling ≥ 5% → sampler/logits 路徑（例如減少 logits 全量處理）列入。

## 產出

結果表：每 cell 的秒/token（median ± stddev）、分段佔比、有效 GB/s、擬合斜率/截距，以及依決策門檻選出的下一個優化 idiom。原始 JSONL 與指令一併保存，可重跑驗證。
