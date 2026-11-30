'use strict';
// 第二步：對參數化語料的每個程式做程式端搜尋（窮舉深度 ≤ 3、貪婪、O2 參考）與時間量測（中位數），
// 結果寫到 lora-train/data/llvm_opt_search.json（小檔，只存最佳序列、前綴觀察與統計，不存全部 1110 條候選）。
// 指令數搜尋不需要量測鎖（不受 CPU 競爭影響），建議低優先權執行。時間量測（--time）需要量測鎖，預設關閉、欄位標「未量」。
// 用法：node scripts/llvm-env-dataset.js [輸出檔] [--time]
const fs = require('fs');
const os = require('os');
const path = require('path');
const T = require(path.join(__dirname, '..', 'renderer', 'src', 'training-bridge', 'llvm_templates.js'));
const S = require(path.join(__dirname, '..', 'renderer', 'src', 'training-bridge', 'llvm_search.js'));

const DO_TIME = process.argv.includes('--time');
const OUT = process.argv.find((x, i) => i >= 2 && !x.startsWith('--')) || path.join(__dirname, '..', 'lora-train', 'data', 'llvm_opt_search.json');
const cfg = S.makeCfg(900000);
const corpus = T.buildCorpus();

const records = [];
const save = () => fs.writeFileSync(OUT, JSON.stringify({ generatedBy: 'scripts/llvm-env-dataset.js', machine: { cpu: os.cpus()[0] && os.cpus()[0].model, os: os.type() + ' ' + os.release(), node: process.version }, timing: DO_TIME ? { calls: S.TIME_CALLS, samples: S.TIME_SAMPLES, statistic: 'median ns per call' } : '未量（本次未取量測鎖，不含時間）', programs: records }, null, 1) + '\n');
for (const p of corpus) {
    const t0 = Date.now();
    const sr = S.searchProgram(cfg, p, { depth: 3, greedyMax: 8 });
    // 時間量測預設關閉（需要量測鎖時才加 --time）；未量的欄位標「未量」，不是 0。
    const inp = T.inputsFor(p, 1);
    const UNMEASURED = { status: '未量' };
    const tm = DO_TIME ? {
        none: S.timeSeq(cfg, p, inp, []),
        greedy: S.timeSeq(cfg, p, inp, sr.greedy.seq),
        exhaustive: S.timeSeq(cfg, p, inp, sr.exhaustive.seq),
        o2: S.timeSeq(cfg, p, inp, ['o2-reference']),
    } : { none: UNMEASURED, greedy: UNMEASURED, exhaustive: UNMEASURED, o2: UNMEASURED };
    records.push({
        id: p.id, family: p.family, size: p.size, variant: p.variant, group: p.group, split: p.split,
        n: p.n, inLen: p.inLen, outLen: p.outLen, ...sr, times: tm, wallMs: Date.now() - t0,
    });
    save();
    console.error('[dataset] ' + p.id + ' base=' + sr.base.instrs + ' exh=' + JSON.stringify(sr.exhaustive.seq) + ' instrs=' + sr.exhaustive.instrs + ' ms=' + (Date.now() - t0));
}
console.error('[dataset] 完成 ' + records.length + ' 個程式 → ' + OUT);
