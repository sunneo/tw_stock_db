'use strict';
/* llvm_opt 領域產生器：LLVM IR 的 pass 選擇題（封閉選單，字母回答）。
 *
 * 來源：scripts/llvm-env-dataset.js（＋ scripts/llvm-env-backfill.js 補的觀察）產生的 lora-train/data/llvm_opt_search.json。
 * 兩種軌跡（meta.source 標示）：
 *   · exhaustive：窮舉最佳序列每個前綴的下一步（答案＝最佳序列的下一個 pass；走完答 K）
 *   · greedy：貪婪序列每個前綴的下一步（同上，但用貪婪的軌跡）
 *   兩者在同一狀態、同答案時合併成一列（meta.source = 'exhaustive+greedy'）。
 * DPO 配對（只有 exhaustive 軌跡的狀態有）：rejected＝同一狀態下「會讓結果出錯」或「會讓指令數變多」的選項，
 *   若答案不是 K，也把 K（太早結束）列為可能的 rejected。依選單順序取第一個符合的，確定性。
 *   rejected 是字母字串（lora-train/train_dpo.py 讀 row.rejected）。
 * 題目格式：這個領域目前沒有 production 的格式化函式，buildPrompt 在這裡定義（meta.prompt_format 註明）。
 * 留出：split 來自語料的留出組（家族＋尺寸整組；含 mv 整族）。留出列只寫到 *_heldout 檔，絕不進訓練檔。
 *
 * 用法：
 *   node gen/gen_llvm_opt.js                  → stdout 逐行 JSONL（兩種 split，列上有 split 欄位）
 *   node gen/gen_llvm_opt.js --write [--tag v2] [--force]
 *     → data/llvm_opt_train_<tag>.jsonl、data/llvm_opt_heldout_<tag>.jsonl（tag 省略時用 llvm_opt_train.jsonl；已存在則拒絕覆蓋）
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
const letterOf = (name) => LETTERS[OPTIONS.findIndex(([n]) => n === name)];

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

function makeRow(rec, k, applied, obs, want, source, rejected) {
    const row = {
        id: 'llvm_opt:' + rec.id + ':' + source + ':' + k,
        domain: 'llvm_opt',
        stage: 'pick_pass',
        messages: buildPrompt(rec, applied, obs),
        completion: letterOf(want),
        verified_by: 'program_ground_truth',
        split: rec.split,
        source_file: SOURCE_FILE,
        meta: {
            program_id: rec.id, family: rec.family, size: rec.size, split: rec.split, source,
            applied, step: k, points_now: obs.points, instrs_now: obs.instrs,
            base_instrs: rec.base.instrs, best_points: rec.exhaustive.points, best_seq: rec.exhaustive.seq,
            search: 'exhaustive-depth' + rec.exhaustive.depth, prompt_format: '本領域自訂（尚未與 production 對齊）',
        },
    };
    if (rejected) { row.rejected = letterOf(rejected); row.meta.rejected_pass = rejected; }
    return row;
}

// 窮舉軌跡（並附 DPO 的 rejected，若有 optionObs）
function rowsFor(rec) {
    const out = [];
    const seq = rec.exhaustive.seq;
    for (let k = 0; k <= seq.length; k++) {
        const obs = rec.prefixObs[k];
        if (!obs || !obs.correct) continue;
        const want = k < seq.length ? seq[k] : 'end';
        const opt = rec.optionObs && rec.optionObs[k];
        let rejected = null;
        if (opt) {
            // 會讓結果出錯或指令數變多的選項；若答案不是 K，K（太早結束）也算 rejected
            for (const [name] of OPTIONS) {
                if (name === want) continue;
                const o = opt.options[name];
                if (!o) continue;
                const bad = !o.correct || o.instrs > opt.options.end.instrs || (name === 'end' && want !== 'end');
                if (bad) { rejected = name; break; }
            }
        }
        out.push(makeRow(rec, k, obs.applied, obs, want, 'exhaustive', rejected));
    }
    return out;
}

// 貪婪軌跡（沒有 DPO 配對）
function rowsForGreedy(rec) {
    const out = [];
    const seq = rec.greedy.seq;
    if (!rec.greedyPrefixObs) return out;
    for (let k = 0; k <= seq.length; k++) {
        const obs = rec.greedyPrefixObs[k];
        if (!obs || !obs.correct) continue;
        const want = k < seq.length ? seq[k] : 'end';
        out.push(makeRow(rec, k, obs.applied, obs, want, 'greedy', null));
    }
    return out;
}

// 同一程式、同已套用序列、同答案 → 合併（保留 source 的並集；rejected 取先出現的）
function dedupe(rows) {
    const byKey = new Map();
    for (const r of rows) {
        const key = r.meta.program_id + '|' + r.meta.applied.join(',') + '|' + r.completion;
        const have = byKey.get(key);
        if (!have) { byKey.set(key, r); continue; }
        const srcs = new Set([have.meta.source, r.meta.source]);
        have.meta.source = [...srcs].sort().join('+');
        have.id = have.id.replace(/:(exhaustive|greedy)(\+(exhaustive|greedy))?:/, ':' + have.meta.source + ':');
        if (!have.rejected && r.rejected) { have.rejected = r.rejected; have.meta.rejected_pass = r.meta.rejected_pass; }
    }
    return [...byKey.values()];
}

async function generate() {
    if (!fs.existsSync(SEARCH)) throw new Error('找不到 ' + SEARCH + '，請先跑 node scripts/llvm-env-dataset.js');
    const doc = JSON.parse(fs.readFileSync(SEARCH, 'utf8'));
    let rows = [];
    let skipped = 0;
    for (const rec of doc.programs) {
        const r = rowsFor(rec).concat(rowsForGreedy(rec));
        if (!r.length) skipped++;
        rows.push(...r);
    }
    rows = dedupe(rows);
    const tr = rows.filter((r) => r.split === 'train'), ho = rows.filter((r) => r.split === 'heldout');
    const pairs = tr.filter((r) => r.rejected).length;
    const bySrc = {};
    for (const r of tr) bySrc[r.meta.source] = (bySrc[r.meta.source] || 0) + 1;
    console.error('[gen_llvm_opt] 程式 ' + doc.programs.length + ' 個（無可用列 ' + skipped + ' 個）；列 ' + rows.length +
        '（訓練 ' + tr.length + '、留出 ' + ho.length + '；訓練中有 rejected 的 DPO 配對 ' + pairs + '；訓練來源 ' + JSON.stringify(bySrc) + '）');
    return rows;
}

module.exports = { generate, buildPrompt, rowsFor, rowsForGreedy, dedupe, OPTIONS, LETTERS, letterOf };

if (require.main === module) {
    (async () => {
        const rows = await generate();
        const write = process.argv.includes('--write');
        if (write) {
            const force = process.argv.includes('--force');
            const ti = process.argv.indexOf('--tag');
            const tag = ti >= 0 ? process.argv[ti + 1] : '';
            const suffix = tag ? '_' + tag : '';
            const files = { train: path.join(DATA, 'llvm_opt_train' + suffix + '.jsonl'), heldout: path.join(DATA, 'llvm_opt_heldout' + suffix + '.jsonl') };
            for (const f of Object.values(files)) if (fs.existsSync(f) && !force) throw new Error('拒絕覆蓋既有檔：' + f + '（加 --force 才覆蓋）');
            fs.writeFileSync(files.train, rows.filter((r) => r.split === 'train').map((r) => JSON.stringify(r)).join('\n') + '\n');
            fs.writeFileSync(files.heldout, rows.filter((r) => r.split === 'heldout').map((r) => JSON.stringify(r)).join('\n') + '\n');
            console.error('[gen_llvm_opt] 寫入 ' + files.train + ' 與 ' + files.heldout);
        } else {
            for (const row of rows) process.stdout.write(JSON.stringify(row) + '\n');
        }
    })().catch((e) => { console.error(e.message); process.exit(1); });
}
