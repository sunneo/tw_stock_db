'use strict';
// 程式端搜尋與量測（第二步共用）：貪婪、窮舉（深度 ≤ 3）、O2 參考、執行時間中位數。
// 分數與 llvm_env.js 的 scoreOf 相同（不正確 → 0；正確 → 1 + 指令數改善比）。沒有 DOM、沒有網路。
const L = require('./llvm_env.js');

const MENU = L.PASS_CHOICES.filter((x) => x !== 'end');
const TIME_CALLS = 200, TIME_SAMPLES = 15;

function irOf(p) { return typeof p.ir === 'function' ? p.ir() : p.ir; }
function makeCfg(timeoutMs) { return { python: L.DEFAULT_PYTHON, timeoutMs: timeoutMs || 900000 }; }

// 一次評估多個序列（一個子行程）。回傳 [{ok, correct, instrs, blocks, loopDepth, maxAbsErr, points, error}]
function evalSeqs(cfg, p, inp, ref, instrs0, seqs) {
    const res = L.callRunner(cfg, { op: 'eval', ir: irOf(p), entry: 'kernel', a: inp.a, b: inp.b, outLen: p.outLen, n: p.n, ref, sequences: seqs });
    if (!res.ok) throw new Error(p.id + ' 執行失敗：' + res.error);
    return res.data.results.map((r) => {
        if (!r.ok) return { ok: false, error: r.error, correct: false, points: 0 };
        const correct = r.maxAbsErr <= 0 && r.nonFinite === 0;
        return { ok: true, correct, instrs: r.instrs, blocks: r.blocks, loopDepth: r.loopDepth, maxAbsErr: r.maxAbsErr, points: L.scoreOf(correct, instrs0, r.instrs) };
    });
}

// 執行時間（每次呼叫的中位數，奈秒）。失敗回傳 {error}。
function timeSeq(cfg, p, inp, seq) {
    const res = L.callRunner(cfg, { op: 'time', ir: irOf(p), entry: 'kernel', a: inp.a, b: inp.b, outLen: p.outLen, n: p.n, sequence: seq, calls: TIME_CALLS, samples: TIME_SAMPLES });
    if (!res.ok) return { error: res.error };
    return { instrs: res.data.instrs, medianNsPerCall: res.data.medianNsPerCall, samplesNs: res.data.samplesNs.map((x) => Math.round(x)) };
}

const better = (a, b) => (a.points !== b.points ? a.points > b.points : (a.instrs !== b.instrs ? a.instrs < b.instrs : false));

// 單一程式的完整搜尋。回傳紀錄（可 JSON 化）。
function searchProgram(cfg, p, opts) {
    const o = opts || {};
    const depth = o.depth || 3, greedyMax = o.greedyMax || 8;
    const inp = require('./llvm_templates.js').inputsFor(p, 1);
    const ref = p.reference(inp.a, inp.b);
    const b0 = evalSeqs(cfg, p, inp, ref, 1, [[]])[0];
    if (!b0.ok || !b0.correct) throw new Error(p.id + ' 基準不正確：' + (b0.error || b0.maxAbsErr));
    const instrs0 = b0.instrs;
    const base = { instrs: instrs0, blocks: b0.blocks, loopDepth: b0.loopDepth, points: L.scoreOf(true, instrs0, instrs0) };

    // 貪婪：每步試全部選單 pass，取分數最高（同分取指令數較少）；不再提升就停
    const greedy = { seq: [], points: base.points, instrs: instrs0 };
    for (let step = 0; step < greedyMax; step++) {
        const cands = MENU.map((x) => greedy.seq.concat([x]));
        const rs = evalSeqs(cfg, p, inp, ref, instrs0, cands);
        let best = null;
        rs.forEach((r, i) => { if (r.ok && (best === null || better(r, best.r))) best = { r, seq: cands[i] }; });
        if (!best || !(best.r.points > greedy.points)) break;
        greedy.seq = best.seq; greedy.points = best.r.points; greedy.instrs = best.r.instrs;
    }

    // 窮舉：長度 1..depth（不含 end）。取分數最高；同分取較短。
    const all = [];
    const gen = (seq) => { if (seq.length) all.push(seq); if (seq.length < depth) MENU.forEach((x) => gen(seq.concat([x]))); };
    gen([]);
    const rs = evalSeqs(cfg, p, inp, ref, instrs0, all);
    let ex = { seq: [], points: base.points, instrs: instrs0 };
    rs.forEach((r, i) => {
        if (!r.ok || !r.correct) return;
        if (r.points > ex.points || (r.points === ex.points && all[i].length < ex.seq.length)) ex = { seq: all[i], points: r.points, instrs: r.instrs };
    });
    const exhaustive = { seq: ex.seq, points: ex.points, instrs: ex.instrs, depth, candidates: all.length, correctCandidates: rs.filter((r) => r.ok && r.correct).length, wrongCandidates: rs.filter((r) => r.ok && !r.correct).length };

    // O2 參考（LLVM 預設管線；不在選單內）
    const o2r = evalSeqs(cfg, p, inp, ref, instrs0, [['o2-reference']])[0];
    const o2 = { correct: o2r.correct, instrs: o2r.instrs, points: o2r.points };

    // 最佳序列每個前綴的觀察（給資料產生器用）
    const prefixes = []; for (let k = 0; k <= exhaustive.seq.length; k++) prefixes.push(exhaustive.seq.slice(0, k));
    const pre = evalSeqs(cfg, p, inp, ref, instrs0, prefixes).map((r, k) => ({ applied: prefixes[k], instrs: r.instrs, correct: r.correct, points: r.points, loopDepth: r.loopDepth, blocks: r.blocks }));

    return { base, greedy, exhaustive, o2, prefixObs: pre, inputsSeed: 1 };
}

// 量測時間：對一組序列各做中位數
function timeMany(cfg, p, seqs) {
    const inp = require('./llvm_templates.js').inputsFor(p, 1);
    const out = {};
    for (const [k, seq] of Object.entries(seqs)) out[k] = timeSeq(cfg, p, inp, seq);
    return out;
}

module.exports = { MENU, irOf, makeCfg, evalSeqs, timeSeq, timeMany, searchProgram, TIME_CALLS, TIME_SAMPLES };
