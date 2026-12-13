// video_report_batch_core.test.js — 批次核心的單元測試（格式判讀、列舉過濾、續跑、逐檔獨立）。
'use strict';
const assert = require('assert');
const B = require('./video_report_batch_core.js');

let n = 0;
function check(name, fn) { fn(); n++; }
async function checkAsync(name, fn) { await fn(); n++; }

check('格式判讀：沒有關鍵字就三個都產', function () {
  assert.deepStrictEqual(B.parseFormats('').formats, ['pptx', 'docx', 'pdf']);
  assert.strictEqual(B.parseFormats('').explicit, false);
  assert.deepStrictEqual(B.parseFormats('幫我做逐字稿報告').formats, ['pptx', 'docx', 'pdf']);
});

check('格式判讀：各種說法都對應', function () {
  assert.deepStrictEqual(B.parseFormats('做成 pptx').formats, ['pptx']);
  assert.deepStrictEqual(B.parseFormats('做成簡報').formats, ['pptx']);
  assert.deepStrictEqual(B.parseFormats('做投影片').formats, ['pptx']);
  assert.deepStrictEqual(B.parseFormats('輸出 Word 檔').formats, ['docx']);
  assert.deepStrictEqual(B.parseFormats('產生文件').formats, ['docx']);
  assert.deepStrictEqual(B.parseFormats('只要 PDF').formats, ['pdf']);
  assert.deepStrictEqual(B.parseFormats('pptx 和 pdf').formats, ['pptx', 'pdf']);
  assert.deepStrictEqual(B.parseFormats('docx、pdf、簡報都要').formats, ['pptx', 'docx', 'pdf']);
});

check('格式判讀：大小寫與 ppt 不誤判 pdf', function () {
  assert.deepStrictEqual(B.parseFormats('PPTX').formats, ['pptx']);
  assert.deepStrictEqual(B.parseFormats('給我 ppt').formats, ['pptx']);
  assert.deepStrictEqual(B.parseFormats('做成 pdf').formats, ['pdf']);
});

check('planOutputs：只要 pdf 就必須先產 pptx，預設保留並標明', function () {
  const p = B.planOutputs(['pdf'], true);
  assert.deepStrictEqual(p.build, { pptx: true, docx: false, pdf: true });
  assert.deepStrictEqual(p.deliver, ['pptx', 'pdf']);
  assert.strictEqual(p.pptxOnlyForPdf, true);
  assert.strictEqual(p.pptxKept, true);
});

check('planOutputs：只要 pdf 且不保留中間 pptx', function () {
  const p = B.planOutputs(['pdf'], false);
  assert.deepStrictEqual(p.deliver, ['pdf']);
  assert.strictEqual(p.pptxKept, false);
  assert.deepStrictEqual(p.build, { pptx: true, docx: false, pdf: true });
});

check('planOutputs：三個都要', function () {
  const p = B.planOutputs(['pptx', 'docx', 'pdf'], true);
  assert.deepStrictEqual(p.deliver, ['pptx', 'docx', 'pdf']);
  assert.strictEqual(p.pptxOnlyForPdf, false);
  assert.deepStrictEqual(p.build, { pptx: true, docx: true, pdf: true });
});

check('planOutputs：只要 docx 不產 pptx', function () {
  const p = B.planOutputs(['docx'], true);
  assert.deepStrictEqual(p.build, { pptx: false, docx: true, pdf: false });
  assert.deepStrictEqual(p.deliver, ['docx']);
});

check('selectVideos：只取影片副檔名，預設只掃第一層', function () {
  const e = [
    { rel: 'a.mp4', name: 'a.mp4', type: 'file' }, { rel: 'b.MKV', name: 'b.MKV', type: 'file' },
    { rel: 'c.txt', name: 'c.txt', type: 'file' }, { rel: 'sub', name: 'sub', type: 'directory' },
    { rel: 'sub/d.mov', name: 'd.mov', type: 'file' }
  ];
  assert.deepStrictEqual(B.selectVideos(e, {}).map(x => x.rel), ['a.mp4', 'b.MKV']);
  assert.deepStrictEqual(B.selectVideos(e, { recursive: true }).map(x => x.rel), ['a.mp4', 'b.MKV', 'sub/d.mov']);
});

check('selectVideos：略過輸出資料夾本身與 .git／node_modules', function () {
  const e = [
    { rel: '逐字稿投影片報告/x.mp4', name: 'x.mp4', type: 'file' },
    { rel: '.git/y.mp4', name: 'y.mp4', type: 'file' },
    { rel: 'node_modules/z.mp4', name: 'z.mp4', type: 'file' },
    { rel: 'ok.webm', name: 'ok.webm', type: 'file' }
  ];
  assert.deepStrictEqual(B.selectVideos(e, { recursive: true, outRel: '逐字稿投影片報告' }).map(x => x.rel), ['ok.webm']);
});

check('isComplete：全部都在且大於 0 才算完成', function () {
  assert.strictEqual(B.isComplete('A', ['pptx', 'pdf'], { 'A.pptx': 10, 'A.pdf': 5 }), true);
  assert.strictEqual(B.isComplete('A', ['pptx', 'pdf'], { 'A.pptx': 10, 'A.pdf': 0 }), false);
  assert.strictEqual(B.isComplete('A', ['pptx', 'docx', 'pdf'], { 'A.pptx': 10, 'A.pdf': 5 }), false);
  assert.strictEqual(B.isComplete('A', [], {}), false);
});

check('baseName／extOf', function () {
  assert.strictEqual(B.baseName('資料夾/影片 1.mp4'), '影片 1');
  assert.strictEqual(B.extOf('x.MP4'), 'mp4');
  assert.strictEqual(B.extOf('noext'), '');
});

check('formatSummary 列出成功、失敗、跳過', function () {
  const s = B.formatSummary({ ok: [{ name: 'a.mp4' }], failed: [{ name: 'b.mp4', error: '壞檔' }], skipped: [{ name: 'c.mp4', reason: '已完成' }] });
  assert.ok(s.includes('成功 1、失敗 1、跳過 1'));
  assert.ok(s.includes('✘ b.mp4：壞檔'));
  assert.ok(s.includes('⏭ c.mp4（已完成）'));
});

