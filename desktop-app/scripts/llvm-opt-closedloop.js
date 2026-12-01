'use strict';
// 第三步：閉環評量（留出組 16 個程式）。模型只回答字母；環境（程式端）套用 pass、重新量指令數、再問，直到 K（end）或步數上限。
//   模型策略：每一步最多問 3 次（第 1 次貪婪，之後取樣）；回覆要能解析出 A–K 的第一個字母（寬鬆：字母後不接英文字母）；
//   3 次都不合法 → 退回貪婪（環境在目前狀態下挑分數最高的選項，與 llvm-env-eval.js 的 greedyLetter 相同）。
//   同時記錄嚴格格式（回覆只有一個字母）與寬鬆格式的合法率。
// 模型以子行程 lora-train/llvm_opt_model_server.py 常駐（逐行 JSON），每個模型只載入一次。
// 用法：
//   node scripts/llvm-opt-closedloop.js --name base                       （基礎模型）
//   node scripts/llvm-opt-closedloop.js --name tuned --adapter out/llvm_opt/sft   （LoRA 微調；路徑相對 lora-train）
//   node scripts/llvm-opt-closedloop.js --compare                          （彙整 results/ 下的各策略）
// 輸出：lora-train/results/llvm_opt_closedloop_<name>.json
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');
const T = require(path.join(__dirname, '..', 'renderer', 'src', 'training-bridge', 'llvm_templates.js'));
const S = require(path.join(__dirname, '..', 'renderer', 'src', 'training-bridge', 'llvm_search.js'));
const G = require(path.join(__dirname, '..', 'lora-train', 'gen', 'gen_llvm_opt.js'));
const E = require(path.join(__dirname, 'llvm-env-eval.js'));

const LT = path.join(__dirname, '..', 'lora-train');
const PY = path.join(LT, '.venv', 'Scripts', 'python.exe');
const SERVER = path.join(LT, 'llvm_opt_model_server.py');
const SEARCH = path.join(LT, 'data', 'llvm_opt_search.json');
const RES = path.join(LT, 'results');
const MAX_STEPS = 8, TRIES = 3;

function argval(name) { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : null; }

// ---------- 模型伺服器 ----------
function startModel(adapter) {
    const args = [SERVER].concat(adapter ? ['--adapter', adapter] : []);
    const child = spawn(PY, ['-u'].concat(args), { cwd: LT, stdio: ['pipe', 'pipe', 'inherit'], env: Object.assign({}, process.env, { LORA_THREADS: process.env.LORA_THREADS || '4' }) });
    const rl = readline.createInterface({ input: child.stdout });
    const waiters = [];
    rl.on('line', (line) => { const w = waiters.shift(); if (w) w.resolve(line); });
    const next = () => new Promise((resolve, reject) => { waiters.push({ resolve, reject }); });
    return {
        ready: next().then((l) => JSON.parse(l)),
        ask: async (messages, attempt) => {
            child.stdin.write(JSON.stringify({ messages, attempt }) + '\n');
            const l = await next();
            return JSON.parse(l).reply;
        },
        close: () => { child.stdin.end(); child.kill(); },
    };
}

// 寬鬆解析：回覆開頭（去空白）是 A–K，且字母後不接英文字母 → 合法。嚴格：整段只有一個字母。
function parseLenient(reply) {
    const m = /^\s*([A-K])(?![A-Za-z])/.exec(String(reply));
    return m ? m[1] : null;
}
function isStrict(reply) { return /^\s*[A-K]\s*$/.test(String(reply)); }

async function closedLoop(model, rec) {
    const p = T.buildCorpus().find((x) => x.id === rec.id);
    const inp = T.inputsFor(p, 1); const ref = p.reference(inp.a, inp.b);
    const cfg = S.makeCfg(900000);
    const instrs0 = rec.base.instrs;
    const applied = [];
    const st = { calls: 0, invalid: 0, strictInvalid: 0, fallbacks: 0, steps: 0, firstInvalid: 0, trace: [] };
    for (let step = 0; step < MAX_STEPS; step++) {
        const cur = S.evalSeqs(cfg, p, inp, ref, instrs0, [applied])[0];
        const messages = G.buildPrompt(rec, applied, { instrs: cur.instrs, points: cur.points });
        let letter = null;
        for (let attempt = 0; attempt < TRIES && !letter; attempt++) {
            st.calls++;
            const reply = await model.ask(messages, attempt);
            const l = parseLenient(reply);
            if (!isStrict(reply)) st.strictInvalid++;
            if (l) letter = l;
            else { st.invalid++; if (attempt === 0) st.firstInvalid++; }
        }
        const modelLetter = letter;
        if (!letter) { st.fallbacks++; letter = E.greedyLetter(p, cfg, inp, ref, instrs0, applied); }
        st.steps++;
        // 追蹤：這一步的模型字母、退回後的字母、以及窮舉最佳的下一步（神諭）
        const isPrefix = applied.every((x, i) => rec.exhaustive.seq[i] === x) && applied.length <= rec.exhaustive.seq.length;
        const oracle = isPrefix ? G.letterOf(applied.length < rec.exhaustive.seq.length ? rec.exhaustive.seq[applied.length] : 'end') : null;
        st.trace.push({ step: applied.length, modelLetter: modelLetter || null, letter, oracle, onTrack: isPrefix });
        const name = G.OPTIONS[G.LETTERS.indexOf(letter)][0];
        if (name === 'end') break;
        applied.push(name);
    }
    const fin = S.evalSeqs(cfg, p, inp, ref, instrs0, [applied])[0];
    return Object.assign({ program: rec.id, family: rec.family, seq: applied, correct: !!fin.correct, instrs: fin.instrs, base: instrs0,
        reduction: (instrs0 - fin.instrs) / instrs0 }, st);
}

