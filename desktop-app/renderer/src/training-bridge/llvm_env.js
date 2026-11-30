'use strict';
// LLVM 環境轉接（第一步）：把 IR 優化管線接到 bridge_core 的規格上。
//   重置 reset(seed)：載入一份 IR 程式（llvm_programs.js），種子決定輸入資料，並量基準（不套用任何 pass）。
//   觀察：IR 指令數、基本區塊數、迴圈深度（自然迴圈巢狀深度）、是否與參考一致、最大絕對誤差、輸出前 8 個、錯誤訊息。
//   動作：封閉選單的一個 pass（或 end 結束），不接受自由文字。
//   結束與分數：程式算。正確性優先：與參考不一致（或執行失敗、逾時）→ 分數 0；正確 → 1 + max(0, (基準指令數 − 目前指令數)／基準指令數)。
//     分數只用靜態指令數（可重現）；執行時間不進分數（雜訊大），只在 time 量測中報告。
//   存讀檔：只存 {seed, passes}（pass 序列）；讀檔時依序重跑即可還原。
//
// 真實程式：real:true。執行器（llvm_env_runner.py）以獨立子行程、逾時（spawnSync timeout）執行；緊急停止由 bridge 擋下後續呼叫。
// 安全限制：只接受 IR 文字與封閉 pass 選單；不連網；執行的是 IR 編譯出的原生碼（本行程內的 MCJIT），不是 OS 層級沙盒。
//
// 沒有 DOM、沒有網路；只用 child_process 呼叫本機的 Python（隔離 venv，預設 ai-temp/llvm-env）。

const path = require('path');
const { spawnSync } = require('child_process');
const B = require('./bridge_core.js');
const P = require('./llvm_programs.js');

const PASS_CHOICES = ['mem2reg', 'instcombine', 'simplifycfg', 'sroa', 'gvn', 'dce', 'loop-unroll', 'reassociate', 'sccp', 'dse', 'end'];
const MAX_STEPS = 8;

// 分數（程式算）：不正確 → 0；正確 → 1 + max(0, (基準指令數 − 指令數)／基準指令數)。
function scoreOf(correct, instrs0, instrs) {
    if (!correct) return 0;
    return 1 + Math.max(0, (instrs0 - instrs) / (instrs0 || 1));
}

const llvmEnvSpec = {
    id: 'llvm.lli_gpgpu_opt.v1', kind: 'command',
    observation: {
        kind: 'command', fields: [
            { name: 'program', type: 'text' }, { name: 'passes', type: 'text' }, { name: 'steps', type: 'number' },
            { name: 'instrs', type: 'number' }, { name: 'blocks', type: 'number' }, { name: 'loopDepth', type: 'number' },
            { name: 'correct', type: 'boolean' }, { name: 'maxAbsErr', type: 'number' }, { name: 'outHead', type: 'list' },
            { name: 'error', type: 'text' }, { name: 'points', type: 'number' }, { name: 'done', type: 'boolean' },
        ],
    },
    action: { kind: 'command', fields: [{ name: 'pass', type: 'key', choices: PASS_CHOICES }] },
    reset: { seedField: 'seed' }, score: { field: 'points' }, end: { field: 'done' }, save: true,
    consent: { emergencyStop: true, realRequiresYes: true },
};

const DEFAULT_PYTHON = path.join(__dirname, '..', '..', '..', '..', 'ai-temp', 'llvm-env', 'Scripts', 'python.exe');
const RUNNER = path.join(__dirname, '..', '..', '..', 'scripts', 'llvm_env_runner.py');

// 呼叫執行器（同步，供 bridge 的同步介面使用）。回傳 {ok, data?, error?, timedOut?}
function callRunner(cfg, req) {
    const r = spawnSync(cfg.python, ['-I', RUNNER], {
        input: JSON.stringify(req), timeout: cfg.timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true, encoding: 'utf8',
    });
    if (r.error && r.error.code === 'ETIMEDOUT') return { ok: false, timedOut: true, error: '逾時（超過 ' + cfg.timeoutMs + ' 毫秒）' };
    if (r.error) return { ok: false, error: '無法啟動 LLVM 執行器：' + r.error.message };
    if (r.status !== 0) return { ok: false, error: '執行器結束碼 ' + r.status + '：' + String(r.stderr || '').trim().slice(-400) };
    try { return { ok: true, data: JSON.parse(r.stdout) }; } catch (e) { return { ok: false, error: '執行器輸出不是 JSON' }; }
}