check('名稱篩選：--only "2-*" 只留 2 開頭（比對不含副檔名的檔名）', function () {
  const items = [{ name: '2-1 黃_字卡.mp4' }, { name: '1-4 Sight Words.mp4' }, { name: '2-29 x.mov' }, { name: '10-1 y.mp4' }];
  const r = B.filterByNames(items, { only: '2-*' });
  assert.deepStrictEqual(r.keep.map(x => x.name), ['2-1 黃_字卡.mp4', '2-29 x.mov']);
  assert.strictEqual(r.dropped.length, 2);
  assert.ok(r.dropped[0].reason.indexOf('--only') >= 0);
});

check('名稱篩選：--skip "0-*,1-*" 略過 0、1 開頭；多個樣式可用全形逗號', function () {
  const items = [{ name: '0-1 a.mp4' }, { name: '1-4 b.mp4' }, { name: '2-1 c.mp4' }, { name: '1-1 d.mp4' }];
  assert.deepStrictEqual(B.filterByNames(items, { skip: '0-*，1-*' }).keep.map(x => x.name), ['2-1 c.mp4']);
  assert.deepStrictEqual(B.filterByNames(items, { skip: '0-*,1-*' }).dropped.map(x => x.reason), ['名稱符合 --skip', '名稱符合 --skip', '名稱符合 --skip']);
});

check('名稱篩選：skip 優先於 only；沒給樣式就全部保留', function () {
  const items = [{ name: '2-1 a.mp4' }, { name: '2-2 b.mp4' }];
  assert.deepStrictEqual(B.filterByNames(items, { only: '2-*', skip: '2-2*' }).keep.map(x => x.name), ['2-1 a.mp4']);
  assert.strictEqual(B.filterByNames(items, {}).keep.length, 2);
});

check('名稱篩選：萬用字元 ? 與大小寫不分、正則特殊字元要當一般字', function () {
  assert.ok(B.matchesAny('a1.mp4', ['A?']));
  assert.ok(B.matchesAny('x (1).mp4', ['x (1)']));
  assert.ok(!B.matchesAny('x 1.mp4', ['x (1)']));
  assert.ok(B.matchesAny('ab.mp4', ['a.b']) === false, '點是一般字元，不是任意字元');
});

