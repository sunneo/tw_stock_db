/* 音樂庫資料庫「分段匯出／逐行匯入／分段儲存」的單元測試（不需要瀏覽器）：node renderer/src/musiclib/musiclib_db_stream_test.js
 * 涵蓋：版式 2（jsonl）來回一致、每段字數上限、舊版版式 1 仍能匯入、行號與截斷報錯、版式太新報錯、
 * UTF-8 字元被切在段界、超長單筆、分段儲存（多批、還原、舊版單一字串相容、筆數不符報錯）。 */
'use strict';
var assert = require('assert');
var M = require('./musiclib_core.js');

var tests = [];
function t(name, fn) { tests.push({ name: name, fn: fn }); }

function rec(i, extra) {
  return Object.assign({ key: 'src1|D:\\m\\song' + i + '.mp3', sourceId: 'src1', path: 'D:\\m\\song' + i + '.mp3', name: 'song' + i + '.mp3', kind: 'mp3',
    category: 'audio', label: 'MP3', pending: false, status: 'ok', sizeBytes: 100 + i, mtimeMs: 500 + i, title: '歌曲 ' + i, album: null, durationSec: 5,
    lyricStatus: 'none', lyrics: null, melody: null, derivedFrom: null, derivedIndex: 0 }, extra || {});
}
function libOf(n, extra) {
  var recs = [];
  for (var i = 0; i < n; i++) recs.push(rec(i, extra ? extra(i) : null));
  return { sources: [{ id: 'src1', type: 'folder', label: '音樂', addedAt: 1, lastScanAt: 2 }], records: recs };
}
// 把整段文字切成 pull 函式：每次給一段（可指定每段字數），給完回傳 null
function pullOf(text, step) {
  var pos = 0, n = step || 7;
  return async function () { if (pos >= text.length) return null; var s = text.slice(pos, pos + n); pos += n; return s; };
}
// 把整份匯出（分段）收成一個字串，同時記下每段長度
function exportAll(lib, opts) {
  var it = M.dbLineIter(lib, opts), parts = [], lens = [], p;
  while ((p = it()) != null) { parts.push(p); lens.push(p.length); }
  return { text: parts.join(''), lens: lens };
}
// 讀出的 records 與來源是否與原本一致（忽略 exportedAt）
function assertSame(a, b) {
  assert.deepStrictEqual(a.sources, b.sources);
  assert.deepStrictEqual(a.records, b.records);
}
// 假的分段儲存 io：內容放在記憶體
function fakeChunkIo(legacyText) {
  var store = { chunks: null, legacy: legacyText || null, writes: 0 };
  return {
    store: store,
    read: async function () { return store.legacy; },
    readChunks: async function () { return store.chunks ? store.chunks.slice() : null; },
    writeChunks: async function (chunks) { store.chunks = chunks.slice(); store.legacy = null; store.writes++; }
  };
}

t('版式 2：分段匯出再逐行讀回，來源與紀錄一致（段界切在任意位置）', async function () {
  var lib = libOf(40, function (i) { return i % 3 === 0 ? { melody: { status: 'ok', method: 'mid', contour: [1, -2, 3.5], tracks: [{ notes: [[0.5, 0.25, 60]] }] } } : null; });
  var out = exportAll(lib, { chunkChars: 900 });
  assert.ok(out.lens.length > 3, '應該分成多段，實際 ' + out.lens.length);
  for (var step of [1, 7, 64, 1000]) {
    var data = await M.readDbLines(pullOf(out.text, step));
    assert.equal(data.layoutVersion, 2);
    assert.equal(data.records.length, 40);
    assertSame(data, { sources: lib.sources, records: lib.records });
  }
});

t('分段匯出：每段字數不超過上限（單筆紀錄本身超過時除外）', function () {
  var lib = libOf(300);
  var out = exportAll(lib, { chunkChars: 4000 });
  out.lens.forEach(function (n, i) { assert.ok(n <= 4000, '第 ' + i + ' 段 ' + n + ' 字超過 4000'); });
  assert.equal(out.text.split('\n').filter(Boolean).length, 301, '1 筆檔頭 + 300 筆紀錄');
});

