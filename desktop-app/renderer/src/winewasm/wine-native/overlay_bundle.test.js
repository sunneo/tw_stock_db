'use strict';
// §2.346 overlay_bundle unit test：node overlay_bundle.test.js
const assert = require('assert');
const { encodeOverlayBundle, decodeOverlayBundle, normalizePath, importOverlayToCow, collectOverlayFromCow } = require('./overlay_bundle.js');
let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('ok -', name); };
const u8 = (s) => new TextEncoder().encode(s);
const str = (b) => new TextDecoder().decode(b);

t('round-trip：變更檔＋whiteout 內容/排序/totalBytes', () => {
  const b = encodeOverlayBundle(
    [{ path: 'save/hero.drv', bytes: u8('HERO') }, { path: 'diablo.ini', bytes: u8('[x]') }],
    ['old.tmp', 'save/gone.drv']);
  assert.strictEqual(b.v, 1); assert.strictEqual(b.totalBytes, 7);
  assert.deepStrictEqual(b.files.map((f) => f.path), ['diablo.ini', 'save/hero.drv']);
  const d = decodeOverlayBundle(JSON.parse(JSON.stringify(b)));
  assert.strictEqual(str(d.files[1].bytes), 'HERO');
  assert.deepStrictEqual(d.whiteouts, ['old.tmp', 'save/gone.drv']);
});

t('刪後重建：同路徑 file 勝 whiteout；rename＝whiteout 舊＋file 新', () => {
  const b = encodeOverlayBundle([{ path: 'a.txt', bytes: u8('new') }, { path: 'b.txt', bytes: u8('renamed') }], ['a.txt', 'c.txt']);
  assert.deepStrictEqual(b.whiteouts, ['c.txt']);
  assert.deepStrictEqual(decodeOverlayBundle(b).files.map((f) => f.path), ['a.txt', 'b.txt']);
});

t('路徑正規化：反斜線/重複斜線/./ 收斂，同路徑後者勝', () => {
  assert.strictEqual(normalizePath('save\\sub//./hero.drv'), 'save/sub/hero.drv');
  const b = encodeOverlayBundle([{ path: 'a.txt', bytes: u8('1') }, { path: './a.txt', bytes: u8('22') }], []);
  assert.strictEqual(b.files.length, 1); assert.strictEqual(b.files[0].size, 2);
});

t('非法路徑拒絕：..、絕對、磁碟、空', () => {
  for (const p of ['../x', 'a/../../x', '/etc/x', 'C:/x', '', '.']) assert.throws(() => normalizePath(p), /overlay bundle/);
  assert.throws(() => decodeOverlayBundle({ v: 1, files: [{ path: '../x', size: 0, b64: '' }], whiteouts: [] }), /overlay bundle/);
});

t('二進位全 byte 值 round-trip（非 UTF-8）', () => {
  const bytes = new Uint8Array(256).map((_, i) => i);
  const d = decodeOverlayBundle(encodeOverlayBundle([{ path: 'bin.dat', bytes }], []));
  assert.deepStrictEqual([...d.files[0].bytes], [...bytes]);
});

t('空 bundle 合法', () => {
  const d = decodeOverlayBundle(encodeOverlayBundle([], []));
  assert.deepStrictEqual(d, { files: [], whiteouts: [], totalBytes: 0 });
});

t('上限：單檔/總量/檔案數/whiteout 數超限拒絕（encode 與 decode）', () => {
  const lim = { maxFiles: 1, maxFileBytes: 3, maxTotalBytes: 4, maxWhiteouts: 1 };
  assert.throws(() => encodeOverlayBundle([{ path: 'a', bytes: u8('1234') }], [], lim), /單檔/);
  assert.throws(() => encodeOverlayBundle([{ path: 'a', bytes: u8('123') }, { path: 'b', bytes: u8('12') }], [], lim), /檔案數|總大小/);
  assert.throws(() => encodeOverlayBundle([], ['a', 'b'], lim), /whiteout/);
  const b = encodeOverlayBundle([{ path: 'a', bytes: u8('123') }], []);
  assert.throws(() => decodeOverlayBundle(b, { maxTotalBytes: 2 }), /總大小/);
});

