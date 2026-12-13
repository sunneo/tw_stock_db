// video_material_run.test.js — 影片教材流程測試（假看圖模型、假影格，不呼叫真模型）。
// 執行：node renderer/src/media/video_material_run.test.js
'use strict';
var assert = require('assert');
var R = require('./video_material_run.js');

var passes = 0, fails = 0;
function t(name, fn) {
  return Promise.resolve().then(fn).then(function () { passes++; console.log('ok   ' + name); }, function (e) { fails++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); });
}

var GOOD = JSON.stringify({ title: '頁', elements: [
  { type: 'text', src: 'seen', text: 'pet', x: 200, y: 200, size: 28, bold: true, align: 'center' },
  { type: 'box', src: 'seen', x: 100, y: 300, w: 400, h: 80, r: 12, fill: [255, 214, 0] }
] });
var JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
function fakeToUrl(b) { return 'data:image/jpeg;base64,' + Buffer.from(b).toString('base64'); }

// 依序回傳的假看圖：每次呼叫取下一個回覆；全部用完就重複最後一個
function scripted(replies) {
  var calls = [], i = 0;
  var ask = function (urls, prompt) {
    calls.push({ urls: urls, prompt: prompt });
    var r = replies[Math.min(i, replies.length - 1)]; i++;
    if (r instanceof Error) return Promise.reject(r);
    return Promise.resolve(r);
  };
  return { ask: ask, calls: calls };
}

