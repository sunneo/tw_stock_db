'use strict';
// scripts/clang-slice.js 的測試：只用自造的假資料（不下載任何東西）。
// 執行：node scripts/clang-slice.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');
const S = require('./clang-slice.js');

const CLI = path.join(__dirname, 'clang-slice.js');
const MB = 1024 * 1024;
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok  ' + name); }

// 假的「工具鏈」：45 MB 隨機資料（不可壓縮，gzip 後約 45 MB → 3 片），每次執行不同
function fakeRaw(n) { return crypto.randomBytes(n); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clang-slice-test-'));
try {
    const raw = fakeRaw(45 * MB);

    test('splitBuffer 45MB / 20MB 得 3 片（20、20、5）且合併回原樣', () => {
        const parts = S.splitBuffer(raw, 20 * MB);
        assert.deepStrictEqual(parts.map((p) => p.buf.length), [20 * MB, 20 * MB, 5 * MB]);
        assert.ok(Buffer.concat(parts.map((p) => p.buf)).equals(raw));
    });

    test('空檔也產生一片（size 0 的片不會出現，改為 0 片以外的情況由 verifyEntry 擋）', () => {
        const parts = S.splitBuffer(Buffer.alloc(0), 20 * MB);
        assert.strictEqual(parts.length, 1);
        assert.strictEqual(parts[0].buf.length, 0);
    });

    const { entry, partBufs } = S.buildEntry({ id: 'fake-clang', raw, sliceBytes: 20 * MB });
    const store = new Map(partBufs.map((p) => [p.file, p.buf]));
    const get = (f) => store.get(f) || null;

    test('buildEntry：片數、片名、大小與 sha256 正確', () => {
        assert.strictEqual(entry.parts.length, partBufs.length);
        assert.deepStrictEqual(entry.parts.map((p) => p.file), ['fake-clang.gz.000', 'fake-clang.gz.001', 'fake-clang.gz.002'].slice(0, entry.parts.length));
        entry.parts.forEach((p) => assert.strictEqual(S.sha256(store.get(p.file)), p.sha256));
        assert.strictEqual(entry.decompressed.size, raw.length);
        assert.strictEqual(entry.decompressed.sha256, S.sha256(raw));
    });

    test('verifyEntry 全部正確 → ok', () => {
        const v = S.verifyEntry(entry, get);
        assert.deepStrictEqual(v.errors, []);
        assert.ok(v.ok);
    });

    test('mergeEntry 解壓後與原檔逐位元組相同', () => {
        const m = S.mergeEntry(entry, get);
        assert.ok(m.ok, m.errors.join(';'));
        assert.ok(m.data.equals(raw));
    });

    test('單一位元組損毀 → 指出是哪一片 sha256 不符', () => {
        const bad = Buffer.from(store.get('fake-clang.gz.001'));
        bad[1234] ^= 0xff;
        const g = (f) => (f === 'fake-clang.gz.001' ? bad : get(f));
        const v = S.verifyEntry(entry, g);
        assert.ok(!v.ok);
        assert.ok(v.errors.some((e) => e.includes('fake-clang.gz.001') && e.includes('sha256 不符')), v.errors.join(';'));
    });

    test('缺一片 → 指出缺片', () => {
        const g = (f) => (f === 'fake-clang.gz.002' ? null : get(f));
        const v = S.verifyEntry(entry, g);
        assert.ok(!v.ok);
        assert.ok(v.errors.includes('缺片：fake-clang.gz.002'));
    });

    test('截斷一片（大小不符）→ 失敗且不進入合併', () => {
        const g = (f) => (f === 'fake-clang.gz.000' ? store.get(f).subarray(0, 100) : get(f));
        const m = S.mergeEntry(entry, g);
        assert.ok(!m.ok);
        assert.ok(m.errors.some((e) => e.includes('大小不符')));
    });

    test('解壓後 sha256 寫錯 → mergeEntry 拒絕', () => {
        const wrong = JSON.parse(JSON.stringify(entry));
        wrong.decompressed.sha256 = '0'.repeat(64);
        const m = S.mergeEntry(wrong, get);
        assert.ok(!m.ok);
    });

    test('CLI：pack → verify → merge 端到端（含 --slice-mb 與 --base-url）', () => {
        const src = path.join(tmp, 'fake.tar');
        const out = path.join(tmp, 'parts');
        const dst = path.join(tmp, 'restored.tar');
        fs.writeFileSync(src, raw);
        const run = (args) => cp.spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', windowsHide: true });
        let r = run(['pack', src, out, '--id', 'fake-clang', '--slice-mb', '20', '--base-url', 'https://example.invalid/fake']);
        assert.strictEqual(r.status, 0, r.stderr);
        const mf = path.join(out, 'fake-clang.manifest.json');
        const manifest = JSON.parse(fs.readFileSync(mf, 'utf8'));
        assert.strictEqual(manifest.format, S.FORMAT);
        assert.strictEqual(manifest.items[0].parts.length, 3);
        r = run(['verify', mf, out]);
        assert.strictEqual(r.status, 0, r.stdout + r.stderr);
        r = run(['merge', mf, out, dst]);
        assert.strictEqual(r.status, 0, r.stdout + r.stderr);
        assert.ok(fs.readFileSync(dst).equals(raw));
        // 損毀後 verify 必須失敗（退出碼 1）
        const p1 = path.join(out, 'fake-clang.gz.001');
        const b = fs.readFileSync(p1); b[10] ^= 1; fs.writeFileSync(p1, b);
        r = run(['verify', mf, out]);
        assert.strictEqual(r.status, 1);
        assert.ok(r.stdout.includes('FAIL') && r.stdout.includes('fake-clang.gz.001'), r.stdout);
        r = run(['merge', mf, out, path.join(tmp, 'should-not-exist.tar')]);
        assert.strictEqual(r.status, 1);
        assert.ok(!fs.existsSync(path.join(tmp, 'should-not-exist.tar')));
    });

    test('CLI：manifest 格式錯誤 → 退出碼 2', () => {
        const bogus = path.join(tmp, 'bogus.json');
        fs.writeFileSync(bogus, JSON.stringify({ format: 'nope', version: 1, items: [] }));
        const r = cp.spawnSync(process.execPath, [CLI, 'verify', bogus, tmp], { encoding: 'utf8', windowsHide: true });
        assert.strictEqual(r.status, 2);
    });

    console.log('\n' + passed + ' 項通過');
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}
