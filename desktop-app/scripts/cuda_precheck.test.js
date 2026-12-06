// CUDA 預檢（local-proxy.js 的 cudaVerdictFromSmi）單元測試：用假的 nvidia-smi 輸出，不呼叫真的 nvidia-smi。
// 執行：node scripts/cuda_precheck.test.js
// 輸入：q＝name,driver_version 查詢的結果；c＝compute_cap 查詢的結果（舊驅動可能整個失敗）。
const assert = require("assert");
const path = require("path");
const { cudaVerdictFromSmi, CUDA_PRECHECK } = require(path.join(__dirname, "..", "local-proxy.js"));

const QH = "name, driver_version";
const ok = (stdout) => ({ err: null, stdout });
const fail = (code) => ({ err: Object.assign(new Error("exit " + code), { code }), stdout: "" });
const ENOENT = () => fail("ENOENT");
const CAPH = "compute_cap\n";
const cases = [
  {
    name: "new card + new driver → CUDA ok",
    q: ok(`${QH}\nNVIDIA GeForce RTX 4070, 581.15\n`), c: ok(`${CAPH}8.9\n`),
    expect: { ok: true, reason: "ok" },
  },
  {
    name: "Kepler GT 720, driver 475.14, compute_cap field unsupported (c failed) → driver-too-old",
    q: ok(`${QH}\nNVIDIA GeForce GT 720, 475.14\n`), c: fail(2),
    expect: { ok: false, reason: "driver-too-old", gpuName: "NVIDIA GeForce GT 720", driver: "475.14", computeCap: null },
  },
  {
    name: "Kepler GT 720, driver 475.14, compute_cap readable (3.5) → still driver-too-old (driver checked first)",
    q: ok(`${QH}\nNVIDIA GeForce GT 720, 475.14\n`), c: ok(`${CAPH}3.5\n`),
    expect: { ok: false, reason: "driver-too-old" },
  },
  {
    name: "Maxwell GTX 960 (cc 5.2), new driver → compute-too-low",
    q: ok(`${QH}\nNVIDIA GeForce GTX 960, 581.15\n`), c: ok(`${CAPH}5.2\n`),
    expect: { ok: false, reason: "compute-too-low" },
  },
  {
    name: "old driver 528.02 → driver-too-old",
    q: ok(`${QH}\nNVIDIA GeForce RTX 4070, 528.02\n`), c: ok(`${CAPH}8.9\n`),
    expect: { ok: false, reason: "driver-too-old" },
  },
  {
    name: "nvidia-smi not found in any location (ENOENT) → nvidia-smi-not-found",
    q: ENOENT(), c: null,
    expect: { ok: false, reason: "nvidia-smi-not-found" },
  },
  {
    name: "nvidia-smi exits with an error (not ENOENT) → nvidia-smi-failed",
    q: fail(9), c: null,
    expect: { ok: false, reason: "nvidia-smi-failed" },
  },
  {
    name: "nvidia-smi prints only the header → no-nvidia-gpu",
    q: ok(`${QH}\n`), c: null,
    expect: { ok: false, reason: "no-nvidia-gpu" },
  },
  {
    name: "compute_cap is [N/A] with new driver → compute-cap-unknown",
    q: ok(`${QH}\nNVIDIA Something, 581.15\n`), c: ok(`${CAPH}[N/A]\n`),
    expect: { ok: false, reason: "compute-cap-unknown" },
  },
  {
    name: "CRLF line endings are accepted",
    q: ok(`${QH}\r\nNVIDIA GeForce RTX 3060, 582.00\r\n`), c: ok(`${CAPH}8.6\r\n`),
    expect: { ok: true, reason: "ok" },
  },
];

let failCount = 0;
for (const c of cases) {
  const v = cudaVerdictFromSmi(c.q, c.c);
  try {
    assert.strictEqual(v.ok, c.expect.ok, "ok");
    assert.strictEqual(v.reason, c.expect.reason, "reason");
    for (const k of ["gpuName", "driver", "computeCap"]) {
      if (k in c.expect) assert.deepStrictEqual(v[k], c.expect[k], k);
    }
    console.log("PASS", c.name, "→", v.reason);
  } catch (e) {
    failCount++;
    console.log("FAIL", c.name, "got", JSON.stringify(v), e.message);
  }
}

// 門檻常數本身也要有值（避免被改成 undefined 而全部誤判通過）
try {
  assert.ok(CUDA_PRECHECK.minDriverMajor >= 580);
  assert.ok(CUDA_PRECHECK.minComputeCap >= 7.5);
  console.log("PASS thresholds", JSON.stringify(CUDA_PRECHECK));
} catch (e) { failCount++; console.log("FAIL thresholds", e.message); }

if (failCount) { console.log(`\n${failCount} FAILED`); process.exit(1); }
console.log("\nall cuda precheck tests passed");
