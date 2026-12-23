'use strict';
// node shim_remote.test.js
const assert = require('assert');
const crypto = require('crypto');
const { loadRemoteShims } = require('./shim_remote.js');
const { injectHostShims } = require('./host_shims.js');
if (typeof global.Response !== 'function') global.Response = class { constructor(b) { this.b = b; } async arrayBuffer() { return this.b.buffer.slice(this.b.byteOffset, this.b.byteOffset + this.b.length); } };

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
const NEW = new Uint8Array(Buffer.from('MZ new shim'));
const entry = (extra) => Object.assign({ path: 'ddraw-x.dll', size: NEW.length, md5: md5(NEW), sha256: sha(NEW), rev: 2 }, extra);
const shims = { 'ddraw.dll': { md5: 'old', rev: 1 } };
const storage = () => { const m = new Map(); return { open: async () => ({ match: async (u) => m.get(u), put: async (u, r) => { m.set(u, r); } }) }; };
const server = (files, log) => async (url) => {
  const rel = url.split('?')[0].replace('http://x/', ''); log.push(rel);
  if (!(rel in files)) return { ok: false, status: 404 };
  const b = Buffer.from(files[rel]);
  return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
};
const run = (files, store, log = [], extra) => loadRemoteShims(Object.assign({ base: 'http://x/', shims, fetchImpl: server(files, log), cacheStorage: store, manifestMs: 200, fileMs: 200 }, extra));
const manifest = (f) => JSON.stringify({ schema: 1, files: f });

(async () => {
  let n = 0;
  const good = { 'manifest.json': manifest({ 'ddraw.dll': entry() }), 'ddraw-x.dll': NEW };
  const st = storage();
  let r = await run(good, st);
  assert.deepStrictEqual(Buffer.from(r.files['ddraw.dll']), Buffer.from(NEW)); n++;
  // 離線：上次的清單與檔案仍可用
  r = await run({}, st);
  assert.ok(r.files['ddraw.dll'] && /快取/.test(r.notes[0])); n++;
  // 離線且沒快取：空的，不丟例外
  r = await run({}, storage());
  assert.deepStrictEqual(Object.keys(r.files), []); n++;
  // 版次沒比內嵌新：不下載
  const log = [];
  r = await run({ 'manifest.json': manifest({ 'ddraw.dll': entry({ rev: 1 }) }) }, storage(), log);
  assert.deepStrictEqual(Object.keys(r.files), []); assert.deepStrictEqual(log, ['manifest.json']); n++;
  // 檢查碼不符：退回內嵌
  r = await run({ 'manifest.json': manifest({ 'ddraw.dll': entry({ sha256: '00' }) }), 'ddraw-x.dll': NEW }, storage());
  assert.deepStrictEqual(Object.keys(r.files), []); n++;
  // 宿主看不懂的介面版本、危險路徑
  r = await run({ 'manifest.json': manifest({ 'ddraw.dll': entry({ abi: 2 }), 'glide3x.dll': entry({ path: '../a.dll' }) }) }, storage());
  assert.deepStrictEqual(Object.keys(r.files), []); n++;
  // 伺服端不回應：逾時後放行
  r = await loadRemoteShims({ base: 'http://x/', shims, fetchImpl: () => new Promise(() => {}), cacheStorage: storage(), manifestMs: 50 });
  assert.deepStrictEqual(Object.keys(r.files), []); n++;
  // 注入時遠端版本蓋過內嵌
  const inj = injectHostShims({}, undefined, { remote: { 'ddraw.dll': NEW } });
  assert.strictEqual(inj.files['ddraw.dll'], NEW); n++;
  console.log('shim_remote.test OK', n);
})().catch((e) => { console.error(e); process.exit(1); });
