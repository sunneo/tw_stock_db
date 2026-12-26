'use strict';
// 狀態存檔介面的純邏輯：存檔清單的讀取、縮圖、刪除；備用樣式與桌面版一致；內嵌的是目前的原始碼。畫面與操作由 tools/state-ui 驗。
const assert = require('assert'), fs = require('fs'), path = require('path');
const S = require('./state_ui.js'), { FapMountFs, MemoryBackend } = require('../../../terminal/fapfs_core.js'), P = require('../../../terminal/private_fs.js');
const root = path.join(__dirname, '../../../..'), rd = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
const norm = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').split(';').map((x) => x.replace(/\s+/g, '').trim()).filter(Boolean).sort();
(async () => {
  // 桌面版的 .fa-pill 與備用樣式逐項相同
  const html = rd('index.html'), rule = (sel) => { const i = html.indexOf(sel); assert(i > 0, '找不到樣式 ' + sel); return html.slice(html.indexOf('{', i) + 1, html.indexOf('}', i)); };
  assert.deepStrictEqual(norm(rule(', .fa-pill {')), norm(S.PILL.base.replace('var(--fa-pill-h,28px)', 'var(--fa-pill-h)')));
  assert.deepStrictEqual(norm(rule('.fa-pill[data-tone="light"] {')), norm(S.PILL.light)); assert(/--fa-pill-h: 28px/.test(html));
  // 內嵌的內容就是原始檔
  const fa = rd('src/floating-assistant.js');
  for (const [f, t] of [['src/winewasm/wine-native/web/state_ui.js', 'WINESTATE'], ['src/terminal/private_fs.js', 'PRIVFS']]) assert(fa.slice(fa.indexOf('/* ' + t + '-BEGIN */'), fa.indexOf('/* ' + t + '-END */')).includes('\n' + rd(f) + '\n'), f + ' 改過但沒有重新內嵌：python tools/embed_state_ui.py');

  const be = new MemoryBackend({}), store = S.createStore({ open: async (fn) => fn(new FapMountFs(be, { label: 'wine-states', writable: true })) }), ready = { dir: 'abc', compat: { format: 1, pack: 'p', exe: 'e' } };
  const put = (n, j, len) => { be._put('/abc/' + n + '.wsave', new Uint8Array(len)); be._put('/abc/' + n + '.json', new TextEncoder().encode(typeof j === 'string' ? j : JSON.stringify(j))); };
  assert.deepStrictEqual(await store.list(ready), [], '資料夾還不存在＝空清單');
  put('a', { time: 1000, program: 'G.exe', format: 1, pack: 'p', exe: 'e', bytes: 10 }, 10); put('b', { time: 3000, format: 1, pack: 'p', exe: 'e', bytes: 99 }, 10); put('c', '壞掉', 5); put('d', { time: '2026-12-26T00:00:00Z', format: 2, pack: 'p', exe: 'e' }, 7); be._put('/abc/e.json', new TextEncoder().encode('{"time":5}')); be._put('/abc/f.wsave', new Uint8Array(3)); be._put('/other/z.wsave', new Uint8Array(3)); be._put('/other/z.json', new TextEncoder().encode('{}'));
  let l = await store.list(ready); assert.deepStrictEqual(l.map((x) => x.name), ['d', 'b', 'a', 'e', 'c'], '新的在前；沒有說明檔的不列');
  const why = (n) => S.whyNot(l.find((x) => x.name === n), ready.compat); assert.strictEqual(why('a'), ''); assert(/沒有寫完整/.test(why('b'))); assert(/讀不出來/.test(why('c'))); assert(/別的版本/.test(why('d'))); assert(/不見了/.test(why('e'))); assert(/遊戲程式/.test(S.whyNot(l.find((x) => x.name === 'a'), { exe: 'x' })));
  assert.strictEqual(await store.attach(ready, 'a', { '.jpg': new Uint8Array([255, 216, 1]), '.start': new TextEncoder().encode('{"path":"/work/G.exe","args":"-w","cwd":"/work"}') }), true); assert.strictEqual(await store.attach(ready, 'a', { '.jpg': new Uint8Array([255, 216]) }), true, '同名重存會換掉'); assert(!be.files.has('/abc/a.start'), '沒給的舊附屬檔要刪掉'); assert.strictEqual(await store.attach(ready, '沒有', {}), false); assert.strictEqual(await store.attach(ready, 'nope', { '.jpg': new Uint8Array(2) }), false, '存檔不在就不留縮圖');
  l = await store.list(ready); assert.deepStrictEqual([...l.find((x) => x.name === 'a').thumb], [255, 216]);
  assert.deepStrictEqual((await store.list()).map((x) => x.dir + '/' + x.name).filter((x) => /z|a$/.test(x)).sort(), ['abc/a', 'other/z'], '不指定程式＝全部'); assert.strictEqual((await store.list({ dir: 'wine-states/abc' })).length, 5, '執行器給的資料夾帶 wine-states/');
  for (const n of ['魔王 前-1', 'a.b', '..a']) assert.strictEqual(S.nameErr(n), ''); for (const n of ['', '.', '..', 'a/b', 'a\\b', 'a:b', 'x'.repeat(81), 'a\n', undefined]) assert(S.nameErr(n), String(n));
  await store.remove(ready, ['a', '../other/z', 'c']); assert(!['a', 'c'].some((n) => ['.wsave', '.json', '.jpg'].some((x) => be.files.has('/abc/' + n + x)))); assert(be.files.has('/other/z.wsave') && be.files.has('/abc/d.wsave'), '只刪指定的，不能跑到別的資料夾');
  for (const dir of ['..', '../x', 'a/b', '', undefined, '.x']) await assert.rejects(store.list({ dir }), /資料夾/);

  // 重置、匯出入、搬移都不碰狀態存檔
  const parts = { work: new MemoryBackend({}), c: new MemoryBackend({ '/a.txt': 'x' }), 'wine-states': new MemoryBackend({ '/abc/s.wsave': 'keep' }) };
  for (const p of Object.values(parts)) p.close = () => {};
  const pv = new P.PrivateStore({ T: {}, Fap: require('../../../terminal/fapfs_core.js'), nav: { storage: { getDirectory() {} } } }); pv.kind = 'opfs'; pv.work = new FapMountFs(parts.work, { label: 'work', writable: true }); pv._open = async (k, lb, part) => parts[part];
  await pv.wipe('c'); await pv.wipe('work'); assert(!parts.c.files.has('/a.txt') && parts['wine-states'].files.has('/abc/s.wsave')); assert(!Buffer.from(await pv.exportTar()).includes('s.wsave'));
  const release = await pv.lock('c'); assert.strictEqual(await pv.part(P.STATES, (f) => f.statSync('/abc/s.wsave').size), 4, '遊戲執行中（C 槽鎖住）也能管理存檔'); release();
  pv.kind = 'memory'; assert.strictEqual(await pv.part(P.STATES, (f) => f.statSync('/abc/s.wsave').size), 4, '終端機檔案只在記憶體時照樣能管理'); pv.nav = {}; await assert.rejects(async () => pv.part(P.STATES, () => 1), /不能存放/, '沒有 OPFS 就說明');
  assert(/^20261226-210409$/.test(S.stamp(new Date(2026, 11, 26, 21, 4, 9)))); assert.strictEqual(S.size(34e6), '32.4 MB'); assert.strictEqual(S.size(3), '1 KB');
  console.log('state_ui：全部通過');
})().catch((e) => { console.error(e); process.exit(1); });
