'use strict';
// 第二步評量：留出組（16 個程式，家族＋尺寸整組留出）上比較五種策略的正確率與平均改善，外加「模型策略」插槽。
//   策略：none（不套用）、random（隨機，5 次抽樣取平均）、greedy（貪婪）、fixed（固定經驗序列，O2 類，不看程式）、exhaustive（窮舉最佳，上限）。
//   模型策略（modelPolicy）：每一步把題目（gen_llvm_opt 的 buildPrompt）交給 ask(messages, attempt)，只接受 A–K 一個字母；
//     不合法就重試（最多 3 次），仍不合法則退回貪婪。內建的 fakeModel 只用來驗證流程（它照答案回答，**不代表任何模型的能力**）。
// 需要量測鎖（會跑 JIT 與時間量測）。用法：node scripts/llvm-env-eval.js  → 寫 lora-train/results/llvm_opt_eval.json
const fs = require('fs');
const os = require('os');
const path = require('path');
const T = require(path.join(__dirname, '..', 'renderer', 'src', 'training-bridge', 'llvm_templates.js'));
const S = require(path.join(__dirname, '..', 'renderer', 'src', 'training-bridge', 'llvm_search.js'));
const G = require(path.join(__dirname, '..', 'lora-train', 'gen', 'gen_llvm_opt.js'));

const SEARCH = path.join(__dirname, '..', 'lora-train', 'data', 'llvm_opt_search.json');
const RESULTS = path.join(__dirname, '..', 'lora-train', 'results', 'llvm_opt_eval.json');
const FIXED = ['mem2reg', 'instcombine', 'simplifycfg', 'gvn', 'dce', 'instcombine', 'simplifycfg', 'dse'];
const MAX_STEPS = 8, RANDOM_DRAWS = 5, MODEL_TRIES = 3;
const DO_TIME = process.argv.includes('--time'); // 時間量測需要量測鎖；預設不量，speedup 欄標未量

// ---------- 模型策略插槽 ----------
// 回傳 {seq, calls, retries, fallbacks}。ask(messages, attempt) → 字串（模型回覆）。
function modelPolicy(rec, p, cfg, ask) {
    const inp = T.inputsFor(p, 1); const ref = p.reference(inp.a, inp.b);
    const instrs0 = rec.base.instrs;
    const applied = []; let calls = 0, retries = 0, fallbacks = 0;
    for (let step = 0; step < MAX_STEPS; step++) {
        const cur = S.evalSeqs(cfg, p, inp, ref, instrs0, [applied])[0];
        const obs = { instrs: cur.instrs, points: cur.points };
        const messages = G.buildPrompt(rec, applied, obs);
        let letter = null;
        for (let attempt = 0; attempt < MODEL_TRIES && !letter; attempt++) {
            calls++;
            const reply = String(ask(messages, attempt)).trim();
            if (/^[A-K]$/.test(reply)) letter = reply; else retries++;
        }
        if (!letter) { fallbacks++; letter = greedyLetter(p, cfg, inp, ref, instrs0, applied); }
        const name = G.OPTIONS[G.LETTERS.indexOf(letter)][0];
        if (name === 'end') break;
        applied.push(name);
    }
    return { seq: applied, calls, retries, fallbacks };
}
// 退回貪婪：在目前狀態下，每個選項的分數；end 的分數就是目前的分數。同分取 end（不做無益的改動）。
function greedyLetter(p, cfg, inp, ref, instrs0, applied) {
    const cands = [applied].concat(S.MENU.map((x) => applied.concat([x])));
    const rs = S.evalSeqs(cfg, p, inp, ref, instrs0, cands);
    let bestI = 0;
    for (let i = 1; i < rs.length; i++) if (rs[i].points > rs[bestI].points) bestI = i;
    if (bestI === 0) return 'K';
    const name = S.MENU[bestI - 1];
    return G.LETTERS[G.OPTIONS.findIndex(([n]) => n === name)];
}
// 假模型（只驗證流程）：讀題目的「已套用」行，照答案回答；第一題先回 'Z'（測重試），
// 指定的那一題三次都回 'Q'（測退回貪婪）。
function makeFakeModel(rec) {
    const best = rec.exhaustive.seq;
    const trap = best.length >= 2 ? 1 : 0;
    return function fakeAsk(messages, attempt) {
        const text = messages[0].content;
        const m = /已套用：(.*)。/.exec(text);
        const applied = m && m[1] !== '無' ? m[1].split(' → ') : [];
        const k = applied.length;
        if (k === 0 && attempt === 0) return 'Z';
        if (k === trap && k > 0) return 'Q';
        const want = k < best.length && best.slice(0, k).every((x, i) => x === applied[i]) ? (k < best.length ? best[k] : 'end') : 'end';
        return G.LETTERS[G.OPTIONS.findIndex(([n]) => n === want)];
    };
}

