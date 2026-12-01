'use strict';
// 錯誤型態分析（第四步）：讀閉環結果的逐步追蹤（trace），統計模型偏好哪些字母、在「仍在最佳軌跡上」的狀態下答錯的型態、
// 以及太早結束（該繼續卻答 K）與不該結束的比例。只讀 results/，寫 results/llvm_opt_erroranalysis_<name>.json。
// 用法：node scripts/llvm-opt-erroranalysis.js <name>
const fs = require('fs');
const path = require('path');
const G = require(path.join(__dirname, '..', 'lora-train', 'gen', 'gen_llvm_opt.js'));

const name = process.argv[2];
if (!name) { console.error('用法：node scripts/llvm-opt-erroranalysis.js <name>'); process.exit(1); }
const RES = path.join(__dirname, '..', 'lora-train', 'results');
const doc = JSON.parse(fs.readFileSync(path.join(RES, 'llvm_opt_closedloop_' + name + '.json'), 'utf8'));

const hist = {};          // 模型第一次回答的字母分布
const confusion = {};     // 神諭字母 → 模型字母（僅在仍在最佳軌跡上的步）
let steps = 0, onTrack = 0, modelMatchesOracle = 0, prematureK = 0, lateK = 0, offTrackSteps = 0, fallbackSteps = 0, invalidSteps = 0;
for (const r of doc.rows) {
    for (const t of r.trace || []) {
        steps++;
        const ml = t.modelLetter || '（不合法）';
        hist[ml] = (hist[ml] || 0) + 1;
        if (!t.modelLetter) invalidSteps++;
        if (t.modelLetter !== t.letter) fallbackSteps++;
        if (!t.onTrack) { offTrackSteps++; continue; }
        onTrack++;
        const o = t.oracle;
        confusion[o] = confusion[o] || {};
        confusion[o][ml] = (confusion[o][ml] || 0) + 1;
        if (ml === o) modelMatchesOracle++;
        const Kletter = G.letterOf('end');
        if (ml === Kletter && o !== Kletter) prematureK++;        // 該繼續卻結束
        if (ml !== Kletter && o === Kletter) lateK++;             // 該結束卻繼續
    }
}
const out = {
    name, programs: doc.rows.length, steps, invalidFirstAnswerSteps: invalidSteps, fallbackSteps,
    letterHistogram: hist,
    onTrackSteps: onTrack, offTrackSteps,
    modelMatchesOracleRate: onTrack ? modelMatchesOracle / onTrack : null,
    prematureStopRate: onTrack ? prematureK / onTrack : null,   // 最佳軌跡上還沒做完卻答 K
    missedStopRate: onTrack ? lateK / onTrack : null,           // 最佳軌跡已做完卻繼續
    confusionOnTrack: confusion,
    note: '只統計模型第一次回答的字母（不合法的步計入 invalidFirstAnswerSteps，不計入 histogram 之外的比例）；神諭＝窮舉最佳序列的下一步。',
};
fs.writeFileSync(path.join(RES, 'llvm_opt_erroranalysis_' + name + '.json'), JSON.stringify(out, null, 1) + '\n');
console.log(JSON.stringify(out, null, 1));
