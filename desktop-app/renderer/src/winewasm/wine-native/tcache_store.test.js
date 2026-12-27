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
    { key: 'tc2-new', bytes: new Uint8Array(10), escRecs: [], reexec: false, lastUsed: 200 },
    { key: 'tc1-old', bytes: new Uint8Array(10), escRecs: [], reexec: false, lastUsed: 100 },
    { key: 'tc2-mid', bytes: new Uint8Array(10), escRecs: [], reexec: false, lastUsed: 150 },
  ]);
  const tc = createTcache({ version: 2, maxBytes: 15, backend: be });
  const n = await tc.preload();
  await tc.flush();
  assert.strictEqual(n, 2);
  assert.strictEqual(tc.get('tc2-mid'), null, '超量淘汰較舊的 mid');
  assert.ok(tc.get('tc2-new'));
  assert.ok(!be.m.has('tc1-old'), '舊版條目已刪');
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

// 最小 fake IndexedDB：open/upgrade/transaction/objectStore getAll/put/delete
function fakeIndexedDb() {
  const stores = new Map();
  return {
    open() {
      const req = {};
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: (n) => stores.has(n) },
          createObjectStore: (n) => { stores.set(n, new Map()); },
          transaction: (name) => {
            const m = stores.get(name);
            const t = {};
            t.objectStore = () => ({
              getAll: () => { const r = { result: [...m.values()] }; queueMicrotask(() => t.oncomplete && t.oncomplete()); return r; },
              openCursor: () => { const vals = [...m.values()]; let i = 0; const r = {}; const step = () => { r.result = i < vals.length ? { value: vals[i], continue: () => { i++; queueMicrotask(step); } } : null; if (r.onsuccess) r.onsuccess(); if (!r.result) queueMicrotask(() => t.oncomplete && t.oncomplete()); }; queueMicrotask(step); return r; },
              put: (v) => { m.set(v.key, v); const r = { result: v.key }; queueMicrotask(() => t.oncomplete && t.oncomplete()); return r; },
              delete: (k) => { m.delete(k); const r = { result: undefined }; queueMicrotask(() => t.oncomplete && t.oncomplete()); return r; },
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

(async () => {
  for (const [name, fn] of tests) { await fn(); passed++; console.log('ok -', name); }
  console.log(`tcache_store.test: ${passed} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