var tests = [];
tests.push(t('解析：圍欄與前後文字都能取出 JSON；壞掉回傳 null', function () {
  assert.deepEqual(R.parseJsonLoose('說明\n```json\n{"a":1}\n```'), { a: 1 });
  assert.equal(R.parseJsonLoose('沒有大括號'), null);
  assert.equal(R.parseJsonLoose('{壞掉'), null);
}));
tests.push(t('提示詞：含欄位規格與 seen／inferred 規則；帶錯誤時會列出來', function () {
  var p = R.buildPagePrompt(3, ['缺 src']);
  assert.ok(/src 只能是/.test(p));
  assert.ok(/缺 src/.test(p));
  assert.ok(/第 3 頁/.test(p));
}));
tests.push(t('描述：第一次不是 JSON、第二次合格 → 第二次過，且重問時帶上錯誤', function () {
  var s = scripted(['我看到一頁教材', GOOD]);
  var deps = { ask: s.ask, toDataUrl: fakeToUrl };
  return R.describePage(deps, JPEG, 1).then(function (r) {
    assert.ok(r.desc, '應該拿到描述');
    assert.equal(r.desc.index, 1);
    assert.equal(s.calls.length, 2);
    assert.ok(/不是可解析的 JSON/.test(s.calls[1].prompt));
  });
}));
tests.push(t('描述：欄位不合格（缺 src）會被擋，重問到合格為止', function () {
  var bad = JSON.stringify({ elements: [{ type: 'text', text: 'x', x: 1, y: 1 }] });
  var s = scripted([bad, GOOD]);
  return R.describePage({ ask: s.ask, toDataUrl: fakeToUrl }, JPEG, 2).then(function (r) {
    assert.ok(r.desc);
    assert.ok(/缺少 src/.test(s.calls[1].prompt));
  });
}));
tests.push(t('描述：三次都不合格 → 回傳失敗與最後的錯誤，不假裝有描述', function () {
  var s = scripted(['不行', '還是不行', '又不行']);
  return R.describePage({ ask: s.ask, toDataUrl: fakeToUrl }, JPEG, 1).then(function (r) {
    assert.equal(r.desc, null);
    assert.equal(s.calls.length, R.MAX_TRIES);
    assert.ok(r.errors.length > 0);
  });
}));
tests.push(t('自我比對：沒有重畫影像時不比對，並註明原因', function () {
  var s = scripted([GOOD]);
  return R.selfCheck({ ask: s.ask, toDataUrl: fakeToUrl }, JPEG, JSON.parse(GOOD), 1).then(function (c) {
    assert.equal(c.checked, false);
    assert.ok(/rasterPage/.test(c.reason));
    assert.equal(s.calls.length, 0);
  });
}));
tests.push(t('自我比對：缺漏 → 補一次描述 → 第二次比對通過（round 2）', function () {
  var missingReply = JSON.stringify({ ok: false, missing: ['右上角的箭頭'] });
  var okReply = JSON.stringify({ ok: true, missing: [] });
  // 呼叫順序：描述1、比對1（缺漏）、描述2、比對2（通過）
  var s = scripted([GOOD, missingReply, GOOD, okReply]);
  var deps = { ask: s.ask, toDataUrl: fakeToUrl, rasterPage: function () { return Promise.resolve(new Uint8Array([137, 80, 78, 71])); } };
  return R.describePage(deps, JPEG, 4).then(function (r) {
    assert.ok(r.desc);
    assert.equal(r.check.round, 2);
    assert.deepEqual(r.check.before, ['右上角的箭頭']);
    assert.equal(r.check.ok, true);
    assert.ok(/右上角的箭頭/.test(s.calls[2].prompt), '補描述時要帶上漏掉的項目');
  });
}));
tests.push(t('描述→向量：box 的圓角由 pt 換成 0–1000；text 與 arrow 欄位保留', function () {
  var v = R.descToVectorPage(JSON.parse(GOOD));
  var rect = v.elements.filter(function (e) { return e.type === 'rect'; })[0];
  assert.ok(Math.abs(rect.r - (12 * 1000) / (595.28 - 72)) < 1e-9);
  assert.equal(v.elements.filter(function (e) { return e.type === 'text'; })[0].text, 'pet');
  var arrow = R.descToVectorPage({ elements: [{ type: 'arrow', src: 'seen', x1: 1, y1: 1, x2: 9, y2: 9, stroke: [1, 2, 3] }] }).elements[0];
  assert.deepEqual(arrow.color, [1, 2, 3]);
}));
tests.push(t('整份規格：有原始影格才加附錄頁；附錄每張影格都有秒數標示', function () {
  var model = { title: 'T', pages: [
    { index: 1, frameSec: 3, frameJpeg: JPEG, desc: JSON.parse(GOOD) },
    { index: 2, frameSec: 9, frameJpeg: JPEG, desc: JSON.parse(GOOD) }
  ] };
  var spec = R.toVectorSpec(model);
  assert.equal(spec.vector, true);
  // 頁 1、2 是內容，第 3 頁是推斷內容附錄（沒有推斷就寫明），第 4 頁是原始影格附錄
  assert.equal(spec.pages.length, 4);
  var app = spec.pages[3].elements;
  assert.equal(app.filter(function (e) { return e.type === 'image'; }).length, 2);
  assert.ok(app.some(function (e) { return e.type === 'text' && /3 秒/.test(e.text); }));
  var noApp = R.toVectorSpec({ title: 'x', pages: [{ index: 1, desc: JSON.parse(GOOD) }] });
  assert.equal(noApp.pages.length, 2);
}));
tests.push(t('端到端（假影格）：分兩頁、每頁讀成描述、輸出三種格式經 writeOut', function () {
  var s = scripted([GOOD]);
  var segs = [{ startIdx: 0, endIdx: 2 }, { startIdx: 3, endIdx: 5 }];
  var written = [];
  var deps = {
    videos: function () { return Promise.resolve([{ name: 'clip', video: { fake: true } }]); },
    probe: function () { return Promise.resolve({ durationSec: 6 }); },
    captureFrame: function (v, sec) { return Promise.resolve(new Uint8Array([sec])); },
    pixels: function () { return Promise.resolve({ w: 2, h: 2, gray: new Uint8Array(4) }); },
    segmentFrames: function () { return segs; },
    pickFrame: function (frames, seg) { return frames[seg.startIdx]; },
    ask: s.ask, toDataUrl: fakeToUrl,
    render: {
      pdf: function (spec) { return Promise.resolve(new Uint8Array([1])); },
      pptx: function (spec) { return Promise.resolve(new Uint8Array([2])); },
      docx: function (spec) { return Promise.resolve(new Uint8Array([3])); }
    },
    writeOut: function (base, fmt, bytes) { written.push(base + '.' + fmt); return Promise.resolve({ name: base + '.' + fmt }); }
  };
  return R.runBatch({ deliver: ['pdf', 'pptx', 'docx'] }, deps).then(function (r) {
    assert.deepEqual(r.failed, []);
    assert.deepEqual(written, ['clip.pdf', 'clip.pptx', 'clip.docx']);
    assert.equal(s.calls.length, 2, '每頁一次描述');
  });
}));
tests.push(t('端到端：某頁看圖失敗只記在失敗清單，其他頁照常；缺 render 會說是哪個格式', function () {
  var s = scripted(['爛', '爛', '爛', GOOD, GOOD]);
  var segs = [{ startIdx: 0, endIdx: 0 }, { startIdx: 1, endIdx: 1 }];
  var deps = {
    videos: function () { return Promise.resolve([{ name: 'c', video: {} }]); },
    probe: function () { return Promise.resolve({ durationSec: 2 }); },
    captureFrame: function () { return Promise.resolve(JPEG); },
    pixels: function () { return Promise.resolve({ w: 1, h: 1, gray: new Uint8Array(1) }); },
    segmentFrames: function () { return segs; },
    pickFrame: function (frames, seg) { return frames[seg.startIdx]; },
    ask: s.ask, toDataUrl: fakeToUrl,
    render: {},
    writeOut: function () { return Promise.resolve(null); }
  };
  return R.runBatch({ deliver: ['pdf'] }, deps).then(function (r) {
    assert.ok(r.failed.some(function (f) { return /第 1 頁沒讀成/.test(f.error); }));
    assert.ok(r.failed.some(function (f) { return /render\.pdf/.test(f.error); }));
  });
}));
tests.push(t('端到端：看圖模型本身失敗（沒設定）→ 每頁都記錯，不重試、不假成功', function () {
  var s = scripted([new Error('目前沒有設定任何 LLM Model')]);
  var deps = {
    videos: function () { return Promise.resolve([{ name: 'c', video: {} }]); },
    probe: function () { return Promise.resolve({ durationSec: 1 }); },
    captureFrame: function () { return Promise.resolve(JPEG); },
    pixels: function () { return Promise.resolve({ w: 1, h: 1, gray: new Uint8Array(1) }); },
    segmentFrames: function () { return [{ startIdx: 0, endIdx: 0 }]; },
    pickFrame: function (frames) { return frames[0]; },
    ask: s.ask, toDataUrl: fakeToUrl, render: {}, writeOut: function () { return Promise.resolve(null); }
  };
  return R.runBatch({ deliver: ['pdf'] }, deps).then(function (r) {
    assert.ok(/沒有設定任何 LLM Model/.test(r.failed[0].error));
    assert.equal(s.calls.length, 1, '看圖模型失敗不重試');
  });
}));

