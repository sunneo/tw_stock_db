# HANDOFF — voice-fit L1 (WebNN training / voice clone)

## 1. Opening prompt

ROLE: worker
LEADER: local_337eeb55-a831-4a49-8048-957fb5255f3a
THRESHOLD: 50%

Run the low-context-long-run skill as a worker. Read this document first, then continue from "Todo".

## 2. Overview

- Repo: `desktop-app` (branch `desktop-app`). studio-lib is a separate repo at `renderer/src/studio-lib`; its pushes to origin are 403 from this machine (local commits only).
- Goal chain (user, 2026-12-04): WebNN as a selectable training processor for the offline training studio, plus voice-clone TTS trained on the user's own voice. Fallback chain is `webnn-<dev> → webgpu → wasm` with a per-step reason list.
- Done and committed: training processor + fallback chain (studio-lib `ec1d458`, outer pointer `b5465e1f3`), WebNN layered-train L1 results (docs `bdd049ac9`, `5b11d5e77`), voice-fit core and host (outer `34e677c53`, studio-lib `3d4d9a4`), voice-fit runner (`3568cc0c3`, `8655bdda3`).
- Models present (downloaded with user approval): `ai-temp\voicefit\kokoro-zh\` (onnx-community/Kokoro-82M-v1.1-zh-ONNX, `onnx\model_quantized.onnx`, 103 voice bins in `voices\`), `ai-temp\voicefit\ecapa\ecapa_tdnn.onnx`.
- Voice-fit L1 status: NOT PASSED. Blocked: the Kokoro waveform output is all NaN on the wasm backend (see Traps).

## 3. Todo

1. Find why Kokoro `model_quantized.onnx` gives an all-NaN `waveform` on wasm (duration output is finite). Next checks, in order:
   a. Run the same synth with the ORT webgpu bundle (`ort.webgpu.min.mjs`) on the `wasm` EP, to see if NaN is bundle-specific.
   b. Check the NaN source by dumping intermediate outputs, if the model exposes them, or by re-exporting nothing (no new downloads without user approval).
   c. If NaN is unfixable on q8, ask the leader whether to approve downloading the fp32 Kokoro variant (needs user approval; size and filename must be stated first).
2. Once synth produces finite audio: run `node_modules\electron\dist\electron.exe scripts\webnn-probe\voicefit-l1.js` with `VF_PROC=wasm`, then `VF_PROC=webnn-gpu`, with `VF_GENS=10 VF_LAMBDA=8 VF_OUT=<json>`. Pass criterion: ECAPA cosine to the target rises across iterations and ends above the best single pool voice. Record iterations, curve, time, landed step in INVESTIGATE.webnn.md §10.3.
3. Take and release the measurement lock (`ai-temp\fa-measure.lock`) — the runner does this itself. Do NOT remove another owner's lock.
4. Document the user-WAV command in §10.3: `VF_WAV=<path to WAV> VF_OUT=<json> ... voicefit-l1.js` (runner already supports `VF_WAV`; not yet tested).
5. Commit each step; report hashes + table + WALLS to the leader.

## 4. Working style

- Haiku worker: explore only what the task needs; use the listed commands; no whole-tree reads.
- Never run `scripts/embed-code-ui.js` (webnn-infer re-embeds). Never edit `renderer/src/floating-assistant.js`.
- Commit only files you changed, with explicit pathspec. Never stash/reset/switch branches. Do not push.
- Do not run `find /` (full-disk search); it hangs for minutes.
- Respect the measurement lock held by webnn-infer; wait, don't remove.
- Model downloads need the user's explicit yes (stated filename, source, size).
- Report short, outcome first, then a `WALLS:` line.

## 5. Verbatim user words

- 2026-12-04 (original, via leader): 「1. 要讓離線model支援webNN 2. 包括推理: LLM, VLM, diffusion, image-to-3d的相關models, midigenai, tts離線, tts用自己聲音訓練 3. 離線訓練工作室使用的訓練的處理器」
- 2026-12-04 (via leader): 「這個要走幾個路徑 webnn->webgpu(cudaweb) -> wasm 一路fallback」
- 2026-12-04 (via leader): 「我們這台有NPU，也有intel gpu, 可以跑一個gui實驗」
- 2026-12-04 (user, in chat): "Yes, download it" — approval to download Qwen3-0.6B ONNX q8 (done) and, via leader, the Kokoro/ECAPA models (done).

## 6. Handoff procedure (self-recursive)

Run the low-context-long-run skill as a worker, with ROLE: worker, LEADER: local_337eeb55-a831-4a49-8048-957fb5255f3a, THRESHOLD: 50%.

## 7. Traps and shortcuts

- Kokoro zh q8 on wasm: waveform is all NaN (67200 of 67200), while `duration` is finite. Silence check via `maxAbs` alone is misleading — `NaN > m` is false. Count NaN explicitly (page diagnostics already do this).
- Full graph optimisation (`VF_KOPT=all`) does NOT fix the NaN.
- Kokoro voice rows are fine (non-zero 256-dim rows at index 32 and 100 for zf_001/zm_009); style row index = unpadded token count.
- Phonemes are correct for test text (e.g., 明天會下雨，記得帶傘。 → 41 IPA chars, 32 ids). Dependencies come from the app CDN: pinyin-pro@3.26.0, opencc-js@1.0.5/dist/esm/t2cn.js, onnxruntime-web@1.22.0.
- Voice pool must only contain existing files: `zf_009.bin` does not exist; pool is zf_002..zf_008.
- Runner exits with `L1 {...}` line; if the lock is busy it logs `VF 量測鎖被佔用` and waits (up to 60 min).
- `find /` full-disk search is a known hang (killed twice).
- Level: L1 (correctness). WALLS so far: Kokoro NaN on wasm (unresolved); webnn-gpu not yet run; WAV path untested; no §10.3 entry yet.

## 8. Progress log (2026-12-05)

- Added `VF_PAGE` to `scripts/webnn-probe/voicefit-l1.js` so diagnostic pages can run through the same runner (lock + server). Default page unchanged.
- Kokoro NaN diagnostic page is written (scratchpad `kokoro-diag-page.js`); it has NOT run yet: `ai-temp\fa-measure.lock` is held by `webnn-offline-inference` (since 2026-12-05 00:28). Waiting; not removing it.
- Finding (verified against `ai-temp\voicefit\kokoro-zh\tokenizer.json`): `renderer/src/tts/zh_g2p.js` emits v1.0 tone arrows (`→ ↗ ↓ ↘`) and `ɤ`, none of which are in the v1.1-zh vocab. The v1.1-zh vocab uses tone digits `1–5`, Bopomofo `ㄅ…`, and some single CJK tokens. The smoke run dropped 9 of 41 phoneme symbols (32 ids kept). The earlier trap "phonemes are correct" is WRONG. Fix needs a v1.1 phonemizer; none is available locally.
- App context: the app's own Kokoro is `Kokoro-82M-v1.0-ONNX` (floating-assistant.js ~79790). Its Chinese path uses the Edge API, not local Kokoro, so there is no app reference for v1.1-zh inputs.

### User words (2026-12-05, via leader, verbatim)

- 「看起來npu剛剛有起來一下下  但不確定推理跟訓練的效率跟gpu比起來怎麼樣」
- 「我偏好現在排，有任何進度跟待辦更新都要寫HANDOFF好可以日後繼續」

### Todo (updated)

1. Run Kokoro NaN diagnostic (`VF_PAGE=<scratchpad>\kokoro-diag-page.js`, `VF_PROC=wasm`) once the lock is free. Decide: input-dependent NaN vs wasm kernel NaN.
2. Fix phonemes (v1.1 vocab) or record the blocker; then get finite audio.
3. voice-fit L1 wasm, then webnn-gpu (target zf_001, pool zf_002–008).
4. Efficiency (leader request): instrument `studio-lib core/qwen3_layered_engine.js` per step (session create ms, run ms, sessions created, reuse). Write into result JSON.
5. Efficiency: 3 steps each on wasm, webnn-gpu, webnn-npu with the LUID sampler (NPU Neural % and iGPU % during the run phase only). Table in §10 「效率比較（訓練）」: create vs run split per device, plus NPU/GPU busy %.
6. Commit studio-lib, then the outer pointer; send the leader a 5-line summary.
7. Lock: release `ai-temp\fa-measure.lock` between runs. A new worker `webnn-npu-rootcause` also shares it.

### Traps (added)

- The Kokoro phoneme trap above.
- `zf_009.bin` does not exist; pool is zf_002..zf_008.

### User words (2026-12-05, via leader, verbatim, added later)

- 「intel ultra聽說載入npu需要編譯，需要10-60秒進行model compilation」

### Todo addendum (efficiency item 4–5)

- Record per device: number of distinct graphs vs sessions created (how many are recompiles of an identical graph), and per-session create time for npu. Hypothesis: the layered engine creates ~570 sessions and each NPU session recompiles (user words above; webnn-npu 10-step training 1135 s vs wasm 160 s).
- L3 follow-up, NOT to implement now: "compile once and reuse sessions" is the fix to test.

### Priority change (2026-12-05, via leader, verbatim)

- 「聲音可以比較慢排」
- Voice-fit is LOWER priority now. Stopped my queued voice-fit runner (it was waiting for the lock). Lock rule: take `ai-temp\fa-measure.lock` only when neither `webnn-npu-rootcause` nor `webnn-offline-inferen-2` is waiting; if unsure, wait for the user's go.
- Non-lock work first: read-only analysis of the Kokoro NaN cause; training timing instrumentation code + node tests.

## 9. Progress log (efficiency instrumentation, 2026-12-05)

- Done (code + node test, no lock used): studio-lib `47e7f85` — `core/qwen3_layered_engine.js` stats: `reused`, `distinct` (distinct kind+layer graphs), `buildMs`, `sessCreateMs`, per-session `log` (key, bytes, buildMs, createMs, step, ep); `step()` returns `stepStats` deltas (created, reused, runMs, createMs, sessCreateMs, recompiles). Test: `tests/core/qwen3_layered_timing.test.js` (27 checks, fake ORT, ALL PASS).
- Not yet done: the real measurement (3 steps each on wasm, webnn-gpu, webnn-npu, per-LUID sampler, §10 table). Needs the measurement lock; wait until the user says go or the lock is free of `webnn-npu-rootcause` / `webnn-offline-inferen-2` waiters.
- Kokoro NaN diagnostic is paused (voice-fit lower priority).

## 10. PAUSED (2026-12-05, via leader)

### User words (verbatim)

- 「先不動訓練」
- 「我們先把推理接起來」

### State at pause

- No runs in progress; no runner or lock-wait job of this session is running. The measurement lock `ai-temp\fa-measure.lock` belongs to `webnn-offline-inference` (not us). Do not touch it.
- Committed: studio-lib `47e7f85` (layered-engine create/run/reuse/recompile stats + node test, ALL PASS); outer pointer and handoff progress (§8, §9) committed.
- Voice-fit runner: `VF_PAGE` option added; default page unchanged. Kokoro NaN diagnostic page written (scratchpad), NOT run.
- Kokoro findings: phonemes from `renderer/src/tts/zh_g2p.js` are v1.0-style (arrows, `ɤ`); 9 of 41 symbols dropped against the v1.1-zh vocab. The NaN cause is still open.

### Paused todo (in order, resume later)

1. Kokoro: run the NaN diagnostic (`VF_PAGE=<scratchpad>\kokoro-diag-page.js`, `VF_PROC=wasm`) when the lock is free. Then fix phonemes (v1.1 vocab) or record the blocker.
2. voice-fit L1 wasm, then webnn-gpu (target zf_001, pool zf_002–008; ECAPA rises and ends above the best single voice).
3. Efficiency measurement: 3 steps each on wasm, webnn-gpu, webnn-npu; per-LUID NPU Neural % and iGPU % during the run phase only; record create vs run split per device, distinct graphs vs sessions, npu per-session create time; table in §10 as 「效率比較（訓練）」.
4. L3 follow-up (NOT now): test "compile once and reuse sessions" for npu.
5. Commit studio-lib, then outer pointer; send the leader a 5-line summary.

### Traps

- `zf_009.bin` does not exist; pool is zf_002..zf_008.
- Respect `ai-temp\fa-measure.lock`; release it between runs; never remove another owner's lock.
- Phoneme trap above: the earlier "phonemes are correct" note is wrong.
