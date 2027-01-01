'use strict';
// §2.216/§2.300 tcache_store 測試：LRU/整包淘汰、preload 版本過濾、export/import 整包、IndexedDB 後端（fake）。
const assert = require('assert');
const { createTcache, createIndexedDbBackend } = require('./tcache_store.js');

let passed = 0;
const tests = [];
function test(name, fn) { tests.push([name, fn]); }
const ent = (n, fill) => ({ bytes: new Uint8Array(n).fill(fill || 1), escRecs: [{ eip: 0x1000, desc: 'x', reason: 'r' }], reexec: true });
function fakeBackend(rows) {
  const m = new Map((rows || []).map((r) => [r.key, r]));
  return {
    m,
    loadAll: async () => [...m.values()],
    put: async (e) => { m.set(e.key, e); },
    del: async (k) => { m.delete(k); },
  };
}

test('put/get 同步介面＋版本前綴過濾', async () => {
  const tc = createTcache({ version: 13 });
  tc.put('tc13-aaaa', ent(10));
  tc.put('tc12-bbbb', ent(10));   // 舊版不收
  assert.strictEqual(tc.get('tc13-aaaa').bytes.length, 10);
  assert.strictEqual(tc.get('tc13-aaaa').reexec, true);
  assert.strictEqual(tc.get('tc12-bbbb'), null);
  assert.strictEqual(tc.get('tc13-nope'), null);
});

test('LRU：maxBytes 淘汰最舊、get touch 保命', async () => {
  let t = 0;
  const be = fakeBackend();
  const tc = createTcache({ version: 1, maxBytes: 100, backend: be, now: () => ++t });
  tc.put('tc1-a', ent(40)); tc.put('tc1-b', ent(40)); tc.put('tc1-c', ent(40));   // 120>100 淘汰 a
  await tc.flush();
  assert.strictEqual(tc.get('tc1-a'), null);
  assert.ok(tc.get('tc1-b'));   // touch b
  tc.put('tc1-d', ent(40));     // 淘汰 c（b 被 touch 過）
  await tc.flush();
  assert.strictEqual(tc.get('tc1-c'), null);
  assert.ok(tc.get('tc1-b') && tc.get('tc1-d'));
  assert.strictEqual(tc.stats().evicted, 2);
  assert.ok(!be.m.has('tc1-a') && !be.m.has('tc1-c') && be.m.has('tc1-b') && be.m.has('tc1-d'), '後端同步淘汰');
});

test('LRU：maxEntries＋單條超限不陪葬', async () => {
  const tc = createTcache({ version: 1, maxBytes: 1000, maxEntries: 2 });
  tc.put('tc1-a', ent(10)); tc.put('tc1-b', ent(10)); tc.put('tc1-c', ent(10));
  assert.strictEqual(tc.get('tc1-a'), null);
  tc.put('tc1-huge', ent(2000));
  assert.strictEqual(tc.get('tc1-huge'), null);
  assert.ok(tc.get('tc1-b') && tc.get('tc1-c'), '超限單條不淘汰既有');
});

test('preload：只收現行版、舊版刪後端、lastUsed 序', async () => {
  const be = fakeBackend([
    { key: 'tc2-new', bytes: new Uint8Array(10), escRecs: [], reexec: false, lastUsed: 2000000 },
    { key: 'tc1-old', bytes: new Uint8Array(10), escRecs: [], reexec: false, lastUsed: 100 },
    { key: 'tc2-mid', bytes: new Uint8Array(10), escRecs: [], reexec: false, lastUsed: 150 },
  ]);
  const tc = createTcache({ version: 2, maxBytes: 15, backend: be });
  const n = await tc.preload();
  await tc.flush();
  assert.strictEqual(n, 1, '總量有界：只選預算內的熱條目，不全載再淘汰');
  assert.strictEqual(tc.get('tc2-mid'), null, '超預算冷條目不載入');
  assert.ok(!be.m.has('tc2-mid'), '超預算冷條目自後端淘汰，不留膨脹存量');
  assert.ok(tc.get('tc2-new'));
  assert.ok(!be.m.has('tc1-old'), '舊版條目已刪');
});