tests.push(t('看圖用同頁中位數影像（有 pageImage 時）；沒有就用挑出的那一格', function () {
  var MED = new Uint8Array([7, 7, 7]);
  var s = scripted([GOOD, GOOD]);
  var deps = {
    videos: function () { return Promise.resolve([]); },
    probe: function () { return Promise.resolve({ durationSec: 1 }); },
    captureFrame: function () { return Promise.resolve(JPEG); },
    pixels: function () { return Promise.resolve({ w: 1, h: 1, gray: new Uint8Array(1) }); },
    segmentFrames: function () { return [{ startIdx: 0, endIdx: 0 }]; },
    pickFrame: function (frames) { return frames[0]; },
    pageImage: function () { return Promise.resolve(MED); },
    ask: s.ask, toDataUrl: fakeToUrl, render: {}, writeOut: function () { return Promise.resolve(null); }
  };
  return R.analyzeVideo({}, deps, {}).then(function (res) {
    assert.equal(res.pages.length, 1);
    assert.equal(res.pages[0].readFromMedian, true);
    assert.equal(s.calls[0].urls[0], fakeToUrl(MED), '看圖的影像應該是中位數影像');
    assert.equal(res.pages[0].frameJpeg, JPEG, '附錄仍用原影格');
  });
}));

tests.push(t('分頁走標籤路線（有 pageLabel）：標籤序列 A,A,B,B → 兩頁，依序描述', function () {
  var s = scripted([GOOD, GOOD]);
  var labelsSeen = [];
  var deps = {
    probe: function () { return Promise.resolve({ durationSec: 2 }); },
    captureFrame: function () { return Promise.resolve(JPEG); },
    pixels: function () { return Promise.resolve({ w: 1, h: 1, gray: new Uint8Array(1) }); },
    segmentFrames: function () { throw new Error('標籤路線不應呼叫像素分頁'); },
    pageLabel: function (jpeg, t, q) { var l = ['A', 'A', 'B', 'B'][q]; return Promise.resolve(l); },
    segmentByLabels: function (labels) {
      labelsSeen = labels.map(function (x) { return x.label; });
      return [{ startIdx: 0, endIdx: 1 }, { startIdx: 2, endIdx: 3 }];
    },
    pickFrame: function (frames, seg) { return frames[seg.startIdx]; },
    ask: s.ask, toDataUrl: fakeToUrl
  };
  return R.analyzeVideo({}, deps, {}).then(function (res) {
    assert.deepEqual(labelsSeen, ['A', 'A', 'B', 'B']);
    assert.equal(res.pages.length, 2);
    assert.ok(/第 1 頁/.test(s.calls[0].prompt) && /第 2 頁/.test(s.calls[1].prompt));
  });
}));