// 建立轉接。opts：{ program, python, timeoutMs, reference?, irOverride?（測試用：錯的 IR）, maxSteps? }
function makeLlvmEnv(opts) {
    const o = opts || {};
    const prog = P.PROGRAMS[o.program || 'elementwise'];
    if (!prog) throw new Error('未知的程式：' + o.program);
    const ir = o.irOverride !== undefined ? o.irOverride : prog.ir;
    const refFn = o.reference || prog.reference;
    const cfg = { python: o.python || process.env.LLVM_ENV_PYTHON || DEFAULT_PYTHON, timeoutMs: o.timeoutMs || 20000 };
    const maxSteps = o.maxSteps || MAX_STEPS;
    const st = { seed: null, passes: [], done: false, inputs: null, ref: null, instrs0: 0, lastErr: '' };

    // 依目前的 pass 序列評估一次（與參考比對）；回傳觀察欄位（不含 done／points）。
    function evaluate(passes) {
        const req = { op: 'eval', ir: ir, entry: 'kernel', a: st.inputs.a, b: st.inputs.b, outLen: prog.outLen, n: prog.n, ref: st.ref, sequences: [passes] };
        const res = callRunner(cfg, req);
        if (!res.ok) return { ok: false, timedOut: !!res.timedOut, error: res.error };
        const r = res.data.results[0];
        if (!r.ok) return { ok: false, error: r.error };
        const correct = r.maxAbsErr <= P.TOL && r.nonFinite === 0;
        return { ok: true, correct, instrs: r.instrs, blocks: r.blocks, loopDepth: r.loopDepth, maxAbsErr: r.maxAbsErr, outHead: r.outHead, error: '' };
    }
    function observe() {
        const e = evaluate(st.passes);
        let points = 0, error = '', rest = {};
        if (!e.ok) { error = e.error; rest = { correct: false, maxAbsErr: Number.MAX_VALUE, outHead: [], instrs: 0, blocks: 0, loopDepth: 0 }; if (e.timedOut) st.done = true; }
        else {
            rest = { correct: e.correct, maxAbsErr: e.maxAbsErr, outHead: e.outHead, instrs: e.instrs, blocks: e.blocks, loopDepth: e.loopDepth };
            points = scoreOf(e.correct, st.instrs0, e.instrs);
        }
        return Object.assign({ program: prog.id, passes: st.passes.join(','), steps: st.passes.length, error, points, done: st.done }, rest);
    }

    return {
        real: true,
        spec: llvmEnvSpec,
        cfg,
        reset(seed) {
            st.seed = seed; st.passes = []; st.done = false;
            st.inputs = P.makeInputs(prog.id, seed);
            st.ref = refFn(st.inputs.a, st.inputs.b, prog.n);
            // 基準：不套用任何 pass 的指令數（也確認基準本身與參考一致）
            const base = evaluate([]);
            if (!base.ok) throw new Error('基準執行失敗：' + base.error);
            if (!base.correct) throw new Error('基準輸出與參考不一致（最大誤差 ' + base.maxAbsErr + '）：轉接或參考有錯');
            st.instrs0 = base.instrs;
            return observe();
        },
        step(action) {
            if (st.done) return { observation: observe() };
            if (action.pass !== 'end') {
                if (st.passes.length >= maxSteps) st.done = true;
                else st.passes.push(action.pass);
            }
            if (action.pass === 'end') st.done = true;
            const obs = observe();
            if (!st.done && st.passes.length >= maxSteps) st.done = true;
            obs.done = st.done;
            return { observation: obs };
        },
        save() { return { seed: st.seed, passes: st.passes.slice(), done: st.done }; },
        load(state) {
            st.seed = state.seed;
            st.inputs = P.makeInputs(prog.id, state.seed);
            st.ref = refFn(st.inputs.a, st.inputs.b, prog.n);
            st.instrs0 = evaluate([]).instrs;
            st.passes = state.passes.slice(); st.done = !!state.done;
        },
    };
}

module.exports = { llvmEnvSpec, PASS_CHOICES, MAX_STEPS, makeLlvmEnv, callRunner, scoreOf, DEFAULT_PYTHON, RUNNER };