t('竄改拒絕：版本/size/totalBytes/base64 不符', () => {
  const b = encodeOverlayBundle([{ path: 'a', bytes: u8('xy') }], []);
  assert.throws(() => decodeOverlayBundle({ ...b, v: 2 }), /版本/);
  assert.throws(() => decodeOverlayBundle({ ...b, totalBytes: 99 }), /totalBytes/);
  assert.throws(() => decodeOverlayBundle({ v: 1, files: [{ path: 'a', size: 5, b64: b.files[0].b64 }], whiteouts: [] }), /size/);
  assert.throws(() => decodeOverlayBundle({ v: 1, files: [{ path: 'a', size: 1, b64: '!!' }], whiteouts: [] }), /base64/);
});

// §2.347 COW helper 用的記憶體 fake fs（mkdirSync/writeFileSync/readdirSync/statSync/readFileSync）
function fakeFs() {
  const files = new Map(); const dirs = new Set(['/cow']);
  return {
    files,
    mkdirSync(p) { const parts = p.split('/'); let cur = ''; for (const x of parts) { if (!x) continue; cur += '/' + x; dirs.add(cur); } },
    writeFileSync(p, b) { files.set(p, new Uint8Array(b)); },
    readFileSync(p) { if (!files.has(p)) throw new Error('ENOENT ' + p); return Buffer.from(files.get(p)); },
    readdirSync(p) {
      if (!dirs.has(p)) throw new Error('ENOENT ' + p);
      const out = new Set();
      for (const k of [...files.keys(), ...dirs]) if (k.startsWith(p + '/')) out.add(k.slice(p.length + 1).split('/')[0]);
      return [...out];
    },
    statSync(p) {
      if (dirs.has(p)) return { isDirectory: () => true };
      if (files.has(p)) return { isDirectory: () => false };
      throw new Error('ENOENT ' + p);
    },
  };
}

t('§2.347 import：變更檔寫入 COW（含子目錄）、whiteouts 併入、file 勝 whiteout', () => {
  const fs = fakeFs(); const wo = new Set(['diablo.ini']);
  const b = encodeOverlayBundle([{ path: 'save/hero.drv', bytes: u8('HERO') }, { path: 'diablo.ini', bytes: u8('[x]') }], ['old.tmp']);
  const s = importOverlayToCow(fs, '/cow', b, wo);
  assert.deepStrictEqual(s, { files: 2, whiteouts: 1, totalBytes: 7 });
  assert.strictEqual(str(fs.files.get('/cow/save/hero.drv')), 'HERO');
  assert.deepStrictEqual([...wo].sort(), ['old.tmp']);
  assert.throws(() => importOverlayToCow(fs, '/cow', { v: 9, files: [], whiteouts: [] }, wo), /版本/);
});

t('§2.347 collect：只收變更/新增，COW 未改副本與原樹相同者跳過', () => {
  const fs = fakeFs();
  fs.mkdirSync('/cow/save');
  fs.writeFileSync('/cow/diablo.exe', u8('EXE'));           // COW 複製未改
  fs.writeFileSync('/cow/diablo.ini', u8('[changed]'));     // 已改
  fs.writeFileSync('/cow/save/hero.drv', u8('HERO'));      // 新增
  const tree = { 'diablo.exe': u8('EXE'), 'diablo.ini': u8('[orig]') };
  const b = collectOverlayFromCow(fs, '/cow', tree, new Set(['gone.tmp']));
  assert.deepStrictEqual(b.files.map((f) => f.path), ['diablo.ini', 'save/hero.drv']);
  assert.deepStrictEqual(b.whiteouts, ['gone.tmp']);
});

t('§2.347 round-trip：collect 後 import 到新 COW 內容一致；空 COW 目錄不 throw', () => {
  const fs1 = fakeFs();
  fs1.writeFileSync('/cow/a.txt', u8('A'));
  const b = collectOverlayFromCow(fs1, '/cow', {}, new Set(['b.txt']));
  const fs2 = fakeFs(); const wo = new Set();
  importOverlayToCow(fs2, '/cow', JSON.parse(JSON.stringify(b)), wo);
  assert.strictEqual(str(fs2.files.get('/cow/a.txt')), 'A');
  assert.deepStrictEqual([...wo], ['b.txt']);
  const empty = collectOverlayFromCow(fakeFs(), '/nope', {}, null);
  assert.deepStrictEqual(empty.files, []);
});

console.log(passed + ' passed');
