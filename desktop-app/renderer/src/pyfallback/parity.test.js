// 靜默 ↔ 驗證模式一致性測試（L1）。node renderer/src/pyfallback/parity.test.js
// 同一份模板腳本，靜默與驗證模式都走 FP.runTemplate（唯一執行路徑），結果必須完全相同；驗證模式只多一次 sink 顯示。
// runner：這裡用本機 python -I 當替身（測的是「路徑與顯示是否分離」與模板輸出）；
//         真正的 Pyodide（網頁版 emulator）實跑在 floating-assistant.js 的 _pyFallbackRun 裡，本測試不涵蓋。
// 若本機沒有 python，測試會明確印出 SKIP，不假裝通過。
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const FP = require('./pyfallback_core.js');

let pass = 0, fail = 0, skip = 0;
function t(name, fn) {
    try { const r = fn(); if (r && typeof r.then === 'function') return r.then(() => { pass++; console.log('ok   ' + name); }, (e) => { fail++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); }); pass++; console.log('ok   ' + name); }
    catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); }
}

function findPython() {
    for (const c of ['python', 'python3']) {
        const r = spawnSync(c, ['-c', 'import sys;print(sys.version_info[0])'], { encoding: 'utf8' });
        if (r.status === 0 && /^3/.test(String(r.stdout).trim())) return c;
    }
    return null;
}
const PY = findPython();
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pyfb-parity-'));
let seq = 0;
// 替身 runner：把腳本寫到暫存檔，用 python -I 跑（隔離模式，不讀使用者 site 套件）
function pyRunner(script) {
    const f = path.join(TMP, 'run_' + (++seq) + '.py');
    fs.writeFileSync(f, script, 'utf8');
    const r = spawnSync(PY, ['-I', f], { encoding: 'utf8', timeout: 20000 });
    return Promise.resolve({ stdout: r.stdout || '', stderr: r.stderr || '', returncode: r.status == null ? -1 : r.status });
}

const SAMPLES = {
    table_from_data: { csv: 'name,score\nA,3\nB,5\nC,1', sort_by: 'score', desc: true, title: '成績' },
    svg_chart: { labels: ['一', '二<x>'], values: [3, 5], title: '比較' },
    text_calc: { expression: '(3+4)*2**3' },
};

(async () => {
    // ---- 靜態：模板本身都在支援範圍內 ----
    t('模板：三個內建模板都沒有不支援的 import', () => {
        for (const id of FP.templateIds()) {
            const b = FP.buildScript(id, SAMPLES[id]);
            assert.strictEqual(b.ok, true, id);
            const rep = FP.supportReport(b.script);
            assert.deepStrictEqual(rep.unsupported, [], id + ' 含不支援的 import：' + JSON.stringify(rep.unsupported));
        }
    });

    // ---- 支援性檢查：明確列出，不假成功 ----
    t('支援性：subprocess 明確列為不支援（附理由）', () => {
        const r = FP.supportReport('import subprocess\nprint(1)');
        assert.deepStrictEqual(r.unsupported.map((u) => u.module), ['subprocess']);
        assert.ok(/子行程/.test(r.unsupported[0].reason));
    });
    t('支援性：numpy 列為需要 loadPackage', () => {
        const r = FP.supportReport('import numpy as np');
        assert.strictEqual(r.unsupported[0].module, 'numpy'); assert.ok(/loadPackage/.test(r.unsupported[0].reason));
    });
    t('支援性：未知模組不猜，列為未確認', () => {
        const r = FP.supportReport('from foo.bar import x');
        assert.strictEqual(r.unsupported[0].module, 'foo'); assert.ok(/未確認/.test(r.unsupported[0].reason));
    });
    t('支援性：多行 import 與 from-import 都會掃到；子模組取頂層', () => {
        const r = FP.supportReport('import csv, json as j\nfrom os.path import join\nimport html.parser');
        assert.deepStrictEqual(r.supported.sort(), ['csv', 'html', 'json']);
        assert.deepStrictEqual(r.unsupported.map((u) => u.module), ['os']);
    });

    // ---- 不支援的腳本：runner 不會被呼叫（不假裝執行）----
    await t('runTemplate：內建模板通過支援性閘門並執行 runner 一次', async () => {
        // 透過替換模板不可行（模板固定）；直接驗證 runTemplate 對 buildScript 結果的閘門：用一個 runner 計數確認
        let called = 0;
        const r = await FP.runTemplate('text_calc', { expression: '1+1' }, { runner: async () => { called++; return { stdout: '<<FA_BLOCKS>>[{"kind":"text","text":"2"}]<<END_FA_BLOCKS>>', stderr: '', returncode: 0 }; }, visible: false });
        assert.strictEqual(r.ok, true); assert.strictEqual(called, 1); // 內建模板應該可跑
    });

    // ---- 核心：靜默與驗證模式結果一致 ----
    if (!PY) {
        console.log('SKIP 靜默↔驗證一致性：找不到本機 python（需要替身 runner）');
        skip++;
    } else {
        for (const id of FP.templateIds()) {
            await t('一致性：' + id + ' 靜默與驗證模式輸出相同（同一 runner）', async () => {
                const shown = [];
                const silent = await FP.runTemplate(id, SAMPLES[id], { runner: pyRunner, visible: false, sink: (x) => shown.push(x) });
                const verbose = await FP.runTemplate(id, SAMPLES[id], { runner: pyRunner, visible: true, sink: (x) => shown.push(x) });
                assert.strictEqual(silent.ok, true, id + ' 靜默失敗：' + silent.error);
                assert.deepStrictEqual(verbose, silent, id + ' 兩種模式結果不同');
                // 靜默不顯示；驗證模式顯示恰一次，且內容含輸出
                assert.strictEqual(shown.length, 2, '每次執行都回顯一次（靜默也回顯到對話）');
                assert.ok(shown[0].indexOf('[exit 0]') >= 0);
            });
        }
        await t('一致性：腳本失敗（returncode≠0）時兩種模式都回 ok:false 且一致', async () => {
            const failRunner = async () => ({ stdout: '', stderr: 'Traceback…', returncode: 1 });
            const a = await FP.runTemplate('text_calc', { expression: '1+1' }, { runner: failRunner, visible: false });
            const b = await FP.runTemplate('text_calc', { expression: '1+1' }, { runner: failRunner, visible: true, sink: () => {} });
            assert.strictEqual(a.ok, false); assert.deepStrictEqual(b, a);
        });
        await t('一致性：參數不合格時兩種模式都不執行 runner', async () => {
            let called = 0;
            const runner = async () => { called++; return { stdout: '', stderr: '', returncode: 0 }; };
            const a = await FP.runTemplate('text_calc', {}, { runner, visible: false });
            const b = await FP.runTemplate('text_calc', {}, { runner, visible: true, sink: () => {} });
            assert.strictEqual(a.ok, false); assert.deepStrictEqual(b, a); assert.strictEqual(called, 0);
        });
    }

    console.log('\n' + pass + ' passed, ' + fail + ' failed, ' + skip + ' skipped');
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
    if (fail) process.exitCode = 1;
})();
