'use strict';
// 參數化 IR 範本語料（第二步）：由幾個家族（逐元素、歸約、掃描、轉置、矩陣乘 ijk／ikj、一維模板、列和／行和）
// 依尺寸與變體產生 IR 文字與純 JS 參考。尺寸是編譯期常數（寫進 IR 的迴圈上界），所以不同尺寸是不同的程式。
// 同一家族＋尺寸整組留出（HOLDOUT_GROUPS），留出組絕不進訓練資料。沒有 DOM、沒有檔案、沒有網路。
//
// 參考與 IR 採相同的運算順序（無 fast-math、無 FMA），預期逐位相同。

// ---------- 小型 IR 建構器（O0 風格：每個迴圈歸納變數用 alloca，迴圈以 forLoop 巢狀產生） ----------
function newBuilder() { return { lines: [], allocas: [], k: 0 }; }
function fresh(b, p) { return '%' + p + (b.k++); }
function label(b, p) { return p + (b.k++); }
function emit(b, s) { b.lines.push('  ' + s); }
function block(b, name) { b.lines.push(name + ':'); }

// for (iv = 0; iv < bound; iv++) body(ivValue)
function forLoop(b, name, bound, body) {
    const addr = '%' + name + '.addr' + b.k;
    b.allocas.push(addr + ' = alloca i64');
    const head = label(b, 'head_'), bod = label(b, 'body_'), end = label(b, 'end_');
    emit(b, 'store i64 0, ptr ' + addr);
    emit(b, 'br label %' + head);
    block(b, head);
    const iv = fresh(b, 'iv'); emit(b, iv + ' = load i64, ptr ' + addr);
    const c = fresh(b, 'c'); emit(b, c + ' = icmp slt i64 ' + iv + ', ' + bound);
    emit(b, 'br i1 ' + c + ', label %' + bod + ', label %' + end);
    block(b, bod);
    body(iv);
    const iv2 = fresh(b, 'iv'), nx = fresh(b, 'nx');
    emit(b, iv2 + ' = load i64, ptr ' + addr);
    emit(b, nx + ' = add i64 ' + iv2 + ', 1');
    emit(b, 'store i64 ' + nx + ', ptr ' + addr);
    emit(b, 'br label %' + head);
    block(b, end);
}
// 位址：base + idx（double），回傳 GEP 的名字
function gep(b, base, idx) { const p = fresh(b, 'p'); emit(b, p + ' = getelementptr double, ptr ' + base + ', i64 ' + idx); return p; }
function loadD(b, base, idx) { const p = gep(b, base, idx); const v = fresh(b, 'v'); emit(b, v + ' = load double, ptr ' + p); return v; }
function storeD(b, base, idx, val) { const p = gep(b, base, idx); emit(b, 'store double ' + val + ', ptr ' + p); }
function idxAdd(b, x, y) { const r = fresh(b, 'i'); emit(b, r + ' = add i64 ' + x + ', ' + y); return r; }
function idxMulC(b, x, c) { const r = fresh(b, 'i'); emit(b, r + ' = mul i64 ' + x + ', ' + c); return r; }
function bin(b, op, x, y) { const r = fresh(b, 'r'); emit(b, r + ' = ' + op + ' double ' + x + ', ' + y); return r; }
function accAlloca(b, name) { const a = '%' + name + '.acc' + b.k++; b.allocas.push(a + ' = alloca double'); return a; }
function finish(b) {
    return 'define void @kernel(ptr %a, ptr %b, ptr %out, i64 %n) {\nentry:\n' + b.allocas.map((x) => '  ' + x).join('\n') + (b.allocas.length ? '\n' : '') +
        b.lines.join('\n') + '\n  ret void\n}\n';
}
// 在迴圈結束的區塊之後補 ret：finish 已補；此處保證最後的 end 區塊直接接 ret（forLoop 的 end 區塊即為 fallthrough）。

