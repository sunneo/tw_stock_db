'use strict';
// MOSS-TTS-Nano 的選用 GPU 管線（設定 mossGpu，預設關；DESIGN.webgpu-cuda.md §7.11、§7.12、§7.14）。
// 把 moss_worker.js 的 runners（prefill／decode／sample）換成 cudaweb 的 WebGPU 版：全域解碼一步（moss_decoder＋moss_gpu）與整幀取樣（moss_sampling＋moss_local）。
// codec 解碼仍走 ORT（卷積 GPU 版已驗證，但整圖還在 CPU 解釋器，比 wasm 慢，不接）。
// 預填以逐列 decodeStep 代替 prefill 圖（與驗證頁相同，已對 ORT 通過）。
// 用批次版（moss_gpu_batch.js）：沒有 WebGPU、裝置遺失、顯示卡回報錯誤就丟錯，呼叫端退回 ORT wasm 路徑；診斷（耗時、退回原因）寫在 info。
// 注意：這個檔案由 scripts/embed-code-ui.js 連同 gpu/ 底下的模組一起嵌進 MOSS worker，所以只能 require 那份清單裡的檔案。
const MD = require('../gpu/moss_decoder.js');
const MS = require('../gpu/moss_sampling.js');
const ML = require('../gpu/moss_local.js');
const MB = require('../gpu/moss_gpu_batch.js');
const nn = require('../gpu/nn_ops.js');

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// 探測 WebGPU（要有 adapter 才算可用）。回 { ok, reason }
async function probe(nav) {
  try {
    if (!nav || !nav.gpu) return { ok: false, reason: '沒有 WebGPU（navigator.gpu 不存在）' };
    const ad = await nav.gpu.requestAdapter();
    if (!ad) return { ok: false, reason: '沒有可用的 WebGPU adapter' };
    return { ok: true, reason: '' };
  } catch (e) { return { ok: false, reason: 'WebGPU 探測失敗：' + String((e && e.message) || e) }; }
}

// 載入權重（一次；之後重用）。deps：{ navigator, fetchBytes(name)→Promise<Uint8Array>, tts: { global, globalData, local, localData }（檔名） }
async function load(deps) {
  const t0 = now(), nav = deps.navigator, p = await probe(nav);
  if (!p.ok) throw new Error(p.reason);
  const f = deps.tts, gOnnx = await deps.fetchBytes(f.global), gData = await deps.fetchBytes(f.globalData), lOnnx = await deps.fetchBytes(f.local), lData = await deps.fetchBytes(f.localData);
  const gModel = MD.loadMossDecodeStep(gOnnx, { [f.globalData]: gData });
  const lModel = ML.loadMossLocal(lOnnx, { [f.localData]: lData });
  const g = await nn.getDevice(nav);
  if (!g.dev) throw new Error(g.reason);
  return { gModel, lModel, dev: g.dev, decoder: null, decoderLen: 0, sampler: null, loadMs: Math.round(now() - t0) };
}

// 顯示卡回報的錯誤（記憶體不足、指令不合法）不會讓呼叫丟例外，結果只會是零：包起來查一次，有錯就丟，呼叫端退回 wasm
async function guarded(dev, where, fn) {
  if (!dev.pushErrorScope) return fn();
  dev.pushErrorScope('out-of-memory'); dev.pushErrorScope('validation');
  let out, failure = null;
  try { out = await fn(); } catch (e) { failure = e; }
  const invalid = await dev.popErrorScope(), oom = await dev.popErrorScope();
  if (failure) throw failure;
  const bad = oom || invalid;
  if (bad) throw new Error('GPU 錯誤（' + where + '）：' + bad.message);
  return out;
}
// 前文快取多留的列數（生成上限 375 幀）
const EXTRA_ROWS = 400;

// 回 { runners, info }：runners 介面同 moss_core.generate 要的 { prefill, decode, sample }。
// onPrefill(已讀列數, 總列數)：預填時回報進度。
function makeRunners(state, M, onPrefill) {
  const { gModel, lModel, dev } = state, info = { tiers: {}, ms: { prefill: 0, decode: 0, sample: 0 } };
  const runners = {
    prefill: async (ids, rows) => {
      const t0 = now();
      const hidden = await guarded(dev, 'prefill', async () => {
        if (!state.decoder || state.decoderLen < rows + EXTRA_ROWS) {
          if (state.decoder) state.decoder.destroy();
          state.decoderLen = rows + EXTRA_ROWS;
          state.decoder = MB.createDecoder(dev, gModel, state.decoderLen);
        }
        if (!state.sampler) state.sampler = MB.createSampler(dev, lModel);
        return state.decoder.prefill(ids, rows, onPrefill);
      });
      info.ms.prefill += now() - t0;
      return { hidden, past: null };
    },
    decode: async (row, len) => {
      const t0 = now(); const hidden = await state.decoder.step(row, len, true); info.ms.decode += now() - t0;
      return { hidden, past: null };
    },
    sample: async (hidden, seen, u1, u2) => {
      const t0 = now(); const s = await state.sampler.sampleFrame(hidden, seen, u1[0], u2); info.ms.sample += now() - t0;
      return { cont: s.shouldContinue === 1, frame: s.frameTokenIds };
    },
  };
  return { runners, info };
}

module.exports = { probe, load, makeRunners };