// ---------- 評量 ----------
function evaluatePolicy(name, rec, p, cfg, seq, extra) {
    const inp = T.inputsFor(p, 1); const ref = p.reference(inp.a, inp.b);
    const r = S.evalSeqs(cfg, p, inp, ref, rec.base.instrs, [seq])[0];
    const tm = DO_TIME ? S.timeSeq(cfg, p, inp, seq) : { medianNsPerCall: null, status: '未量' };
    const baseNs = DO_TIME && rec.times && rec.times.none && rec.times.none.medianNsPerCall;
    return Object.assign({ policy: name, program: rec.id, seq, correct: !!r.correct, instrs: r.instrs, points: r.points,
        reduction: (rec.base.instrs - r.instrs) / rec.base.instrs, medianNs: tm.medianNsPerCall, speedup: (baseNs && tm.medianNsPerCall) ? baseNs / tm.medianNsPerCall : null }, extra || {});
}

function main() {
    const doc = JSON.parse(fs.readFileSync(SEARCH, 'utf8'));
    const heldout = doc.programs.filter((r) => r.split === 'heldout');
    const cfg = S.makeCfg(900000);
    const rows = [];
    const modelStats = [];
    for (const rec of heldout) {
        const p = T.buildCorpus().find((x) => x.id === rec.id);
        if (!p) throw new Error('搜尋紀錄找不到語料程式：' + rec.id);
        rows.push(evaluatePolicy('none', rec, p, cfg, []));
        for (let d = 0; d < RANDOM_DRAWS; d++) {
            const rng = T.makeRng(2026 + d);
            const seq = []; const opts = S.MENU.concat(['end']);
            for (let s = 0; s < MAX_STEPS; s++) {
                const idx = Math.floor((rng() + 1) / 2 * opts.length) % opts.length;
                if (opts[idx] === 'end') break;
                seq.push(opts[idx]);
            }
            rows.push(evaluatePolicy('random', rec, p, cfg, seq, { draw: d }));
        }
        rows.push(evaluatePolicy('greedy', rec, p, cfg, rec.greedy.seq));
        rows.push(evaluatePolicy('fixed-O2-like', rec, p, cfg, FIXED));
        rows.push(evaluatePolicy('exhaustive', rec, p, cfg, rec.exhaustive.seq));
        const mp = modelPolicy(rec, p, cfg, makeFakeModel(rec));
        modelStats.push({ program: rec.id, calls: mp.calls, retries: mp.retries, fallbacks: mp.fallbacks, seq: mp.seq });
        rows.push(evaluatePolicy('model-slot(fake)', rec, p, cfg, mp.seq, { calls: mp.calls, retries: mp.retries, fallbacks: mp.fallbacks }));
    }
    // 彙總：每個策略的正確率、平均指令數改善、平均時間加速（基準中位數／策略中位數）
    const summary = {};
    for (const r of rows) {
        const s = summary[r.policy] || (summary[r.policy] = { n: 0, correct: 0, reduction: 0, speedup: 0, speedupN: 0 });
        s.n++; s.correct += r.correct ? 1 : 0; s.reduction += r.reduction;
        if (r.speedup != null) { s.speedup += r.speedup; s.speedupN++; }
    }
    for (const s of Object.values(summary)) {
        s.correctRate = s.correct / s.n; s.meanReduction = s.reduction / s.n;
        s.meanSpeedup = s.speedupN ? s.speedup / s.speedupN : '未量';
        delete s.reduction; delete s.speedup; delete s.speedupN;
    }
    const out = { generatedBy: 'scripts/llvm-env-eval.js', heldoutPrograms: heldout.map((r) => r.id), machine: { cpu: os.cpus()[0] && os.cpus()[0].model, os: os.type() + ' ' + os.release(), node: process.version },
        settings: { randomDraws: RANDOM_DRAWS, fixed: FIXED, maxSteps: MAX_STEPS, modelTries: MODEL_TRIES, timing: DO_TIME ? 'median ns per call, 15 samples x 200 calls' : '未量（本次未取量測鎖；只有指令數）', modelSlot: 'fake model (flow check only, not a model result)' },
        summary, modelStats, rows };
    fs.mkdirSync(path.dirname(RESULTS), { recursive: true });
    fs.writeFileSync(RESULTS, JSON.stringify(out, null, 1) + '\n');
    console.log(JSON.stringify(summary, null, 1));
}

module.exports = { modelPolicy, makeFakeModel, greedyLetter, FIXED };

if (require.main === module) main();