// 數值參考的小工具：與 IR 相同的順序
const f64 = (x) => x; // JS 數字即 IEEE double

// ---------- 家族 1：逐元素（ew）：兩個輸入、固定的小運算鏈 ----------
// 每個 pattern 是一串 [dst, op, lhs, rhs]；a、b 是輸入，數字是常數，其餘是前面定義過的名字；最後一個 dst 是結果。
const EW_PATTERNS = {
    lin: [['t', 'fmul', 'a', 2.0], ['s', 'fadd', 't', 'b']],
    quad: [['t', 'fmul', 'a', 'b'], ['s', 'fadd', 't', 'a']],
    mix: [['t', 'fadd', 'a', 'b'], ['s', 'fmul', 't', 0.5], ['u', 'fsub', 's', 'b']],
    sq: [['t', 'fmul', 'a', 'a'], ['s', 'fmul', 'b', 3.0], ['u', 'fadd', 't', 's']],
};
function ewEval(pattern, x, y) {
    const env = { a: x, b: y };
    for (const [dst, op, l, r] of pattern) {
        const lv = typeof l === 'number' ? l : env[l];
        const rv = typeof r === 'number' ? r : env[r];
        env[dst] = op === 'fmul' ? lv * rv : op === 'fadd' ? lv + rv : lv - rv;
    }
    return env[pattern[pattern.length - 1][0]];
}
function ewIR(pattern, N) {
    const b = newBuilder();
    forLoop(b, 'i', String(N), (iv) => {
        const x = loadD(b, '%a', iv), y = loadD(b, '%b', iv);
        const env = { a: x, b: y };
        for (const [dst, op, l, r] of pattern) {
            const lv = typeof l === 'number' ? fmtC(l) : env[l];
            const rv = typeof r === 'number' ? fmtC(r) : env[r];
            env[dst] = bin(b, op, lv, rv);
        }
        storeD(b, '%out', iv, env[pattern[pattern.length - 1][0]]);
    });
    return finish(b);
}
function fmtC(v) { return Number.isInteger(v) ? v.toFixed(1) : String(v); }

// ---------- 家族 2：歸約（red）：dot（Σab）、sum（Σa）、max（max a） ----------
function redRef(kind, a, b, N) {
    let acc = kind === 'max' ? -1.0e300 : kind === 'min' ? 1.0e300 : 0.0;
    for (let i = 0; i < N; i++) {
        if (kind === 'dot') acc = acc + a[i] * b[i];
        else if (kind === 'sum') acc = acc + a[i];
        else if (kind === 'sumsq') acc = acc + a[i] * a[i];
        else if (kind === 'min') acc = a[i] < acc ? a[i] : acc;
        else acc = a[i] > acc ? a[i] : acc;
    }
    return [acc];
}
function redIR(kind, N) {
    const b = newBuilder();
    const acc = accAlloca(b, 'red');
    emit(b, 'store double ' + (kind === 'max' ? '-1.0e+300' : kind === 'min' ? '1.0e+300' : '0.0') + ', ptr ' + acc);
    forLoop(b, 'i', String(N), (iv) => {
        const x = loadD(b, '%a', iv);
        if (kind === 'dot') {
            const y = loadD(b, '%b', iv);
            const p = bin(b, 'fmul', x, y);
            const cur = fresh(b, 'cur'); emit(b, cur + ' = load double, ptr ' + acc);
            const s = bin(b, 'fadd', cur, p);
            emit(b, 'store double ' + s + ', ptr ' + acc);
        } else if (kind === 'sum' || kind === 'sumsq') {
            const cur = fresh(b, 'cur'); emit(b, cur + ' = load double, ptr ' + acc);
            const s = bin(b, 'fadd', cur, kind === 'sumsq' ? bin(b, 'fmul', x, x) : x);
            emit(b, 'store double ' + s + ', ptr ' + acc);
        } else if (kind === 'min') {
            const cur = fresh(b, 'cur'); emit(b, cur + ' = load double, ptr ' + acc);
            const c = fresh(b, 'lt'); emit(b, c + ' = fcmp olt double ' + x + ', ' + cur);
            const s = fresh(b, 'sel'); emit(b, s + ' = select i1 ' + c + ', double ' + x + ', double ' + cur);
            emit(b, 'store double ' + s + ', ptr ' + acc);
        } else {
            const cur = fresh(b, 'cur'); emit(b, cur + ' = load double, ptr ' + acc);
            const c = fresh(b, 'gt'); emit(b, c + ' = fcmp ogt double ' + x + ', ' + cur);
            const s = fresh(b, 'sel'); emit(b, s + ' = select i1 ' + c + ', double ' + x + ', double ' + cur);
            emit(b, 'store double ' + s + ', ptr ' + acc);
        }
    });
    const total = fresh(b, 'tot'); emit(b, total + ' = load double, ptr ' + acc);
    emit(b, 'store double ' + total + ', ptr %out');
    return finish(b);
}

