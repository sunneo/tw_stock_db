'use strict';
// LLVM 環境轉接的一致性測試（比照 training-bridge.test.js）：規格、重置可重現、同輸入同結果、欄位正確、
// 錯誤輸出分數為零、逾時與緊急停止、動作選單外被拒、真實程式需同意、存讀檔往返、執行器的安全界線。
// 需要隔離 venv：ai-temp/llvm-env（llvmlite）；或設環境變數 LLVM_ENV_PYTHON 指向 python.exe。
// 用法：node scripts/llvm-env.test.js
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const TB = path.join(__dirname, '..', 'renderer', 'src', 'training-bridge');
const B = require(path.join(TB, 'bridge_core.js'));
const L = require(path.join(TB, 'llvm_env.js'));
const P = require(path.join(TB, 'llvm_programs.js'));

let pass = 0, fail = 0;
const check = (name, fn) => { try { fn(); pass++; console.log('ok   ' + name); } catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + (e.message || e)); } };

// 前置：執行環境要存在，否則明確失敗（不默默略過）
if (!fs.existsSync(L.DEFAULT_PYTHON) && !process.env.LLVM_ENV_PYTHON) {
    console.log('FAIL 找不到 LLVM 執行環境：' + L.DEFAULT_PYTHON + '（先建立 ai-temp/llvm-env 並安裝 llvmlite）');
    process.exit(1);
}

const bridgeFor = (program, extra, opts) => B.createBridge(L.llvmEnvSpec, L.makeLlvmEnv(Object.assign({ program: program }, extra || {})), Object.assign({ consent: true }, opts || {}));

// 1) 規格
check('LLVM 規格合法（欄位、按鍵選單、同意條件）', () => {
    assert.deepStrictEqual(B.validateSpec(L.llvmEnvSpec), []);
    assert.deepStrictEqual(L.PASS_CHOICES.slice(-1), ['end']);
});

// 2) 三個程式的基準：與參考一致、迴圈深度正確（ew 1、reduction 1、matmul 3）
check('三個 IR 程式的基準：與參考逐位相同、指令數與迴圈深度正確', () => {
    const want = { elementwise: 1, reduction: 1, matmul: 3 };
    for (const name of Object.keys(want)) {
        const b = bridgeFor(name); const r = b.reset(1).observation;
        assert.strictEqual(r.correct, true, name + ' 基準不正確：' + r.error);
        assert.strictEqual(r.maxAbsErr, 0, name + ' 基準誤差應為 0');
        assert.strictEqual(r.loopDepth, want[name], name + ' 迴圈深度');
        assert.ok(r.instrs > 0 && r.blocks > 1, name + ' 指令數與基本區塊數');
        assert.strictEqual(r.points, 1, name + ' 基準分數應為 1（未改善）');
    }
});

// 3) 重置可重現、同輸入同結果
check('同種子重置兩次、套用同一 pass 序列，觀察完全相同', () => {
    const run = () => { const b = bridgeFor('elementwise'); b.reset(7); return [b.act({ pass: 'mem2reg' }), b.act({ pass: 'instcombine' })]; };
    assert.deepStrictEqual(run(), run());
});
check('不同種子的輸入不同（同程式、同 pass 序列的輸出也不同）', () => {
    const a = P.makeInputs('elementwise', 1), b = P.makeInputs('elementwise', 2);
    assert.notDeepStrictEqual(a.a, b.a);
    assert.deepStrictEqual(P.makeInputs('elementwise', 1).a, a.a);
});

// 4) 欄位正確（型態由 bridge 檢查；這裡檢查值）
check('套用 mem2reg 後指令數減少、仍與參考一致（pass 不改變結果）', () => {
    const b = bridgeFor('elementwise'); const r0 = b.reset(1);
    const r1 = b.act({ pass: 'mem2reg' });
    assert.ok(r1.observation.instrs < r0.observation.instrs, '指令數應減少');
    assert.strictEqual(r1.observation.correct, true);
    assert.strictEqual(r1.observation.passes, 'mem2reg');
    assert.strictEqual(r1.observation.steps, 1);
    assert.ok(r1.score > 1, '改善後分數應大於 1');
});

