'use strict';
// §2.216 tcache_store 測試：LRU 淘汰、preload 版本過濾、export/import 整包、IndexedDB 後端（fake）。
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

(async () => {
  for (const [name, fn] of tests) { await fn(); passed++; console.log('ok -', name); }
  console.log(`tcache_store.test: ${passed} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