// ---------- 家族 3：掃描（scan）：包含式前綴和 out[i] = out[i-1] + a[i] ----------
function scanRef(a, N) {
    const o = new Array(N); o[0] = a[0];
    for (let i = 1; i < N; i++) o[i] = o[i - 1] + a[i];
    return o;
}
function scanIR(N) {
    const b = newBuilder();
    storeD(b, '%out', '0', loadD(b, '%a', '0'));
    forLoop(b, 'i', String(N - 1), (iv) => {
        const i1 = idxAdd(b, iv, '1');
        const x = loadD(b, '%a', i1);
        const prev = loadD(b, '%out', iv);
        const s = bin(b, 'fadd', prev, x);
        storeD(b, '%out', i1, s);
    });
    return finish(b);
}

// ---------- 家族 4：轉置（tr）：out[j*S+i] = a[i*S+j]（可選乘 2）----------
function trRef(a, S, scaled) {
    const o = new Array(S * S);
    for (let i = 0; i < S; i++) for (let j = 0; j < S; j++) o[j * S + i] = scaled ? a[i * S + j] * 2.0 : a[i * S + j];
    return o;
}
function trIR(S, scaled) {
    const b = newBuilder();
    forLoop(b, 'i', String(S), (i) => forLoop(b, 'j', String(S), (j) => {
        const src = idxAdd(b, idxMulC(b, i, String(S)), j);
        let x = loadD(b, '%a', src);
        if (scaled) x = bin(b, 'fmul', x, '2.0');
        const dst = idxAdd(b, idxMulC(b, j, String(S)), i);
        storeD(b, '%out', dst, x);
    }));
    return finish(b);
}

