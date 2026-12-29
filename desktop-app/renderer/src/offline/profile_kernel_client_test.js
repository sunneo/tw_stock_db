// node renderer/src/offline/profile_kernel_client_test.js
// profile_kernel_client.js 接線測試：flag 關 differential（行為不變）、
// flag 開 merged 預設 / fallback base / 雙缺退 legacy、singleLoad、計數。
'use strict';
const assert = require('assert');
const C = require('./profile_kernel_client.js');

let ok = 0;
function t(name, fn) { fn(); ok++; console.log('ok - ' + name); }

// fixture 對應 profile v2（merged kernel 里程碑 1 產出形狀，hash 為實檔值）
const prof2 = {
  version: 2, threadCap: 4, prio: -1,
  kernel: {
    default: { kernel: 'merged_v2-IQ4_XS', modelFile: 'lora/merged_v2-IQ4_XS.gguf', sha256: 'ff78afe7494a6b5aa4487f397d84fda08b00c315662bc8642a72078ff265bc19' },
    fallback: { kernel: 'base-IQ4_XS', modelFile: 'models/Qwen_Qwen3-0.6B-IQ4_XS.gguf', sha256: '87c112e51ae42471c51081e9ea35c7ec57d6b93d72d857affbc84790eda31341' },
  },
  decode: {
    quant: 'IQ4_XS', threads: 4, cpuMask: '0x55', cpuStrict: 1, poll: 100,
    faBelowDepth: 1, fa0FromDepth: 512,
    kernel: 'merged_v2-IQ4_XS', modelFile: 'lora/merged_v2-IQ4_XS.gguf',
    modelSha256: 'ff78afe7494a6b5aa4487f397d84fda08b00c315662bc8642a72078ff265bc19',
    fallbackKernel: 'base-IQ4_XS', fallbackModelFile: 'models/Qwen_Qwen3-0.6B-IQ4_XS.gguf',
    fallbackModelSha256: '87c112e51ae42471c51081e9ea35c7ec57d6b93d72d857affbc84790eda31341',
  },
  prefill: {
    quant: 'Q4_K_M', threads: 4, ubatch: 256, fa: 1,
    kernel: 'merged_v2-Q4_K_M', modelFile: 'lora/merged_v2-Q4_K_M.gguf',
    modelSha256: 'b1540948c6b79d81f338a7b55692483330475f634e28707bc4d95d7854cc0d71',
    fallbackKernel: 'base-Q4_K_M', fallbackModelFile: 'models/Qwen_Qwen3-0.6B-Q4_K_M.gguf',
    fallbackModelSha256: '9acfc1e001311f34b4252001b626f2e466d592a42065f66571bff3790d4e1b14',
  },
};
const okCheck = (cand) => ({ exists: true, sha256: cand.sha256 });
const legacyObj = { model: 'onnx-q8-legacy' };
const legacySelect = () => legacyObj;

t('flag 關：differential——回 legacy 原物件，不讀 profile、不呼叫 kernelCheck', () => {
  let checks = 0;
  const trapProfile = new Proxy({}, { get() { throw new Error('profile 不該被讀'); } });
  const c = C.createProfileKernelClient({
    flags: {}, profile: trapProfile,
    kernelCheck: () => { checks++; return true; }, legacySelect,
  });
  const r = c.select({ batchTokens: 1, seqLen: 0 });
  assert.strictEqual(r.source, 'legacy');
  assert.strictEqual(r.reason, 'flag-off');
  assert.strictEqual(r.legacy, legacyObj); // 同一參考，行為與接線前相同
  assert.strictEqual(checks, 0);
  const s = c.stats();
  assert.strictEqual(s.legacyRuns, 1);
  assert.strictEqual(s.kernelSelections, 0);
});

t('flag 開：decode 預設 merged_v2-IQ4_XS 且 verified', () => {
  const c = C.createProfileKernelClient({
    flags: { profileSelect: true }, profile: prof2, kernelCheck: okCheck, legacySelect,
  });
  const r = c.select({ batchTokens: 1, seqLen: 2048 });
  assert.strictEqual(r.source, 'profile');
  assert.strictEqual(r.kernel, 'merged_v2-IQ4_XS');
  assert.strictEqual(r.modelFile, 'lora/merged_v2-IQ4_XS.gguf');
  assert.strictEqual(r.kernelVerified, true);
  assert.strictEqual(r.verifyBeforeLoad, false);
  assert.strictEqual(r.kernelFallback, false);
  assert.strictEqual(r.fa, 0); // depth 2048 fa 關，profile 量測判定
  assert.strictEqual(r.threads, 4);
});

