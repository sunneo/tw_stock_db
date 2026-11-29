// gpgpu-patch.js 的單元測試：無補丁用原檔、有補丁且基準相符用補丁、基準不符丟錯、補丁檔缺失丟錯。
// 只用系統暫存資料夾的假資料，測完刪除。用法：node scripts/gpgpu-patch.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolvePatched, patchStatus, sha256File } = require('./gpgpu-patch.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gpgpu-patch-'));
try {
  const gpgpu = path.join(tmp, 'gpgpu');
  const patches = path.join(tmp, 'gpgpu-patches');
  fs.mkdirSync(path.join(gpgpu, 'ops'), { recursive: true });
  fs.mkdirSync(path.join(patches, 'ops'), { recursive: true });
  const upstream = path.join(gpgpu, 'ops', 'nn_ops.js');
  fs.writeFileSync(upstream, 'upstream v1\n', 'utf8');
  const other = path.join(gpgpu, 'ops', 'other.js');
  fs.writeFileSync(other, 'other\n', 'utf8');
  const writeManifest = (patches_) => fs.writeFileSync(path.join(patches, 'manifest.json'), JSON.stringify({ patches: patches_ }), 'utf8');

  // 1) 沒有 manifest：用原檔
  assert.strictEqual(resolvePatched(gpgpu, patches, 'ops', 'nn_ops.js'), upstream, '無補丁應回原檔');

  // 2) 有補丁，基準相符：用補丁
  const overlay = path.join(patches, 'ops', 'nn_ops.js');
  fs.writeFileSync(overlay, 'patched\n', 'utf8');
  writeManifest({ 'ops/nn_ops.js': { base: sha256File(upstream) } });
  assert.strictEqual(resolvePatched(gpgpu, patches, 'ops', 'nn_ops.js'), overlay, '基準相符應用補丁');
  // 沒有補丁的檔仍用原檔
  assert.strictEqual(resolvePatched(gpgpu, patches, 'ops', 'other.js'), other, '未覆蓋的檔案用原檔');

  // 3) 上游變了（基準不符）：必須丟錯，不靜默退回
  fs.writeFileSync(upstream, 'upstream v2\n', 'utf8');
  assert.throws(() => resolvePatched(gpgpu, patches, 'ops', 'nn_ops.js'), /基準不符/, '基準不符應丟錯');
  const st = patchStatus(gpgpu, patches);
  assert.deepStrictEqual(st, [{ key: 'ops/nn_ops.js', ok: false }], 'patchStatus 應回報不符');

  // 4) 補丁檔缺失：丟錯
  fs.writeFileSync(upstream, 'upstream v1\n', 'utf8');
  fs.unlinkSync(overlay);
  assert.throws(() => resolvePatched(gpgpu, patches, 'ops', 'nn_ops.js'), /補丁檔不存在/, '補丁檔缺失應丟錯');

  // 5) 上游檔不存在且無補丁：回 null
  assert.strictEqual(resolvePatched(gpgpu, patches, 'ops', 'nope.js'), null, '不存在的檔案回 null');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log('gpgpu-patch.test.js: OK（5 項：無補丁、基準相符、未覆蓋、基準不符丟錯、補丁檔缺失丟錯、不存在回 null）');