// ---------- 家族 5：矩陣乘 ijk 與 ikj（S×S，列主序）----------
function mmRef(a, b2, S) {
    const o = new Array(S * S);
    for (let i = 0; i < S; i++) for (let j = 0; j < S; j++) {
        let acc = 0.0;
        for (let k = 0; k < S; k++) acc = acc + a[i * S + k] * b2[k * S + j];
        o[i * S + j] = acc;
    }
    return o;
}
function mmIjkIR(S) {
    const b = newBuilder();
    forLoop(b, 'i', String(S), (i) => forLoop(b, 'j', String(S), (j) => {
        const acc = accAlloca(b, 'mm');
        emit(b, 'store double 0.0, ptr ' + acc);
        forLoop(b, 'k', String(S), (k) => {
            const x = loadD(b, '%a', idxAdd(b, idxMulC(b, i, String(S)), k));
            const y = loadD(b, '%b', idxAdd(b, idxMulC(b, k, String(S)), j));
            const p = bin(b, 'fmul', x, y);
            const cur = fresh(b, 'cur'); emit(b, cur + ' = load double, ptr ' + acc);
            const s = bin(b, 'fadd', cur, p);
            emit(b, 'store double ' + s + ', ptr ' + acc);
        });
        const res = fresh(b, 'res'); emit(b, res + ' = load double, ptr ' + acc);
        storeD(b, '%out', idxAdd(b, idxMulC(b, i, String(S)), j), res);
    }));
    return finish(b);
}
function mmIkjIR(S) {
    const b = newBuilder();
    // 先清零 C（記憶體累加，與 ijk 的 k 遞增順序相同，因此結果逐位相同）
    forLoop(b, 'z', String(S * S), (z) => storeD(b, '%out', z, '0.0'));
    forLoop(b, 'i', String(S), (i) => forLoop(b, 'k', String(S), (k) => {
        const x = loadD(b, '%a', idxAdd(b, idxMulC(b, i, String(S)), k));
        forLoop(b, 'j', String(S), (j) => {
            const y = loadD(b, '%b', idxAdd(b, idxMulC(b, k, String(S)), j));
            const ci = idxAdd(b, idxMulC(b, i, String(S)), j);
            const c = loadD(b, '%out', ci);
            const p = bin(b, 'fmul', x, y);
            const s = bin(b, 'fadd', c, p);
            storeD(b, '%out', ci, s);
        });
    }));
    return finish(b);
}

// ---------- 家族 6：一維模板（st）：out[i] = w0*a[i-1] + w1*a[i] + w2*a[i+1]，邊界照抄 ----------
const ST_WEIGHTS = { avg: [0.25, 0.5, 0.25], lap: [1.0, -2.0, 1.0] };
function stRef(a, N, w) {
    const o = new Array(N); o[0] = a[0]; o[N - 1] = a[N - 1];
    for (let i = 1; i < N - 1; i++) {
        const t1 = w[0] * a[i - 1], t2 = w[1] * a[i], s1 = t1 + t2, t3 = w[2] * a[i + 1];
        o[i] = s1 + t3;
    }
    return o;
}
function stIR(N, w) {
    const b = newBuilder();
    storeD(b, '%out', '0', loadD(b, '%a', '0'));
    storeD(b, '%out', String(N - 1), loadD(b, '%a', String(N - 1)));
    forLoop(b, 'i', String(N - 2), (iv) => {
        const i = idxAdd(b, iv, '1');          // 中心 i = iv+1
        const ileft = iv;                      // i-1
        const iright = idxAdd(b, iv, '2');     // i+1
        const xl = loadD(b, '%a', ileft), xc = loadD(b, '%a', i), xr = loadD(b, '%a', iright);
        const t1 = bin(b, 'fmul', fmtC(w[0]), xl);
        const t2 = bin(b, 'fmul', fmtC(w[1]), xc);
        const s1 = bin(b, 'fadd', t1, t2);
        const t3 = bin(b, 'fmul', fmtC(w[2]), xr);
        const s = bin(b, 'fadd', s1, t3);
        storeD(b, '%out', i, s);
    });
    return finish(b);
}

// ---------- 家族 7：列和／行和（rowsum：out[i]=Σ_j a[i*S+j]；colsum：out[j]=Σ_i a[i*S+j]）----------
function rcRef(a, S, mode) {
    const o = new Array(S);
    for (let u = 0; u < S; u++) {
        let acc = 0.0;
        for (let q = 0; q < S; q++) acc = acc + (mode === 'row' ? a[u * S + q] : a[q * S + u]);
        o[u] = acc;
    }
    return o;
}
function rcIR(S, mode) {
    const b = newBuilder();
    forLoop(b, 'u', String(S), (u) => {
        const acc = accAlloca(b, 'rc');
        emit(b, 'store double 0.0, ptr ' + acc);
        forLoop(b, 'q', String(S), (q) => {
            const idx = mode === 'row' ? idxAdd(b, idxMulC(b, u, String(S)), q) : idxAdd(b, idxMulC(b, q, String(S)), u);
            const x = loadD(b, '%a', idx);
            const cur = fresh(b, 'cur'); emit(b, cur + ' = load double, ptr ' + acc);
            const s = bin(b, 'fadd', cur, x);
            emit(b, 'store double ' + s + ', ptr ' + acc);
        });
        const res = fresh(b, 'res'); emit(b, res + ' = load double, ptr ' + acc);
        storeD(b, '%out', u, res);
    });
    return finish(b);
}