t('flag 開：merged 缺檔 / hash 不符 → base fallback 並計數', () => {
  const missing = C.createProfileKernelClient({
    flags: { profileSelect: true }, profile: prof2, legacySelect,
    kernelCheck: (cand) => cand.kernel.startsWith('merged') ? false : okCheck(cand),
  });
  const r1 = missing.select({ batchTokens: 1, seqLen: 0 });
  assert.strictEqual(r1.source, 'profile');
  assert.strictEqual(r1.kernel, 'base-IQ4_XS');
  assert.strictEqual(r1.kernelFallbackReason, 'missing');
  assert.strictEqual(missing.stats().kernelMissing, 1);

  const badHash = C.createProfileKernelClient({
    flags: { profileSelect: true }, profile: prof2, legacySelect,
    kernelCheck: (cand) => cand.kernel.startsWith('merged')
      ? { exists: true, sha256: 'f'.repeat(64) } : okCheck(cand),
  });
  const r2 = badHash.select({ batchTokens: 1, seqLen: 0 });
  assert.strictEqual(r2.kernel, 'base-IQ4_XS');
  assert.strictEqual(r2.kernelFallbackReason, 'hash-mismatch');
  assert.strictEqual(badHash.stats().kernelHashMismatch, 1);
});

t('flag 開：雙缺 / profile guard / v1 無 kernel → 退 legacy，不硬載', () => {
  const none = C.createProfileKernelClient({
    flags: { profileSelect: true }, profile: prof2, legacySelect, kernelCheck: () => false,
  });
  const r1 = none.select({ batchTokens: 1, seqLen: 0 });
  assert.strictEqual(r1.source, 'legacy');
  assert.strictEqual(r1.reason, 'kernel-unavailable');
  assert.strictEqual(r1.legacy, legacyObj);
  assert.strictEqual(none.stats().kernelUnavailable, 1);

  const guard = C.createProfileKernelClient({
    flags: { profileSelect: true }, legacySelect, kernelCheck: okCheck,
    profile: { version: 2, threadCap: 4, decode: { quant: 'IQ4_XS', threads: 8 } },
  });
  assert.strictEqual(guard.select({ seqLen: 0 }).reason, 'profile-guard');

  const v1 = C.createProfileKernelClient({
    flags: { profileSelect: true }, legacySelect, kernelCheck: okCheck,
    profile: { version: 1, threadCap: 4, decode: { quant: 'IQ4_XS', threads: 4 } },
  });
  const r3 = v1.select({ seqLen: 0 });
  assert.strictEqual(r3.source, 'legacy');
  assert.strictEqual(r3.reason, 'profile-no-kernel');
});

t('singleLoad：prefill 用 prefill 參數 + decode kernel；關閉則用 prefill kernel', () => {
  const c = C.createProfileKernelClient({
    flags: { profileSelect: true }, profile: prof2, kernelCheck: okCheck, legacySelect,
  });
  const r = c.select({ batchTokens: 512, seqLen: 512 });
  assert.strictEqual(r.phase, 'prefill');
  assert.strictEqual(r.ubatch, 256);
  assert.strictEqual(r.kernel, 'merged_v2-IQ4_XS');
  assert.strictEqual(r.kernelPhase, 'decode');

  const reload = C.createProfileKernelClient({
    flags: { profileSelect: true }, profile: prof2, kernelCheck: okCheck,
    legacySelect, singleLoad: false,
  });
  const r2 = reload.select({ batchTokens: 512, seqLen: 512 });
  assert.strictEqual(r2.kernel, 'merged_v2-Q4_K_M');
  assert.strictEqual(r2.kernelPhase, 'prefill');
  assert.strictEqual(r2.quant, 'Q4_K_M');
});

t('沒給 kernelCheck：回 merged 但 verifyBeforeLoad=true，不假裝驗過', () => {
  const c = C.createProfileKernelClient({
    flags: { profileSelect: true }, profile: prof2, legacySelect,
  });
  const r = c.select({ batchTokens: 1, seqLen: 0 });
  assert.strictEqual(r.kernel, 'merged_v2-IQ4_XS');
  assert.strictEqual(r.kernelVerified, false);
  assert.strictEqual(r.verifyBeforeLoad, true);
});

console.log('profile_kernel_client_test: ' + ok + ' ok');
