// video_report_fap_core.test.js — 存取點版批次的單元測試（假的存取點樹＋假的 deps，node 直接跑）。
'use strict';
const assert = require('assert');
const F = require('./video_report_fap_core.js');
const B = require('./video_report_batch_core.js');

// 假存取點：label → {perm:{read,readwrite}, realPathHint, tree:{name:{type:'directory'|'file', size, children}}}
function makeWorld(points) {
  const world = { points: points, writes: {}, staged: [], removed: [], pipelineCalls: [], logs: [] };
  const parseRef = (ref) => { const s = String(ref).replace(/^fap:/i, ''); const i = s.indexOf('/'); return { fapIdOrLabel: i < 0 ? s : s.slice(0, i), path: i < 0 ? '' : s.slice(i + 1) }; };
  const nodeAt = (label, path) => {
    let n = { type: 'directory', children: world.points[label].tree };
    for (const part of path.split('/').filter(Boolean)) {
      if (n.type !== 'directory' || !n.children[part]) throw new Error('NotFound: ' + part);
      n = n.children[part];
    }
    return n;
  };
  const deps = {
    parseRef,
    resolveRec: async (label) => { if (!world.points[label]) throw new Error('找不到存取點「' + label + '」'); return Object.assign({ label: label }, world.points[label]); },
    queryPerm: async (rec, mode) => world.points[rec.label].perm[mode === 'readwrite' ? 'readwrite' : 'read'],
    listDir: async (ref) => {
      const p = parseRef(ref), n = nodeAt(p.fapIdOrLabel, p.path);
      if (n.type !== 'directory') throw new Error('TypeMismatch');
      return { entries: Object.keys(n.children).sort().map((k) => ({ name: k, type: n.children[k].type })) };
    },
    readFile: async (ref) => { const p = parseRef(ref), n = nodeAt(p.fapIdOrLabel, p.path); if (n.type !== 'file') throw new Error('NotFound'); return { size: n.size, arrayBuffer: async () => new Uint8Array(n.size).buffer }; },
    statFile: async (ref) => {
      const p = parseRef(ref), key = p.fapIdOrLabel + '/' + p.path;
      if (world.writes[key] !== undefined) return world.noWriteStat ? 0 : 3; // 寫進去的檔案：大小 > 0（world.noWriteStat 模擬寫入後找不到）
      try { const n = nodeAt(p.fapIdOrLabel, p.path); return n.type === 'file' ? n.size : 0; } catch (_) { return 0; }
    },
    writeFile: async (ref, b64) => { const p = parseRef(ref); world.writes[p.fapIdOrLabel + '/' + p.path] = b64; },
    localStat: async (path) => (world.localFiles && world.localFiles[path]) ? { size: world.localFiles[path] } : null,
    stageFile: async (path, b64) => { world.staged.push(path); },
    readLocalBase64: async (path) => 'Zm9v:' + path,
    removeLocal: async (path) => { world.removed.push(path); },
    bytesToBase64: () => 'AAAA',
    join: (a, b) => a + '/' + b,
    runPipeline: async (o) => {
      world.pipelineCalls.push(o);
      if (String(o.base).indexOf('BROKEN') >= 0) throw new Error('ffprobe 讀不到影片長度');
      const files = {};
      o.deliver.forEach((f) => { if (f !== 'pptx' || o.deliver.indexOf('pptx') >= 0) files[f] = o.outDir + '/' + o.base + '.' + f; });
      return { files };
    },
    log: (t) => world.logs.push(t)
  };
  return { world, deps };
}

const vid = { type: 'file', size: 100 };
function sample() {
  return makeWorld({
    'MS': {
      perm: { read: 'granted', readwrite: 'granted' }, realPathHint: '',
      tree: {
        'a.mp4': vid, 'b.mov': vid, 'notes.txt': { type: 'file', size: 5 },
        'sub': { type: 'directory', children: { 'c.webm': vid, '.git': { type: 'directory', children: { 'x.mp4': vid } } } }
      }
    },
    'RO': { perm: { read: 'granted', readwrite: 'prompt' }, realPathHint: '', tree: { 'v.mp4': vid } },
    'OUTONLY': { perm: { read: 'granted', readwrite: 'granted' }, realPathHint: '', tree: {} }
  });
}