test('preload：上一次執行用到的照先後順序載，超限略過最晚才用到的；更早的執行排後面', async () => {
  const row = (key, lastUsed) => ({ key, bytes: new Uint8Array(10), escRecs: [], reexec: false, lastUsed });
  const t = 10 * 60 * 1000;
  const be = fakeBackend([row('tc2-older', 1), row('tc2-late', t + 3000), row('tc2-boot', t + 1000), row('tc2-mid', t + 2000)]);
  const tc = createTcache({ version: 2, maxBytes: 20, backend: be });
  assert.strictEqual(await tc.preload(), 2);
  await tc.flush();
  assert.ok(tc.get('tc2-boot') && tc.get('tc2-mid'));
  assert.strictEqual(tc.get('tc2-late'), null);
  assert.strictEqual(tc.get('tc2-older'), null);
});

test('命中時把使用時間寫回後端的小 metadata', async () => {
  const be = fakeBackend(); const metas = [];
  be.putMetaMany = async (rows) => { metas.push(...rows); };
  let t = 100;
  const tc = createTcache({ version: 1, backend: be, now: () => t });
  tc.put('tc1-a', ent(10)); await tc.flush();
  t = 900; tc.get('tc1-a'); await tc.flush();
  assert.deepStrictEqual(metas.map((m) => [m.key, m.bytes, m.lastUsed]), [['tc1-a', 10, 900]]);
});

test('preload 背景化：不覆蓋執行期已 put 的同 key', async () => {
  const be = fakeBackend([
    { key: 'tc2-a', bytes: new Uint8Array(10).fill(1), escRecs: [], reexec: false, lastUsed: 100 },
    { key: 'tc2-b', bytes: new Uint8Array(10).fill(2), escRecs: [], reexec: false, lastUsed: 200 },
  ]);
  const tc = createTcache({ version: 2, backend: be });
  tc.put('tc2-a', ent(10, 9));   // guest 先編譯 put（背景 preload 完成前）
  const n = await tc.preload();
  assert.strictEqual(n, 1, '只計新插入的 b');
  assert.strictEqual(tc.get('tc2-a').bytes[0], 9, 'a 保留執行期新條目');
  assert.strictEqual(tc.get('tc2-b').bytes[0], 2);
});

test('preload 只載目前 app：其他遊戲條目留在後端不占 RAM、不刪', async () => {
  const be = fakeBackend([
    { key: 'tc2-mine', bytes: new Uint8Array(10), escRecs: [], reexec: false, lastUsed: 100, app: 'ft.exe' },
    { key: 'tc2-other', bytes: new Uint8Array(500), escRecs: [], reexec: false, lastUsed: 200, app: 'diablo.exe' },
    { key: 'tc2-legacy', bytes: new Uint8Array(10), escRecs: [], reexec: false, lastUsed: 150 },
  ]);
  const tc = createTcache({ version: 2, backend: be, appId: 'ft.exe' });
  const n = await tc.preload();
  await tc.flush();
  assert.strictEqual(n, 2, '只載目前 app＋無標籤');
  assert.strictEqual(tc.stats().bytes, 20, '其他遊戲的 500 bytes 不進記憶體');
  assert.strictEqual(tc.get('tc2-other'), null);
  assert.ok(be.m.has('tc2-other'), '其他遊戲條目仍留在後端，下次玩再載');
  const tc2 = createTcache({ version: 2, backend: be });   // 不知 app 時照舊全載
  assert.strictEqual(await tc2.preload(), 3);
});

test('export/import 整包往返＋損壞/版本不符拒絕', async () => {
  const a = createTcache({ version: 3 });
  a.put('tc3-1111', ent(64, 7)); a.put('tc3-2222', ent(32, 9));
  const bundle = a.exportBundle();
  const be = fakeBackend();
  const b = createTcache({ version: 3, backend: be });
  assert.strictEqual(b.importBundle(bundle), 2);
  await b.flush();
  assert.deepStrictEqual([...b.get('tc3-1111').bytes], [...new Uint8Array(64).fill(7)]);
  assert.strictEqual(b.get('tc3-2222').escRecs[0].eip, 0x1000);
  assert.ok(be.m.has('tc3-1111'), '匯入同步寫後端');
  const c = createTcache({ version: 4 });
  assert.throws(() => c.importBundle(bundle), /version mismatch/);
  const bad = bundle.slice(); bad[26] ^= 0xff;   // 弄壞長度欄
  assert.throws(() => createTcache({ version: 3 }).importBundle(bad), /truncated|bad meta/);
  assert.throws(() => createTcache({ version: 3 }).importBundle(new Uint8Array(4)), /bad magic/);
  assert.strictEqual(c.stats().entries, 0, '拒絕時不部分匯入');
});