tests.push(t('附錄列出推斷內容（頁碼、內容、依據）與讀不成的段落', function () {
  var model = { title: 'x', pages: [{ index: 3, desc: { elements: [
    { type: 'text', src: 'inferred', text: 'me', x: 1, y: 1, size: 20, note: '被手擋住，依前後規律推' },
    { type: 'box', src: 'seen', x: 1, y: 1, w: 9, h: 9 }
  ] }, check: { round: 2, before: ['漏掉的箭頭'] } }], failures: [{ page: 4, at: 60.5, errors: ['看圖失敗：逾時'] }] };
  var rows = R.inferredRows(model);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].page, 'p3'); assert.ok(/me/.test(rows[0].what)); assert.equal(rows[0].note, '被手擋住，依前後規律推');
  assert.ok(/漏掉的箭頭/.test(rows[1].what));
  assert.ok(/第4段/.test(rows[2].page) && /60.5/.test(rows[2].what));
  var spec = R.toVectorSpec(model);
  var txt = JSON.stringify(spec.pages[spec.pages.length - 1]);
  assert.ok(/推斷內容/.test(txt) || /推斷內容/.test(JSON.stringify(spec.pages[1])));
  var none = R.toVectorSpec({ title: 'y', pages: [] });
  assert.ok(/沒有推斷內容/.test(JSON.stringify(none.pages)));
}));

var PAGES_MOD = require('./video_material_pages.js');
var PNGB = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]);

tests.push(t('標籤路線不逐格問：40 格、標籤只換一次，問的次數遠少於 40', function () {
  var s = scripted([GOOD]);
  var calls = 0;
  var deps = {
    probe: function () { return Promise.resolve({ durationSec: 20 }); },
    captureFrame: function () { return Promise.resolve(JPEG); },
    pixels: function () { return Promise.resolve({ w: 1, h: 1, gray: new Uint8Array(1) }); },
    segmentFrames: function () { throw new Error('標籤路線不應呼叫像素分頁'); },
    pageLabel: function (jpeg, tt, q) { calls++; return Promise.resolve(q < 17 ? 'A' : 'B'); },
    segmentByLabels: function (labels) { return PAGES_MOD.groupByLabels(labels, { minRun: 2 }); },
    pickFrame: function (frames, seg) { return frames[seg.startIdx]; },
    ask: s.ask, toDataUrl: fakeToUrl
  };
  return R.analyzeVideo({}, deps, {}).then(function (res) {
    assert.equal(res.pages.length, 2);
    assert.equal(res.segMode, 'labels');
    assert.ok(calls < 20, '問了 ' + calls + ' 次（應遠少於 40）');
    assert.equal(res.pages[0].end, 16 * 0.5);
    assert.equal(res.pages[1].start, 17 * 0.5);
  });
}));

