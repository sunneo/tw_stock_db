// 宿主加速（installAccel）的差分測試：同一組隨機輸入，比較「直譯原函式」與「攔截版（JS 原生）」。
// 比對：eax、ebx、esi、edi、ebp、esp（callee-saved 與回傳值）、資料區記憶體、錯誤（種類與訊息）。
// ecx／edx 與旗標不在必比項目（呼叫者保存、旗標未定義）：另外統計不一致次數並印出。
// 需要 ntdll.dll：預設讀 %TEMP%/m0/ntdll.dll（與 m0_run.js 相同來源）；找不到就明確報錯，不默默略過。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const X = require('./x86_subset.js');
const { loadImage } = require('./wine-native/pe_load.js');

const NTDLL = path.join(os.tmpdir(), 'm0', 'ntdll.dll');
if (!fs.existsSync(NTDLL)) { console.error('找不到 ' + NTDLL + '（需先跑 m0_run.js 產生）'); process.exit(2); }
const BASE = 0x01000000, MEM = 1 << 25;
const DATA = 0x200000, DATA_LEN = 0x8000, ESP0 = 0x280000, EDGE_LO = 0x1f00000;   // EDGE：邊界位址區（越界／跨界測試會寫到這裡，每次清零）
const ITER = +(process.env.ACCEL_ITER || 1500);
let seed = 20261215;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);

const buf = fs.readFileSync(NTDLL);
function mkCpu() {
  const cpu = new X.X86Cpu({ memBytes: MEM });
  const nd = loadImage(cpu, buf, BASE, {});
  return { cpu, nd };
}
const A = mkCpu(), B = mkCpu();
const ARGC = { strcmp: 2, strlen: 1, wcslen: 1, wcscmp: 2, memcpy: 3, memmove: 3, memset: 3, memcmp: 3 };
const u8A = new Uint8Array(A.cpu.buf), u8B = new Uint8Array(B.cpu.buf);

function genData() {
  const d = new Uint8Array(DATA_LEN);
  for (let i = 0; i < DATA_LEN; i++) {
    const r = rnd();
    d[i] = r < 0.02 ? 0 : r < 0.05 ? 0x80 + ri(128) : 97 + ri(3);
  }
  return d;
}
function genCase(name) {
  const data = genData();
  const pick = () => DATA + ri(DATA_LEN - 512);
  let a = pick(), b = pick();
  const k = rnd();
  if (k < 0.03) a = 0; else if (k < 0.05) a = MEM - 0x20000;   // 空指標／越界（應與直譯一致地出錯）
  if (name === 'strcmp' || name === 'wcscmp') {
    if (rnd() < 0.3) { // 讓兩字串相同（再隨機改一個位元組）
      for (let i = 0; i < 300; i++) { data[b - DATA + i] = data[a - DATA + i]; if (!data[a - DATA + i]) break; }
      if (rnd() < 0.5) data[b - DATA + ri(40)] ^= 1;
    }
  }
  if (name === 'memcpy' || name === 'memmove' || name === 'memcmp') {
    if (rnd() < 0.4) b = a + ri(81) - 40;   // 重疊
  }
  if (name === 'wcslen' || name === 'wcscmp') { if (rnd() < 0.5) a = a & ~1; }
  const n = [0, 1, 2, 3, 7, 16, 63, ri(300)][ri(8)];
  const c = rnd() < 0.5 ? ri(256) : 0x1200 + ri(256);
  return { data, args: name === 'memset' ? [a, c, n] : (ARGC[name] === 3 ? [a, b, n] : (ARGC[name] === 2 ? [a, b] : [a])) };
}

