'use strict';
/* 狀態存檔的產品端：檔案合併規則（使用者的檔案不可被舊內容蓋掉）、開著的檔案核對、排隊與回覆、版本與指紋不同要拒絕。整機存讀由 page-run 驗收。 */
const assert = require('assert'), SH = require('./web/shims.js'), Module = require('module');
const fs = SH.MODULES.fs, real = Module._load; Module._load = function (n, ...a) { return n === 'fs' ? fs : real.call(this, n, ...a); };
const { createStateSlots, createFileRules, fingerprint, safeName } = require('./state_slots.js'), SS = require('./savestate.js'), { CowSync, MountProvider } = require('./mount_provider.js'); Module._load = real;
const B = (s) => new TextEncoder().encode(s), T = (b) => new TextDecoder().decode(b);

// 假的真實資料夾：寫入與刪除都記下來
class Disk {
  constructor(o) { this.f = new Map(Object.entries(o).map(([k, v]) => [k, { b: B(v), mtime: 1 }])); this.log = []; this.t = 10; this.ov = new Map(); const st = (p) => { const x = this.f.get(p); return x ? { kind: 'file', size: x.b.length, mtime: x.mtime } : null; }; this.be = { stat: st }; }
  statSync(p) { const x = this.f.get(p); if (x) return { size: x.b.length, mode: 0o100644 }; if (p === '/' ) return { size: 0, mode: 0o040755 }; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }
  readdirSync() { return [...this.f.keys()].map((k) => k.slice(1)); } readSync(p, b, a, e) { b.set(this.f.get(p).b.subarray(a, e)); }
  replaceSync(p, b) { this.f.set(p, { b: b.slice(), mtime: ++this.t }); this.log.push(p + '=' + T(b)); } unlinkSync(p) { this.f.delete(p); this.log.push('刪' + p); } dirtyCount() { return 0; } flush() { return { written: 1, deleted: 0, conflicts: [], errors: [] }; } dropPath() { } newEpoch() { }
}
const make = (disk) => {
  const provider = new MountProvider(disk, '/'), ov = { mount: '/.wine-exe', writable: true, whiteouts: new Set(), provider, stat: (r) => provider.stat(r), read: (r, o, n) => provider.read(r, o, n) };
  fs.mkdirSync('/tmp/.wine-exe', { recursive: true }); const sync = new CowSync({ fs, cowDir: '/tmp/.wine-exe', store: disk, base: '/', provider, whiteouts: ov.whiteouts });
  return { ov, sync, rules: createFileRules({ fs, overlays: [ov], syncers: [sync], roots: ['home'], statics: ['/tmp/w.wasm'], seeded: {}, hashOf: (b) => 'h' + b.length }) };
};
const reset = () => fs.__state.set({ files: new Map(), dirs: new Set(['/']), fds: new Map(), dirIno: new Map(), nextFd: 100, nextIno: 1 });
const clone = (s) => { const g = SS.encode(s, new Map()); return SS.decode(JSON.parse(JSON.stringify({ root: g.root, nodes: g.nodes })) && { root: g.root, nodes: g.nodes, blobs: g.blobs }, () => undefined); };
const append = (fd, s) => fs.writeSync(fd, B(s), 0, s.length);