// ---------- 語料：家族 × 尺寸 × 變體（61 個） ----------
function prog(id, family, size, variant, opts) {
    return Object.assign({ id, family, size, variant, group: family + '/' + size }, opts);
}
const CORPUS_SPEC = [];
for (const pat of Object.keys(EW_PATTERNS)) for (const N of [512, 1024, 2048, 4096]) {
    CORPUS_SPEC.push(prog('ew-' + pat + '-' + N, 'ew', N, pat, {
        n: N, inLen: N, outLen: N, ir: () => ewIR(EW_PATTERNS[pat], N),
        reference: (a, b) => { const o = new Array(N); for (let i = 0; i < N; i++) o[i] = ewEval(EW_PATTERNS[pat], a[i], b[i]); return o; },
    }));
}
for (const kind of ['dot', 'sum', 'max']) for (const N of [256, 1024, 4096]) {
    CORPUS_SPEC.push(prog('red-' + kind + '-' + N, 'red', N, kind, {
        n: N, inLen: N, outLen: 1, ir: () => redIR(kind, N), reference: (a, b) => redRef(kind, a, b, N),
    }));
}
for (const N of [128, 256, 512, 1024]) {
    CORPUS_SPEC.push(prog('scan-' + N, 'scan', N, 'incl', {
        n: N, inLen: N, outLen: N, ir: () => scanIR(N), reference: (a) => scanRef(a, N),
    }));
}
for (const S of [8, 16, 32, 48]) for (const scaled of [false, true]) {
    CORPUS_SPEC.push(prog('tr-' + (scaled ? 'scaled' : 'plain') + '-' + S, 'tr', S, scaled ? 'scaled' : 'plain', {
        n: S, inLen: S * S, outLen: S * S, ir: () => trIR(S, scaled), reference: (a) => trRef(a, S, scaled),
    }));
}
for (const S of [8, 12, 16, 24, 32, 40]) {
    CORPUS_SPEC.push(prog('mmijk-' + S, 'mmijk', S, 'ijk', {
        n: S, inLen: S * S, outLen: S * S, ir: () => mmIjkIR(S), reference: (a, b) => mmRef(a, b, S),
    }));
}
for (const S of [8, 12, 16, 24, 32, 40]) {
    CORPUS_SPEC.push(prog('mmikj-' + S, 'mmikj', S, 'ikj', {
        n: S, inLen: S * S, outLen: S * S, ir: () => mmIkjIR(S), reference: (a, b) => mmRef(a, b, S),
    }));
}
for (const N of [256, 1024, 4096]) for (const wk of Object.keys(ST_WEIGHTS)) {
    CORPUS_SPEC.push(prog('st-' + wk + '-' + N, 'st', N, wk, {
        n: N, inLen: N, outLen: N, ir: () => stIR(N, ST_WEIGHTS[wk]), reference: (a) => stRef(a, N, ST_WEIGHTS[wk]),
    }));
}
for (const S of [16, 32, 64]) for (const mode of ['row', 'col']) {
    const fam = mode === 'row' ? 'rowsum' : 'colsum';
    CORPUS_SPEC.push(prog(fam + '-' + S, fam, S, mode, {
        n: S, inLen: S * S, outLen: S, ir: () => rcIR(S, mode), reference: (a) => rcRef(a, S, mode),
    }));
}

