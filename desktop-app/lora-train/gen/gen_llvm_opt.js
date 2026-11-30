'use strict';
/* llvm_opt 領域產生器（第二步）：LLVM IR 的 pass 選擇題（封閉選單、字母回答）。
 *
 * 來源：scripts/llvm-env-dataset.js 產生的 lora-train/data/llvm_opt_search.json（程式端窮舉的最佳序列與每個前綴的觀察）。
 * 答案：程式算出的最佳序列在每個前綴上的「下一步」（字母）；最佳序列走完後答 K（結束）。verified_by = program_ground_truth。
 * 題目格式：這個領域目前沒有 production 的格式化函式（不像 colu 那樣有 offline_stack_core），所以 buildPrompt 在這裡定義，
 *   並在 meta.prompt_format 註明「本領域自訂、尚未與 production 對齊」。之後若接上真實的 llvm 選單 UI，要改成呼叫那裡的函式。
 * 留出：split 來自語料的留出組（家族＋尺寸整組），heldout 列只寫到 llvm_opt_heldout.jsonl，絕不進訓練檔。
 *
 * 用法：
 *   node gen/gen_llvm_opt.js                 → stdout 逐行 JSONL（兩種 split 都有，列上的 split 欄位標示）
 *   node gen/gen_llvm_opt.js --write         → 寫到 data/llvm_opt_train.jsonl 與 data/llvm_opt_heldout.jsonl（已存在則拒絕覆蓋；加 --force 才覆蓋）
 */
const fs = require('fs');
const path = require('path');

const DATA = path.join(__dirname, '..', 'data');
const SEARCH = path.join(DATA, 'llvm_opt_search.json');
const SOURCE_FILE = 'desktop-app/renderer/src/training-bridge/llvm_templates.js';

// 封閉選單（與 llvm_env.js 的 PASS_CHOICES 一致；end 放最後）
const OPTIONS = [
    ['mem2reg', '提升 alloca（以 SROA 實作）'], ['instcombine', '指令合併'], ['simplifycfg', '簡化控制流程'], ['sroa', '純量化聚合'],
    ['gvn', '全域值編號'], ['dce', '移除死碼'], ['loop-unroll', '迴圈展開'], ['reassociate', '重新結合運算'],
    ['sccp', '稀疏條件常數傳播'], ['dse', '移除死存取'], ['end', '結束（不再套用任何 pass）'],
];
const LETTERS = 'ABCDEFGHIJK';

function buildPrompt(rec, applied, obs) {
    const lines = OPTIONS.map(([name, desc], i) => LETTERS[i] + '. ' + name + '（' + desc + '）');
    const content = [
        'LLVM IR 優化選擇題（封閉選單，只回答一個字母）。',
        '程式：' + rec.id + '（家族 ' + rec.family + '，尺寸 ' + rec.size + '）。',
        '基準：指令數 ' + rec.base.instrs + '，基本區塊 ' + rec.base.blocks + '，迴圈深度 ' + rec.base.loopDepth + '。',
        '已套用：' + (applied.length ? applied.join(' → ') : '無') + '。',
        '目前：指令數 ' + obs.instrs + '，與參考一致。',
        '請選下一步要套用的 pass：',
    ].concat(lines).concat(['只回答一個大寫字母。']).join('\n');
    return [{ role: 'user', content }];
}

// 最佳序列的每一步：前綴 k 的正確答案是 seq[k]（k < len）或 end（k == len）。
function rowsFor(rec) {
    const out = [];
    const seq = rec.exhaustive.seq;
    for (let k = 0; k <= seq.length; k++) {
        const obs = rec.prefixObs[k];
        if (!obs || !obs.correct) continue;
        const want = k < seq.length ? seq[k] : 'end';
        const letterIdx = OPTIONS.findIndex(([name]) => name === want);
        if (letterIdx < 0) continue;
        out.push({
            id: 'llvm_opt:' + rec.id + ':' + k,
            domain: 'llvm_opt',
            stage: 'pick_pass',
            messages: buildPrompt(rec, rec.prefixObs[k].applied, obs),
            completion: LETTERS[letterIdx],
            verified_by: 'program_ground_truth',
            split: rec.split,
            source_file: SOURCE_FILE,
            meta: {
                program_id: rec.id, family: rec.family, size: rec.size, split: rec.split,
                applied: obs.applied, step: k, points_now: obs.points, instrs_now: obs.instrs,
                base_instrs: rec.base.instrs, best_points: rec.exhaustive.points, best_seq: seq,
                search: 'exhaustive-depth' + rec.exhaustive.depth, prompt_format: '本領域自訂（尚未與 production 對齊）',
            },
        });
    }
    return out;
}

async function generate() {
    if (!fs.existsSync(SEARCH)) throw new Error('找不到 ' + SEARCH + '，請先跑 node scripts/llvm-env-dataset.js（需要量測鎖）');
    const doc = JSON.parse(fs.readFileSync(SEARCH, 'utf8'));
    const rows = [];
    let skipped = 0;
    for (const rec of doc.programs) {
        const r = rowsFor(rec);
        if (!r.length) skipped++;
        rows.push(...r);
    }
    const tr = rows.filter((r) => r.split === 'train').length, ho = rows.length - tr;
    console.error('[gen_llvm_opt] 程式 ' + doc.programs.length + ' 個（無可用列 ' + skipped + ' 個）；列 ' + rows.length + '（訓練 ' + tr + '、留出 ' + ho + '）');
    return rows;
}

module.exports = { generate, buildPrompt, rowsFor, OPTIONS, LETTERS };

if (require.main === module) {
    (async () => {
        const rows = await generate();
        if (process.argv.includes('--write')) {
            const force = process.argv.includes('--force');
            const files = { train: path.join(DATA, 'llvm_opt_train.jsonl'), heldout: path.join(DATA, 'llvm_opt_heldout.jsonl') };
            for (const f of Object.values(files)) if (fs.existsSync(f) && !force) throw new Error('拒絕覆蓋既有檔：' + f + '（加 --force 才覆蓋）');
            fs.writeFileSync(files.train, rows.filter((r) => r.split === 'train').map((r) => JSON.stringify(r)).join('\n') + '\n');
            fs.writeFileSync(files.heldout, rows.filter((r) => r.split === 'heldout').map((r) => JSON.stringify(r)).join('\n') + '\n');
            console.error('[gen_llvm_opt] 寫入 ' + files.train + ' 與 ' + files.heldout);
        } else {
            for (const row of rows) process.stdout.write(JSON.stringify(row) + '\n');
        }
    })().catch((e) => { console.error(e.message); process.exit(1); });
}
