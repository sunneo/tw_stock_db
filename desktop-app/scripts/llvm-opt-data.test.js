'use strict';
// 第二步的一致性測試：語料的留出紀律、題目與字母對應、模型插槽的重試與退回貪婪（假模型）。
// 用法：node scripts/llvm-opt-data.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const T = require(path.join(__dirname, '..', 'renderer', 'src', 'training-bridge', 'llvm_templates.js'));
const S = require(path.join(__dirname, '..', 'renderer', 'src', 'training-bridge', 'llvm_search.js'));
const G = require(path.join(__dirname, '..', 'lora-train', 'gen', 'gen_llvm_opt.js'));
const E = require(path.join(__dirname, 'llvm-env-eval.js'));

let pass = 0, fail = 0;
const check = (name, fn) => { try { fn(); pass++; console.log('ok   ' + name); } catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + (e.message || e)); } };

const corpus = T.buildCorpus();

check('語料：至少 60 個程式、id 不重複', () => {
    assert.ok(corpus.length >= 60, '只有 ' + corpus.length);
    assert.strictEqual(new Set(corpus.map((p) => p.id)).size, corpus.length);
});
check('留出是整組（家族＋尺寸）：同一組的程式不會一部分在訓練、一部分在留出', () => {
    const byGroup = {};
    for (const p of corpus) (byGroup[p.group] = byGroup[p.group] || new Set()).add(p.split);
    for (const [g, s] of Object.entries(byGroup)) assert.strictEqual(s.size, 1, '組 ' + g + ' 被切開');
    const ho = new Set(corpus.filter((p) => p.split === 'heldout').map((p) => p.group));
    assert.deepStrictEqual([...ho].sort(), [...T.HOLDOUT_GROUPS].sort());
});
check('留出組與訓練組沒有交集（以 id 與 group 雙重檢查）', () => {
    const tr = corpus.filter((p) => p.split === 'train'), ho = corpus.filter((p) => p.split === 'heldout');
    assert.ok(tr.length > 0 && ho.length > 0);
    for (const h of ho) assert.ok(!tr.some((t) => t.id === h.id || t.group === h.group), h.id);
});

check('題目：11 個選項（A–K），end 在最後，完成字母可以反查回選項名稱', () => {
    assert.strictEqual(G.OPTIONS.length, 11);
    assert.strictEqual(G.OPTIONS[10][0], 'end');
    assert.strictEqual(G.LETTERS.length, 11);
});

// 用合成的紀錄（不跑執行器）檢查 rowsFor：字母對應最佳序列的每一步，最後一步是 K（end）
check('rowsFor：每一步的完成字母對應最佳序列的下一個 pass，走完答 K', () => {
    const rec = { id: 'x-test', family: 'ew', size: 512, split: 'train', base: { instrs: 18, blocks: 4, loopDepth: 1 },
        exhaustive: { seq: ['mem2reg', 'dce'], points: 1.2, depth: 3 },
        prefixObs: [
            { applied: [], instrs: 18, correct: true, points: 1 },
            { applied: ['mem2reg'], instrs: 15, correct: true, points: 1.2 },
            { applied: ['mem2reg', 'dce'], instrs: 15, correct: true, points: 1.2 },
        ] };
    const rows = G.rowsFor(rec);
    // mem2reg 是第 0 個選項（A），dce 是第 5 個（F），最後是 end（K）
    assert.deepStrictEqual(rows.map((r) => r.completion), ['A', 'F', 'K']);
    for (const r of rows) {
        assert.strictEqual(r.domain, 'llvm_opt');
        assert.strictEqual(r.verified_by, 'program_ground_truth');
        assert.strictEqual(r.messages[0].role, 'user');
        assert.ok(/^[A-K]$/.test(r.completion));
    }
});

// 留出的列不能被標成 train（rowsFor 直接沿用紀錄的 split）
check('rowsFor：留出紀錄產生的列標為 heldout', () => {
    const rec = { id: 'h', family: 'ew', size: 4096, split: 'heldout', base: { instrs: 1, blocks: 1, loopDepth: 0 }, exhaustive: { seq: [], points: 1, depth: 3 }, prefixObs: [{ applied: [], instrs: 1, correct: true, points: 1 }] };
    assert.strictEqual(G.rowsFor(rec)[0].split, 'heldout');
});