tests.push(t('標籤路線：結果只看每格的標籤，與回答的先後（回應延遲亂序）無關', function () {
  // 假模型依「該格的時間」回答（同一張影格就同一個標籤），回應故意以隨機延遲亂序完成
  var labelAtSec = function (tt) { return tt < 17 * 0.5 ? 'A' : (tt < 30 * 0.5 ? 'B' : 'C'); };
  function run(delayFn) {
    var s = scripted([GOOD, GOOD, GOOD]);
    var deps = {
      probe: function () { return Promise.resolve({ durationSec: 20 }); },
      captureFrame: function () { return Promise.resolve(JPEG); },
      pixels: function () { return Promise.resolve({ w: 1, h: 1, gray: new Uint8Array(1) }); },
      segmentFrames: function () { throw new Error('標籤路線不應呼叫像素分頁'); },
      pageLabel: function (jpeg, tt) {
        return new Promise(function (resolve) { setTimeout(function () { resolve(labelAtSec(tt)); }, delayFn()); });
      },
      segmentByLabels: function (labels) { return PAGES_MOD.groupByLabels(labels, { minRun: 2 }); },
      pickFrame: function (frames, seg) { return frames[seg.startIdx]; },
      ask: s.ask, toDataUrl: fakeToUrl
    };
    return R.analyzeVideo({}, deps, {}).then(function (res) {
      return res.pages.map(function (p) { return [p.start, p.end]; });
    });
  }
  var seeded = 7;
  var rnd = function () { seeded = (seeded * 16807) % 2147483647; return seeded % 5; };
  return run(function () { return 0; }).then(function (a) {
    return run(rnd).then(function (b) {
      assert.deepEqual(b, a, '延遲亂序後頁面分段不同');
      assert.equal(a.length, 3, '應為三頁：A、B、C');
      assert.equal(a[0][1], 16 * 0.5);
      assert.equal(a[1][0], 17 * 0.5);
    });
  });
}));

tests.push(t('沒有看圖模型：讀不成的頁仍附去手影像（不改字），附錄寫明未讀字與像素分頁', function () {
  var noVision = { ask: function () { return Promise.reject(new Error('沒有可用的看圖模型')); }, toDataUrl: fakeToUrl };
  var got = null;
  var deps = Object.assign({
    probe: function () { return Promise.resolve({ durationSec: 2 }); },
    captureFrame: function () { return Promise.resolve(JPEG); },
    pixels: function () { return Promise.resolve({ w: 1, h: 1, gray: new Uint8Array(1) }); },
    segmentFrames: function () { return [{ startIdx: 0, endIdx: 1 }, { startIdx: 2, endIdx: 3 }]; },
    pickFrame: function (frames, seg) { return frames[seg.startIdx]; },
    pageImage: function () { return Promise.resolve(PNGB); },
    render: { pdf: function (spec) { got = spec; return Promise.resolve(new Uint8Array([1])); }, pptx: function () { return Promise.resolve(new Uint8Array([1])); }, docx: function () { return Promise.resolve(new Uint8Array([1])); } },
    writeOut: function (base, fmt) { return Promise.resolve({ name: base + '.' + fmt }); },
    videos: function () { return Promise.resolve([{ name: 'v', video: {} }]); }
  }, noVision);
  return R.runBatch({ deliver: ['pdf'] }, deps).then(function (r) {
    assert.equal(r.outputs.length, 1, '讀不成也要產出檔案');
    assert.ok(r.failed.some(function (f) { return /沒有可用的看圖模型/.test(f.error); }), '失敗原因要寫在結果裡');
    var txt = JSON.stringify(got);
    assert.ok(/未讀字/.test(txt) && /"type":"image"/.test(txt), '頁面應是去手影像＋未讀字說明');
    assert.ok(/沒有看圖模型，只依像素推斷/.test(txt), '像素分頁要列在附錄');
  });
}));

tests.push(t('進度事件：每支影片的讀頁進度（第幾頁／共幾頁）與失敗的影片都會回報', function () {
  var events = [];
  var deps = {
    videos: function () { return Promise.resolve([{ name: 'ok', video: {} }, { name: 'bad', video: { bad: true } }]); },
    probe: function (v) { if (v.bad) return Promise.resolve({ durationSec: 0 }); return Promise.resolve({ durationSec: 1 }); },
    captureFrame: function () { return Promise.resolve(JPEG); },
    pixels: function () { return Promise.resolve({ w: 1, h: 1, gray: new Uint8Array(1) }); },
    segmentFrames: function () { return [{ startIdx: 0, endIdx: 0 }, { startIdx: 1, endIdx: 1 }]; },
    pickFrame: function (frames, seg) { return frames[seg.startIdx]; },
    ask: scripted([GOOD]).ask, toDataUrl: fakeToUrl,
    render: { pdf: function () { return Promise.resolve(new Uint8Array([1])); } },
    writeOut: function (base, fmt) { return Promise.resolve({ name: base + '.' + fmt }); }
  };
  return R.runBatch({ deliver: ['pdf'], onProgress: function (ev) { events.push(ev); } }, deps).then(function (r) {
    assert.equal(r.outputs.length, 1);
    assert.equal(r.failed.length, 1);
    assert.deepEqual(events.filter(function (e) { return e.kind === 'page' && e.name === 'ok'; }).map(function (e) { return e.done; }), [1, 2]);
    assert.ok(events.some(function (e) { return e.kind === 'video-failed' && e.name === 'bad'; }));
  });
}));

