'use strict';
// LLVM 環境的程式端基準（不用 AI）：貪婪搜尋與窮舉（深度 ≤ 3）pass 序列，依 llvm_env.js 的分數算法比較；
// 再以 time 量測執行時間（中位數）。這是之後 AI 引導優化器要超越的底線。
// 用法：node scripts/llvm-env-baseline.js [程式名...]   （預設三個程式；結果以 JSON 印到 stdout）
const path = require('path');
const os = require('os');
const L = require(path.join(__dirname, '..', 'renderer', 'src', 'training-bridge', 'llvm_env.js'));
const P = require(path.join(__dirname, '..', 'renderer', 'src', 'training-bridge', 'llvm_programs.js'));

const MENU = L.PASS_CHOICES.filter((x) => x !== 'end');
const EXH_DEPTH = 3, GREEDY_MAX = 8, TIME_CALLS = 200, TIME_SAMPLES = 15;
const cfg = { python: L.DEFAULT_PYTHON, timeoutMs: 900000 };

// 一次評估多個序列（一個子行程），回傳 [{correct, instrs, maxAbsErr, points, ok, error}]
function evalMany(prog, seqs, inputs, ref, instrs0) {
    const res = L.callRunner(cfg, { op: 'eval', ir: prog.ir, entry: 'kernel', a: inputs.a, b: inputs.b, outLen: prog.outLen, n: prog.n, ref, sequences: seqs });
    if (!res.ok) throw new Error(prog.id + ' 執行失敗：' + res.error);
    return res.data.results.map((r) => {
        if (!r.ok) return { ok: false, error: r.error, correct: false, points: 0 };
        const correct = r.maxAbsErr <= P.TOL && r.nonFinite === 0;
        return { ok: true, correct, instrs: r.instrs, loopDepth: r.loopDepth, maxAbsErr: r.maxAbsErr, points: L.scoreOf(correct, instrs0, r.instrs) };
    });
}

function timeSeq(prog, inputs, seq) {
    const res = L.callRunner(cfg, { op: 'time', ir: prog.ir, entry: 'kernel', a: inputs.a, b: inputs.b, outLen: prog.outLen, n: prog.n, sequence: seq, calls: TIME_CALLS, samples: TIME_SAMPLES });
    if (!res.ok) return { error: res.error };
    return { instrs: res.data.instrs, medianNsPerCall: res.data.medianNsPerCall, samplesNs: res.data.samplesNs.map((x) => Math.round(x)), machine: res.data.machine };
}

const better = (a, b) => (a.points !== b.points ? a.points > b.points : (a.instrs !== b.instrs ? a.instrs < b.instrs : false));

function runProgram(name) {
    const prog = P.PROGRAMS[name];
    const seed = 1;
    const inputs = P.makeInputs(name, seed);
    const ref = prog.reference(inputs.a, inputs.b, prog.n);
    const base = evalMany(prog, [[]], inputs, ref, 1)[0];
    // 基準的指令數要先從未套用 pass 的 eval 取得，再以它當 instrs0 算分數
    const instrs0 = base.instrs;
    const base2 = evalMany(prog, [[]], inputs, ref, instrs0)[0];

    // 貪婪：每一步試所有選單 pass，取分數最高（同分取指令數較少），分數不再提升就停
    const greedy = [];
    let cur = { seq: [], points: base2.points, instrs: instrs0 };
    for (let step = 0; step < GREEDY_MAX; step++) {
        const cands = MENU.map((p) => cur.seq.concat([p]));
        const rs = evalMany(prog, cands, inputs, ref, instrs0);
        let best = null;
        rs.forEach((r, i) => { if (r.ok && (best === null || better(r, best.r))) best = { r, seq: cands[i] }; });
        if (!best || !(best.r.points > cur.points)) break;
        cur = { seq: best.seq, points: best.r.points, instrs: best.r.instrs };
        greedy.push(best.seq[best.seq.length - 1]);
    }

    // 窮舉：所有長度 1..EXH_DEPTH 的序列（不含 end），取分數最高；同分取較短、再依選單順序
    const all = [];
    const gen = (seq) => { if (seq.length) all.push(seq); if (seq.length < EXH_DEPTH) MENU.forEach((p) => gen(seq.concat([p]))); };
    gen([]);
    const rsAll = evalMany(prog, all, inputs, ref, instrs0);
    let exh = { seq: [], points: base2.points, instrs: instrs0, r: base2 };
    rsAll.forEach((r, i) => {
        if (!r.ok) return;
        if (r.points > exh.points || (r.points === exh.points && r.points > 0 && all[i].length < exh.seq.length)) exh = { seq: all[i], points: r.points, instrs: r.instrs, r };
    });
    const exhCorrectCount = rsAll.filter((r) => r.ok && r.correct).length;
    const exhWrongCount = rsAll.filter((r) => r.ok && !r.correct).length;

    // O2 管線（LLVM 預設，不在選單內，只當參考）
    const o2 = evalMany(prog, [['o2-reference']], inputs, ref, instrs0)[0];

    // 執行時間（中位數）：基準、貪婪最佳、窮舉最佳、O2
    const times = {
        none: timeSeq(prog, inputs, []),
        greedy: timeSeq(prog, inputs, greedy),
        exhaustive: timeSeq(prog, inputs, exh.seq),
        o2: timeSeq(prog, inputs, ['o2-reference']),
    };
    return {
        program: name, seed, instrs0, loopDepth: base2.loopDepth,
        greedy: { seq: greedy, points: cur.points, instrs: cur.instrs },
        exhaustive: { seq: exh.seq, points: exh.points, instrs: exh.instrs, depth: EXH_DEPTH, candidates: all.length, correctCandidates: exhCorrectCount, wrongCandidates: exhWrongCount },
        o2: { correct: o2.correct, instrs: o2.instrs, points: o2.points, maxAbsErr: o2.maxAbsErr },
        times, machine: { cpu: os.cpus()[0] && os.cpus()[0].model, os: os.type() + ' ' + os.release(), node: process.version },
    };
}

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(P.PROGRAMS);
const out = names.map((n) => { const t0 = Date.now(); const r = runProgram(n); r.wallMs = Date.now() - t0; return r; });
process.stdout.write(JSON.stringify(out, null, 2) + '\n');
