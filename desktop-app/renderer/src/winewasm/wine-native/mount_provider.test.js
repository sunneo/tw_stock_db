'use strict';
/* 直接掛載：Wine 端（另一個執行緒，Atomics.wait）經共享記憶體讀寫真實資料夾（桌面版的 fsx-sync.js 後端）。
 * node mount_provider.test.js [真實遊戲資料夾]；給資料夾時逐檔比對 sha256（唯讀，不寫）。 */
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const T = require('../../terminal/fapfs_transport.js'), { FapMountFs } = require('../../terminal/fapfs_core.js');
const { MountProvider, CowSync } = require('./mount_provider.js');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
function tree(root) { const o = {}; const walk = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) { o[r + '/'] = 'dir'; walk(path.join(d, e.name), r); } else o[r] = sha(fs.readFileSync(path.join(d, e.name))); } }; walk(root, ''); return o; }

if (!isMainThread) {
  const vfs = require('./web/shims.js').MODULES.fs;
  const { sab, writable, game } = workerData;
  const be = new T.ChannelBackend(sab, (m) => parentPort.postMessage(Object.assign({ type: 'mount' }, m)), { poke: true, timeoutMs: 20000 });
  const store = new FapMountFs(be, { label: 't', writable, maxBlocks: 64 }), out = {};
  if (game) {   // 整個遊戲資料夾循序讀出比對
    const p = new MountProvider(store, '/', {}); const h = {}; let bytes = 0; const t0 = Date.now(); let big = null;
    const walk = (rel) => { for (const n of p.list(rel)) { const r = rel ? rel + '/' + n : n, st = p.stat(r); if (st.isDirectory) { walk(r); continue; } if (!big || st.size > big.size) big = { r, size: st.size }; const c = crypto.createHash('sha256'); for (let o = 0; o < st.size;) { const b = p.read(r, o, 65536 * 5 + 7); assert(b.length); c.update(b); o += b.length; } h[r] = c.digest('hex'); bytes += st.size; } };
    walk(''); out.hash = h; out.bytes = bytes; out.ms = Date.now() - t0;
    out.random = []; for (let i = 0; i < 200; i++) { const off = Math.floor((i * 7919331) % (big.size - 5000)), len = 1 + (i * 37) % 4999; out.random.push([off, len, sha(p.read(big.r, off, len))]); } out.big = big;
  } else if (workerData.rename) {   // 改名＝寫新檔＋刪舊檔：新檔沒存好，舊檔一定要留著；恢復正常後才刪
    const { dir, mode } = workerData.rename, p = new MountProvider(store, '/game', {}), wh = new Set(), unsaved = [], R = '/tmp/.wine-exe/';
    const cow = new CowSync({ fs: vfs, cowDir: R, store, base: '/game', provider: p, whiteouts: wh, onUnsaved: (r, b, why) => unsaved.push([r, b && Buffer.from(b).toString(), why]) });
    const from = dir ? 'Sub/x.dat' : 'mod.txt', to = dir ? 'New/x.dat' : 'mod2.txt', text = Buffer.from(p.read(from, 0, 99));
    vfs.mkdirSync(R + (dir ? 'New' : ''), { recursive: true }); vfs.writeFileSync(R + 'tmp.bin', text); vfs.renameSync(R + 'tmp.bin', R + to); wh.add(from); if (dir) wh.add('Sub');
    const w0 = be.writeFile, s0 = be.stat, there = () => { const has = (r) => { try { return !!s0.call(be, '/game/' + r); } catch (_) { return false; } }; return [has(from), has(to)]; };
    be.writeFile = function (path, ...a) { if (!path.endsWith(to)) return w0.call(be, path, ...a); if (mode === 'error') throw new Error('磁碟滿了'); return { ok: false, conflict: true }; };
    if (mode === 'conflict') be.stat = function (path) { return path.endsWith(to) ? { kind: 'file', size: 3, mtime: 12345 } : s0.call(be, path); };
    // 第一次查目的地時還沒有這個檔案，送出時才發現外部放了一個
    if (mode === 'conflict') store.statCache.set('/game/' + to, null);
    cow.poll(true); assert.deepStrictEqual(there(), [true, false]); cow.poll(true); cow.poll(); cow.poll(); assert.deepStrictEqual(there(), [true, false], '新檔沒存好，舊檔不可刪');
    assert.strictEqual(unsaved.filter((u) => u[0] === to).length, 1, '同一份內容只通知一次'); assert.strictEqual(unsaved.find((u) => u[0] === to)[1], text.toString()); assert(unsaved.some((u) => u[0] === from && u[1] === null)); assert(cow.stats.held >= 1);
    be.writeFile = w0; be.stat = s0; cow.poll(); assert.deepStrictEqual(there(), [false, true], '恢復正常後：新檔存好、舊檔刪掉'); out.text = text.toString(); out.to = to;
  } else {
    const p = new MountProvider(store, '/game', { hide: new Set(['ddraw.dll']), extra: { 'ddraw.dll': new Uint8Array([1, 2, 3]) } });
    out.list = p.list('').sort(); out.sub = p.list('Sub').sort(); out.big = sha(p.read('big.bin', 0, p.stat('big.bin').size)); out.mid = sha(p.read('big.bin', 1500000, 1300000));
    out.missing = p.stat('nope.dat'); p.read('conflict.txt', 0, 4); out.case = p.stat('BIG.BIN'); out.shim = p.read('ddraw.dll', 0, 3).length;
    const calls0 = be.calls; for (let i = 0; i < 1000; i++) { p.stat('nope' + i); p.stat('Sub/none' + i); p.stat('big.bin'); } out.negCalls = be.calls - calls0;
    const unsaved = [], wh = new Set(); vfs.mkdirSync('/tmp/.wine-exe/new/deep', { recursive: true });
    const cow = new CowSync({ fs: vfs, cowDir: '/tmp/.wine-exe', store, base: '/game', provider: p, whiteouts: wh, skip: (r) => r === 'ddraw.dll', onUnsaved: (r, b, why) => unsaved.push([r, b && b.length, why]) });
    const put = (rel, text) => { const fd = vfs.openSync('/tmp/.wine-exe/' + rel, 'w+'); vfs.writeSync(fd, Buffer.from(text), 0, text.length, 0); vfs.closeSync(fd); };
    vfs.writeFileSync('/tmp/.wine-exe/keep.txt', Buffer.from('keep me'));   // 只是開檔種進來、沒改過
    vfs.writeFileSync('/tmp/.wine-exe/ddraw.dll', Buffer.from('xx'));
    put('new/deep/a.sav', 'first'); put('mod.txt', 'changed'); wh.add('del.txt');
    cow.poll(); out.afterStat = p.stat('new/deep/a.sav'); out.afterRead = Buffer.from(p.read('mod.txt', 0, 99)).toString(); out.delStat = p.stat('del.txt');
    put('new/deep/a.sav', 'second!'); cow.poll(); const w0 = be.calls; cow.poll(); out.idleCalls = be.calls - w0;
    if (writable) { // 資料夾：建立後刪掉（檔案先刪、深的先刪）；裡面還有東西就不刪
      const R = '/tmp/.wine-exe/'; vfs.mkdirSync(R + 'rd/in', { recursive: true }); put('rd/in/f', 'x'); cow.poll(); assert.strictEqual(p.stat('rd/in/f').size, 1); vfs.unlinkSync(R + 'rd/in/f'); vfs.rmdirSync(R + 'rd/in'); vfs.rmdirSync(R + 'rd'); for (const r of ['rd', 'rd/in', 'rd/in/f']) wh.add(r); cow.poll(); assert.strictEqual(p.stat('rd'), null);
      wh.add('Sub'); const n0 = unsaved.length; cow.poll(); assert(p.stat('Sub/x.dat') && unsaved.length === n0 + 1); unsaved.length = n0; cow.stats.errors--; wh.delete('Sub');
    }
    if (writable) { // 寫到一半的大檔：執行中不每次重存，停一輪才存
      const big = '/tmp/.wine-exe/new/big.tmp', chunk = Buffer.alloc(5 << 20, 1), fd = vfs.openSync(big, 'w+'); vfs.writeSync(fd, chunk, 0, chunk.length, 0); cow.poll(true); assert.strictEqual(p.stat('new/big.tmp'), null); vfs.writeSync(fd, chunk, 0, 10, chunk.length); cow.poll(true); assert.strictEqual(p.stat('new/big.tmp'), null); cow.poll(true); assert.strictEqual(p.stat('new/big.tmp').size, chunk.length + 10); vfs.closeSync(fd); vfs.unlinkSync(big); wh.add('new/big.tmp'); cow.poll(); assert.strictEqual(p.stat('new/big.tmp'), null); }
    parentPort.postMessage({ type: 'external' }); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);   // 主執行緒改 conflict.txt
    put('conflict.txt', 'mine'); cow.poll(); cow.poll();
    out.unsaved = unsaved; out.stats = cow.stats; out.ahead = [be.aheadSent, be.aheadHits]; out.store = store.stats;
  }
  parentPort.postMessage({ type: 'done', out });
} else (async () => {
  const run = async (root, writable, extra, onExternal) => {
    const be = new T.IpcSyncBackend('r', (() => { const h = require('../../../../fsx-sync.js').create({ find: () => ({ rootPath: root }) }); return (q) => h.handle(q); })());
    const port = await new T.MountPort({ backend: be, writable }).open();
    return new Promise((ok, no) => {
      const w = new Worker(__filename, { workerData: Object.assign({ sab: port.sab, writable }, extra) });
      w.on('message', (m) => { if (m.type === 'mount') port.onMessage(m); else if (m.type === 'external') onExternal(); else { w.terminate(); ok(m.out); } }); w.on('error', no);
    });
  };
  if (process.argv[2]) {
    const root = path.resolve(process.argv[2]), want = tree(root); for (const k of Object.keys(want)) if (want[k] === 'dir') delete want[k];
    const o = await run(root, false, { game: true });
    assert.deepStrictEqual(o.hash, want); const fd = fs.openSync(path.join(root, o.big.r), 'r'); for (const [off, len, h] of o.random) { const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, off); assert.strictEqual(sha(b), h); }
    console.log('真實資料夾：' + Object.keys(want).length + ' 檔、' + (o.bytes / 1048576).toFixed(1) + ' MB sha256 全同；' + o.big.r + ' 隨機讀 200 次相同；讀取 ' + o.ms + ' 毫秒'); return;
  }
  const mk = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mnt-')), g = path.join(d, 'game'); fs.mkdirSync(path.join(g, 'Sub'), { recursive: true }); const big = Buffer.alloc(5 * 1048576 + 123); for (let i = 0; i < big.length; i++) big[i] = (i * 31 + (i >> 11)) & 255; fs.writeFileSync(path.join(g, 'big.bin'), big); for (const [n, t] of [['keep.txt', 'keep me'], ['mod.txt', 'old'], ['del.txt', 'bye'], ['conflict.txt', 'orig'], ['DDraw.dll', 'original dll'], ['Sub/x.dat', 'x']]) fs.writeFileSync(path.join(g, n), t); return { d, g, big }; };
  {
    const { d, g, big } = mk(); const before = tree(d);
    const o = await run(d, true, {}, () => fs.writeFileSync(path.join(g, 'conflict.txt'), 'changed outside'));
    assert.deepStrictEqual(o.list, ['Sub', 'big.bin', 'conflict.txt', 'ddraw.dll', 'del.txt', 'keep.txt', 'mod.txt']); assert.deepStrictEqual(o.sub, ['x.dat']);
    assert.strictEqual(o.big, sha(big)); assert.strictEqual(o.mid, sha(big.subarray(1500000, 2800000))); assert.strictEqual(o.missing, null); assert.ok(o.case && o.case.size > 0, '大小寫不同也要找得到（Windows 檔案系統）'); assert.strictEqual(o.shim, 3);
    assert.ok(o.negCalls <= 2, '找不到的檔名不該每次往返：' + o.negCalls); assert.strictEqual(o.idleCalls, 0);
    assert.strictEqual(o.afterRead, 'changed'); assert.strictEqual(o.delStat, null); assert.strictEqual(o.afterStat.size, 5);
    const after = tree(d); const want = Object.assign({}, before); delete want['game/del.txt']; want['game/mod.txt'] = sha('changed'); want['game/new/'] = 'dir'; want['game/new/deep/'] = 'dir'; want['game/new/deep/a.sav'] = sha('second!'); want['game/conflict.txt'] = sha('changed outside');
    assert.deepStrictEqual(after, want); assert.strictEqual(o.unsaved.length, 1); assert.strictEqual(o.unsaved[0][0], 'conflict.txt'); assert.strictEqual(o.unsaved[0][1], 4);
    assert.ok(o.ahead[1] >= 2, '預讀有命中 ' + o.ahead);
    console.log('ok 讀取、子資料夾、快取、寫回、刪除、衝突；', JSON.stringify([o.stats, o.ahead, o.store])); fs.rmSync(d, { recursive: true, force: true });
  }
  for (const dir of [false, true]) for (const mode of ['error', 'conflict']) {
    const { d } = mk(), before = tree(d), o = await run(d, true, { rename: { dir, mode } }, () => {}), want = Object.assign({}, before);
    if (dir) { delete want['game/Sub/']; delete want['game/Sub/x.dat']; want['game/New/'] = 'dir'; } else delete want['game/mod.txt'];
    want['game/' + o.to] = sha(o.text); assert.deepStrictEqual(tree(d), want); console.log('ok 改名' + (dir ? '資料夾' : '檔案') + '，新檔' + (mode === 'error' ? '寫入失敗' : '衝突') + '：舊檔保留，恢復後才刪'); fs.rmSync(d, { recursive: true, force: true });
  }
  {
    const { d } = mk(); const before = tree(d); const o = await run(d, false, {}, () => {});
    assert.deepStrictEqual(tree(d), before, '唯讀掛載不可改動任何檔案'); assert.ok(o.unsaved.some((u) => u[0] === 'new/deep/a.sav' && u[1] === 5) && o.unsaved.some((u) => u[0] === 'mod.txt'));
    console.log('ok 唯讀掛載：真實資料夾不變，內容交回另存'); fs.rmSync(d, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