(async () => {
  for (const relaunch of [false, true]) {
    reset(); const disk = new Disk({ '/data.mpq': 'DATA', '/save.d2s': 'lv1', '/log.txt': 'a' }); let g = make(disk);
    fs.writeFileSync('/tmp/w.wasm', B('WASM')); fs.writeFileSync('/tmp/wineprefix/user.reg', B('reg1')); fs.mkdirSync('/tmp/home', { recursive: true }); fs.writeFileSync('/tmp/home/note.txt', B('n1'));
    const log = fs.openSync('/tmp/.wine-exe/log.txt', 'w+'); append(log, 'ab'); { const s = fs.openSync('/tmp/.wine-exe/save.d2s', 'w'); append(s, 'lv2'); fs.closeSync(s); }
    const srv = { fds: new Map([[3, { t: 'ovl', ov: g.ov, rel: 'data.mpq', size: 4 }], [4, { t: 'host', hfd: log }]]) };
    g.rules.settle(); assert.strictEqual(T(disk.f.get('/save.d2s').b), 'lv2', '存檔前要先寫回');
    const opened = JSON.parse(JSON.stringify(g.rules.opened([srv, srv]))); assert.strictEqual(opened.length, 2);
    const packed = clone(g.rules.pack(fs.__state.get())); assert(!packed.files.has('/tmp/w.wasm'));
    // 繼續玩：遊戲自己的進度變成 lv9、紀錄檔變長、使用者改了筆記、登錄檔變了
    if (relaunch) { disk.replaceSync('/save.d2s', B('lv9')); disk.replaceSync('/log.txt', B('abc')); reset(); g = make(disk); fs.writeFileSync('/tmp/w.wasm', B('WASM')); fs.mkdirSync('/tmp/home', { recursive: true }); }
    else { const s = fs.openSync('/tmp/.wine-exe/save.d2s', 'w'); append(s, 'lv9'); fs.closeSync(s); append(log, 'c'); }
    fs.writeFileSync('/tmp/home/note.txt', B('n2')); fs.writeFileSync('/tmp/wineprefix/user.reg', B('reg2')); g.sync.poll(); disk.log.length = 0;
    assert.strictEqual(g.rules.check(opened), null); assert.deepStrictEqual(g.rules.changed(opened), ['log.txt']);
    g.sync.last = Date.now() + 1e9; fs.__state.set(g.rules.merge(packed)); g.rules.after();
    const rd = (p) => T(fs.readFileSync(p)); assert.strictEqual(rd('/tmp/wineprefix/user.reg'), 'reg1'); assert.strictEqual(rd('/tmp/home/note.txt'), 'n2'); assert.strictEqual(rd('/tmp/w.wasm'), 'WASM');
    assert.strictEqual(rd('/tmp/.wine-exe/log.txt'), 'ab', '開著在寫的還原'); if (fs.existsSync('/tmp/.wine-exe/save.d2s')) assert.strictEqual(rd('/tmp/.wine-exe/save.d2s'), 'lv9');
    g.sync.tick(); assert.deepStrictEqual(disk.log, [], '讀檔本身不可以寫任何使用者檔案'); assert.strictEqual(T(disk.f.get('/save.d2s').b), 'lv9');
    const inos = [...fs.__state.get().files.values()].map((f) => f.ino); assert.strictEqual(new Set(inos).size, inos.length, '編號不可重複');
    append(log, 'Z'); g.sync.poll(); assert.deepStrictEqual(disk.log, ['/log.txt=abZ']);   // 開著的那個描述子仍然有效
    { const s = fs.openSync('/tmp/.wine-exe/new.txt', 'w'); append(s, 'N'); fs.closeSync(s); g.sync.poll(); assert.strictEqual(T(disk.f.get('/new.txt').b), 'N', '讀檔後的新檔照樣寫回'); }
    disk.replaceSync('/data.mpq', B('XXXX')); assert(/和存檔時不同/.test(g.rules.check(opened))); disk.f.delete('/data.mpq'); assert(/已經不在/.test(g.rules.check(opened)));
  }
  // 排隊與回覆
  const out = [], mem = new Map(); let busy = '協作執行緒執行中';
  const cpu = { stopPoint: null, saveReady: () => busy, saveParts: [{ name: 'x', check: () => part }] }; let part = '影片播放中', t = 0;
  const s = createStateSlots({ post: (m) => out.push(m), cpu: () => cpu, now: () => performance.now() + t, realNow: () => 0, fp: 'F', pack: 'P', program: { name: 'a.exe', args: [] }, rules: { settle() { }, opened: () => [], check: () => null }, store: { async read(f, n) { return mem.get(n) || null; }, async write() { } } });
  const tick = (ms) => new Promise((ok) => setTimeout(ok, ms)), last = () => out[out.length - 1];
  s.request({ op: 'save', id: 1, name: 'a' }); await tick(5); assert.strictEqual(typeof cpu.stopPoint, 'function'); assert.strictEqual(cpu.stopPoint(7), 7); assert(cpu.stopPoint, '還不能存就繼續等');
  t = 2100; await tick(300); assert.strictEqual(last().phase, 'wait'); busy = null; assert.strictEqual(cpu.stopPoint(7), 7); await tick(5); assert.strictEqual(last().phase, 'error'); assert.strictEqual(last().reason, '影片播放中，現在不能存檔'); assert.strictEqual(cpu.stopPoint, null, '做完要拿掉');
  busy = '客體回呼進行中'; s.request({ op: 'save', id: 2, name: 'a' }); await tick(5); cpu.stopPoint(1); t += 16000; await tick(300); assert(/停不下來/.test(last().reason)); assert.strictEqual(cpu.stopPoint, null);
  const file = (meta) => SS.toBytes({ meta, graph: { root: null, nodes: [] }, guest: { pages: new Uint32Array(0), data: new Uint8Array(0) }, srv: { pages: new Uint32Array(0), data: new Uint8Array(0) }, top: new Uint8Array(4), blobs: [] });
  const V = SS.VERSION; mem.set('v', file({ version: V - 1 })); mem.set('f', file({ version: V, product: { fp: 'G', pack: 'P' } })); mem.set('p', file({ version: V, product: { fp: 'F', pack: 'Q' } })); mem.set('cut', file({ version: V, product: { fp: 'F', pack: 'P' } }).slice(0, -2));
  for (const [n, re] of [['none', /找不到/], ['v', /別的版本/], ['f', /另一個程式/], ['p', /核心更新/], ['cut', /不完整/], ['../x', /名稱/]]) { s.request({ op: 'load', id: n, name: n }); await tick(5); assert(re.test(last().reason), n + ' ' + JSON.stringify(last())); assert.strictEqual(cpu.stopPoint, null); }
  assert.strictEqual(await fingerprint(['a', B('b')], require('crypto').webcrypto.subtle), await fingerprint(['a', B('b')], require('crypto').webcrypto.subtle)); assert.throws(() => safeName('')); assert.strictEqual(safeName('第 1 格'), '第 1 格');
  // 存 → 讀走一圈（機器狀態的部分換成替身）：說明要寫進存檔，讀的時候認得，之後把自己的資料交回
  { const real = [SS.save, SS.load], files = new Map(), msgs = []; let got = null; part = null; busy = null;
    SS.save = (c, eip) => ({ meta: { version: V, eip }, graph: { root: null, nodes: [] }, guest: { pages: new Uint32Array(0), data: new Uint8Array(0) }, srv: { pages: new Uint32Array(0), data: new Uint8Array(0) }, top: new Uint8Array(4), blobs: [] }); SS.load = (c, snap) => snap.meta.eip;
    const c2 = Object.assign({}, cpu, { stopPoint: null, wineHost: () => ({ srv: {}, ctx: {} }) }), changed = ['ft.log', 'save.dat'];
    const q = createStateSlots({ post: (m) => msgs.push(m), cpu: () => c2, realNow: () => 0, fp: 'F', pack: 'P', program: { name: 'a.exe', args: [] }, beforeSave: () => ({ k: 1 }), afterLoad: (x) => { got = x; }, rules: { settle() {}, opened: () => [], check: () => null, changed: () => changed, merge: (x) => x },
      store: { write: async (fp, n, chunks) => { files.set(n, Uint8Array.from(Buffer.concat(chunks))); }, read: async (fp, n) => files.get(n) } });
    q.request({ op: 'save', id: 1, name: 'r' }); await tick(5); assert.strictEqual(c2.stopPoint(77), 77); await tick(20); assert.strictEqual(msgs[msgs.length - 1].phase, 'done', JSON.stringify(msgs));
    q.request({ op: 'load', id: 2, name: 'r' }); await tick(5); assert.strictEqual(typeof c2.stopPoint, 'function', JSON.stringify(msgs)); assert.strictEqual(c2.stopPoint(5), 77); await tick(20); const m = msgs[msgs.length - 1]; assert.strictEqual(m.phase, 'done'); assert(/save\.dat/.test(m.note) && !/log/.test(m.note)); assert.deepStrictEqual(got, { k: 1 });
    // 相容判斷：Unix／伺服端 wasm 或轉接協定不同＝拒絕（開發模式允許並警告）；只有內建 DLL 不同＝可讀並提示；早期存檔沒有 host 欄＝執行包相同才算相同
    const saveAs = async (n, host, pack, abi) => { const was = SS.SHIM_ABI, c4 = Object.assign({}, c2, { stopPoint: null }); SS.SHIM_ABI = abi; const w = createStateSlots({ post() {}, cpu: () => c4, realNow: () => 0, fp: 'F', pack, host, program: { name: 'a.exe', args: [] }, rules: { settle() {}, opened: () => [] }, store: { write: async (fp, k, c) => { files.set(k, Uint8Array.from(Buffer.concat(c))); } } }); w.request({ op: 'save', id: 1, name: n }); await tick(5); c4.stopPoint(77); await tick(5); SS.SHIM_ABI = was; };
    await saveAs('same', 'H', 'P', SS.SHIM_ABI); await saveAs('dll', 'H', 'P0', SS.SHIM_ABI); await saveAs('wasm', 'H0', 'P', SS.SHIM_ABI); await saveAs('abi', 'H', 'P', SS.SHIM_ABI + 1); await saveAs('old', undefined, 'P', 1); await saveAs('old0', undefined, 'P0', 1);
    for (const [n, dev, phase, re] of [['same', false, 'done', null], ['dll', false, 'done', /沿用存檔當時的元件，新修正要重開遊戲才生效/], ['wasm', false, 'error', /核心更新/], ['abi', false, 'error', /元件換了做法/], ['old', false, 'done', null], ['old0', false, 'error', /核心更新/], ['wasm', true, 'done', /警告.*不可信/], ['abi', true, 'done', /警告/]]) { const c3 = Object.assign({}, c2, { stopPoint: null }), out3 = [];
      const q3 = createStateSlots({ post: (x) => out3.push(x), cpu: () => c3, realNow: () => 0, fp: 'F', pack: 'P', host: 'H', program: { name: 'a.exe', args: [] }, rules: { settle() {}, opened: () => [], check: () => null, changed: () => [], merge: (x) => x }, store: { read: async (fp, k) => files.get(k) } });
      q3.request({ op: 'load', id: 1, name: n, dev }); await tick(5); if (phase === 'done') { assert.strictEqual(typeof c3.stopPoint, 'function', n + JSON.stringify(out3)); assert.strictEqual(c3.stopPoint(5), 77); await tick(5); } const z = out3[out3.length - 1]; assert.strictEqual(z.phase, phase, n); assert(re ? re.test(z.note || z.reason) : !z.note, n + JSON.stringify(z));
      if (n === 'dll' && !dev) { const c5 = Object.assign({}, c2, { stopPoint: null }), out5 = []; let info = null;   // 讀了舊元件的存檔再存一份：指紋仍是舊的，下次讀才會再提示
        const q5 = createStateSlots({ post: (x) => out5.push(x), cpu: () => c5, realNow: () => 0, fp: 'F', pack: 'P', host: 'H', program: { name: 'a.exe', args: [] }, rules: { settle() {}, opened: () => [], check: () => null, changed: () => [], merge: (x) => x }, store: { read: async (fp, k) => files.get(k), write: async (fp, k, c, i) => { info = i; } } });
        q5.request({ op: 'load', id: 1, name: n }); await tick(5); c5.stopPoint(5); await tick(5); q5.request({ op: 'save', id: 2, name: 'again' }); await tick(5); c5.stopPoint(77); await tick(5); assert.strictEqual(info && info.pack, 'P0', JSON.stringify(out5)); } }
    [SS.save, SS.load] = real; }
  // 私有檔案系統：先寫 .tmp 再改名；寫不完時原來的檔案不變、不留暫存檔；沒有 .json＝找不到
  { const { opfsStore } = require('./state_slots.js'), files = new Map(), log = []; let room = Infinity;
    const H = (n) => ({ n, move: async (to) => { log.push(n + '>' + to); files.set(to, files.get(n)); files.delete(n); }, createSyncAccessHandle: async () => ({ truncate: () => files.set(n, Buffer.alloc(0)), getSize: () => files.get(n).length, flush() {}, close() {},
      write: (x, { at }) => { assert.strictEqual(files.get(n).length, at); const k = Math.min(x.byteLength, room - at); files.set(n, Buffer.concat([files.get(n), Buffer.from(x.subarray(0, k))])); return k; }, read: (x, { at }) => files.get(n).copy(x, 0, at, at + x.length) }) });
    const D = { getDirectoryHandle: async () => D, removeEntry: async (n) => { files.delete(n); }, getFileHandle: async (n, o) => { if (!files.has(n)) { if (!o || !o.create) throw new Error('NotFound'); files.set(n, Buffer.alloc(0)); } return H(n); } };
    const st = opfsStore(async () => D), many = [new Uint8Array(3).fill(1), new Uint8Array((8 << 20) + 5).fill(2), new Uint8Array(0), new Uint8Array(9).fill(3)], all = Buffer.concat(many);
    await st.write('F', 'a', many, { name: 'a' }); assert.deepStrictEqual(log, ['a.wsave.tmp>a.wsave', 'a.json.tmp>a.json']); assert(all.equals(Buffer.from(await st.read('F', 'a'))));
    room = 100; await assert.rejects(st.write('F', 'a', many, { name: 'a' }), /空間不足/); room = Infinity; assert(all.equals(Buffer.from(await st.read('F', 'a')))); assert.deepStrictEqual([...files.keys()].sort(), ['a.json', 'a.wsave']);
    files.set('half.wsave', Buffer.alloc(0)); assert.strictEqual(await st.read('F', 'half'), null); }
  console.log('state_slots ok');
})().catch((e) => { console.error(e); process.exit(1); });
