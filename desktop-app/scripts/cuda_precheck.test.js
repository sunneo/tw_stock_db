// CUDA 預檢（local-proxy.js 的 cudaVerdictFromSmi）單元測試：用假的 nvidia-smi 輸出，不呼叫真的 nvidia-smi。
// 執行：node scripts/cuda_precheck.test.js
const assert = require("assert");
const path = require("path");
const { cudaVerdictFromSmi, CUDA_PRECHECK } = require(path.join(__dirname, "..", "local-proxy.js"));

const HDR = "name, compute_cap, driver_version";
const cases = [
  {
    name: "new card + new driver → CUDA ok",
    err: null,
    out: `${HDR}\nNVIDIA GeForce RTX 4070, 8.9, 581.15\n`,
    expect: { ok: true, reason: "ok" },
  },
  {
    name: "old card (Maxwell 5.2) → compute-cap-too-old",
    err: null,
    out: `${HDR}\nNVIDIA GeForce GTX 960, 5.2, 581.15\n`,
    expect: { ok: false, reason: "compute-cap-too-old" },
  },
  {
    name: "old driver (528.02) → driver-too-old",
    err: null,
    out: `${HDR}\nNVIDIA GeForce RTX 4070, 8.9, 528.02\n`,
    expect: { ok: false, reason: "driver-too-old" },
  },
  {
    name: "nvidia-smi missing (ENOENT) → nvidia-smi-missing-or-failed",
    err: Object.assign(new Error("spawn nvidia-smi ENOENT"), { code: "ENOENT" }),
    out: "",
    expect: { ok: false, reason: "nvidia-smi-missing-or-failed" },
  },
  {
    name: "nvidia-smi prints only the header → no-nvidia-gpu",
    err: null,
    out: `${HDR}\n`,
    expect: { ok: false, reason: "no-nvidia-gpu" },
  },
  {
    name: "compute_cap not a number → unknown-compute-cap",
    err: null,
    out: `${HDR}\nNVIDIA Something, [N/A], 581.15\n`,
    expect: { ok: false, reason: "unknown-compute-cap" },
  },
  {
    name: "CRLF line endings are accepted",
    err: null,
    out: `${HDR}\r\nNVIDIA GeForce RTX 3060, 8.6, 582.00\r\n`,
    expect: { ok: true, reason: "ok" },
  },
];

let fail = 0;
for (const c of cases) {
  const v = cudaVerdictFromSmi(c.err, c.out);
  try {
    assert.strictEqual(v.ok, c.expect.ok, "ok");
    assert.strictEqual(v.reason, c.expect.reason, "reason");
    console.log("PASS", c.name, "→", v.reason);
  } catch (e) {
    fail++;
    console.log("FAIL", c.name, "got", JSON.stringify(v), e.message);
  }
}

// 門檻常數本身也要有值（避免被改成 undefined 而全部誤判通過）
try {
  assert.ok(CUDA_PRECHECK.minDriverMajor >= 580);
  assert.ok(CUDA_PRECHECK.minComputeCap >= 7.5);
  console.log("PASS thresholds", JSON.stringify(CUDA_PRECHECK));
} catch (e) { fail++; console.log("FAIL thresholds", e.message); }

if (fail) { console.log(`\n${fail} FAILED`); process.exit(1); }
console.log("\nall cuda precheck tests passed");