t('850 首＋分音軌規模：分段匯出的每段都在預設上限內，總長與段數合理', function () {
  var big = function (i) { return { melody: { status: 'ok', method: 'mid', contour: new Array(400).fill(0).map(function (_, k) { return (k % 9) - 4; }), tracks: [{ notes: new Array(300).fill(0).map(function (_, k) { return [k * 0.25, 0.25, 40 + (k % 30)]; }) }] } }; };
  var lib = libOf(850, big);
  var out = exportAll(lib);
  var max = Math.max.apply(null, out.lens);
  assert.ok(max <= M.DB_CHUNK_CHARS, '最大一段 ' + max + ' 字');
  assert.ok(out.text.length > M.DB_CHUNK_CHARS, '總長應超過單段上限，才是有意義的大檔測試（實際 ' + out.text.length + '）');
  assert.ok(out.lens.length > 1);
});

t('版式 1（舊版單一 JSON 物件）仍能讀，並與直接給物件的 planImport 結果相同', async function () {
  var lib = libOf(5);
  var oldText = JSON.stringify(M.exportDb(lib), null, 1);
  var viaStream = await M.readDbLines(pullOf(oldText, 13));
  var direct = M.planImport({ sources: [], records: [] }, JSON.parse(oldText), { mode: 'replace' });
  var fromStream = M.planImport({ sources: [], records: [] }, viaStream, { mode: 'replace' });
  assert.ok(direct.ok && fromStream.ok);
  assert.deepStrictEqual(fromStream.records, direct.records);
  assert.deepStrictEqual(fromStream.sources, direct.sources);
});

t('行號報錯：中間一行壞掉，錯誤訊息指出第幾行', async function () {
  var lib = libOf(6);
  var lines = exportAll(lib).text.split('\n');
  lines[3] = lines[3].slice(0, 20);           // 第 4 行（檔頭是第 1 行）截斷成壞掉的 JSON
  await assert.rejects(M.readDbLines(pullOf(lines.join('\n'))), /第 4 行讀不懂/);
});

t('截斷檢查：少了最後幾行，筆數與檔頭不符就報錯，不會默默少匯入', async function () {
  var lib = libOf(6);
  var lines = exportAll(lib).text.split('\n').filter(Boolean);
  lines.pop(); lines.pop();
  await assert.rejects(M.readDbLines(pullOf(lines.join('\n') + '\n')), /檔案不完整：檔頭寫 6 筆，實際只讀到 4 筆/);
});

t('版式太新：檔頭的版式比這個 app 認得的新，明確報錯', async function () {
  var head = JSON.stringify({ format: M.DB_FORMAT, version: 1, layout: 'jsonl', layoutVersion: M.DB_LAYOUT_VERSION + 1, count: 0, sources: [] });
  await assert.rejects(M.readDbLines(pullOf(head + '\n')), /版式.*比這個 app 認得的版式.*新/);
  // planImport 本身也擋：直接給它版式太新的物件，要回傳錯誤而不是寫入
  var plan = M.planImport({ sources: [], records: [] }, { format: M.DB_FORMAT, version: 1, layoutVersion: M.DB_LAYOUT_VERSION + 1, sources: [], records: [] }, { mode: 'merge' });
  assert.equal(plan.ok, false);
});

