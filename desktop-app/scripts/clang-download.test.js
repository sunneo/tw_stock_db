// clang 套件下載：GitHub 太慢／連不上時改用 unpkg（內容要與清單相符）、使用者可中斷、進度回報。
// 用法：node scripts/clang-download.test.js
const fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const src = fs.readFileSync(path.join(__dirname, '../renderer/src/floating-assistant.js'), 'utf8').replace(/\r\n/g, '\n');
const pick = (name) => {
    const m = new RegExp('\\n    (async )?' + name + '\\(').exec(src);
    const i = m.index + 1, eol = src.indexOf('\n', i);
    if (src.slice(i, eol).trimEnd().endsWith('}')) return src.slice(i, eol);   // 單行方法
    return src.slice(i, src.indexOf('\n    }\n', i) + 6);
};
const METHODS = ['_clangBase', '_clangFallbackBase', '_clangMime', '_clangSha256Hex', '_clangGunzip', '_clangGet', '_clangProgress', '_clangFetchUpstream', '_clangMergeItem', '_clangFetchSlices'];
const T = new Function('return {' + METHODS.map(pick).join(',\n') + '}')();

let pass = 0, fail = 0;
const check = (name, ok, extra) => { if (ok) pass++; else { fail++; console.log('失敗：' + name + (extra ? '：' + extra : '')); } };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const raw = crypto.randomBytes(5000), gz = zlib.gzipSync(raw);
const manifest = { format: 'fa-toolchain-slices', version: 1, items: [{ id: 'llvm.core.wasm', parts: [{ file: 'p0', size: gz.length, sha256: sha(gz) }], archive: { size: gz.length, sha256: sha(gz) }, decompressed: { size: raw.length, sha256: sha(raw) } }] };
const makeCache = () => { const m = new Map(); return { m, match: async (k) => (m.has(k) ? new Response(m.get(k)) : undefined), put: async (k, r) => { m.set(k, new Uint8Array(await r.arrayBuffer())); }, delete: async (k) => m.delete(k) }; };

(async () => {
    const GH = T._clangBase(), UP = T._clangFallbackBase();
    const realGet = T._clangGet;
    let upstreamBody = raw, failure = null;
    // GitHub 的片丟指定的錯誤，其餘照常
    T._clangGet = async function (url) {
        if (url === GH + 'manifest.json') return new TextEncoder().encode(JSON.stringify(manifest));
        if (url.startsWith(GH)) throw Object.assign(new Error('x'), failure);
        if (url.startsWith(UP)) return upstreamBody;
        throw new Error('沒預期的網址 ' + url);
    };
    for (const kind of ['slow', 'network']) {
        failure = { [kind]: true }; const cache = makeCache(), said = [];
        await T._clangFetchSlices(cache, (s) => said.push(s));
        check(kind + '：改用 unpkg 並存進快取', cache.m.has(GH + 'llvm.core.wasm') && sha(cache.m.get(GH + 'llvm.core.wasm')) === sha(raw));
        check(kind + '：有告訴使用者換了來源', said.some((s) => s.includes('改用 unpkg')));
    }
    failure = { slow: true }; upstreamBody = crypto.randomBytes(5000);
    let err = null; const bad = makeCache();
    try { await T._clangFetchSlices(bad, null); } catch (e) { err = e; }
    check('unpkg 內容與清單不符：擋下不存', !!err && /不符/.test(err.message) && !bad.m.has(GH + 'llvm.core.wasm'));
    T._clangGet = realGet;

    // 真的 _clangGet：中斷、進度
    const realFetch = global.fetch;
    global.fetch = (url, o) => new Promise((resolve, reject) => { o.signal.addEventListener('abort', () => reject(Object.assign(new Error('a'), { name: 'AbortError' }))); });
    const ac = new AbortController(); setTimeout(() => ac.abort(), 30);
    err = null; try { await T._clangGet('https://x/', { signal: ac.signal }); } catch (e) { err = e; }
    check('中斷：立刻停、不重試', !!err && err.aborted === true);
    global.fetch = async () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(10)); c.enqueue(new Uint8Array(20)); c.close(); } }));
    const seen = []; const got = await T._clangGet('https://x/', { onBytes: (n) => seen.push(n) });
    check('進度：邊收邊回報', got.length === 30 && seen.join() === '10,30');
    global.fetch = realFetch;

    console.log('通過 ' + pass + '、失敗 ' + fail);
    process.exit(fail ? 1 : 0);
})();
