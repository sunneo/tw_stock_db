// video_report_inapp_run.test.js — runOne（內建後端單支影片流程）用假依賴驗證；node 直接執行。
'use strict';
var assert = require('assert');
var R = require('./video_report_inapp_run.js');
var reportCore = require('../../video-report/video_report_core.js');

var pass = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('ok - ' + name); }
  catch (e) { console.error('not ok - ' + name + '\n  ' + (e && e.stack || e)); process.exitCode = 1; }
}

// 假依賴：影片 65 秒，逐字稿每 10 秒一段；產生器只回傳可辨識的位元組，並記下收到的投影片數。
function fakeDeps(over) {
  var calls = { frames: [], rendered: {}, written: [] };
  var deps = {
    probe: async function () { return { durationSec: 65 }; },
    transcribe: async function (video, onMsg) {
      if (onMsg) onMsg('轉錄中');
      var segs = [];
      // 每段約 88 字：兩段超過一頁上限（160 字），所以逐段各成一頁（逐字稿優先）
      for (var s = 0; s < 65; s += 10) segs.push({ start: s, end: s + 9, text: '第' + s + '秒的講解內容' + '夠'.repeat(80) });
      return { segments: segs };
    },
    captureFrame: async function (video, t) { calls.frames.push(t); return new Uint8Array([1, 2, 3]); },
    reportCore: reportCore,
    render: {
      pptx: async function (m) { calls.rendered.pptx = m.slides.length; return new Uint8Array([80]); },
      docx: async function (m) { calls.rendered.docx = m.slides.length; return new Uint8Array([68]); },
      pdf: async function (m) { calls.rendered.pdf = m.slides.length; return new Uint8Array([70]); }
    },
    join: function (dir, name) { return dir + '/' + name; },
    writeLocal: async function (p, bytes) { calls.written.push({ p: p, n: bytes.length }); return p; }
  };
  Object.keys(over || {}).forEach(function (k) { deps[k] = over[k]; });
  return { deps: deps, calls: calls };
}

(async function () {
  await t('sampleGrid：每 10 秒一格，不含結尾', async function () {
    assert.deepStrictEqual(R.sampleGrid(65, 10), [0, 10, 20, 30, 40, 50, 60]);
    assert.deepStrictEqual(R.sampleGrid(0, 10), []);
  });

  await t('runOne：三種格式都寫出，檔名用 base，pptx／docx／pdf 收到同樣的投影片數', async function () {
    var f = fakeDeps();
    var r = await R.runOne({ video: 'v.mp4', outDir: 'out', base: 'lec', deliver: ['pptx', 'docx', 'pdf'] }, f.deps);
    assert.deepStrictEqual(Object.keys(r.files).sort(), ['docx', 'pdf', 'pptx']);
    assert.strictEqual(r.files.pdf, 'out/lec.pdf');
    assert.strictEqual(f.calls.written.length, 3);
    assert.strictEqual(f.calls.rendered.pptx, f.calls.rendered.pdf);
    assert.strictEqual(f.calls.rendered.docx, f.calls.rendered.pdf);
    assert.strictEqual(r.slides, f.calls.rendered.pdf);
    assert.strictEqual(f.calls.frames.length, r.slides);
  });

  await t('runOne：每張投影片的影格取自該張的起點時間', async function () {
    var f = fakeDeps();
    await R.runOne({ video: 'v.mp4', outDir: 'o', base: 'x', deliver: ['pdf'] }, f.deps);
    assert.strictEqual(f.calls.frames[0], 0);
    assert.ok(f.calls.frames.every(function (t, i, a) { return i === 0 || t > a[i - 1]; }));
  });

  await t('runOne：進度依序回報 probe → transcribe → frames → 各格式', async function () {
    var f = fakeDeps(), seen = [];
    await R.runOne({ video: 'v', outDir: 'o', base: 'b', deliver: ['pptx', 'pdf'], onStage: function (s) { if (seen[seen.length - 1] !== s) seen.push(s); } }, f.deps);
    assert.deepStrictEqual(seen, ['probe', 'transcribe', 'frames', 'pptx', 'pdf']);
  });

  await t('runOne：超過長度上限明確報錯，不做任何產檔', async function () {
    var f = fakeDeps();
    await assert.rejects(R.runOne({ video: 'v', outDir: 'o', base: 'b', deliver: ['pdf'], limitSec: 30 }, f.deps), /超過應用程式內建後端的上限/);
    assert.strictEqual(f.calls.written.length, 0);
  });

  await t('runOne：產生器丟錯就整支失敗（不假成功、不寫其他格式）', async function () {
    var f = fakeDeps({ render: { pptx: async function () { return new Uint8Array([1]); }, docx: async function () { throw new Error('docx 壞掉'); }, pdf: async function () { return new Uint8Array([1]); } } });
    await assert.rejects(R.runOne({ video: 'v', outDir: 'o', base: 'b', deliver: ['pptx', 'docx', 'pdf'] }, f.deps), /docx 壞掉/);
    assert.deepStrictEqual(f.calls.written.map(function (w) { return w.p; }), ['o/b.pptx']);
  });

  await t('runOne：產生器回傳空內容視為失敗', async function () {
    var f = fakeDeps({ render: { pdf: async function () { return new Uint8Array(0); } } });
    await assert.rejects(R.runOne({ video: 'v', outDir: 'o', base: 'b', deliver: ['pdf'] }, f.deps), /產生 pdf 失敗/);
  });

  await t('runOne：影格擷取失敗回報第幾張', async function () {
    var n = 0;
    var f = fakeDeps({ captureFrame: async function () { if (++n === 2) return null; return new Uint8Array([1]); } });
    await assert.rejects(R.runOne({ video: 'v', outDir: 'o', base: 'b', deliver: ['pdf'] }, f.deps), /第 2 張投影片影格擷取失敗/);
  });

  await t('runOne：缺依賴直接丟錯（沒接上就不假裝完成）', async function () {
    var f = fakeDeps({ transcribe: undefined });
    await assert.rejects(R.runOne({ video: 'v', outDir: 'o', base: 'b', deliver: ['pdf'] }, f.deps), /缺少依賴：transcribe/);
  });

  await t('runOne：讀不到長度（0 秒）丟錯', async function () {
    var f = fakeDeps({ probe: async function () { return { durationSec: 0 }; } });
    await assert.rejects(R.runOne({ video: 'v', outDir: 'o', base: 'b', deliver: ['pdf'] }, f.deps), /讀不到影片長度/);
  });

  console.log('全部 ' + pass + ' 項通過');
})();
