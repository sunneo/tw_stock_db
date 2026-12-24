'use strict';
// 核心模式（匯入記憶體＋具名匯出）：examples/llc/patterns/scan_fill.ll 的結果要和手寫參考逐位元相同。
// 參考：填色＝TypedArray.fill（和翻譯器填色改寫用的 wasm memory.fill 同語意），搜尋＝逐一比對的 JS 迴圈。
const fs = require('fs'), path = require('path'), assert = require('assert');
const L = require('./llvm_core.js'), { rangeCheck } = require('../winewasm/opt_registry.js');
const ir = fs.readFileSync(path.join(__dirname, '../examples/llc/patterns/scan_fill.ll'), 'utf8');
const NAMES = ['find8', 'find32', 'fill8', 'fill32'], PAGES = 16;

(async () => {
    let checks = 0;
    for (const shared of [false, true]) {
        const r = L.compileIr(ir, { kernel: { exports: NAMES, shared, max: PAGES } });
        assert.ok(r.wasm, JSON.stringify(r.errors));
        const memory = new WebAssembly.Memory({ initial: PAGES, maximum: PAGES, shared });
        const k = (await WebAssembly.instantiate(r.wasm, { env: { memory } })).instance.exports;
        assert.deepStrictEqual(Object.keys(k).sort(), [...NAMES].sort());
        const u8 = new Uint8Array(memory.buffer), ref = new Uint8Array(u8.length);
        let seed = 12345; const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
        for (let i = 0; i < u8.length; i++) u8[i] = ref[i] = rnd(7);
        const dv = new DataView(ref.buffer);
        for (let t = 0; t < 2000; t++) {
            const a = 4096 + rnd(u8.length - 8192), n = t % 50 ? rnd(300) : 0, v = rnd(9);
            if (t & 1) { k.fill8(a, n, v); ref.fill(v, a, a + n); }
            else if (t & 2) { const w = (v * 0x01010101) >>> 0; k.fill32(a, n >> 2, w); for (let j = 0; j < n >> 2; j++) dv.setUint32(a + 4 * j, w, true); }
            else {
                let want8 = -1; for (let j = 0; j < n; j++) if (ref[a + j] === v) { want8 = j; break; }
                assert.strictEqual(k.find8(a, n, v), want8);
                const w = t & 4 && n >= 4 ? dv.getUint32(a + 4 * rnd(n >> 2), true) : 0xdeadbeef;
                let want32 = -1; for (let j = 0; j < n >> 2; j++) if (dv.getUint32(a + 4 * j, true) === w) { want32 = j; break; }
                assert.strictEqual(k.find32(a, n >> 2, w | 0), want32);
            }
            checks++;
        }
        assert.ok(Buffer.from(u8).equals(Buffer.from(ref)), '記憶體內容和參考不同');
    }
    // 核心模式拒絕會寫固定位址的東西
    const opt = { kernel: { exports: NAMES } };
    assert.ok(/堆疊/.test(JSON.stringify(L.compileIr(ir, Object.assign({ mem2reg: false }, opt)).errors)));
    assert.ok(/全域/.test(JSON.stringify(L.compileIr('@g = global i32 1\n' + ir, opt).errors)));
    assert.ok(/不存在/.test(JSON.stringify(L.compileIr(ir, { kernel: { exports: ['nope'] } }).errors)));
    // 呼叫前的整段檢查
    const prot = new Uint8Array(64).fill(3); prot[5] = 1; prot[6] = 7; prot[7] = 0;
    const cpu = { cacheBase: 64 * 4096, pageProt: true, prot };
    assert.strictEqual(rangeCheck(cpu, 8192, 4096, true), null);
    assert.strictEqual(rangeCheck(cpu, 0, 16, false), 'bounds');
    assert.strictEqual(rangeCheck(cpu, 64 * 4096 - 8, 64, false), 'bounds');
    assert.strictEqual(rangeCheck(cpu, 0xfffffff0, 64, false), 'bounds');
    assert.strictEqual(rangeCheck(cpu, 4 * 4096, 4097, true), 'prot');     // 跨進唯讀頁
    assert.strictEqual(rangeCheck(cpu, 4 * 4096, 4097, false), null);
    assert.strictEqual(rangeCheck(cpu, 6 * 4096, 4, true), 'code');
    assert.strictEqual(rangeCheck(cpu, 6 * 4096, 4097, false), 'prot');
    assert.strictEqual(rangeCheck(cpu, 7 * 4096, 0, true), null);
    console.log('通過：核心模式 ' + checks + ' 組與參考逐位元相同，拒絕條件與範圍檢查正確');
})().catch((e) => { console.error(e); process.exit(1); });