t('UTF-8 多位元組字被切在段界：用位元組切段＋串流解碼，中文不會壞掉', async function () {
  var lib = libOf(3, function (i) { return { title: '中文標題與符號—' + i + '「測試」😀' }; });
  var text = exportAll(lib).text;
  var bytes = new TextEncoder().encode(text);
  // 每次只給 5 個位元組（大部分會切在中文字中間），用 TextDecoder 串流解碼（與 UI 的 readDbFile 同一做法）
  var pos = 0, dec = new TextDecoder('utf-8'), flushed = false;
  var pull = async function () {
    if (pos >= bytes.length) { if (flushed) return null; flushed = true; var tail = dec.decode(); return tail ? tail : null; }
    var end = Math.min(bytes.length, pos + 5);
    var piece = bytes.subarray(pos, end); pos = end;
    return dec.decode(piece, { stream: true });
  };
  var data = await M.readDbLines(pull);
  assertSame(data, { sources: lib.sources, records: lib.records });
});

t('讀入進度：每讀到一批（500 筆）回報一次已讀筆數', async function () {
  var lib = libOf(1200);
  var seen = [];
  var data = await M.readDbLines(pullOf(exportAll(lib).text, 4096), { onProgress: function (n) { seen.push(n); } });
  assert.equal(data.records.length, 1200);
  assert.deepStrictEqual(seen, [500, 1000]);
});

t('分段儲存：存成多批、讀回一致（含來源與紀錄）', async function () {
  var lib = libOf(120, function (i) { return { lyrics: { segments: [{ start: 0, end: 1, text: '第' + i + '句' }] } }; });
  var io = fakeChunkIo();
  var be = M.createChunkedBackend(io, { chunkChars: 2000 });
  await be.save({ sources: lib.sources, records: lib.records });
  assert.ok(io.store.chunks.length > 2, '應分成多段，實際 ' + io.store.chunks.length);
  io.store.chunks.forEach(function (c, i) { if (i > 0) assert.ok(c.length <= 2000 + 500, '每批約在上限內（第 ' + i + ' 批 ' + c.length + '）'); });
  var back = await M.createChunkedBackend(io).load();
  assertSame(back, { sources: lib.sources, records: lib.records });
});

t('分段儲存：沒有分段資料時退回舊版單一字串（舊存檔仍能打開）', async function () {
  var lib = libOf(4);
  var io = fakeChunkIo(JSON.stringify({ version: M.VERSION, sources: lib.sources, records: lib.records }));
  var back = await M.createChunkedBackend(io).load();
  assertSame(back, { sources: lib.sources, records: lib.records });
});

t('分段儲存：批次筆數與檔頭不符（資料被改壞）時報錯，不會悄悄讀少', async function () {
  var lib = libOf(10);
  var io = fakeChunkIo();
  await M.createChunkedBackend(io, { chunkChars: 300 }).save({ sources: lib.sources, records: lib.records });
  io.store.chunks.splice(1, 1);   // 拿掉一批
  await assert.rejects(M.createChunkedBackend(io).load(), /音樂庫資料不完整/);
});

t('分段儲存：空庫來回一致', async function () {
  var io = fakeChunkIo();
  await M.createChunkedBackend(io).save({ sources: [], records: [] });
  var back = await M.createChunkedBackend(io).load();
  assert.deepStrictEqual(back, { sources: [], records: [] });
});

t('超長單筆：單一紀錄比上限還大時仍能獨占一段、來回一致', async function () {
  var lib = libOf(3, function (i) { return i === 1 ? { title: 'x'.repeat(5000) } : null; });
  var out = exportAll(lib, { chunkChars: 1000 });
  assert.ok(out.lens.some(function (n) { return n > 1000; }), '超長那筆會超過 1000 字（獨占一段）');
  var data = await M.readDbLines(pullOf(out.text, 999));
  assertSame(data, { sources: lib.sources, records: lib.records });
});

(async function run() {
  var pass = 0, failed = [];
  for (var i = 0; i < tests.length; i++) {
    var x = tests[i];
    try { await x.fn(); pass++; console.log('  通過  ' + x.name); }
    catch (e) { failed.push(x.name); console.log('  失敗  ' + x.name + '\n        ' + ((e && e.message) || e)); }
  }
  console.log('musiclib_db_stream 單元測試：通過 ' + pass + ' / ' + tests.length + ' 項');
  if (failed.length) process.exitCode = 1;
})();