(async function () {
  let n = 0;
  const t = async (name, fn) => { await fn(); n++; };

  await t('資料夾輸入（第一層）：只處理影片，預設輸出在輸入資料夾底下，三個格式都產', async () => {
    const { world, deps } = sample();
    const r = await F.run(deps, { inputs: ['fap:MS'], workRoot: 'W' });
    assert.strictEqual(r.outputRef, 'fap:MS/逐字稿投影片報告');
    assert.deepStrictEqual(r.summary.ok.map((x) => x.name), ['a.mp4', 'b.mov']);
    assert.deepStrictEqual(Object.keys(world.writes).sort(), [
      'MS/逐字稿投影片報告/a.docx', 'MS/逐字稿投影片報告/a.pdf', 'MS/逐字稿投影片報告/a.pptx',
      'MS/逐字稿投影片報告/b.docx', 'MS/逐字稿投影片報告/b.pdf', 'MS/逐字稿投影片報告/b.pptx']);
    assert.strictEqual(world.pipelineCalls.length, 2);
    assert.ok(world.removed.length === 2, '每支用完都清掉暫存');
  });

  await t('遞迴：子資料夾的影片也收，但略過 .git 與輸出資料夾本身', async () => {
    const { deps } = sample();
    const r = await F.run(deps, { inputs: ['fap:MS'], recursive: true, workRoot: 'W', prompt: '只要 pdf' });
    assert.deepStrictEqual(r.summary.ok.map((x) => x.name), ['a.mp4', 'b.mov', 'c.webm']);
    assert.deepStrictEqual(r.formats, ['pptx', 'pdf']);
  });

  await t('格式判讀：只要 docx 就只寫 docx', async () => {
    const { world, deps } = sample();
    await F.run(deps, { inputs: ['fap:MS'], workRoot: 'W', prompt: '做成 word 文件' });
    assert.deepStrictEqual(Object.keys(world.writes).sort(), ['MS/逐字稿投影片報告/a.docx', 'MS/逐字稿投影片報告/b.docx']);
  });

  await t('續跑：輸出已在且大於 0 就跳過，--force 才重做', async () => {
    const { world, deps } = sample();
    world.points.MS.tree['逐字稿投影片報告'] = { type: 'directory', children: {
      'a.pptx': { type: 'file', size: 9 }, 'a.docx': { type: 'file', size: 9 }, 'a.pdf': { type: 'file', size: 0 } } };
    const r = await F.run(deps, { inputs: ['fap:MS'], workRoot: 'W' });
    assert.deepStrictEqual(r.summary.skipped.map((x) => x.name), []);
    assert.deepStrictEqual(r.summary.ok.map((x) => x.name), ['a.mp4', 'b.mov'], 'a.pdf 是 0 位元組，不算完成');
    world.points.MS.tree['逐字稿投影片報告'].children['a.pdf'].size = 4;
    const r2 = await F.run(deps, { inputs: ['fap:MS'], workRoot: 'W' });
    // r 已經把 a.mp4、b.mov 的輸出寫進存取點（且驗證存在），第二次跑兩支都跳過
    assert.deepStrictEqual(r2.summary.skipped.map((x) => x.name), ['a.mp4', 'b.mov']);
    const r3 = await F.run(deps, { inputs: ['fap:MS'], workRoot: 'W', force: true });
    assert.strictEqual(r3.summary.skipped.length, 0);
  });

  await t('唯讀的輸出存取點：明確報錯，不寫到別處', async () => {
    const { world, deps } = sample();
    await assert.rejects(F.run(deps, { inputs: ['fap:MS'], output: 'fap:RO/out', workRoot: 'W' }), /存取點「RO」不可寫入/);
    assert.strictEqual(Object.keys(world.writes).length, 0);
    assert.strictEqual(world.pipelineCalls.length, 0, '權限不對就不開始跑');
  });

  await t('唯讀的輸入存取點：報錯', async () => {
    const { deps, world } = sample();
    world.points.RO.perm.read = 'denied';
    await assert.rejects(F.run(deps, { inputs: ['fap:RO/v.mp4'], output: 'fap:OUTONLY/o', workRoot: 'W' }), /存取點「RO」不可讀取/);
  });

  await t('輸入存取點與輸出存取點不同：輸出到指定的存取點，輸入資料夾內不排除', async () => {
    const { world, deps } = sample();
    world.points.OUTONLY.tree = {};
    const r = await F.run(deps, { inputs: ['fap:MS'], output: 'fap:OUTONLY/結果', workRoot: 'W', prompt: '只要 pptx' });
    assert.strictEqual(r.outputRef, 'fap:OUTONLY/結果');
    assert.deepStrictEqual(Object.keys(world.writes).sort(), ['OUTONLY/結果/a.pptx', 'OUTONLY/結果/b.pptx']);
  });

  await t('單檔輸入（fap:名稱/路徑）：預設輸出在它所在資料夾', async () => {
    const { deps } = sample();
    const r = await F.run(deps, { inputs: ['fap:MS/sub/c.webm'], workRoot: 'W', prompt: 'pdf' });
    assert.strictEqual(r.outputRef, 'fap:MS/sub/逐字稿投影片報告');
    assert.deepStrictEqual(r.summary.ok.map((x) => x.name), ['c.webm']);
  });

  await t('多檔輸入與壞檔：一支失敗不影響其他，清單與進度正確', async () => {
    const { world, deps } = sample();
    world.points.MS.tree['BROKEN.mp4'] = vid;
    const r = await F.run(deps, { inputs: ['fap:MS/a.mp4', 'fap:MS/BROKEN.mp4'], output: 'fap:MS/out', workRoot: 'W', prompt: 'docx' });
    assert.deepStrictEqual(r.summary.ok.map((x) => x.name), ['a.mp4']);
    assert.strictEqual(r.summary.failed[0].name, 'BROKEN.mp4');
    assert.match(r.summary.failed[0].error, /ffprobe/);
    assert.ok(world.logs.some((l) => l.indexOf('失敗 BROKEN.mp4') >= 0));
  });

  await t('有實體路徑提示且大小一致：直接用本機檔，不複製', async () => {
    const { world, deps } = sample();
    world.points.MS.realPathHint = 'D:/videos';
    world.localFiles = { 'D:/videos/a.mp4': 100 };
    await F.run(deps, { inputs: ['fap:MS/a.mp4'], output: 'fap:MS/out', workRoot: 'W', prompt: 'docx' });
    assert.strictEqual(world.pipelineCalls[0].video, 'D:/videos/a.mp4');
    assert.strictEqual(world.staged.length, 0);
  });

  await t('同步檢查（prepare）：不存在的輸入檔直接丟錯，不開始轉換', async () => {
    const { world, deps } = sample();
    await assert.rejects(F.prepare(deps, { inputs: ['fap:MS/nope.mp4'], output: 'fap:MS/out', workRoot: 'W' }), /找不到或無法讀取：fap:MS\/nope\.mp4/);
    assert.strictEqual(world.pipelineCalls.length, 0);
  });

  await t('同步檢查（prepare）：非影片副檔名的單檔直接丟錯', async () => {
    const { deps } = sample();
    await assert.rejects(F.prepare(deps, { inputs: ['fap:MS/notes.txt'], output: 'fap:MS/out', workRoot: 'W' }), /不是影片副檔名/);
  });

  await t('同步檢查（prepare）：唯讀輸出存取點直接丟錯，回傳前不跑任何轉換', async () => {
    const { world, deps } = sample();
    await assert.rejects(F.prepare(deps, { inputs: ['fap:MS'], output: 'fap:RO/x', workRoot: 'W' }), /存取點「RO」不可寫入/);
    assert.strictEqual(world.pipelineCalls.length, 0);
  });

  await t('同步檢查（prepare）：通過後回傳待處理清單與輸出位置，轉換在 execute 才開始', async () => {
    const { world, deps } = sample();
    const prep = await F.prepare(deps, { inputs: ['fap:MS'], workRoot: 'W', prompt: 'pdf' });
    assert.strictEqual(prep.outRef, 'fap:MS/逐字稿投影片報告');
    assert.deepStrictEqual(prep.queue.map((q) => q.name), ['a.mp4', 'b.mov']);
    assert.strictEqual(world.pipelineCalls.length, 0, 'prepare 不應該開始轉換');
    const s = await F.execute(deps, prep);
    assert.deepStrictEqual(s.ok.map((x) => x.name), ['a.mp4', 'b.mov']);
  });

  await t('只輸出到對話（chatOnly）：不需要存取點、不寫入任何存取點、結果在 chatDir，回傳 chatFiles', async () => {
    const { world, deps } = sample();
    const prep = await F.prepare(deps, { inputs: ['fap:MS/sub'], workRoot: 'W', prompt: 'pdf', chatOnly: true, chatDir: 'W/chat-1' });
    assert.strictEqual(prep.outRef, null);
    assert.strictEqual(prep.queue.filter((q) => !q.skipReason).length, 1, '對話輸出不做續跑跳過');
    // 假裝 pipeline 真的寫出了本機檔（execute 會再確認存在且 > 0）
    world.localFiles = { 'W/chat-1/1/c.pdf': 5, 'W/chat-1/1/c.pptx': 5 };
    const s = await F.execute(deps, prep);
    assert.deepStrictEqual(Object.keys(world.writes), [], '對話輸出不寫入存取點');
    assert.strictEqual(world.pipelineCalls[0].outDir, 'W/chat-1/1');
    // 只說 pdf：pdf 需要 pptx，pptx 保留並一起交付（跟資料夾輸出一致）
    assert.deepStrictEqual(s.chatFiles.map((c) => c.name).sort(), ['c.pdf', 'c.pptx']);
    const pdf = s.chatFiles.filter((c) => c.fmt === 'pdf')[0];
    assert.strictEqual(pdf.local, 'W/chat-1/1/c.pdf');
  });

  await t('只輸出到對話：沒有 chatDir 直接丟錯（不靜默）', async () => {
    const { deps } = sample();
    await assert.rejects(F.prepare(deps, { inputs: ['fap:MS'], workRoot: 'W', chatOnly: true }), /chatDir/);
  });

  await t('假完成：存取點裡沒有影片 → 直接報錯（NO_VIDEOS），訊息說掃了哪裡、只掃第一層、副檔名，不是「完成」', async () => {
    const { world, deps } = makeWorld({ 'EMPTY': { perm: { read: 'granted', readwrite: 'granted' }, realPathHint: '', tree: { 'readme.txt': { type: 'file', size: 3 }, 'sub': { type: 'directory', children: { 'x.mp4': { type: 'file', size: 9 } } } } } });
    let err = null;
    try { await F.prepare(deps, { inputs: ['fap:EMPTY'], output: 'fap:EMPTY/out', workRoot: 'W' }); } catch (e) { err = e; }
    assert.ok(err, '應該報錯');
    assert.strictEqual(err.code, 'NO_VIDEOS');
    assert.ok(err.message.indexOf('沒有找到影片') >= 0, '訊息要說沒有找到影片');
    assert.ok(err.message.indexOf('只掃第一層') >= 0, '訊息要說掃的範圍（只掃第一層）');
    assert.ok(err.message.indexOf('找到 0 支影片') >= 0);
    assert.ok(err.message.indexOf('副檔名：mp4 mkv mov webm avi') >= 0, '副檔名要列出影片副檔名，不是索引');
    assert.ok(err.message.indexOf('遞迴') >= 0, '訊息要建議遞述（子資料夾）');
    assert.ok(err.message.indexOf('🎬 影片報告完成') < 0 && err.message.indexOf('完成') < 0, '不可以印完成');
    assert.strictEqual(world.pipelineCalls.length, 0);
  });

  await t('假完成：寫入後重新讀取找不到（或空檔）→ 該檔算失敗，結果不是完成', async () => {
    const { world, deps } = sample();
    world.noWriteStat = true;
    const r = await F.run(deps, { inputs: ['fap:MS/sub'], workRoot: 'W', prompt: 'pdf' });
    assert.strictEqual(r.summary.ok.length, 0);
    assert.ok(r.summary.failed.length >= 1);
    assert.ok(/寫入後驗證失敗/.test(r.summary.failed[0].error));
    assert.deepStrictEqual(r.summary.outputs, []);
    const res = B.buildRunResult({ scan: r.summary.scan, summary: r.summary, outputs: r.summary.outputs, outputDir: r.summary.outputDir });
    assert.strictEqual(res.status, 'failed');
    assert.strictEqual(res.completed, false);
  });

  await t('輸出清單：寫進去並驗證過的檔案才會列進 outputs（名稱、大小、位置）', async () => {
    const { world, deps } = sample();
    const r = await F.run(deps, { inputs: ['fap:MS/sub'], workRoot: 'W', prompt: 'pdf' });
    assert.ok(r.summary.outputs.length >= 1);
    assert.strictEqual(r.summary.outputs[0].where, 'fap:MS/sub/逐字稿投影片報告');
    assert.ok(r.summary.outputs.every((o) => o.size > 0));
    assert.ok(Object.keys(world.writes).length === r.summary.outputs.length);
  });

  console.log('video_report_fap_core: ' + n + ' 項通過');
})().catch(function (e) { console.error(e); process.exit(1); });