// ---------- 家族 8：矩陣－向量（mv）：y[i] = Σ_j A[i*S+j]·x[j]；x 取 b[0..S-1]。【整個家族留出，用來測沒見過的家族】----------
function mvRef(a, b2, S) {
    const o = new Array(S);
    for (let i = 0; i < S; i++) { let acc = 0.0; for (let j = 0; j < S; j++) acc = acc + a[i * S + j] * b2[j]; o[i] = acc; }
    return o;
}
function mvIR(S) {
    const b = newBuilder();
    forLoop(b, 'i', String(S), (i) => {
        const acc = accAlloca(b, 'mv');
        emit(b, 'store double 0.0, ptr ' + acc);
        forLoop(b, 'j', String(S), (j) => {
            const x = loadD(b, '%a', idxAdd(b, idxMulC(b, i, String(S)), j));
            const y = loadD(b, '%b', j);
            const p = bin(b, 'fmul', x, y);
            const cur = fresh(b, 'cur'); emit(b, cur + ' = load double, ptr ' + acc);
            const s = bin(b, 'fadd', cur, p);
            emit(b, 'store double ' + s + ', ptr ' + acc);
        });
        const res = fresh(b, 'res'); emit(b, res + ' = load double, ptr ' + acc);
        storeD(b, '%out', i, res);
    });
    return finish(b);
}

// ---------- 家族 9：隨機鏈（ewr，訓練用）與霍納多項式（poly，訓練用）：逐元素的小運算鏈，由種子決定，可重現 ----------
const EW_OPS = ['fmul', 'fadd', 'fsub'];
const EW_CONSTS = [2.0, 0.5, 3.0, -1.0, 0.25];
function randomChain(seed, len) {
    const rng = makeRng(seed);
    const pick = (arr) => arr[Math.floor((rng() + 1) / 2 * arr.length) % arr.length];
    const pat = []; const names = ['a', 'b'];
    for (let k = 0; k < len; k++) {
        const dst = 't' + k;
        const lhs = pick(names);
        const rhs = (rng() > 0) ? pick(names) : pick(EW_CONSTS);
        pat.push([dst, pick(EW_OPS), lhs, rhs]);
        names.push(dst);
    }
    return pat;
}
function horner(coeffs) {
    // 霍納：((c_d·a + c_{d-1})·a + …) + c_0；第一個 stmt 產生常數 c_d（+0.0）
    const pat = [['h0', 'fadd', coeffs[coeffs.length - 1], 0.0]];
    for (let i = coeffs.length - 2; i >= 0; i--) {
        const prev = 'h' + (coeffs.length - 2 - i);
        pat.push(['m' + i, 'fmul', prev, 'a']);
        pat.push(['h' + (coeffs.length - 1 - i), 'fadd', 'm' + i, coeffs[i]]);
    }
    return pat;
}

