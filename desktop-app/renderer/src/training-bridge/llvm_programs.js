'use strict';
// LLVM 環境的 IR 範例程式（CPU 版的 GPGPU 風格核心）與純 JS 參考結果。沒有 DOM、沒有檔案、沒有網路。
// 每個程式都是同一簽章：void kernel(double* a, double* b, double* out, i64 n)（n 對矩陣是邊長）。
// IR 採 -O0 風格（alloca＋load/store），讓 mem2reg／SROA 等 pass 有實際作用。
// 參考結果用與 IR 相同的運算順序（無 fast-math，不重排浮點加法），因此預期逐位相同；比對仍允許界內誤差（見 tol）。

// 1) 逐元素：out[i] = 2*a[i] + b[i]
const ELEMENTWISE_IR = `
define void @kernel(ptr %a, ptr %b, ptr %out, i64 %n) {
entry:
  %i = alloca i64
  store i64 0, ptr %i
  br label %cond
cond:
  %iv = load i64, ptr %i
  %c = icmp slt i64 %iv, %n
  br i1 %c, label %body, label %exit
body:
  %pa = getelementptr double, ptr %a, i64 %iv
  %x = load double, ptr %pa
  %pb = getelementptr double, ptr %b, i64 %iv
  %y = load double, ptr %pb
  %t = fmul double %x, 2.0
  %s = fadd double %t, %y
  %po = getelementptr double, ptr %out, i64 %iv
  store double %s, ptr %po
  %nx = add i64 %iv, 1
  store i64 %nx, ptr %i
  br label %cond
exit:
  ret void
}
`;

// 2) 歸約：out[0] = sum_i a[i]*b[i]（依序加總，不重排）
const REDUCTION_IR = `
define void @kernel(ptr %a, ptr %b, ptr %out, i64 %n) {
entry:
  %i = alloca i64
  %acc = alloca double
  store i64 0, ptr %i
  store double 0.0, ptr %acc
  br label %cond
cond:
  %iv = load i64, ptr %i
  %c = icmp slt i64 %iv, %n
  br i1 %c, label %body, label %exit
body:
  %pa = getelementptr double, ptr %a, i64 %iv
  %x = load double, ptr %pa
  %pb = getelementptr double, ptr %b, i64 %iv
  %y = load double, ptr %pb
  %p = fmul double %x, %y
  %cur = load double, ptr %acc
  %s = fadd double %cur, %p
  store double %s, ptr %acc
  %nx = add i64 %iv, 1
  store i64 %nx, ptr %i
  br label %cond
exit:
  %total = load double, ptr %acc
  store double %total, ptr %out
  ret void
}
`;

// 3) 小矩陣乘：C = A·B，n×n，列主序；三層迴圈（巢狀深度 3）
const MATMUL_IR = `
define void @kernel(ptr %a, ptr %b, ptr %out, i64 %n) {
entry:
  %i = alloca i64
  %j = alloca i64
  %k = alloca i64
  %acc = alloca double
  store i64 0, ptr %i
  br label %ci
ci:
  %iv = load i64, ptr %i
  %cci = icmp slt i64 %iv, %n
  br i1 %cci, label %bi, label %exit
bi:
  store i64 0, ptr %j
  br label %cj
cj:
  %jv = load i64, ptr %j
  %ccj = icmp slt i64 %jv, %n
  br i1 %ccj, label %bj, label %ei
bj:
  store double 0.0, ptr %acc
  store i64 0, ptr %k
  br label %ck
ck:
  %kv = load i64, ptr %k
  %cck = icmp slt i64 %kv, %n
  br i1 %cck, label %bk, label %ej
bk:
  %row = mul i64 %iv, %n
  %ai = add i64 %row, %kv
  %pa = getelementptr double, ptr %a, i64 %ai
  %x = load double, ptr %pa
  %krow = mul i64 %kv, %n
  %bidx = add i64 %krow, %jv
  %pb = getelementptr double, ptr %b, i64 %bidx
  %y = load double, ptr %pb
  %p = fmul double %x, %y
  %cur = load double, ptr %acc
  %s = fadd double %cur, %p
  store double %s, ptr %acc
  %nk = add i64 %kv, 1
  store i64 %nk, ptr %k
  br label %ck
ej:
  %res = load double, ptr %acc
  %crow = mul i64 %iv, %n
  %cidx = add i64 %crow, %jv
  %pc = getelementptr double, ptr %out, i64 %cidx
  store double %res, ptr %pc
  %nj = add i64 %jv, 1
  store i64 %nj, ptr %j
  br label %cj
ei:
  %ni = add i64 %iv, 1
  store i64 %ni, ptr %i
  br label %ci
exit:
  ret void
}
`;

// 決定性的輸入：種子 → 線性同餘產生器，數值在 [-1, 1)。同種子同輸入。
function makeRng(seed) {
    let s = (seed >>> 0) ^ 0x9e3779b9;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296 * 2 - 1;
    };
}
function fill(len, rng) {
    const v = new Array(len);
    for (let i = 0; i < len; i++) v[i] = rng();
    return v;
}

const PROGRAMS = {
    elementwise: {
        id: 'elementwise', ir: ELEMENTWISE_IR, n: 4096, inLen: 4096, outLen: 4096,
        reference(a, b, n) { const o = new Array(n); for (let i = 0; i < n; i++) o[i] = a[i] * 2.0 + b[i]; return o; },
    },
    reduction: {
        id: 'reduction', ir: REDUCTION_IR, n: 4096, inLen: 4096, outLen: 1,
        reference(a, b, n) { let acc = 0.0; for (let i = 0; i < n; i++) acc = acc + a[i] * b[i]; return [acc]; },
    },
    matmul: {
        id: 'matmul', ir: MATMUL_IR, n: 32, inLen: 32 * 32, outLen: 32 * 32,
        reference(a, b, n) {
            const o = new Array(n * n);
            for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
                let acc = 0.0;
                for (let k = 0; k < n; k++) acc = acc + a[i * n + k] * b[k * n + j];
                o[i * n + j] = acc;
            }
            return o;
        },
    },
};

function makeInputs(program, seed) {
    const p = PROGRAMS[program];
    if (!p) throw new Error('未知的程式：' + program);
    const rng = makeRng(seed);
    return { a: fill(p.inLen, rng), b: fill(p.inLen, rng) };
}

// 容許誤差：與參考的最大絕對誤差 ≤ tol（預設 0＝要求逐位相同）。歸約若將來允許重排，再放寬。
const TOL = 0;

module.exports = { PROGRAMS, makeInputs, makeRng, TOL, ELEMENTWISE_IR, REDUCTION_IR, MATMUL_IR };