test('後端錯誤吞掉不擋 put/get', async () => {
  const be = { loadAll: async () => { throw new Error('x'); }, put: async () => { throw new Error('y'); }, del: async () => { throw new Error('z'); } };
  const tc = createTcache({ version: 1, backend: be });
  assert.strictEqual(await tc.preload(), 0);
  tc.put('tc1-a', ent(10));
  assert.ok(tc.get('tc1-a'));
  assert.strictEqual(await tc.flush(500), true);
  assert.ok(tc.stats().backendErrors >= 2);
});

// 最小 fake IndexedDB：open/upgrade/transaction/objectStore getAll/get/count/put/delete/cursor/keyCursor，多 DB 分開
function fakeIndexedDb() {
  const inRange = (k, range) => !range || ((range.lower == null || (range.lowerOpen ? k > range.lower : k >= range.lower))
    && (range.upper == null || (range.upperOpen ? k < range.upper : k <= range.upper)));
  const dbs = new Map();   // dbName -> Map(storeName -> Map(key -> value))
  return {
    open(name) {
      const req = {};
      queueMicrotask(() => {
        if (!dbs.has(name)) dbs.set(name, new Map());
        const stores = dbs.get(name);
        const db = {
          objectStoreNames: { contains: (n) => stores.has(n) },
          createObjectStore: (n) => { stores.set(n, new Map()); },
          transaction: (storeName) => {
            const m = stores.get(storeName);
            const t = {};
            const done = () => queueMicrotask(() => t.oncomplete && t.oncomplete());
            t.objectStore = () => ({
              getAll: (range, limit) => { const r = { result: [...m.values()].sort((a, b) => (a.key < b.key ? -1 : 1)).filter((v) => inRange(v.key, range)).slice(0, limit || undefined) }; queueMicrotask(() => { if (r.onsuccess) r.onsuccess(); done(); }); return r; },
              getAllKeys: (range, limit) => { const r = { result: [...m.keys()].sort().filter((k) => inRange(k, range)).slice(0, limit || undefined) }; queueMicrotask(() => { if (r.onsuccess) r.onsuccess(); done(); }); return r; },
              get: (k) => { const r = { result: m.get(k) }; done(); return r; },
              count: () => { const r = { result: m.size }; done(); return r; },
              openCursor: (range) => { const vals = [...m.values()].sort((a, b) => (a.key < b.key ? -1 : 1)).filter((v) => inRange(v.key, range)); let i = 0; const r = {}; const step = () => { let cont = false; r.result = i < vals.length ? { value: vals[i], key: vals[i].key, continue: () => { cont = true; i++; queueMicrotask(step); } } : null; if (r.onsuccess) r.onsuccess(); if (!r.result) done(); else queueMicrotask(() => { if (!cont) done(); }); }; queueMicrotask(step); return r; },
              openKeyCursor: (range) => { const keys = [...m.keys()].sort().filter((k) => inRange(k, range)); let i = 0; const r = {}; const step = () => { let cont = false; r.result = i < keys.length ? { key: keys[i], continue: () => { cont = true; i++; queueMicrotask(step); } } : null; if (r.onsuccess) r.onsuccess(); if (!r.result) done(); else queueMicrotask(() => { if (!cont) done(); }); }; queueMicrotask(step); return r; },
              put: (v) => { m.set(v.key, v); const r = { result: v.key }; done(); return r; },
              delete: (k) => { m.delete(k); const r = { result: undefined }; done(); return r; },
            });
            return t;
          },
        };
        req.result = db;
        if (req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    },
  };
}

test('IndexedDB 後端：put→preload 往返（fake idb）', async () => {
  const idb = fakeIndexedDb();
  const tc1 = createTcache({ version: 5, backend: createIndexedDbBackend({ indexedDB: idb }) });
  tc1.put('tc5-aaaa', ent(48, 3));
  assert.strictEqual(await tc1.flush(1000), true);
  const tc2 = createTcache({ version: 5, backend: createIndexedDbBackend({ indexedDB: idb }) });
  assert.strictEqual(await tc2.preload(), 1);
  assert.deepStrictEqual([...tc2.get('tc5-aaaa').bytes], [...new Uint8Array(48).fill(3)]);
  assert.strictEqual(createIndexedDbBackend({ indexedDB: null }), null, '無 idb 回 null（Node）');
});


test('§2.300 預設上限 512MB/32768 條', async () => {
  const s = createTcache({ version: 30, appId: 'Diablo.EXE' }).stats();
  assert.strictEqual(s.maxBytes, 512 * 1024 * 1024);
  assert.strictEqual(s.maxEntries, 32768);
  assert.strictEqual(s.appId, 'diablo.exe', 'appId 正規化小寫');
});

test('§2.300 整包淘汰：超限先整包淘汰其他 app，不逐條啃', async () => {
  const be = fakeBackend([
    { key: 'tc1-q1', bytes: new Uint8Array(40), escRecs: [], reexec: false, lastUsed: 100, app: 'winquake.exe' },
    { key: 'tc1-q2', bytes: new Uint8Array(40), escRecs: [], reexec: false, lastUsed: 101, app: 'winquake.exe' },
    { key: 'tc1-q3', bytes: new Uint8Array(40), escRecs: [], reexec: false, lastUsed: 102, app: 'winquake.exe' },
  ]);
  const tc = createTcache({ version: 1, maxBytes: 130, appId: 'diablo.exe', backend: be, now: () => 200 });
  await tc.preload();   // 120 <= 130 全收
  tc.put('tc1-d1', ent(40));   // 160 > 130：整包淘汰 winquake（120），不是只啃 q1
  await tc.flush();
  assert.strictEqual(tc.get('tc1-q1'), null);
  assert.strictEqual(tc.get('tc1-q2'), null, '整包：q2 一併淘汰');
  assert.strictEqual(tc.get('tc1-q3'), null, '整包：q3 一併淘汰');
  assert.ok(tc.get('tc1-d1'), '目前 app 保留');
  assert.strictEqual(tc.stats().evictedGroups, 1);
  assert.strictEqual(tc.stats().evicted, 3);
  assert.ok(!be.m.has('tc1-q1') && !be.m.has('tc1-q2') && be.m.has('tc1-d1'), '後端同步整包刪除');
  assert.strictEqual(be.m.get('tc1-d1').app, 'diablo.exe', 'put 標目前 app 落盤');
});

test('§2.300 學習成本加權：同齡小包先淘汰、老的大包可先於新的小包', async () => {
  const day = 86400000, t0 = 100 * day;
  const be = fakeBackend([
    { key: 'tc1-big-old', bytes: new Uint8Array(90), escRecs: [], reexec: false, lastUsed: t0 - 9 * day, app: 'big.exe' },     // 價值 90/(1+9)=9
    { key: 'tc1-small-new', bytes: new Uint8Array(20), escRecs: [], reexec: false, lastUsed: t0, app: 'small.exe' },          // 價值 20
  ]);
  const tc = createTcache({ version: 1, maxBytes: 115, appId: 'cur.exe', backend: be, now: () => t0 });
  await tc.preload();   // 110 <= 115
  tc.put('tc1-cur', ent(20));   // 130 > 115：價值低的 big.exe（9 < 20）整包先走，small 保留
  await tc.flush();
  assert.strictEqual(tc.get('tc1-big-old'), null, '老的大包價值低，先淘汰');
  assert.ok(!be.m.has('tc1-big-old'), 'big.exe 整包自後端刪除');
  assert.ok(be.m.has('tc1-small-new'), '新的小包保留在後端（學習成本加權非純 LRU/純大小；未載入 RAM）');
  assert.ok(tc.get('tc1-cur'));
});

test('§2.300 legacy 無標籤逐條 LRU、get 命中 retag 到目前 app', async () => {
  const be = fakeBackend([
    { key: 'tc1-l1', bytes: new Uint8Array(40), escRecs: [], reexec: false, lastUsed: 100 },
    { key: 'tc1-l2', bytes: new Uint8Array(40), escRecs: [], reexec: false, lastUsed: 101 },
    { key: 'tc1-l3', bytes: new Uint8Array(40), escRecs: [], reexec: false, lastUsed: 102 },
  ]);
  const tc = createTcache({ version: 1, maxBytes: 130, appId: 'diablo.exe', backend: be, now: () => 200 });
  await tc.preload();
  assert.ok(tc.get('tc1-l3'), '命中 legacy');
  await tc.flush();
  assert.strictEqual(be.m.get('tc1-l3').app, 'diablo.exe', 'retag 落盤');
  tc.put('tc1-d1', ent(40));   // 160 > 130：無其他 app 整包可淘汰，逐條淘汰最舊 l1
  assert.strictEqual(tc.get('tc1-l1'), null);
  assert.ok(tc.get('tc1-l2') && tc.get('tc1-l3') && tc.get('tc1-d1'), 'legacy 只啃最舊一條，不整包誤殺');
  assert.strictEqual(tc.stats().evictedGroups, 0);
});

test('§2.300 目前 app 自己超限退回逐條 LRU（不自殺整包）', async () => {
  let t = 0;
  const tc = createTcache({ version: 1, maxBytes: 100, appId: 'diablo.exe', now: () => ++t });
  tc.put('tc1-a', ent(40)); tc.put('tc1-b', ent(40)); tc.put('tc1-c', ent(40));
  assert.strictEqual(tc.get('tc1-a'), null, '最舊逐條淘汰');
  assert.ok(tc.get('tc1-b') && tc.get('tc1-c'));
  assert.strictEqual(tc.stats().evictedGroups, 0);
  assert.strictEqual(tc.stats().groups['diablo.exe'].entries, 2);
});

test('§2.300 export/import 保留 app 標籤', async () => {
  const a = createTcache({ version: 3, appId: 'winquake.exe' });
  a.put('tc3-1111', ent(64, 7));
  const b = createTcache({ version: 3, appId: 'diablo.exe' });
  assert.strictEqual(b.importBundle(a.exportBundle()), 1);
  assert.strictEqual(b.stats().groups['winquake.exe'].entries, 1, 'bundle 帶 app 標籤，不被改歸目前 app');
});

test('§2.461 modPrecompile：preload 後背景預編填 ent.mod、壞 bytes 計 error、預算截斷', async () => {
  const wasm = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);   // 最小合法 module
  const be = fakeBackend([
    { key: 'tc1-m1', bytes: wasm, escRecs: [], reexec: false, lastUsed: 100 },
    { key: 'tc1-m2', bytes: wasm, escRecs: [], reexec: false, lastUsed: 101 },
    { key: 'tc1-bad', bytes: new Uint8Array([1, 2, 3]), escRecs: [], reexec: false, lastUsed: 102 },
  ]);
  const tc = createTcache({ version: 1, backend: be, modPrecompile: true });
  await tc.preload();
  for (let i = 0; i < 100 && tc.stats().modPrecompiled < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(tc.stats().modPrecompiled, 2);
  assert.ok(tc.get('tc1-m1').mod instanceof WebAssembly.Module, '預編 mod 已填');
  assert.ok(tc.stats().modPrecompileErrors >= 1, '壞 bytes 計 error 不丟例外');
  const tc2 = createTcache({ version: 1, backend: be, modPrecompile: true, modPrecompileMaxBytes: 8 });
  await tc2.preload();
  assert.strictEqual(tc2.stats().modPrecompileQueued, 1, 'bytes 預算只排一條');
  const tc3 = createTcache({ version: 1, backend: be });   // 預設關
  await tc3.preload();
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(tc3.stats().modPrecompileQueued, 0, '未 opt-in 不預編');
  assert.ok(!tc3.get('tc1-m1').mod);
  // 其他 app 的條目不預編（用不到、只占 RSS）；目前 app 的照預編
  const be2 = fakeBackend([
    { key: 'tc1-o1', bytes: wasm, escRecs: [], reexec: false, lastUsed: 100, app: 'other.exe' },
    { key: 'tc1-o2', bytes: wasm, escRecs: [], reexec: false, lastUsed: 101, app: 'diablo.exe' },
  ]);
  const tc4 = createTcache({ version: 1, backend: be2, modPrecompile: true, appId: 'diablo.exe' });
  await tc4.preload();
  assert.strictEqual(tc4.stats().modPrecompileQueued, 1, '只預編目前 app，其他 app 不占 RSS');
});


test('總量有界：programBytes 約束記憶體/條數/預編，512MB 只剩跨 app 後端上限', async () => {
  let t = 0;
  const tc = createTcache({ version: 1, appId: 'game.exe', programBytes: 100, modPrecompile: true, now: () => ++t });
  const s0 = tc.stats();
  assert.strictEqual(s0.maxBytes, 200, '記憶體預算＝程式總量');
  assert.strictEqual(s0.globalMaxBytes, 512 * 1024 * 1024, '跨 app 後端上限不變');
  assert.strictEqual(s0.maxEntries, 1024, '條數預算下限');
  assert.strictEqual(s0.modPrecompileMaxBytes, 200, '預編預算不超程式總量');
  assert.strictEqual(tc.busyStats().preTotalBytes, 200, '進度分母＝程式總量');
  tc.put('tc1-a', ent(80)); tc.put('tc1-b', ent(80)); tc.put('tc1-c', ent(80));   // 240 > 200
  assert.ok(tc.stats().bytes <= 200, 'Map bytes 不超程式總量');
  assert.strictEqual(tc.get('tc1-a'), null, '超預算逐條 LRU 淘汰');
  assert.ok(tc.busyStats().preLoadedBytes <= tc.busyStats().preTotalBytes, '已載不超分母');
});

test('metadata preload：只 fetch 選中熱條目、冷條目淘汰、其他 app/舊版不 materialize', async () => {
  const rows = new Map();
  const metas = new Map();
  const add = (key, n, lastUsed, app) => {
    rows.set(key, { key, bytes: new Uint8Array(n).fill(1), escRecs: [], reexec: false, lastUsed, app });
    metas.set(key, { key, app: app || '', bytes: n, lastUsed });
  };
  add('tc2-hot1', 40, 300 + 1000000, 'game.exe');
  add('tc2-hot2', 40, 200 + 1000000, 'game.exe');
  add('tc2-cold', 40, 100, 'game.exe');        // 候選 120 > 預算 100，冷條目淘汰
  add('tc2-other', 5000, 400, 'other.exe');    // 其他 app 不 fetch
  add('tc1-stale', 5000, 400, 'game.exe');     // 舊版不 fetch、清理
  const fetched = [];
  const be = {
    loadMetaEach: async (fn) => { for (const m of metas.values()) fn(m); },
    loadOne: async (k) => { fetched.push(k); return rows.get(k) || null; },
    counts: async () => ({ entries: rows.size, metaEntries: metas.size }),
    cleanupStale: async (prefix) => { let n = 0; for (const k of [...rows.keys()]) if (!k.startsWith(prefix)) { rows.delete(k); metas.delete(k); n++; } return { entries: n }; },
    putMany: async (rs) => { for (const r of rs) { rows.set(r.key, r); metas.set(r.key, { key: r.key, app: r.app || '', bytes: r.bytes.length, lastUsed: r.lastUsed }); } },
    putMetaMany: async (rs) => { for (const r of rs) metas.set(r.key, r); },
    delMany: async (ks) => { for (const k of ks) { rows.delete(k); metas.delete(k); } },
    put: async () => { throw new Error('應走批次 putMany'); },
    del: async () => { throw new Error('應走批次 delMany'); },
  };
  const tc = createTcache({ version: 2, appId: 'game.exe', programBytes: 50, backend: be, backgroundDelayMs: 0 });
  const n = await tc.preload();
  await tc.flush();
  assert.strictEqual(n, 2, '只載預算內熱條目');
  assert.deepStrictEqual(fetched.sort(), ['tc2-hot1', 'tc2-hot2'], '只 fetch 選中者 bytes');
  assert.ok(!rows.has('tc2-cold'), '超預算冷條目自後端淘汰');
  assert.ok(rows.has('tc2-other'), '其他 app 留後端');
  assert.ok(!rows.has('tc1-stale'), '舊版清理');
  const s = tc.stats();
  assert.strictEqual(s.preloadCandidateBytes, 120);
  assert.strictEqual(s.preloadSelectedBytes, 80);
  assert.strictEqual(s.preloadMaterializedBytes, 80, 'materialize 只有選中 bytes，不是掃描總量');
  assert.strictEqual(s.preloadOtherBytes, 5000);
  assert.strictEqual(tc.busyStats().preScanned, 3, '標籤已掃只計本程式，不含其他 app/舊版（跨程式不串台）');
  assert.strictEqual(s.preloadStaleEntries, 1);
  assert.ok(s.bytes <= s.budgetBytes, '載入不超分母');
  // miss fallback：未載入條目即時編譯 put 照常可用
  assert.strictEqual(tc.get('tc2-cold'), null);
  tc.put('tc2-cold', ent(10, 9));
  assert.strictEqual(tc.get('tc2-cold').bytes[0], 9);
});

test('preload 熱批先行：熱批 return 後其餘背景分批載入，不擋進入', async () => {
  const be = fakeBackend([
    { key: 'tc2-a', bytes: new Uint8Array(40), escRecs: [], reexec: false, lastUsed: 300, app: 'game.exe' },
    { key: 'tc2-b', bytes: new Uint8Array(40), escRecs: [], reexec: false, lastUsed: 200, app: 'game.exe' },
    { key: 'tc2-c', bytes: new Uint8Array(40), escRecs: [], reexec: false, lastUsed: 100, app: 'game.exe' },
  ]);
  const tc = createTcache({ version: 2, appId: 'game.exe', programBytes: 1000, preloadHotBytes: 40, backend: be, backgroundDelayMs: 0 });
  const n = await tc.preload();
  assert.strictEqual(n, 1, '熱批只載最熱一條即 return');
  assert.ok(tc.get('tc2-a'), '熱條目已可用');
  assert.ok(tc.preloadBackground, '其餘背景載入中');
  await tc.preloadBackground;
  assert.ok(tc.get('tc2-b') && tc.get('tc2-c'), '背景分批載完');
  assert.strictEqual(tc.stats().preloaded, 3);
  assert.strictEqual(tc.busyStats().preloading, false);
});

test('後端寫入批次化：多條 put/delete 合併為少數批次，flush 落盤', async () => {
  let putBatches = 0, delBatches = 0;
  const m = new Map();
  const be = {
    loadAll: async () => [...m.values()],
    putMany: async (rs) => { putBatches++; for (const r of rs) m.set(r.key, r); },
    delMany: async (ks) => { delBatches++; for (const k of ks) m.delete(k); },
    put: async () => { throw new Error('應走批次'); },
    del: async () => { throw new Error('應走批次'); },
  };
  const tc = createTcache({ version: 1, maxBytes: 100000, backend: be, writeBatchMs: 60000 });
  for (let i = 0; i < 50; i++) tc.put('tc1-k' + i, ent(10));
  assert.strictEqual(putBatches, 0, '未滿批不落盤');
  await tc.flush();
  assert.strictEqual(putBatches, 1, '50 條 put 合併一批');
  assert.strictEqual(m.size, 50);
  assert.strictEqual(tc.stats().backendPutRows, 50);
});

test('IndexedDB metadata 路徑：put 後 preload 只 fetch 選中、舊版 key 清理（fake idb）', async () => {
  const idb = fakeIndexedDb();
  const be1 = createIndexedDbBackend({ indexedDB: idb });
  const tc1 = createTcache({ version: 5, appId: 'game.exe', backend: be1 });
  tc1.put('tc5-hot', ent(40, 3));
  tc1.put('tc5-cold', ent(40, 4));
  assert.strictEqual(await tc1.flush(1000), true);
  // 塞一條舊版存量（直接寫後端，含 metadata）
  await be1.putMany([{ key: 'tc4-stale', bytes: new Uint8Array(5000), escRecs: [], reexec: false, lastUsed: 1, app: 'game.exe' }]);
  const tc2 = createTcache({ version: 5, appId: 'game.exe', programBytes: 25, backend: createIndexedDbBackend({ indexedDB: idb }), backgroundDelayMs: 0 });
  const n = await tc2.preload();
  await tc2.flush();
  assert.strictEqual(n, 1, '預算 50 只載一條 40');
  assert.ok(tc2.stats().bytes <= 50);
  assert.strictEqual(tc2.stats().preloadStaleEntries, 1, '舊版以 key 清理');
  const be2 = createIndexedDbBackend({ indexedDB: idb });
  assert.strictEqual(await be2.loadOne('tc4-stale'), null, '舊版 bytes 已刪');
  assert.strictEqual((await be2.counts()).entries, 1, '冷條目淘汰後後端只剩選中者');
});


test('IndexedDB 分段 cursor：loadEachChunked 只掃現行版、cleanupStale 分段清理（fake idb+keyRange）', async () => {
  global.IDBKeyRange = {
    bound: (lower, upper, lowerOpen, upperOpen) => ({ lower, upper, lowerOpen: !!lowerOpen, upperOpen: !!upperOpen }),
    lowerBound: (lower, lowerOpen) => ({ lower, upper: null, lowerOpen: !!lowerOpen, upperOpen: false }),
  };
  try {
    const idb = fakeIndexedDb();
    const be = createIndexedDbBackend({ indexedDB: idb });
    const rows = [];
    for (let i = 0; i < 600; i++) rows.push({ key: 'tc5-k' + String(i).padStart(4, '0'), bytes: new Uint8Array(4), escRecs: [], reexec: false, lastUsed: i, app: 'game.exe' });
    for (let i = 0; i < 50; i++) rows.push({ key: 'tc4-old' + i, bytes: new Uint8Array(4), escRecs: [], reexec: false, lastUsed: i, app: 'game.exe' });
    await be.putMany(rows);
    const seen = [];
    let yields = 0;
    await be.loadEachChunked((r) => seen.push(r.key), 'tc5-', async () => { yields++; });
    assert.strictEqual(seen.length, 600, '只掃現行版 600 條，舊版不 materialize');
    assert.ok(yields >= 2, '分段讓出事件迴圈（256/段）');
    const stale = await be.cleanupStale('tc5-');
    assert.strictEqual(stale.entries, 50, '舊版 50 條清理');
    assert.strictEqual((await be.counts()).entries, 600);
  } finally { delete global.IDBKeyRange; }
});

test('rePuts：evict 後同 key 再 put 計重編，新 key 不計', async () => {
  const tc = createTcache({ version: 1, maxBytes: 100 });
  tc.put('tc1-a', ent(40)); tc.put('tc1-b', ent(40)); tc.put('tc1-c', ent(40));   // 淘汰 a
  assert.strictEqual(tc.stats().evicted, 1);
  assert.strictEqual(tc.stats().rePuts, 0);
  tc.put('tc1-a', ent(40));   // 重編 put 回（淘汰 b）
  assert.strictEqual(tc.stats().rePuts, 1);
  assert.strictEqual(tc.busyStats().tcRePuts, 1);
  tc.put('tc1-z', ent(10));   // 新 key 不計 rePuts
  assert.strictEqual(tc.stats().rePuts, 1);
});

test('v878 entryIndex 去重：同 entry 新 key 替換舊條、deduped 獨立計、evicted 不混', async () => {
  const tc = createTcache({ version: 1, appId: 'game.exe', maxBytes: 100000 });
  const e = (n, entry) => ({ bytes: new Uint8Array(n).fill(1), escRecs: [], reexec: false, entry });
  tc.put('tc1-base', e(40, 0x401000));
  tc.put('tc1-opt', e(50, 0x401000));   // tier 替換同 entry
  assert.strictEqual(tc.get('tc1-base'), null, '舊 tier 條目被去重移除');
  assert.ok(tc.get('tc1-opt'), '新 tier 條目在');
  assert.strictEqual(tc.stats().deduped, 1);
  assert.strictEqual(tc.stats().dedupBytes, 40);
  assert.strictEqual(tc.stats().evicted, 0, '去重不計預算淘汰');
  assert.strictEqual(tc.stats().entries, 1);
  assert.strictEqual(tc.busyStats().tcDeduped, 1);
  tc.put('tc1-opt2', e(60, 0x401000));   // 再替換一次，index 跟得上
  assert.strictEqual(tc.get('tc1-opt'), null);
  assert.strictEqual(tc.stats().deduped, 2);
  tc.put('tc1-other', e(10, 0x402000));
  assert.strictEqual(tc.stats().entries, 2, '不同 entry 共存');
});

test('v878 entryIndex：預算淘汰後同 entry 新 key put 不誤刪、index 已清', async () => {
  const tc = createTcache({ version: 1, appId: 'game.exe', maxBytes: 100 });
  const e = (n, entry) => ({ bytes: new Uint8Array(n).fill(1), escRecs: [], reexec: false, entry });
  tc.put('tc1-a', e(60, 0x401000));
  tc.put('tc1-b', e(60, 0x402000));   // 預算淘汰 a
  assert.strictEqual(tc.stats().evicted, 1);
  tc.put('tc1-a2', e(10, 0x401000));   // a 已淘汰，index 不應指向殘影誤刪 b
  assert.ok(tc.get('tc1-b'), 'b 未被誤刪');
  assert.ok(tc.get('tc1-a2'));
  assert.strictEqual(tc.stats().deduped, 0);
});

(async () => {
  for (const [name, fn] of tests) { await fn(); passed++; console.log('ok -', name); }
  console.log(`tcache_store.test: ${passed} passed`);
})().catch((e) => { console.error(e); process.exit(1); });

// 產品路徑曾把 translationCache 寫在同一行的 // 註解後面，持久化快取整個沒接上卻沒有任何測試發現
test('worker_entry 真的把 translationCache 交給執行器（不在註解裡）', () => {
  const lines = require('fs').readFileSync(require('path').join(__dirname, 'web', 'worker_entry.js'), 'utf8').split('\n');
  assert.ok(lines.some((l) => /translationCache: tcache/.test(l.split('//')[0])));
});

test('同一入口的快速版與最佳化版分開保存，同版本才取代', () => {
  const tc = createTcache({ version: 1 });
  const put = (key, tier) => tc.put(key, Object.assign(ent(10), { entry: 0x401000, tier }));
  put('tc1-base', 'baseline'); put('tc1-opt', 'optimizing');
  assert.ok(tc.get('tc1-base') && tc.get('tc1-opt'));
  put('tc1-opt2', 'optimizing');
  assert.ok(tc.get('tc1-base') && tc.get('tc1-opt2') && !tc.get('tc1-opt'));
});