tests.push(t('插圖：描述裡的 image 元素從原影格裁下，嵌進向量頁；沒裁到就寫在附錄', function () {
  var desc = { index: 1, elements: [
    { type: 'text', src: 'seen', text: 'pen', x: 100, y: 800, size: 20 },
    { type: 'image', src: 'seen', x: 100, y: 200, w: 300, h: 300 }
  ] };
  var withCrop = R.descToVectorPage(desc, { 1: PNGB });
  assert.equal(withCrop.elements.filter(function (e) { return e.type === 'image'; }).length, 1);
  var noCrop = R.descToVectorPage(desc, {});
  assert.equal(noCrop.elements.filter(function (e) { return e.type === 'image'; }).length, 0);
  var s = scripted([JSON.stringify({ title: 'x', elements: desc.elements })]);
  var cropCalls = [];
  var deps = {
    probe: function () { return Promise.resolve({ durationSec: 1 }); },
    captureFrame: function () { return Promise.resolve(JPEG); },
    pixels: function () { return Promise.resolve({ w: 1, h: 1, gray: new Uint8Array(1) }); },
    segmentFrames: function () { return [{ startIdx: 0, endIdx: 1 }]; },
    pickFrame: function (frames) { return frames[0]; },
    cropPicture: function (jpeg, box, page) { cropCalls.push({ box: box, page: page }); return Promise.resolve(PNGB); },
    ask: s.ask, toDataUrl: fakeToUrl
  };
  return R.analyzeVideo({}, deps, {}).then(function (res) {
    assert.equal(cropCalls.length, 1);
    assert.deepEqual(cropCalls[0].box, { x: 100, y: 200, w: 300, h: 300 });
    assert.equal(res.pages[0].crops[1], PNGB);
    assert.equal(R.inferredRows({ pages: res.pages }).length, 0, '插圖有裁到就不列為推斷');
  });
}));

tests.push(t('沒有可用的看圖模型（noVision）：完全不送看圖請求，每頁直接附去手影像並寫明原因', function () {
  var asked = 0;
  var deps = {
    noVision: true, noVisionReason: '沒有可用的看圖模型（測試）',
    probe: function () { return Promise.resolve({ durationSec: 2 }); },
    captureFrame: function () { return Promise.resolve(JPEG); },
    pixels: function () { return Promise.resolve({ w: 1, h: 1, gray: new Uint8Array(1) }); },
    segmentFrames: function () { return [{ startIdx: 0, endIdx: 1 }, { startIdx: 2, endIdx: 3 }]; },
    pickFrame: function (frames, seg) { return frames[seg.startIdx]; },
    pageImage: function () { return Promise.resolve(PNGB); },
    ask: function () { asked++; return Promise.reject(new Error('不應被呼叫')); }, toDataUrl: fakeToUrl
  };
  return R.analyzeVideo({}, deps, {}).then(function (res) {
    assert.equal(asked, 0, '不應送任何看圖請求');
    assert.equal(res.pages.length, 2);
    assert.ok(res.pages.every(function (p) { return p.desc === null && /沒有可用的看圖模型/.test(p.unread[0]); }));
  });
}));

tests.push(t('附錄原始影格：11 張時分兩頁，每頁都通過向量頁檢查（第三列說明字不超出 0–1000）', function () {
  var VEC = require('../docgen/docgen_vector.js');
  var pages = []; for (var i = 1; i <= 11; i++) pages.push({ index: i, frameSec: i, frameJpeg: JPEG, desc: JSON.parse(GOOD) });
  var spec = R.toVectorSpec({ title: 'x', pages: pages });
  var appendix = spec.pages.slice(spec.pages.length - 2);
  assert.equal(appendix.length, 2, '11 張應分成兩頁附錄');
  spec.pages.forEach(function (pg, k) { assert.deepEqual(VEC.validatePage(pg), [], '第 ' + (k + 1) + ' 頁應合格'); });
}));

Promise.all(tests).then(function () {
  console.log('\nvideo_material_run: ' + passes + ' passed, ' + fails + ' failed');
  if (fails) process.exit(1);
});
