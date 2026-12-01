'use strict';
// 第四步：為搜尋紀錄補上訓練資料需要的觀察（不用重算窮舉）：
//   greedyPrefixObs：貪婪序列每個前綴的指令數與正確性（貪婪軌跡的題目用）；
//   optionObs：窮舉最佳序列每個前綴（每個狀態）上，11 個選項（10 個 pass＋end）各自的指令數與正確性（DPO 配對用）。
// 只讀寫 lora-train/data/llvm_opt_search.json；已有的欄位不重算（冪等）。
// 用法：node scripts/llvm-env-backfill.js
const fs = require('fs');
const path = require('path');
const T = require(path.join(__dirname, '..', 'renderer', 'src', 'training-bridge', 'llvm_templates.js'));
const S = require(path.join(__dirname, '..', 'renderer', 'src', 'training-bridge', 'llvm_search.js'));

const FILE = path.join(__dirname, '..', 'lora-train', 'data', 'llvm_opt_search.json');
const cfg = S.makeCfg(900000);
const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const corpus = new Map(T.buildCorpus().map((p) => [p.id, p]));
let touched = 0;
for (const rec of doc.programs) {
    const p = corpus.get(rec.id);
    if (!p) throw new Error('搜尋紀錄找不到語料程式：' + rec.id);
    const inp = T.inputsFor(p, 1); const ref = p.reference(inp.a, inp.b);
    const instrs0 = rec.base.instrs;
    if (!rec.greedyPrefixObs) {
        const prefixes = []; for (let k = 0; k <= rec.greedy.seq.length; k++) prefixes.push(rec.greedy.seq.slice(0, k));
        rec.greedyPrefixObs = S.evalSeqs(cfg, p, inp, ref, instrs0, prefixes).map((r, k) => ({ applied: prefixes[k], instrs: r.instrs, correct: r.correct, points: r.points }));
        touched++;
    }
    if (!rec.optionObs) {
        rec.optionObs = [];
        for (let k = 0; k <= rec.exhaustive.seq.length; k++) {
            const applied = rec.exhaustive.seq.slice(0, k);
            const cands = S.MENU.map((x) => applied.concat([x]));
            const rs = S.evalSeqs(cfg, p, inp, ref, instrs0, [applied].concat(cands));
            const cur = rs[0];
            const opts = { end: { instrs: cur.instrs, correct: cur.correct } };
            S.MENU.forEach((x, i) => { opts[x] = { instrs: rs[i + 1].instrs, correct: rs[i + 1].correct }; });
            rec.optionObs.push({ applied, options: opts });
        }
        touched++;
    }
    if (touched && touched % 10 === 0) fs.writeFileSync(FILE, JSON.stringify(doc, null, 1) + '\n');
}
fs.writeFileSync(FILE, JSON.stringify(doc, null, 1) + '\n');
console.error('[backfill] 完成：補寫 ' + touched + ' 筆欄位（程式 ' + doc.programs.length + ' 個）');