function runOn(env, addr, data, args, regs) {
  const { cpu } = env, S = cpu.S, dv = cpu.dv;
  const u8 = new Uint8Array(cpu.buf);
  u8.set(data, DATA);
  u8.fill(0, EDGE_LO, cpu.cacheBase);   // 只清到快取區之下（之上是頁權限表與狀態區）
  dv.setUint32(ESP0, 0x3fffff0, true);   // 占位，下面改成真正的返回位址（HALT）
  dv.setUint32(ESP0, X.HALT, true);
  args.forEach((v, i) => dv.setUint32(ESP0 + 4 + 4 * i, v >>> 0, true));
  S[0] = regs.eax; S[1] = regs.ecx; S[2] = regs.edx; S[3] = regs.ebx; S[4] = ESP0; S[5] = regs.ebp; S[6] = regs.esi; S[7] = regs.edi;
  let err = null;
  try { cpu.run(addr); } catch (e) { err = e; }
  return { err, S: Array.from(S.slice(0, 8)), mem: u8.slice(DATA, DATA + DATA_LEN), edge: u8.slice(EDGE_LO, cpu.cacheBase) };
}

const report = {};
let failures = 0; const fails = {};
for (const name of ['strcmp', 'strlen', 'wcslen', 'wcscmp', 'memcpy', 'memmove', 'memset', 'memcmp']) {
  const addr = A.nd.exports[name];
  assert(addr !== undefined, 'no export ' + name);
  // 每個函式一個獨立的攔截版 CPU（只登記這一個）
  const accelCpu = mkCpu();
  const acc = X.installAccel(accelCpu.cpu, accelCpu.nd, [name]);
  if (!acc.map.has(addr)) { console.log(name, '未登記：', JSON.stringify(acc.stats.skipped)); failures++; continue; }
  let ecxDiff = 0, edxDiff = 0;
  for (let it = 0; it < ITER; it++) {
    const c = genCase(name);
    const regs = { eax: ri(0x7fffffff), ecx: ri(0x7fffffff), edx: ri(0x7fffffff), ebx: ri(0x7fffffff), ebp: ri(0x7fffffff), esi: ri(0x7fffffff), edi: ri(0x7fffffff) };
    const ra = runOn(A, addr, c.data, c.args, regs);
    const rb2 = runOn({ cpu: accelCpu.cpu }, addr, c.data, c.args, regs);
    const ctx = name + ' #' + it + ' args=' + c.args.map((x) => '0x' + (x >>> 0).toString(16)).join(',');
    const ea = ra.err ? ra.err.constructor.name + ':' + ra.err.message : 'none';
    const eb = rb2.err ? rb2.err.constructor.name + ':' + rb2.err.message : 'none';
    if (ea !== eb) { failures++; fails[name]=(fails[name]||0)+1; if ((fails[name])<=2) console.log('ERR MISMATCH', ctx, '\n  interp:', ea, '\n  accel :', eb); continue; }
    // 比對 callee-saved（ebx=3 esi=6 edi=7 ebp=5）、esp、eax；記憶體
    const keys = [0, 3, 4, 5, 6, 7];
    for (const k of keys) if (ra.S[k] !== rb2.S[k]) { failures++; fails[name]=(fails[name]||0)+1; if ((fails[name])<=2) console.log('REG MISMATCH', ctx, 'reg', k, ra.S[k].toString(16), rb2.S[k].toString(16)); break; }
    if (ra.S[1] !== rb2.S[1]) ecxDiff++;
    if (ra.S[2] !== rb2.S[2]) edxDiff++;
    if (!ra.err) { if (ra.edge.length !== rb2.edge.length || ra.edge.some((v, i) => v !== rb2.edge[i])) { failures++; fails[name] = (fails[name] || 0) + 1; if (fails[name] <= 2) console.log("EDGE MISMATCH", ctx); }
      for (let i = 0; i < DATA_LEN; i++) if (ra.mem[i] !== rb2.mem[i]) { failures++; fails[name]=(fails[name]||0)+1; if ((fails[name])<=2) console.log('MEM MISMATCH', ctx, 'at', (DATA + i).toString(16)); break; } }
  }
  const st = acc.stats;
  report[name] = { fails: fails[name]||0, hits: st.hits[name], declines: st.declines[name], ecxDiff, edxDiff };
  console.log(name, 'hits', st.hits[name], 'declines', st.declines[name], 'ecx不同', ecxDiff, 'edx不同', edxDiff);
}
console.log(JSON.stringify(report));
if (failures) { console.log('FAIL 不一致 ' + failures); process.exit(1); }
console.log('accel diff ok (' + ITER + ' per function)');