// 模型插槽：假模型第一題回 Z（重試後答對）、某一題三次都回 Q（退回貪婪）。用真的執行器跑一個小程式（ew-lin-512）。
check('模型插槽：不合法回答會重試，仍不合法就退回貪婪，流程完成', () => {
    const p = corpus.find((x) => x.id === 'ew-lin-512');
    const cfg = S.makeCfg(120000);
    const inp = T.inputsFor(p, 1); const ref = p.reference(inp.a, inp.b);
    const base = S.evalSeqs(cfg, p, inp, ref, 1, [[]])[0].instrs;
    const rec = { id: p.id, family: p.family, size: p.size, split: 'heldout', base: { instrs: base, blocks: 1, loopDepth: 1 }, exhaustive: { seq: ['mem2reg'], points: 1, depth: 3 }, prefixObs: [] };
    const fake = E.makeFakeModel(rec);
    const mp = E.modelPolicy(rec, p, cfg, fake);
    assert.ok(mp.retries >= 1, '應該有重試（第一題回 Z）');
    assert.ok(mp.calls > mp.retries, '呼叫次數應多於重試次數');
    assert.ok(Array.isArray(mp.seq));
    // 最終序列必須仍然正確（模型策略只能套用選單內的 pass）
    const fin = S.evalSeqs(cfg, p, inp, ref, base, [mp.seq])[0];
    assert.strictEqual(fin.correct, true);
});

check('假模型的 Q 題確實觸發退回貪婪（fallbacks 計數 ≥ 1）', () => {
    const p = corpus.find((x) => x.id === 'ew-lin-512');
    const cfg = S.makeCfg(120000);
    const inp = T.inputsFor(p, 1); const ref = p.reference(inp.a, inp.b);
    const base = S.evalSeqs(cfg, p, inp, ref, 1, [[]])[0].instrs;
    const rec = { id: p.id, family: p.family, size: p.size, split: 'heldout', base: { instrs: base, blocks: 1, loopDepth: 1 }, exhaustive: { seq: ['mem2reg', 'dce'], points: 1, depth: 3 }, prefixObs: [] };
    const mp = E.modelPolicy(rec, p, cfg, E.makeFakeModel(rec));
    assert.ok(mp.fallbacks >= 1, 'fallbacks=' + mp.fallbacks);
});

// 若資料已產生：檢查訓練檔與留出檔的分界
const trainF = path.join(__dirname, '..', 'lora-train', 'data', 'llvm_opt_train.jsonl');
const hoF = path.join(__dirname, '..', 'lora-train', 'data', 'llvm_opt_heldout.jsonl');
if (fs.existsSync(trainF) && fs.existsSync(hoF)) {
    const tr = fs.readFileSync(trainF, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const ho = fs.readFileSync(hoF, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    check('資料檔：訓練檔全部是 train、留出檔全部是 heldout，程式 id 不交集', () => {
        assert.ok(tr.every((r) => r.split === 'train'));
        assert.ok(ho.every((r) => r.split === 'heldout'));
        const trP = new Set(tr.map((r) => r.meta.program_id)), hoP = new Set(ho.map((r) => r.meta.program_id));
        for (const x of hoP) assert.ok(!trP.has(x), x + ' 同時在訓練檔');
    });
    check('資料檔：每列 completion 是單一字母，messages 完整', () => {
        for (const r of [...tr, ...ho]) {
            assert.ok(/^[A-K]$/.test(r.completion), r.id);
            assert.ok(r.messages && r.messages.length && r.messages[0].content);
        }
    });
} else {
    console.log('skip 資料檔檢查（尚未產生 llvm_opt_train/heldout.jsonl）');
}

console.log('\n' + (pass + fail) + ' 項：' + pass + ' 通過，' + fail + ' 失敗');
process.exit(fail ? 1 : 0);