// 5) 錯誤輸出分數為零：基準正確後，讓輸出與參考不一致（改變參考陣列）
check('輸出與參考不一致 → 正確性為 false、分數為零', () => {
    const holder = {};
    const ref = (a, b, n) => { holder.arr = P.PROGRAMS.elementwise.reference(a, b, n); return holder.arr; };
    const b = bridgeFor('elementwise', { reference: ref }); b.reset(3);
    holder.arr[0] += 1; // 人為讓參考不一致
    const r = b.act({ pass: 'instcombine' });
    assert.strictEqual(r.observation.correct, false);
    assert.strictEqual(r.score, 0);
    assert.ok(r.observation.maxAbsErr > 0);
});

// 6) 執行失敗（錯的 IR）：基準就會報錯，不靜默
check('錯的 IR 在重置時明確報錯（不靜默通過）', () => {
    const b = bridgeFor('elementwise', { irOverride: 'define void @kernel( {' });
    assert.throws(() => b.reset(1), /基準執行失敗/);
});

// 7) 逾時有效：把逾時設成 1 毫秒，下一步必須以逾時結束、分數為零
check('單次執行逾時：回報逾時、分數為零、回合結束', () => {
    const env = L.makeLlvmEnv({ program: 'reduction' });
    const b = B.createBridge(L.llvmEnvSpec, env, { consent: true });
    b.reset(1);
    env.cfg.timeoutMs = 1;
    const r = b.act({ pass: 'gvn' });
    assert.strictEqual(r.end, true);
    assert.strictEqual(r.score, 0);
    assert.match(r.observation.error, /逾時/);
});

// 8) 緊急停止
check('緊急停止後不能再送動作或重置', () => {
    const b = bridgeFor('matmul'); b.reset(1); b.emergencyStop();
    assert.throws(() => b.act({ pass: 'dce' }), /緊急停止/);
    assert.throws(() => b.reset(2), /緊急停止/);
});

// 9) 動作選單外的輸入被拒（不給模型自由文字）
check('動作選單外的 pass（licm、loop-vectorize、自由文字）被拒絕', () => {
    const b = bridgeFor('elementwise'); b.reset(1);
    assert.throws(() => b.act({ pass: 'licm' }), /動作不合規格/);
    assert.throws(() => b.act({ pass: 'loop-vectorize' }), /動作不合規格/);
    assert.throws(() => b.act({ pass: 'please optimize everything' }), /動作不合規格/);
});

// 10) 真實程式需要明確同意
check('LLVM 轉接（real:true）沒有同意不接上', () => {
    assert.throws(() => B.createBridge(L.llvmEnvSpec, L.makeLlvmEnv({ program: 'elementwise' })), /明確同意/);
    assert.throws(() => B.createBridge(L.llvmEnvSpec, L.makeLlvmEnv({ program: 'elementwise' }), { consent: false }), /明確同意/);
});

// 11) 結束動作與步數上限
check('送 end 結束回合；超過步數上限自動結束', () => {
    const b = bridgeFor('elementwise', { maxSteps: 2 }); b.reset(1);
    const r1 = b.act({ pass: 'dce' });
    assert.strictEqual(r1.end, false);
    const r2 = b.act({ pass: 'sroa' });
    assert.strictEqual(r2.end, true, '第 2 步後應達上限');
    const b2 = bridgeFor('elementwise'); b2.reset(1);
    assert.strictEqual(b2.act({ pass: 'end' }).end, true);
});

// 12) 存讀檔往返
check('存檔（pass 序列）讀回後，觀察與原來相同', () => {
    const b = bridgeFor('matmul'); b.reset(5); b.act({ pass: 'mem2reg' }); const last = b.act({ pass: 'instcombine' });
    const snap = JSON.parse(JSON.stringify(b.save()));
    const c = bridgeFor('matmul'); c.load(snap);
    const again = c.act({ pass: 'end' });
    assert.strictEqual(again.observation.passes, 'mem2reg,instcombine');
    assert.strictEqual(again.observation.instrs, last.observation.instrs);
    assert.strictEqual(again.observation.correct, true);
});

// 13) 執行器的安全界線：不在選單的 pass 被執行器自己拒絕（直接送，繞過 JS 選單）
check('執行器拒絕不在選單內的 pass（即使直接呼叫）', () => {
    const res = L.callRunner({ python: L.DEFAULT_PYTHON, timeoutMs: 60000 }, { op: 'eval', ir: P.PROGRAMS.elementwise.ir, entry: 'kernel', a: [1], b: [1], outLen: 1, n: 1, sequences: [['licm']] });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.data.results[0].ok, false);
    assert.match(res.data.results[0].error, /pass 不在選單內/);
});

console.log('\n' + (pass + fail) + ' 項：' + pass + ' 通過，' + fail + ' 失敗');
process.exit(fail ? 1 : 0);