// 第四步擴充（訓練用）：隨機鏈 ewr、霍納多項式 poly、新歸約、更多尺寸；新的留出家族 mv（整族留出）
for (let c = 0; c < 60; c++) for (const N of [512, 2048, 4096]) {
    const pat = randomChain(1000 + c, 2 + (c % 3));
    CORPUS_SPEC.push(prog('ewr-' + c + '-' + N, 'ewr', N, 'chain' + c, {
        n: N, inLen: N, outLen: N, ir: () => ewIR(pat, N), reference: (a, b) => { const o = new Array(N); for (let i = 0; i < N; i++) o[i] = ewEval(pat, a[i], b[i]); return o; },
    }));
}
for (const deg of [2, 3, 4, 5]) for (const N of [512, 2048]) {
    const pat = horner([1.5, -0.5, 0.25, 2.0, -1.0, 0.75].slice(0, deg + 1));
    CORPUS_SPEC.push(prog('poly-d' + deg + '-' + N, 'poly', N, 'deg' + deg, {
        n: N, inLen: N, outLen: N, ir: () => ewIR(pat, N), reference: (a, b) => { const o = new Array(N); for (let i = 0; i < N; i++) o[i] = ewEval(pat, a[i], b[i]); return o; },
    }));
}
for (const kind of ['sumsq', 'min']) for (const N of [512, 2048, 4096]) {
    CORPUS_SPEC.push(prog('red-' + kind + '-' + N, 'red', N, kind, {
        n: N, inLen: N, outLen: 1, ir: () => redIR(kind, N), reference: (a, b) => redRef(kind, a, b, N),
    }));
}
for (const S of [12, 20, 40]) for (const scaled of [false, true]) {
    CORPUS_SPEC.push(prog('tr-' + (scaled ? 'scaled' : 'plain') + '-' + S, 'tr', S, scaled ? 'scaled' : 'plain', {
        n: S, inLen: S * S, outLen: S * S, ir: () => trIR(S, scaled), reference: (a) => trRef(a, S, scaled),
    }));
}
for (const S of [20, 28, 36]) {
    CORPUS_SPEC.push(prog('mmijk-' + S, 'mmijk', S, 'ijk', { n: S, inLen: S * S, outLen: S * S, ir: () => mmIjkIR(S), reference: (a, b) => mmRef(a, b, S) }));
    CORPUS_SPEC.push(prog('mmikj-' + S, 'mmikj', S, 'ikj', { n: S, inLen: S * S, outLen: S * S, ir: () => mmIkjIR(S), reference: (a, b) => mmRef(a, b, S) }));
}
for (const N of [512, 2048]) for (const wk of Object.keys(ST_WEIGHTS)) {
    CORPUS_SPEC.push(prog('st-' + wk + '-' + N, 'st', N, wk, {
        n: N, inLen: N, outLen: N, ir: () => stIR(N, ST_WEIGHTS[wk]), reference: (a) => stRef(a, N, ST_WEIGHTS[wk]),
    }));
}
for (const S of [8, 24, 48]) for (const mode of ['row', 'col']) {
    const fam = mode === 'row' ? 'rowsum' : 'colsum';
    CORPUS_SPEC.push(prog(fam + '-' + S, fam, S, mode, { n: S, inLen: S * S, outLen: S, ir: () => rcIR(S, mode), reference: (a) => rcRef(a, S, mode) }));
}
for (const S of [16, 24, 32, 48]) {
    CORPUS_SPEC.push(prog('mv-' + S, 'mv', S, 'mv', { n: S, inLen: S * S, outLen: S, ir: () => mvIR(S), reference: (a, b) => mvRef(a, b, S) }));
}

// 留出組：依「家族＋尺寸」整組留出（不是隨機抽）。留出組絕不進訓練資料。
const HOLDOUT_GROUPS = new Set(['ew/4096', 'red/256', 'scan/1024', 'tr/16', 'mmijk/24', 'mmikj/40', 'st/1024', 'rowsum/32', 'colsum/32', 'mv/16', 'mv/24', 'mv/32', 'mv/48']);

function buildCorpus() {
    return CORPUS_SPEC.map((p) => Object.assign({}, p, { split: HOLDOUT_GROUPS.has(p.group) ? 'heldout' : 'train' }));
}

// 決定性的輸入（與 llvm_programs.js 的 makeRng 相同產生器，長度依程式）
function makeRng(seed) {
    let s = (seed >>> 0) ^ 0x9e3779b9;
    return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296 * 2 - 1; };
}
function inputsFor(prog, seed) {
    const rng = makeRng(seed);
    const fill = (len) => { const v = new Array(len); for (let i = 0; i < len; i++) v[i] = rng(); return v; };
    return { a: fill(prog.inLen), b: fill(prog.inLen) };
}

module.exports = { buildCorpus, inputsFor, HOLDOUT_GROUPS, EW_PATTERNS, ewEval, ST_WEIGHTS, makeRng };