function summarize(rows) {
    const n = rows.length;
    const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
    const attempts = sum('calls');
    return {
        programs: n, correct: rows.filter((r) => r.correct).length, correctRate: rows.filter((r) => r.correct).length / n,
        meanReduction: sum('reduction') / n, meanSteps: sum('steps') / n,
        attempts, invalidAttempts: sum('invalid'), invalidRate: attempts ? sum('invalid') / attempts : 0,
        strictInvalidRate: attempts ? sum('strictInvalid') / attempts : 0,
        firstAttemptInvalid: sum('firstInvalid'), retries: attempts - sum('steps'), fallbacks: sum('fallbacks'),
    };
}

async function runModel(name, adapter) {
    const doc = JSON.parse(fs.readFileSync(SEARCH, 'utf8'));
    const heldout = doc.programs.filter((r) => r.split === 'heldout');
    const model = startModel(adapter);
    const ready = await model.ready;
    console.error('[closedloop] model ready', JSON.stringify(ready));
    const rows = [];
    for (const rec of heldout) {
        const t0 = Date.now();
        const r = await closedLoop(model, rec);
        rows.push(r);
        console.error('[closedloop] ' + name + ' ' + rec.id + ' seq=' + JSON.stringify(r.seq) + ' instrs=' + r.instrs + ' base=' + r.base + ' calls=' + r.calls + ' invalid=' + r.invalid + ' fallbacks=' + r.fallbacks + ' ms=' + (Date.now() - t0));
    }
    model.close();
    const out = { name, adapter: adapter || null, base: 'Qwen/Qwen3-0.6B', machine: { cpu: os.cpus()[0] && os.cpus()[0].model, os: os.type() + ' ' + os.release() },
        settings: { maxSteps: MAX_STEPS, tries: TRIES, firstAttempt: 'greedy', retryAttempts: 'sampling T=0.7 top_p=0.95 seed=attempt', maxNewTokens: 6, enableThinking: false, dtype: 'float32', threads: process.env.LORA_THREADS || '4' },
        summary: summarize(rows), byFamily: { orig16: summarize(rows.filter((r) => !/^mv/.test(r.program))), mv_unseen: summarize(rows.filter((r) => /^mv/.test(r.program))) }, rows };
    fs.mkdirSync(RES, { recursive: true });
    const outFile = path.join(RES, 'llvm_opt_closedloop_' + name + '.json');
    fs.writeFileSync(outFile, JSON.stringify(out, null, 1) + '\n');
    console.log(JSON.stringify(out.summary, null, 1));
    return out;
}

// 彙整：貪婪／固定／窮舉（來自 llvm_opt_eval.json，沒有模型，所以沒有閉環的合法率欄位）＋ 兩個模型的閉環結果
function compare() {
    const ev = JSON.parse(fs.readFileSync(path.join(RES, 'llvm_opt_eval.json'), 'utf8'));
    const table = {};
    for (const pol of ['none', 'greedy', 'fixed-O2-like', 'exhaustive']) {
        const rows = ev.rows.filter((r) => r.policy === pol);
        table[pol] = { programs: rows.length, correct: rows.filter((r) => r.correct).length, correctRate: rows.filter((r) => r.correct).length / rows.length, meanReduction: rows.reduce((a, r) => a + r.reduction, 0) / rows.length, note: '程式端（無模型）' };
    }
    for (const n of ['base', 'tuned', 'v2_sft', 'v2_dpo']) {
        const f = path.join(RES, 'llvm_opt_closedloop_' + n + '.json');
        if (fs.existsSync(f)) table['model-' + n] = JSON.parse(fs.readFileSync(f, 'utf8')).summary;
    }
    fs.writeFileSync(path.join(RES, 'llvm_opt_closedloop_compare.json'), JSON.stringify({ table, machine: { cpu: os.cpus()[0] && os.cpus()[0].model, os: os.type() + ' ' + os.release() } }, null, 1) + '\n');
    console.log(JSON.stringify(table, null, 1));
}

module.exports = { parseLenient, isStrict };

if (require.main === module) {
    if (process.argv.includes('--compare')) compare();
    else runModel(argval('--name') || 'model', argval('--adapter')).catch((e) => { console.error(e.stack || e.message); process.exit(1); });
}