(async function () {
  await checkAsync('runBatch 取消（shouldStop）：之後的檔案列為跳過「已取消，未執行」，不再開始', async function () {
    const ran = [];
    let stop = false;
    const items = [{ name: 'a.mp4' }, { name: 'b.mp4' }, { name: 'c.mp4' }];
    const s = await B.runBatch(items, async function (it) { ran.push(it.name); stop = true; return 1; }, null, function () { return stop; });
    assert.deepStrictEqual(ran, ['a.mp4']);
    assert.strictEqual(s.ok.length, 1);
    assert.deepStrictEqual(s.skipped.map(function (x) { return x.reason; }), ['已取消，未執行', '已取消，未執行']);
  });
  await checkAsync('runBatch 逐檔獨立：一支失敗不影響其他，跳過與進度正確', async function () {
    const progress = [];
    const items = [
      { name: 'a.mp4' }, { name: 'b.mp4' }, { name: 'c.mp4', skipReason: '已完成' }, { name: 'd.mp4' }
    ];
    const s = await B.runBatch(items, async function (it) {
      if (it.name === 'b.mp4') throw new Error('解碼失敗');
      return { files: [it.name] };
    }, function (l) { progress.push(l); });
    assert.deepStrictEqual(s.ok.map(x => x.name), ['a.mp4', 'd.mp4']);
    assert.deepStrictEqual(s.failed, [{ name: 'b.mp4', error: '解碼失敗' }]);
    assert.deepStrictEqual(s.skipped, [{ name: 'c.mp4', reason: '已完成' }]);
    assert.strictEqual(progress.length, 7); // a: 開始+完成，b: 開始+失敗，c: 跳過，d: 開始+完成
    assert.ok(progress[0].startsWith('[1/4]'));
  });

  // 斜線指令參數解析
  check('parseSlashArgs：沒有參數', function () {
    const r = B.parseSlashArgs('');
    assert.deepStrictEqual(r, { inputs: [], prompt: '', rejected: [], chat: false, out: null });
  });
  check('parseSlashArgs：多個存取點、引號含空白的路徑、格式話', function () {
    const r = B.parseSlashArgs('fap:in/課程 A fap:"out 2/子資料夾" 要 pptx 和 pdf');
    assert.deepStrictEqual(r.inputs, ['fap:in/課程', 'fap:out 2/子資料夾']);
    assert.strictEqual(r.prompt, 'A 要 pptx 和 pdf');
    assert.deepStrictEqual(r.rejected, []);
  });
  check('parseSlashArgs：引號包住整個 fap 參數（路徑含空白）', function () {
    const r = B.parseSlashArgs('fap:"vr-min-in/4-2 My Sound Book no.1.mp4" docx');
    assert.deepStrictEqual(r.inputs, ['fap:vr-min-in/4-2 My Sound Book no.1.mp4']);
    assert.strictEqual(r.prompt, 'docx');
  });
  check('parseSlashArgs：本機絕對路徑與影片檔名不收，列進 rejected', function () {
    const r = B.parseSlashArgs('D:\\影片\\a.mp4 /home/u/b.mov 4-2.mp4 pdf');
    assert.deepStrictEqual(r.inputs, []);
    assert.deepStrictEqual(r.rejected, ['D:\\影片\\a.mp4', '/home/u/b.mov', '4-2.mp4']);
    assert.strictEqual(r.prompt, 'pdf');
  });
  check('parseSlashArgs：只有格式話，沒有輸入', function () {
    const r = B.parseSlashArgs('只要 pdf');
    assert.deepStrictEqual(r.inputs, []);
    assert.strictEqual(r.prompt, '只要 pdf');
    assert.strictEqual(B.parseFormats(r.prompt).formats.join(','), 'pdf');
  });
  check('parseSlashArgs：空的 fap: 會列進 rejected', function () {
    const r = B.parseSlashArgs('fap: ');
    assert.deepStrictEqual(r.inputs, []);
    assert.deepStrictEqual(r.rejected, ['fap:']);
  });

  check('parseSlashArgs：--chat 與 --out fap:…', function () {
    const r = B.parseSlashArgs('fap:in --chat --out fap:"out 2" pdf');
    assert.deepStrictEqual(r.inputs, ['fap:in']);
    assert.strictEqual(r.chat, true);
    assert.strictEqual(r.out, 'fap:out 2');
    assert.strictEqual(r.prompt, 'pdf');
    assert.deepStrictEqual(r.rejected, []);
  });
  check('parseSlashArgs：--out 給的不是 fap: 或是絕對路徑 → rejected', function () {
    const r = B.parseSlashArgs('fap:in --out D:\\輸出');
    assert.strictEqual(r.out, null);
    assert.deepStrictEqual(r.rejected, ['D:\\輸出']);
  });

  // 輸出位置判讀
  check('decideOutput：什麼都沒說 → ask（no-choice）', function () {
    assert.deepStrictEqual(B.decideOutput({ prompt: '只要 pdf' }), { mode: 'ask', reason: 'no-choice' });
  });
  check('decideOutput：放到對話 → chat', function () {
    assert.deepStrictEqual(B.decideOutput({ prompt: '只要 pdf 放到對話' }), { mode: 'chat' });
    assert.deepStrictEqual(B.decideOutput({ prompt: '貼到對話' }), { mode: 'chat' });
    assert.deepStrictEqual(B.decideOutput({ prompt: '給我檔案' }), { mode: 'chat' });
    assert.deepStrictEqual(B.decideOutput({ prompt: '', chat: true }), { mode: 'chat' });
  });
  check('decideOutput：--out → folder；放到 X 資料夾 → folder（名稱待解析）', function () {
    assert.deepStrictEqual(B.decideOutput({ prompt: '', out: 'fap:vr-out' }), { mode: 'folder', out: 'fap:vr-out' });
    assert.deepStrictEqual(B.decideOutput({ prompt: '放到 vr-out 資料夾' }), { mode: 'folder', outHint: 'vr-out' });
    assert.deepStrictEqual(B.decideOutput({ prompt: '輸出到存取點 課程庫' }), { mode: 'folder', outHint: '課程庫' });
  });
  check('decideOutput：說了資料夾卻沒路徑 → ask（folder-path）', function () {
    assert.deepStrictEqual(B.decideOutput({ prompt: '放到資料夾' }), { mode: 'ask', reason: 'folder-path' });
  });
  check('decideOutput：兩者都提 → both', function () {
    assert.deepStrictEqual(B.decideOutput({ prompt: '放到對話，也放到 vr-out 資料夾' }), { mode: 'both', outHint: 'vr-out' });
    assert.deepStrictEqual(B.decideOutput({ prompt: '對話', out: 'fap:x' }), { mode: 'both', out: 'fap:x' });
    assert.deepStrictEqual(B.decideOutput({ prompt: '放到對話和資料夾' }), { mode: 'ask', reason: 'folder-path' });
  });
  check('decideOutput：輸出到對話 不會被當成資料夾', function () {
    assert.deepStrictEqual(B.decideOutput({ prompt: '輸出到對話' }), { mode: 'chat' });
  });

  check('defaultOutFor：資料夾與影片檔的預設輸出位置', function () {
    assert.strictEqual(B.defaultOutFor('fap:課程/第一單元'), 'fap:課程/第一單元/逐字稿投影片報告');
    assert.strictEqual(B.defaultOutFor('fap:課程/第一單元/4-2.mp4'), 'fap:課程/第一單元/逐字稿投影片報告');
    assert.strictEqual(B.defaultOutFor('fap:課程'), 'fap:課程/逐字稿投影片報告');
    assert.strictEqual(B.defaultOutFor(''), null);
  });

  // ---- 自然語言輸入（2026-12-06 使用者原文）----
  const BS = String.fromCharCode(92);
  const RUN = 'StepIntoEnglish蒙式美語概論線上課程_2-4';
  const PATH = 'C:' + BS + 'Users' + BS + 'hungfu.lee' + BS + 'Videos' + BS + 'StepIntoEnglish' + BS + RUN;
  const USER_L1 = '幫我把fap "' + RUN + '" (' + PATH + BS + ') 的mp4轉換出逐字稿的投影片，要有每個聲音發生的畫面的keyframe在投影片上，要輸出pptx, docx, pdf';
  const USER_L2 = '全部一起輸出到' + PATH + BS + '逐字稿投影片報告';
  check('自然語言：使用者原文兩行 → 存取點名稱、輸入路徑（括號內）、輸出路徑、三種格式、無錯誤', function () {
    const r = B.parseNatural(USER_L1 + '\n' + USER_L2);
    assert.strictEqual(r.accessName, RUN);
    assert.deepStrictEqual(r.inputPaths, [PATH + BS]);
    assert.strictEqual(r.outputPath, PATH + BS + '逐字稿投影片報告');
    assert.strictEqual(r.outputName, null);
    assert.deepStrictEqual(r.errors, []);
    assert.deepStrictEqual(B.parseFormats(r.prompt).formats, ['pptx', 'docx', 'pdf']);
  });
  check('自然語言：沒有引號的存取點名稱', function () {
    const r = B.parseNatural('fap ' + RUN + ' 轉成逐字稿 pptx');
    assert.strictEqual(r.accessName, RUN);
    assert.deepStrictEqual(r.errors, []);
  });
  check('自然語言：單引號、全形引號（“”、「」）', function () {
    assert.strictEqual(B.parseNatural("fap '" + RUN + "' 轉").accessName, RUN);
    assert.strictEqual(B.parseNatural('fap “' + RUN + '” 轉').accessName, RUN);
    assert.strictEqual(B.parseNatural('存取點「' + RUN + '」 轉').accessName, RUN);
  });
  check('自然語言：fap:名稱/路徑 的完整參數仍然可用', function () {
    const r = B.parseNatural('fap:' + RUN + '/第一單元 轉成 pdf');
    assert.deepStrictEqual(r.inputRefs, ['fap:' + RUN + '/第一單元']);
    assert.strictEqual(r.accessName, null);
  });
  check('自然語言：路徑含空格（用引號包住）與只給路徑沒給存取點', function () {
    const r = B.parseNatural('把 "' + BS + BS + 'x' + BS + 'my videos' + BS + '課程 A" 轉成逐字稿');
    assert.deepStrictEqual(r.inputPaths, [BS + BS + 'x' + BS + 'my videos' + BS + '課程 A']);
    assert.strictEqual(r.accessName, null);
    assert.deepStrictEqual(r.errors, []);
    const r2 = B.parseNatural('把 "C:' + BS + 'my videos' + BS + '課程 A" 轉成逐字稿');
    assert.deepStrictEqual(r2.inputPaths, ['C:' + BS + 'my videos' + BS + '課程 A']);
  });
  check('自然語言：輸出位置是存取點名稱（放到 X 資料夾）與 對話', function () {
    assert.strictEqual(B.parseNatural('fap "' + RUN + '" 放到 課程庫 資料夾').outputName, '課程庫');
    assert.strictEqual(B.parseNatural('fap "' + RUN + '" 放到對話 pdf').chat, true);
    assert.strictEqual(B.parseNatural('fap "' + RUN + '" 輸出到存取點 課程庫').outputRef, 'fap:課程庫');
  });
  check('自然語言：只給存取點沒給輸出 → 沒有輸出位置（應跳卡片）', function () {
    const r = B.parseNatural('fap "' + RUN + '" 轉成 pptx');
    assert.strictEqual(r.outputPath, null); assert.strictEqual(r.outputRef, null); assert.strictEqual(r.outputName, null);
    assert.deepStrictEqual(B.decideOutput({ prompt: r.prompt }), { mode: 'ask', reason: 'no-choice' });
  });
  check('自然語言：只給輸出路徑、沒給輸入 → 錯誤訊息只說缺什麼，不列整句說明', function () {
    const r = B.parseNatural('全部一起輸出到' + PATH + BS + '逐字稿投影片報告');
    assert.strictEqual(r.outputPath !== null, true);
    assert.strictEqual(r.errors.length, 1);
    assert.ok(r.errors[0].indexOf('找不到要轉的輸入') === 0);
    assert.ok(r.errors[0].indexOf('全部一起') < 0, '錯誤訊息不可以把使用者整句原文列出來');
  });
  check('自然語言：什麼輸入都沒有 → errors 有一筆，說明缺存取點或路徑', function () {
    const r = B.parseNatural('幫我轉成逐字稿');
    assert.strictEqual(r.errors.length, 1);
  });
  check('自然語言：資料夾內所有 → recursive', function () {
    assert.strictEqual(B.parseNatural('fap "' + RUN + '" 資料夾內所有影片 轉').recursive, true);
    assert.strictEqual(B.parseNatural('fap "' + RUN + '" 轉').recursive, false);
  });
  check('完整路徑 → 存取點的相對路徑（不分大小寫、斜線不分、結尾斜線不影響）', function () {
    const roots = [{ label: RUN, rootPath: PATH }, { label: 'other', rootPath: 'D:' + BS + 'x' }];
    assert.deepStrictEqual(B.resolveToAccess(PATH + BS + '逐字稿投影片報告', roots), { label: RUN, rel: '逐字稿投影片報告' });
    assert.deepStrictEqual(B.resolveToAccess(PATH.toLowerCase().replace(/\\/g, '/'), roots), { label: RUN, rel: '' });
    assert.strictEqual(B.resolveToAccess('E:' + BS + 'elsewhere', roots), null);
    assert.strictEqual(B.resolveToAccess('D:' + BS + 'xy', roots), null, '前綴相同但不是子資料夾不算');
  });
  check('fap 解析的錯誤訊息：只說缺什麼（不把整句當路徑）', function () {
    const r = B.parseNatural('幫我把這個轉成pdf');
    assert.ok(r.errors[0].indexOf('幫我') < 0);
  });

  // ---- 結束結果：不假完成 ----
  const scan1 = { location: 'fap:vr-in', recursive: false, exts: ['mp4'], found: 0, entries: 2, sample: ['readme.txt', 'sub'] };
  check('結束結果：找到 0 支影片 → no-videos，不是完成，訊息有位置／副檔名／建議', function () {
    const r = B.buildRunResult({ scan: scan1, summary: { ok: [], failed: [], skipped: [] }, outputs: [] });
    assert.strictEqual(r.status, 'no-videos');
    assert.strictEqual(r.completed, false);
    assert.ok(r.text.indexOf('找到 0 支影片') >= 0 && r.text.indexOf('fap:vr-in') >= 0 && r.text.indexOf('mp4') >= 0);
    assert.ok(r.text.indexOf('遞迴') >= 0, '建議要寫遞迴');
    assert.ok(r.text.indexOf('🎬 影片報告完成') < 0, '不可以印完成');
    assert.ok(r.title.indexOf('完成') < 0);
  });
  check('結束結果：全部失敗 → failed，列出原因', function () {
    const r = B.buildRunResult({ scan: { found: 1, location: 'fap:x' }, summary: { ok: [], failed: [{ name: 'a.mp4', error: 'ffprobe 讀不到長度' }], skipped: [] }, outputs: [] });
    assert.strictEqual(r.status, 'failed');
    assert.strictEqual(r.completed, false);
    assert.ok(r.text.indexOf('ffprobe 讀不到長度') >= 0);
  });
  check('結束結果：有成功也有失敗 → partial（部分完成），附檔案清單與大小', function () {
    const r = B.buildRunResult({ scan: { found: 2, location: 'fap:x' }, summary: { ok: [{ name: 'a.mp4' }], failed: [{ name: 'b.mp4', error: 'x' }], skipped: [] }, outputs: [{ name: 'a.pdf', size: 2048, where: 'fap:x/out' }], outputDir: 'fap:x/out' });
    assert.strictEqual(r.status, 'partial');
    assert.strictEqual(r.completed, true);
    assert.strictEqual(r.counts.files, 1);
    assert.ok(r.text.indexOf('成功 1、失敗 1、跳過 0') >= 0 && r.text.indexOf('a.pdf') >= 0 && r.text.indexOf('2.0 KB') >= 0 && r.text.indexOf('fap:x/out') >= 0);
  });
  check('結束結果：成功但沒有任何驗證過的檔案 → failed（不算完成）', function () {
    const r = B.buildRunResult({ scan: { found: 1 }, summary: { ok: [{ name: 'a.mp4' }], failed: [], skipped: [] }, outputs: [] });
    assert.strictEqual(r.status, 'failed');
  });
  check('結束結果：全部已完成跳過 → all-skipped（不是完成，也不是失敗）', function () {
    const r = B.buildRunResult({ scan: { found: 1 }, summary: { ok: [], failed: [], skipped: [{ name: 'a.mp4', reason: '已完成' }] }, outputs: [] });
    assert.strictEqual(r.status, 'all-skipped');
    assert.strictEqual(r.completed, false);
  });
  check('結束結果：全部成功且有檔案 → done，結構化欄位齊全', function () {
    const r = B.buildRunResult({ scan: { found: 1, location: 'fap:x', recursive: true }, summary: { ok: [{ name: 'a.mp4' }], failed: [], skipped: [] }, outputs: [{ name: 'a.pptx', size: 10 }, { name: 'a.pdf', size: 20 }], outputDir: 'fap:x/逐字稿投影片報告' });
    assert.strictEqual(r.status, 'done');
    assert.strictEqual(r.completed, true);
    assert.deepStrictEqual(r.counts, { found: 1, ok: 1, failed: 0, skipped: 0, files: 2 });
    assert.strictEqual(r.outputs.length, 2);
    assert.ok(r.text.indexOf('遞迴') >= 0);
  });
  check('網頁版：可執行性說明是固定的一句話，說明需要桌面版', function () {
    assert.ok(B.DESKTOP_REQUIRED.indexOf('需要桌面版') >= 0 && B.DESKTOP_REQUIRED.indexOf('Python') >= 0 && B.DESKTOP_REQUIRED.indexOf('ffmpeg') >= 0);
  });
  check('診斷：失敗時附環境（Python 找不到要寫原因）、輸入真實路徑、失敗階段與退出碼、stderr 尾段', function () {
    const diag = {
      kind: 'desktop',
      env: { platform: 'linux', arch: 'x64', osRelease: '6.1', node: 'v22.0.0',
        afterFailure: {
          python: { cmd: null, reason: '找不到 Python（試過：python3→找不到指令；python→找不到指令）' },
          ffmpeg: { cmd: 'ffmpeg', found: true, path: '/usr/bin/ffmpeg', version: 'ffmpeg version 6.1' },
          ffprobe: { cmd: 'ffprobe', found: false, path: null, reason: '找不到指令（PATH 上沒有這個名稱）' },
          soffice: { cmd: null, found: false, path: null, reason: '找不到 LibreOffice（試過：soffice、libreoffice）' } } },
      items: [{ name: 'a 中文.mp4', ok: false, error: 'build_report.py 結束碼 1：boom', videoPath: '/tmp/a 中文.mp4',
        diag: { failedStage: 'build', exitCode: 1, stderr: 'boom', stages: [{ name: 'probe', ok: true, ms: 12 }, { name: 'build', ok: false, ms: 900, error: 'build_report.py 結束碼 1：boom', exitCode: 1 }] } }]
    };
    const scan = { found: 1, location: 'fap:x', recursive: false, inputs: [{ ref: 'fap:x', label: 'x', kind: '資料夾', realPath: 'E:\\影片', realPathKnown: true, existsOnDisk: true, videosFound: 1 }] };
    const r = B.buildRunResult({ scan: scan, summary: { ok: [], failed: [{ name: 'a 中文.mp4', error: 'build_report.py 結束碼 1：boom' }], skipped: [] }, outputs: [], diag: diag });
    const t = r.text;
    assert.ok(t.indexOf('【診斷資訊】') >= 0 && t.indexOf('版本：桌面版') >= 0);
    assert.ok(t.indexOf('作業系統：linux x64') >= 0, '環境要寫作業系統');
    assert.ok(t.indexOf('Python：找不到：找不到 Python（試過：python3→找不到指令') >= 0, 'Python 找不到要寫原因');
    assert.ok(t.indexOf('ffmpeg：/usr/bin/ffmpeg（ffmpeg version 6.1）') >= 0);
    assert.ok(t.indexOf('ffprobe：找不到：找不到指令') >= 0);
    assert.ok(t.indexOf('輸入：fap:x（資料夾，存取點 x）；真實路徑：E:\\影片；磁碟上存在；找到 1 支影片') >= 0);
    assert.ok(t.indexOf('失敗階段：產生檔案（build_report.py）') >= 0 && t.indexOf('退出碼 1') >= 0 && t.indexOf('stderr（尾段）：boom') >= 0);
    assert.ok(t.indexOf('✔ 探測') >= 0 && t.indexOf('✘ 產生檔案') >= 0);
    assert.strictEqual(r.diag, diag);
  });
  check('診斷：零產出也附環境與輸入（沒有影片時仍要看得到掃描到什麼）', function () {
    const r = B.buildRunResult({ scan: { found: 0, location: 'fap:e', inputs: [{ ref: 'fap:e', label: 'e', kind: '資料夾', realPath: null, realPathKnown: false, existsOnDisk: null, videosFound: 0 }] }, summary: { ok: [], failed: [], skipped: [] }, outputs: [] });
    assert.strictEqual(r.status, 'no-videos');
    assert.ok(r.text.indexOf('【診斷資訊】') >= 0 && r.text.indexOf('真實路徑：未知（存取點沒有記錄真實路徑，或瀏覽器看不到）') >= 0);
  });

  // ---- 2026-12-07：Linux（POSIX）路徑、「該資料夾底下的 X」、使用者原文逐字測資 ----
  // 使用者在 Linux 貼的原文（逐字）。指令名稱有時會帶在前面，兩種都要過。
  const LINUX_USER = '幫我把/home/hungfu.lee/Videos/StepIntoEnglish/ 的mp4轉換出逐字稿的投影片，要有每個聲音發生的畫面的keyframe在投影片上，要輸出pptx, docx, pdf 全部一起輸出到 該資料夾底下的 "逐字稿投影片報告"';
  const LINUX_IN = '/home/hungfu.lee/Videos/StepIntoEnglish/';
  const LINUX_OUT = LINUX_IN + '逐字稿投影片報告';
  const WIN_USER = '幫我把C:' + BS + '影片' + BS + '課程_2-4' + BS + ' 的mp4轉換出逐字稿的投影片，要有每個聲音發生的畫面的keyframe在投影片上，要輸出pptx, docx, pdf 全部一起輸出到 該資料夾底下的 "逐字稿投影片報告"';

  check('使用者原文（Linux，逐字）：輸入、輸出、格式、prompt、無錯誤', function () {
    const r = B.parseNatural(LINUX_USER);
    assert.deepStrictEqual(r.inputPaths, [LINUX_IN]);
    assert.strictEqual(r.outputPath, LINUX_OUT);
    assert.strictEqual(r.outputSubfolder, '逐字稿投影片報告');
    assert.strictEqual(r.outputName, null);
    assert.strictEqual(r.accessName, null);
    assert.deepStrictEqual(r.errors, []);
    assert.deepStrictEqual(B.parseFormats(r.prompt).formats, ['pptx', 'docx', 'pdf']);
    assert.ok(r.prompt.indexOf('keyframe') >= 0, 'prompt 要保留說明');
    assert.ok(r.prompt.indexOf('該資料夾底下的') < 0 && r.prompt.indexOf('/home') < 0, '路徑與輸出位置不能留在說明裡');
  });
  check('使用者原文（前面帶 /media-transcribe-videos）：結果相同', function () {
    const r = B.parseNatural('/media-transcribe-videos ' + LINUX_USER);
    assert.deepStrictEqual(r.inputPaths, [LINUX_IN]);
    assert.strictEqual(r.outputPath, LINUX_OUT);
    assert.deepStrictEqual(r.errors, []);
  });
  check('使用者原文（Windows 同一句型）：輸出是輸入資料夾底下的子資料夾', function () {
    const r = B.parseNatural(WIN_USER);
    assert.deepStrictEqual(r.inputPaths, ['C:' + BS + '影片' + BS + '課程_2-4' + BS]);
    assert.strictEqual(r.outputPath, 'C:' + BS + '影片' + BS + '課程_2-4' + BS + '逐字稿投影片報告');
    assert.deepStrictEqual(r.errors, []);
    assert.deepStrictEqual(B.parseFormats(r.prompt).formats, ['pptx', 'docx', 'pdf']);
  });
  check('Linux 寫法：有空白用引號、~/ 開頭、括號包住、結尾沒有斜線、的mp4 不進路徑', function () {
    assert.deepStrictEqual(B.parseNatural('把 "/home/u/My Videos/課程 A/" 的mp4轉成逐字稿').inputPaths, ['/home/u/My Videos/課程 A/']);
    assert.deepStrictEqual(B.parseNatural('~/Videos/課程/ 轉成逐字稿 pdf').inputPaths, ['~/Videos/課程/']);
    assert.deepStrictEqual(B.parseNatural('（/home/u/Videos/課程/）轉成 docx').inputPaths, ['/home/u/Videos/課程/']);
    assert.deepStrictEqual(B.parseNatural('/home/u/Videos/課程/的mp4轉成 pdf').inputPaths, ['/home/u/Videos/課程/']);
    assert.deepStrictEqual(B.parseNatural('把/home/u/Videos/課程 轉成 pdf').inputPaths, ['/home/u/Videos/課程']);
    assert.deepStrictEqual(B.parseNatural('把 "/home/u/Videos/課程" 轉').errors, []);
  });
  check('Linux 寫法：輸出到絕對路徑（POSIX）', function () {
    const r = B.parseNatural('/home/u/Videos/課程/ 轉成逐字稿，輸出到 /home/u/out');
    assert.deepStrictEqual(r.inputPaths, ['/home/u/Videos/課程/']);
    assert.strictEqual(r.outputPath, '/home/u/out');
    assert.strictEqual(r.outputName, null);
  });
  check('「該資料夾底下的 X」：引號名、裸名、輸入是存取點（解析成子資料夾，不當成輸出名稱）', function () {
    const r1 = B.parseNatural('fap "課程" 的mp4轉成逐字稿，全部一起輸出到 該資料夾底下的 "逐字稿投影片報告"');
    assert.strictEqual(r1.accessName, '課程');
    assert.strictEqual(r1.outputSubfolder, '逐字稿投影片報告');
    assert.strictEqual(r1.outputPath, null);
    assert.strictEqual(r1.outputName, null);
    assert.deepStrictEqual(r1.errors, []);
    const r2 = B.parseNatural('fap "課程" 轉逐字稿，輸出到輸入資料夾底下的逐字稿投影片報告');
    assert.strictEqual(r2.outputSubfolder, '逐字稿投影片報告');
    assert.strictEqual(r2.outputName, null);
    assert.strictEqual(B.joinSubfolder('fap:課程', r1.outputSubfolder), 'fap:課程/逐字稿投影片報告');
    assert.strictEqual(B.joinSubfolder('fap:課程/第一單元/', 'X'), 'fap:課程/第一單元/X');
    assert.strictEqual(B.joinSubfolder('/home/u/v/a.mp4', 'X'), '/home/u/v/X');
    assert.strictEqual(B.joinSubfolder('C:\\影片\\課程\\', '報告'), 'C:\\影片\\課程\\報告');
  });
  check('失敗：沒有輸入（只有 Linux 指令名稱或只有說明）→ 錯誤訊息附下一步', function () {
    const r = B.parseNatural('/media-transcribe-videos 把 轉成逐字稿');
    assert.strictEqual(r.errors.length, 1);
    assert.ok(r.errors[0].indexOf('/home') >= 0, '錯誤訊息要舉 Linux 路徑例子');
    assert.strictEqual(B.parseNatural('/media-transcribe-videos').errors.length, 1, '單獨的指令名稱不能被當成路徑');
    assert.ok(B.parseNatural('轉成 pptx').errors.length === 1);
  });

  // ---- 2026-12-07：fap:名稱 後面直接接中文（不加空白） ----
  const FAP_USER = '幫我把fap:StepIntoEnglish_mxc3hu44的mp4轉換出逐字稿的投影片，要有每個聲音發生的畫面的keyframe在投影片上，要輸出pptx, docx, pdf 全部一起輸出到 該資料夾底下的 "逐字稿投影片報告"\n\n逐字稿是中英文混合';
  check('fap:名稱 接中文（無清單）：名稱在「的」前結束，輸出＝輸入資料夾底下的子資料夾，格式三種，說明不吞格式字眼', function () {
    const r = B.parseNatural(FAP_USER, {});
    assert.deepStrictEqual(r.inputRefs, ['fap:StepIntoEnglish_mxc3hu44']);
    assert.strictEqual(r.outputSubfolder, '逐字稿投影片報告');
    assert.strictEqual(r.outputName, null);
    assert.strictEqual(r.outputRef, null);
    assert.deepStrictEqual(r.errors, []);
    assert.deepStrictEqual(B.parseFormats(r.prompt).formats, ['pptx', 'docx', 'pdf']);
    assert.ok(r.prompt.indexOf('keyframe') >= 0 && r.prompt.indexOf('中英文混合') >= 0, 'prompt：' + r.prompt);
    assert.ok(r.prompt.indexOf('fap:') < 0 && r.prompt.indexOf('逐字稿投影片報告') < 0, 'prompt 不該留存取點與輸出名：' + r.prompt);
  });
  check('fap:名稱 接中文（有已知清單）：取最長的已知名稱前綴，即使名稱含中文助詞', function () {
    const r = B.parseNatural('把fap:課程的筆記本轉成逐字稿，輸出到 該資料夾底下的 "報告"', { labels: ['課程', '課程的筆記本'] });
    assert.deepStrictEqual(r.inputRefs, ['fap:課程的筆記本']);
    assert.strictEqual(r.outputSubfolder, '報告');
    const r2 = B.parseNatural('fap:課程的mp4轉成 pdf', { labels: ['課程'] });
    assert.deepStrictEqual(r2.inputRefs, ['fap:課程']);
  });
  check('fap:名稱 的邊界：空白、全形標點、引號都結束；fap:名稱/路徑 仍完整', function () {
    assert.deepStrictEqual(B.parseNatural('fap:abc_1，轉成 pdf').inputRefs, ['fap:abc_1']);
    assert.deepStrictEqual(B.parseNatural('fap:abc-1.2 轉成 pdf').inputRefs, ['fap:abc-1.2']);
    assert.deepStrictEqual(B.parseNatural('fap:abc/第一單元 轉成 pdf').inputRefs, ['fap:abc/第一單元']);
    assert.deepStrictEqual(B.parseNatural('fap:"my course" 轉 pdf').inputRefs, ['fap:my course']);
  });
  check('Linux 原文（前一則）用無清單解析：路徑、子資料夾、無錯誤（不含指令名稱）', function () {
    const r = B.parseNatural('幫我把/home/hungfu.lee/Videos/StepIntoEnglish/ 的mp4轉換出逐字稿的投影片，要有每個聲音發生的畫面的keyframe在投影片上，要輸出pptx, docx, pdf 全部一起輸出到 該資料夾底下的 "逐字稿投影片報告"', {});
    assert.deepStrictEqual(r.inputPaths, ['/home/hungfu.lee/Videos/StepIntoEnglish/']);
    assert.strictEqual(r.outputPath, '/home/hungfu.lee/Videos/StepIntoEnglish/逐字稿投影片報告');
    assert.deepStrictEqual(r.errors, []);
  });

  // ---- 2026-12-07：精細度（逐句／標準／概要）的說法、旗標、每頁字數與秒數 ----
  const BASE_CMD = '幫我把fap:StepIntoEnglish_mxc3hu44的mp4轉換出逐字稿的投影片，要輸出pptx, docx, pdf ';
  check('精細度：沒說就是 null（指令端當標準）；說法判讀：逐句／最細／每一句／細一點 → sentence', function () {
    assert.strictEqual(B.parseNatural(BASE_CMD, {}).detail, null);
    ['逐句', '最細', '詳細', '每一句', '細一點'].forEach(function (w) {
      assert.strictEqual(B.parseNatural(BASE_CMD + '，' + w, {}).detail, 'sentence', w);
    });
  });
  check('精細度：概要／簡短／粗一點 → summary；標準 → normal', function () {
    ['概要', '簡短', '粗一點'].forEach(function (w) { assert.strictEqual(B.parseNatural(BASE_CMD + '，' + w, {}).detail, 'summary', w); });
    assert.strictEqual(B.parseNatural(BASE_CMD + '，標準', {}).detail, 'normal');
  });
  check('精細度：旗標 --detail／--max-chars／--max-sec（優先於說法），旗標不留在說明裡', function () {
    const r = B.parseNatural(BASE_CMD + '概要 --detail sentence --max-chars 120 --max-sec 15', {});
    assert.strictEqual(r.detail, 'sentence');
    assert.strictEqual(r.maxChars, 120);
    assert.strictEqual(r.maxSec, 15);
    assert.ok(r.prompt.indexOf('--') < 0, '說明不該留旗標：' + r.prompt);
    assert.deepStrictEqual(B.parseFormats(r.prompt).formats, ['pptx', 'docx', 'pdf']);
    assert.deepStrictEqual(r.errors, []);
  });
  check('精細度：每頁大約N個字、每N秒一頁', function () {
    const r = B.parseNatural(BASE_CMD + '每頁大約200個字', {});
    assert.strictEqual(r.maxChars, 200);
    const r2 = B.parseNatural(BASE_CMD + '每30秒一頁', {});
    assert.strictEqual(r2.maxSec, 30);
    assert.strictEqual(B.parseNatural(BASE_CMD + '每 45 秒換一頁', {}).maxSec, 45);
  });
  check('精細度：不認得的 --detail 值 → 錯誤訊息（列出三個值）', function () {
    const r = B.parseNatural(BASE_CMD + '--detail foo', {});
    assert.ok(r.errors.some(function (e) { return /sentence/.test(e) && /summary/.test(e); }), '錯誤：' + r.errors.join('｜'));
  });

  check('版面判讀：沒有關鍵字與參數就是預設版面', function () {
    assert.strictEqual(B.parseLayout('要 pptx').mode, 'default');
    assert.strictEqual(B.parseLayout('').explicit, false);
  });
  check('版面判讀：自然語言觸發滿版', function () {
    ['做成滿版的簡報', '整張圖填滿畫面', '字幕疊在畫面上', '全版 pptx', 'full-bleed deck', '滿版'].forEach(function (p) {
      const r = B.parseLayout(p);
      assert.strictEqual(r.mode, 'fullbleed', p);
      assert.strictEqual(r.fit, 'cover', p);
      assert.strictEqual(r.caption, 'auto', p);
    });
  });
  check('版面判讀：參數 layout/fit/caption', function () {
    assert.deepStrictEqual(
      (({ mode, fit, caption }) => ({ mode, fit, caption }))(B.parseLayout('要 pptx layout=fullbleed fit=contain caption=bottom')),
      { mode: 'fullbleed', fit: 'contain', caption: 'bottom' });
    assert.strictEqual(B.parseLayout('滿版 layout=default').mode, 'default');
    assert.strictEqual(B.parseLayout('完整顯示 不裁切 滿版').fit, 'contain');
    assert.strictEqual(B.parseLayout('滿版，字幕放下方').caption, 'bottom');
  });

  // ---- 2026-12-13：fap:名稱/路徑 在有存取點清單時，路徑不再被丟掉（根因：takeFapToken 只取名稱） ----
  check('fap:名稱/路徑（有清單）：路徑一起取，不再只剩名稱', function () {
    const r = B.parseNatural('fap:cvc/CVC.mp4', { labels: ['cvc'] });
    assert.deepStrictEqual(r.inputRefs, ['fap:cvc/CVC.mp4']);
    assert.deepStrictEqual(r.errors, []);
  });
  check('fap:名稱/路徑（無清單）：路徑完整', function () {
    assert.deepStrictEqual(B.parseNatural('fap:cvc/CVC.mp4').inputRefs, ['fap:cvc/CVC.mp4']);
  });
  check('fap:名稱/路徑後面緊接中文：影片副檔名後截斷（有清單與無清單）', function () {
    assert.deepStrictEqual(B.parseNatural('fap:cvc/a.mp4轉逐字稿 pdf', { labels: ['cvc'] }).inputRefs, ['fap:cvc/a.mp4']);
    assert.deepStrictEqual(B.parseNatural('fap:cvc/a.mp4轉逐字稿 pdf').inputRefs, ['fap:cvc/a.mp4']);
  });
  check('fap:名稱/中文路徑：有清單與無清單都完整', function () {
    assert.deepStrictEqual(B.parseNatural('fap:課程/第一單元/4-2.mp4 轉 pdf', { labels: ['課程'] }).inputRefs, ['fap:課程/第一單元/4-2.mp4']);
    assert.deepStrictEqual(B.parseNatural('fap:課程/第一單元/影片.mp4轉成pdf').inputRefs, ['fap:課程/第一單元/影片.mp4']);
  });
  check('fap:名稱/路徑：路徑後面接全形標點就結束', function () {
    assert.deepStrictEqual(B.parseNatural('fap:cvc/a.mp4，轉成 pdf', { labels: ['cvc'] }).inputRefs, ['fap:cvc/a.mp4']);
  });
  check('已知限制（記錄用）：沒有副檔名的路徑，後面直接接中文會一起被當路徑', function () {
    assert.deepStrictEqual(B.parseNatural('fap:cvc/課程轉逐字稿', { labels: ['cvc'] }).inputRefs, ['fap:cvc/課程轉逐字稿']);
  });
  check('輸出資料夾路徑：自然語言「輸出到 fap:名稱/路徑」與 --out 都保留路徑', function () {
    assert.strictEqual(B.parseNatural('把 mp4 轉成 pdf 輸出到 fap:vmout/cvc_labels', { labels: ['cvc', 'vmout'] }).outputRef, 'fap:vmout/cvc_labels');
    assert.strictEqual(B.parseNatural('fap:cvc/CVC.mp4 --out fap:vmout/cvc_labels', { labels: ['cvc', 'vmout'] }).outputRef, 'fap:vmout/cvc_labels');
  });
  check('引號寫法不變：fap:"名稱/含空白路徑.mp4" 整段保留', function () {
    assert.deepStrictEqual(B.parseNatural('fap:"vr in/4-2 My Sound.mp4" 轉 pdf', { labels: ['vr in'] }).inputRefs, ['fap:vr in/4-2 My Sound.mp4']);
  });

  console.log('video_report_batch_core: ' + n + ' 項通過');
})().catch(function (e) { console.error(e); process.exit(1); });
