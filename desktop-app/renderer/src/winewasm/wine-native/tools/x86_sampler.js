// x86 區塊取樣器（量測用，不改行為）：在 vm 沙箱裡跑打包後的 Worker（與網頁版同一份），量測：
//   1. CPU 時間與宿主時間：runSlice 內（客體在跑）與外（輪詢、等待、事件迴圈）分開計。
//   2. 直譯指令數（cpu.stats.interp，精確）與每秒指令數（＝ interp／runSlice 內時間）。
//   3. 逐進入點（eip）的派送次數與時間，區分 JIT（編譯區塊）與直譯；附模組＋偏移，依時間排序。
//   4. 宿主長間隔（超過 GAP_MS 沒有派送）依起點 eip＋eax 歸類（eax＝系統呼叫號，int 0x2e 時）。
//   5. JIT 逃脫（escape）統計與編譯次數（cpu.stats、cpu.escInfo）。
//   6. 熱點直方圖（完整模式）：分兩段「選項前／選項後」，依（模組，最近匯出函式名）彙總前 20 名與佔比。
//      分段點＝第一個 SAMPLER_SPLIT_VK（預設 13＝Enter）按下注入的時刻（在客體實際收到時記錄）。
//
// 掛鉤：x86_subset.js 建構子會呼叫全域 __wineX86Probe（有才呼叫），把新 CPU 交給我們。
//   輕量模式（SAMPLER_LITE=1）：只包 cpu.runSlice（每切片一次，額外成本很小），做 1、2、5。
//   完整模式（預設）：另包 cpu.blocks.get（每次派送一次），做 3、4、6；成本較高，時間會被放大。
// 時間歸屬（完整模式）：兩次派送之間的時間算在前一個進入點上；超過 GAP_MS 的間隔算成宿主長間隔。
//
// 長跑（SAMPLER_SECS 以上）：客體同步迴圈裡 setTimeout 不會觸發，所以結束判斷改在每個 runSlice 返回後
//   用 Date.now() 檢查牆鐘；每 20 秒把部分統計寫到 <輸出 json>.partial.json。setTimeout 仍保留為後備。
//   若客體整段都卡在單一 runSlice 內，兩者都不會觸發（這是已知限制）。
//
// 用法：node tools/x86_sampler.js <worker.js 打包檔> <assets 目錄（含 wine/）> <exe> <秒數> <輸出 json>
//   worker.js 須由目前的原始碼建出：node tools/build_web_runtime.js <輸出檔>
//   建議：NODE_OPTIONS=--max-old-space-size=4096，並以 timeout 包住，於背景執行。
//   固定情境：/work50 下 50 個檔案，notepad 的 Alt、F、A 開另存新檔（與 Save As 慢速重現相同）。
//   環境變數：SAMPLER_LITE=1 輕量模式；SAMPLER_JIT=1 假設開啟翻譯器（與 linux_abi.js 的設定相同；
//   Wine 執行期目前沒有開 JIT，這個開關只用來量「開了會怎樣」）；SAMPLER_FULL=<檔> 另存完整進入點表；
//   SAMPLER_SCRIPT 完全取代預設按鍵；SAMPLER_SPLIT_VK=<vk> 分段用按鍵（預設 13）。
//   SAMPLER_INPUT_SCRIPT=[{at,label,ev},…]（§2.158 實玩驗證）：通用輸入，ev 同 worker
//   input（key/move/ldown/lup/rdown/rup/wheel/char）；ev={t:'shot',label} 只截圖不送客體，
//   需 SAMPLER_PNG=<前綴>，存 <前綴>-<label>_<hwnd>.png。結果含 inputEvents/shots/
//   frameStats（含逐幀秒數）/cdAudio（queue PCM bytes/RMS/peak/nonzero）。
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { loadWineAssets } = require('../web/assets_loader.js');
const GD = require('../guest_debug.js');
const { ldrModules } = GD;

const GAP_MS = 200;          // 超過這個間隔沒有派送，視為宿主時間（完整模式）
const TOP_N = 25;
const HOT_N = 20;            // 熱點直方圖每段取前 N 名
const DUMP_EVERY_MS = 20000; // 部分統計的寫檔間隔（牆鐘）

(async () => {
  const [, , workerJs, assetDir, exePath, secs, outJson] = process.argv;
  if (!workerJs || !outJson) { console.error('用法：node tools/x86_sampler.js <worker.js> <assets> <exe> <秒數> <輸出 json>'); process.exit(2); }
  const t0 = Date.now(); const at = () => (Date.now() - t0) / 1000;
  const deadlineMs = +secs * 1000;
  const loadPhases = {};   // 前置時間分段（§2.103）：assets 載入／worker eval／appFiles／run 訊息時刻；firstSliceAt 減 runMsgAt＝runConsole 設定＋wasm instantiate＋prefix 初始化到第一個客體切片
  const assets = await loadWineAssets((rel) => Promise.resolve(new Uint8Array(fs.readFileSync(path.join(assetDir, 'wine', rel)))));
  loadPhases.assetsMs = Math.round(at() * 1000);
  const exe = new Uint8Array(fs.readFileSync(exePath));

  const lite = !!process.env.SAMPLER_LITE;
  const jitOn = !!process.env.SAMPLER_JIT && process.env.SAMPLER_JIT !== '0';
// SAMPLER_JIT_EXCLUDE="400000-6a1000,15000000-1503d000" hex ranges: entries
// inside are never JIT-compiled (factory throws -> tryCompile blacklists
// the eip -> interpreter). Diagnostic A/B for suspected JIT mistranslation
// in a specific module (Diablo stripes, HANDOFF 2.130/2.131).
const jitExclude = (process.env.SAMPLER_JIT_EXCLUDE || '').split(',').filter(Boolean).map((r) => {
  const [a, b] = r.split('-'); return [parseInt(a, 16) >>> 0, parseInt(b, 16) >>> 0];
});
  const J = jitOn ? require('../../x86_jit.js') : null;
  const SPLIT_VK = +(process.env.SAMPLER_SPLIT_VK || 13);
  // SAMPLER_SPLIT_LABEL=<label>（§2.159）：INPUT_SCRIPT 有多個同 vk 按鍵時，只在該 label 注入時分段
  const SPLIT_LABEL = process.env.SAMPLER_SPLIT_LABEL || null;
  // SAMPLER_CALLS=JSON（例：{"spec":"user32.dll!mouse_event","nargs":4,"limit":200,"dedupe":true,"bt":6}）：API 呼叫追蹤（完整模式；記錄在 res.calls）
  // SAMPLER_CALLS 也可為陣列 [{spec,nargs,limit,bt},...]：一輪同時追多個 API（§2.138）
  const CALLS_RAW = process.env.SAMPLER_CALLS ? JSON.parse(process.env.SAMPLER_CALLS) : null;
  const CALL_LIST = CALLS_RAW ? (Array.isArray(CALLS_RAW) ? CALLS_RAW : [CALLS_RAW]) : [];
  const CALLS = CALL_LIST[0] || null;
  const callLines = []; let callAddr = null;
  const pendingRets = [];   // CALLS.retMem={arg,len}：呼叫返回時記錄 eax 與該參數指向的記憶體（看輸出結構用）
  // SAMPLER_CALLS.loopRva：每次進入點命中時快照「迴圈區塊派送次數」，用來算每次呼叫的迭代數（＝像素數）
  const LOOP_OFF = CALLS && CALLS.loopRva !== undefined ? parseInt(CALLS.loopRva, 16) : null; let loopTotal = 0; const loopSnap = [];
  // SAMPLER_BTAT=<hex>：每 2048 次派送到該位址時取 ebp 鏈回溯，統計呼叫鏈（取樣式，成本低）
  const BTAT = process.env.SAMPLER_BTAT ? parseInt(process.env.SAMPLER_BTAT, 16) : null; const btCount = new Map(); let btHits = 0;
  // SAMPLER_EIPTRACE=N：ring buffer 記錄最後 N 次派送（eip/esp/eax/ebp），crash 前呼叫鏈用（§2.108）
  const EIPTRACE_N = +(process.env.SAMPLER_EIPTRACE || 0); const eipTrace = new Array(Math.max(0, EIPTRACE_N)); let eipTraceHead = 0, eipTraceCount = 0;
  const traceSlice = (n) => { const k = Math.min(n, eipTraceCount), o = []; for (let i = k; i > 0; i--) o.push(eipTrace[(eipTraceHead - i + EIPTRACE_N * 2) % EIPTRACE_N]); return o; };
  // SAMPLER_WATCH=lo-hi（hex）：派送 eip 首次落入區間時快照 regs/stack/先前 trace（例如跳進 .data 執行）
  const WATCH = process.env.SAMPLER_WATCH ? process.env.SAMPLER_WATCH.split('-').map((x) => parseInt(x, 16)) : null; let watchHit = null;
  const callTrs = CALL_LIST.map((cfg) => ({ cfg, addr: null, tr: new GD.CallTracker(cfg.spec, cfg.nargs || 0, (s) => callLines.push(s), cfg) }));
  const callTr = callTrs.length ? callTrs[0].tr : null;

  // 分段：phases[0]＝分段前（選項前），phases[1]＝分段後（選項後）；完整模式才會有資料
  const phases = [new Map(), new Map()];   // eip → { jit, interp, ns }
  let phase = 0, splitAt = null;
  const gaps = new Map();          // 起點 "eip eax=…" → { n, ms }（完整模式）
  const sysByEax = new Map();      // 系統呼叫號（eax）→ {n, ms（含巢狀子呼叫）, exclMs（扣子呼叫）}
  // §2.232 長系統呼叫時間軸：SAMPLER_LONGSYS_MS=N（預設 0=關）記錄單次 >=N ms 的呼叫起訖秒/eax/excl/host/深度/堆疊參數，定位長幀在等什麼（town-entry stall）。
  const LONGSYS_MS = +(process.env.SAMPLER_LONGSYS_MS || 0); const longSys = [];
  // §2.233 系統呼叫時間桶：SAMPLER_SYSBUCKET_MS=N（預設 0=關）依呼叫起點把次數/exclMs 分桶，
  // 回答長幀窗內主執行緒在輪詢什麼（Peek/CallOneParam/GetProp）vs 等什麼（NtWait/Delay），
  // 與 frameStats 逐幀秒數對照即可算窗內 Peek 次數與 present（gui_frame）次數。
  const SYSBUCKET_MS = +(process.env.SAMPLER_SYSBUCKET_MS || 0); const sysBuckets = new Map();
  // §2.234 fade 步進事件追蹤：SAMPLER_FADE_TRACE=1（預設關）記錄 Delay/NtWait/AlertByThreadId/
  // palette 組呼叫的起訖秒/excl/深度/堆疊參數與 timeout int64（100ns，負=相對），
  // SAMPLER_FADE_TRACE_FROM=秒（預設 35）只記該秒後，拆每步 guest/coop/host 佔比。
  const FADE_TRACE = !!process.env.SAMPLER_FADE_TRACE;
  const FADE_FROM = +(process.env.SAMPLER_FADE_TRACE_FROM || 35);
  const FADE_EAX = new Set(['38', 'e9', 'e6', '1048', '1113', '1165', '116b', '10d4', '10bd']);
  const fadeEvents = [];
  // onInt 會巢狀重入：宿主 callback（WndProc 等）回到客體執行、再陷阱進來。
  // sysMs 只計最外層（真正的牆鐘占比）；sysInclMs 是舊的逐層加總（會重複計算，僅供對照）。
  let sysMs = 0, sysInclMs = 0, sysMaxDepth = 0;
  const sysStack = [];             // 每層 {childMs}：子系統呼叫的含巢狀時間總和
  // §2.279 SAMPLER_SLICELOG_MS=N：slice 邊界低擾動取樣（每 N ms 記 eip/模組/堆疊鏈/coop 狀態），
  // 定位 guest 純 spin 卡住（不進 syscall、EIPTRACE 逐派送 hook 會擾動時序壓掉 race）用；預設關。
  const CPUPROF = process.env.SAMPLER_CPUPROF ? process.env.SAMPLER_CPUPROF.split(',').map(Number) : null;
  let cpuProf = null, profMark = null;
  // 取樣時段前後的分派計數差（chain* 需 SAMPLER_CHAIN_STATS=1）
  const profCounters = (cpu) => ({ jitCalls: cpu.stats.jitCalls || 0, chainHit: cpu.S[118] >>> 0, chainMiss: cpu.S[119] >>> 0, chainDeep: cpu.S[120] >>> 0,
    compiled: cpu.stats.compiled || 0, compileMs: cpu.stats.compileMs || 0, interp: cpu.stats.interp || 0, validateCalls: cpu.stats.validateCalls || 0, chainPublish: cpu.stats.chainPublish || 0, jitInstr: cpu.S[31] >>> 0 });
  // SAMPLER_STATE=JSON（預設關；要配 SAMPLER_VCLOCK，否則兩段的時間不同）：即時存檔驗收（savestate.js）。
  //   {from, frames, save:"檔"}：滿 from 秒後的第一個可存檔點存檔，跑 frames 格（A 段），讀回，再跑同樣格數（B 段），逐格比雜湊並比最後的機器狀態。
  //   {from, frames, load:"檔", expect:"檔.json"}：另一個行程讀同一份檔，跑 frames 格和 A 段比。from 只是啟動完成後的任一點。
  const STATE = process.env.SAMPLER_STATE ? JSON.parse(process.env.SAMPLER_STATE) : null; let stateInfo = null, stFrames = null, stEips = 0;
  //   again:N（配 load）：讀檔後先跑 N 格，再從那裡做同行程的存、跑、讀、跑。用一份長遊戲的存檔查漏，不必每次從開場跑。
  //   mark:{from, save:"檔"}：滿 from 秒時順手多存一份，不比對。
  //   dump:N：兩段的前 N 格留原圖，不同的格報告差異像素數、範圍與各通道最大差。
  let stLoaded = false; const stRaw = { A: [], B: [] };
  const stKeep = (m) => { const l = stateInfo && stRaw[stateInfo.phase]; if (l && l.length < (STATE.dump || 0)) l.push({ src: m.hwnd, x: m.x, y: m.y, w: m.sw, h: m.sh, px: new Uint8Array(m.rgba).slice() }); };
  const stCmp = () => stRaw.A.map((a, i) => { const b = stRaw.B[i]; if (!b) return i + ' 無'; const head = i + ' ' + a.src + ' ' + [a.x, a.y, a.w, a.h] + (b.src !== a.src || b.w !== a.w || b.h !== a.h ? ' ≠ ' + b.src + ' ' + [b.x, b.y, b.w, b.h] : ''); if (a.px.length !== b.px.length) return head; let n = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, mx = [0, 0, 0, 0]; for (let p = 0; p < a.px.length; p += 4) { let d = 0; for (let c = 0; c < 4; c++) { const v = Math.abs(a.px[p + c] - b.px[p + c]); if (v) { d = 1; if (v > mx[c]) mx[c] = v; } } if (d) { n++; const q = p >> 2, x = q % a.w, y = (q / a.w) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } } return head + (n ? ' 不同 ' + n + ' 點 範圍 ' + [x0, y0, x1, y1] + ' 最大差 ' + mx : ' 相同'); });
  const stHash = (m) => { if (STATE.dump) stKeep(m); const h = require('crypto').createHash('sha1'); h.update([m.hwnd, m.x, m.y, m.w, m.h, m.sw, m.sh].join()); h.update(m.rgba); return h.digest('hex').slice(0, 16); };
  if (STATE && typeof OffscreenCanvas !== 'undefined') {
    let c2 = null;
    globalThis.__wineStateFrame = (cv) => {
      if (LS.frames) lsFrame();
      if (!stFrames) return; if (!c2 || c2.width !== cv.width || c2.height !== cv.height) c2 = new OffscreenCanvas(cv.width, cv.height);
      const g = c2.getContext('2d', { willReadFrequently: true }); g.globalCompositeOperation = 'copy'; g.drawImage(cv, 0, 0);
      stFrames.push(stHash({ hwnd: 'gpu', x: 0, y: 0, w: cv.width, h: cv.height, sw: cv.width, sh: cv.height, rgba: g.getImageData(0, 0, cv.width, cv.height).data }));
    };
  }
  const stDigest = (cpu, SS, unix) => {   // 客體與伺服端記憶體、暫存器（不含燃料、計數器、返回快取）
    const h = require('crypto').createHash('sha1'), u8 = new Uint8Array(cpu.buf); for (const [a, b] of SS.ranges(cpu, unix)) h.update(u8.subarray(a * 4096, b * 4096)); h.update(new Uint8Array(unix.srv.mem.buffer, 0, unix.srv.heapTop));
    const S = Array.from(cpu.S.subarray(0, 118)); for (const i of [12, 13, 14, 31]) S[i] = 0; h.update(S.join()); return h.digest('hex');
  };
  const stPages = (cpu, SS, unix) => {   // 每頁一個雜湊：換行程讀回時也能指出哪些頁不同
    const o = {}, go = (tag, buf, a, b) => { const u = new Uint32Array(buf, a * 4096, (b - a) * 1024); for (let p = a; p < b; p++) { let h = 0x811c9dc5 | 0, any = 0; for (let i = (p - a) * 1024, e = i + 1024; i < e; i++) { any |= u[i]; h = Math.imul(h ^ u[i], 0x01000193); h ^= h >>> 15; } if (any) o[tag + p.toString(16)] = h; } };
    for (const [a, b] of SS.ranges(cpu, unix)) go('', cpu.buf, a, b); go('s', unix.srv.mem.buffer, 0, unix.srv.heapTop >>> 12); return o;
  };
  //   clk:N：記下兩段各自前 N 次查虛擬時鐘的呼叫者，報告次數差異與第一個不同處的前後。兩段走岔時，先看是誰多查了時間。
  const clkIds = new Map(), clkNames = [], clkSeq = { A: [], B: [] };
  if (STATE && STATE.clk) {
    Error.stackTraceLimit = 14;
    globalThis.__wineClkLog = () => {
      const q = stateInfo && !stateInfo.done && clkSeq[stateInfo.phase]; if (!q || q.length >= STATE.clk) return;
      const k = new Error().stack.split('\n').slice(3, 9).map((l) => l.replace(/^\s*at /, '').replace(/\(?[^ (]*[\\/]([^\\/]+)\)?$/, '$1')).join(' < ');
      let id = clkIds.get(k); if (id === undefined) { clkIds.set(k, id = clkNames.length); clkNames.push(k); } q.push(id);
    };
  }
  //   disp:N：記下兩段各自前 N 次分派（位址、剩餘額度、是否翻譯碼、已翻譯數），報告第一個不同處的前後。
  const edOne = (cpu) => Object.defineProperty(cpu, '_edPrev', { get() { return undefined; }, set() { }, configurable: true });   // 借用 entryDiag 掛鉤時，只留「這次分派」那一次呼叫
  const dp = { A: null, B: null }, dpHook = (cpu) => {
    let cur = null, at2 = 0; const N = STATE.disp, mk = () => ({ n: 0, eip: new Uint32Array(N), fuel: new Int32Array(N), jit: new Uint8Array(N), comp: new Uint32Array(N) });
    const rec = { exec: 0, get n() { return 0; }, set n(v) { }, get jit() { return 0; }, set jit(v) { if (cur && at2 >= 0) cur.jit[at2] = 1; } };
    edOne(cpu); cpu.entryDiag = { set() { }, get(e) {

      cur = stateInfo && !stateInfo.done ? dp[stateInfo.phase] || (dp[stateInfo.phase] = mk()) : null; at2 = -1;
      if (cur && cur.n < N) { at2 = cur.n++; cur.eip[at2] = e; cur.fuel[at2] = cpu.S[14]; cur.comp[at2] = cpu.stats.compiled; } return rec;
    } };
  };
  const dpReport = () => {
    const { A, B } = dp, m = Math.min(A.n, B.n), ca = A.comp[0], cb = B.comp[0]; let i = 0; while (i < m && A.eip[i] === B.eip[i] && A.fuel[i] === B.fuel[i] && A.jit[i] === B.jit[i]) i++;
    const near = (q, c) => { const o = []; for (let k = Math.max(0, i - 8); k < Math.min(q.n, i + 6); k++) o.push(q.eip[k].toString(16) + ' 額度' + q.fuel[k] + (q.jit[k] ? ' 翻譯' : ' 直譯') + ' 已翻' + (q.comp[k] - c)); return o; };
    let same = 0; for (let k = 0; k < i; k++) if (A.eip[k] === A.eip[i]) same++; return { nA: A.n, nB: B.n, first: i, seenBefore: same, A: near(A, ca), B: near(B, cb) };
  };
  const clkReport = () => {
    const { A, B } = clkSeq, n = {}; for (const x of A) n[x] = (n[x] || 0) + 1; for (const x of B) n[x] = (n[x] || 0) - 1;
    let i = 0; while (i < A.length && A[i] === B[i]) i++; const near = (q) => q.slice(Math.max(0, i - 6), i + 10).map((x) => clkNames[x]);
    return { lenA: A.length, lenB: B.length, first: i, more: Object.entries(n).filter((e) => e[1]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 12).map(([k, v]) => v + '  ' + clkNames[k]), A: near(A), B: near(B) };
  };
  //   play:N（配 load）：讀檔後改回真實時鐘跑 N 秒就結束，不比對。long:M：這段期間最外層切片超過 M 毫秒的都記下來，拆成翻譯、系統呼叫、
  //   區塊第一次執行、其餘執行，並列出單次分派超過 4 毫秒的位址（含串接的後繼區塊）。從書籤查「頓一下」用。
  //   lite:1：不掛分派掛鉤（新舊比較用，不加負擔），只報切片長度與格間隔。
  //   seg:S：每 S 秒印一行 SEG（格間隔、長切片、時間花在哪、最花時間的系統呼叫）。replay:[秒,…]：第一段跑完後在同一行程重讀同一份存檔再跑，每個數字一段；
  //   讀檔會卸下已裝上的區塊，但編好的模組留在翻譯快取，重跑時只需重新裝上。
  const LS = { on: false, cur: null, all: [], n: 0, t: 0, last: 0, lastEip: 0, lastF: null, lastFirst: false, compile: 0, pass: 1, next: false, seg: null, segs: [], seen: new WeakSet(), hist: { 5: 0, 10: 0, 20: 0, 50: 0, 100: 0 } };
  const lsFrame = () => { const t = performance.now(), l = LS.frames; if (!l.length || t - l[l.length - 1] > 2) l.push(t); };   // 同一格分幾塊送的算一次
  const lsMark = (cpu, e) => {   // 每次分派：把上一次分派到現在的時間記到它頭上
    const t = performance.now(), c = LS.cur; if (c) {
      const d = t - LS.t, comp = LS.compile - c.c1, sys = sysMs - c.s1, own = d - comp - sys; c.disp++;
      if (LS.lastF) { if (LS.lastFirst) { c.first += own; c.firstN++; } else c.exec += own; } else c.interp += own;
      if (d > 4 && c.big.length < 40) c.big.push([LS.lastEip.toString(16), +d.toFixed(1), '翻譯' + comp.toFixed(1), '系統' + sys.toFixed(1), (LS.lastF ? '翻譯碼' + (LS.lastFirst ? '首次' : '') : '直譯') + own.toFixed(1), e.toString(16)].join(' '));
      c.c1 = LS.compile; c.s1 = sysMs;
    }
    const f = cpu.blocks.get(e) || null; LS.t = t; LS.lastEip = e >>> 0; LS.lastF = f; LS.lastFirst = !!f && !LS.seen.has(f); if (LS.lastFirst) LS.seen.add(f);
  };
  const lsNewSeg = (cpu, i) => ({ i, busy: 0, slices: 0, first: 0, firstN: 0, compile: 0, sys: 0, exec: 0, interp: 0, disp: 0, long: { n50: 0, n100: 0, ms: 0, first: 0, compile: 0, sys: 0, exec: 0, interp: 0, max: 0 }, n0: cpu.stats.compiled, sys0: new Map([...sysByEax].map(([k, v]) => [k, [v.n, v.exclMs]])) });
  const lsSegEnd = (cpu, to) => {
    const g = LS.seg, S = STATE.seg, a = LS.t0p + g.i * S * 1000, b = Math.min(LS.t0p + (g.i + 1) * S * 1000, to), fr = LS.frames, gap = []; for (let i = 1; i < fr.length; i++) if (fr[i] >= a && fr[i] < b) gap.push(fr[i] - fr[i - 1]);
    gap.sort((x, y) => x - y); const q = (p) => (gap.length ? +gap[Math.min(gap.length - 1, Math.floor(p * gap.length))].toFixed(1) : null), z = (x) => Math.round(x), o = g.long;
    const top = [...sysByEax].map(([k, v]) => { const w = g.sys0.get(k) || [0, 0]; return [(sysNames && sysNames[k]) || k, v.n - w[0], z(v.exclMs - w[1])]; }).sort((x, y) => y[2] - x[2]).slice(0, 7);
    console.error('SEG ' + JSON.stringify({ pass: LS.pass, from: g.i * S, sec: +((b - a) / 1000).toFixed(1), frames: gap.length, avgMs: +(gap.reduce((x, y) => x + y, 0) / Math.max(1, gap.length)).toFixed(1), p50: q(0.5), p95: q(0.95), max: q(1), slices: g.slices, disp: g.disp, busy: z(g.busy), idle: z(b - a - g.busy), first: z(g.first), firstN: g.firstN, compile: z(g.compile), compiled: cpu.stats.compiled - g.n0, sys: z(g.sys), exec: z(g.exec), interp: z(g.interp),
      long: { n50: o.n50, n100: o.n100, max: z(o.max), ms: z(o.ms), first: z(o.first), compile: z(o.compile), sys: z(o.sys), exec: z(o.exec), interp: z(o.interp) }, top }));
  };
  const sysNames = { 42415253: '畫圖', 56415253: '頂點', 50415253: '呈現', 59415253: '同步' };
  const lsPassStart = (cpu) => { LS.t0 = at(); LS.t0p = performance.now(); LS.frames = []; LS.all = []; LS.n = 0; for (const k in LS.hist) LS.hist[k] = 0; LS.seg = STATE.seg ? lsNewSeg(cpu, 0) : null; };
  const lsHook = (cpu) => {
    LS.on = true; lsPassStart(cpu); stateInfo = { done: true }; if (STATE.lite) return;
    const rec = { exec: 0, n: 0, jit: 0 }; const tc = cpu.tryCompile; edOne(cpu);
    cpu.tryCompile = function (...a) { const t = performance.now(); try { return tc.apply(this, a); } finally { LS.compile += performance.now() - t; } };
    cpu.entryDiag = { set() { }, get(e) { lsMark(cpu, e); return rec; } };
      };
  const lsBegin = (cpu, eip) => { LS.cur = { at: +(at() - LS.t0).toFixed(3), from: eip >>> 0, c1: LS.compile, s1: sysMs, c0: LS.compile, s0: sysMs, first: 0, firstN: 0, exec: 0, interp: 0, disp: 0, big: [], n0: cpu.stats.compiled, j0: cpu.stats.jitCalls, i0: cpu.stats.interp, k0: cpu.S[31] }; LS.t = performance.now(); LS.lastF = null; LS.lastEip = eip >>> 0; LS.b = LS.t; };
  const lsEnd = (cpu, eip) => {
    const ms = performance.now() - LS.b, c = LS.cur; if (!STATE.lite) lsMark(cpu, eip); LS.cur = null; LS.n++; for (const k in LS.hist) if (ms >= +k) LS.hist[k]++;
    if (LS.next) return;   // 等可以讀檔的時機，這段不計
    if (LS.seg) {
      const now = performance.now(), g = LS.seg, y = { ms, compile: LS.compile - c.c0, sys: sysMs - c.s0, first: c.first, exec: c.exec, interp: c.interp };
      g.busy += ms; g.slices++; g.firstN += c.firstN; g.disp += c.disp; for (const k of ['first', 'compile', 'sys', 'exec', 'interp']) g[k] += y[k];
      if (ms > 50) { const o = g.long; o.n50++; if (ms > 100) o.n100++; if (ms > o.max) o.max = ms; for (const k in y) o[k] += y[k]; }
      const i = Math.floor((now - LS.t0p) / 1000 / STATE.seg); if (i > g.i) { lsSegEnd(cpu, now); LS.seg = lsNewSeg(cpu, i); }
    }
    if (ms >= (STATE.long || 20)) LS.all.push({ at: c.at, ms: +ms.toFixed(1), from: c.from.toString(16), to: (eip >>> 0).toString(16), compile: +(LS.compile - c.c0).toFixed(1), nCompile: cpu.stats.compiled - c.n0, sys: +(sysMs - c.s0).toFixed(1), first: +c.first.toFixed(1), firstN: c.firstN, exec: +c.exec.toFixed(1), interp: +c.interp.toFixed(1), disp: c.disp, jitCalls: cpu.stats.jitCalls - c.j0, interpN: cpu.stats.interp - c.i0, jitInstr: cpu.countJitInstr ? (cpu.S[31] - c.k0) >>> 0 : undefined, big: c.big });
    if (at() - LS.t0 > (LS.pass === 1 ? STATE.play : STATE.replay[LS.pass - 2])) {
      const gap = LS.frames.slice(1).map((t, i) => t - LS.frames[i]).sort((a, b) => a - b), q = (p) => (gap.length ? +gap[Math.min(gap.length - 1, Math.floor(p * gap.length))].toFixed(1) : null);
      console.error('FRAMES ' + JSON.stringify({ sec: STATE.play, frames: LS.frames.length, avgMs: +(gap.reduce((a, b) => a + b, 0) / Math.max(1, gap.length)).toFixed(2), p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1), over50: gap.filter((x) => x > 50).length, over100: gap.filter((x) => x > 100).length, interp: cpu.stats.interp, compiled: cpu.stats.compiled, compileMs: cpu.stats.compileMs }));
      const sum = {}; for (const x of LS.all) for (const k of ['ms', 'compile', 'sys', 'first', 'exec', 'interp']) sum[k] = +((sum[k] || 0) + x[k]).toFixed(1);
      console.error('LONG ' + JSON.stringify({ sec: STATE.play, slices: LS.n, atLeastMs: LS.hist, count: LS.all.length, sum, warm: globalThis.__faModWarm && globalThis.__faModWarm.stats })); for (const x of LS.all) console.error('LS ' + JSON.stringify(x));
      if (STATE.replay && LS.pass <= STATE.replay.length) { LS.next = true; return; } cpu.entryDiag = null; finish('play');
    }
  };
  const stTick = (cpu, r) => {
    if (STATE.play) {
      if (LS.on && LS.next && !cpu.saveReady()) {
        const e = cpu.saveState.load(cpu, cpu.saveState.fromBytes(new Uint8Array(fs.readFileSync(STATE.load)))); if (globalThis.__wineVclock) globalThis.__wineVclock.real();
        LS.next = false; LS.pass++; lsPassStart(cpu); console.error('PASS ' + LS.pass + ' 讀檔重播，已編 ' + cpu.stats.compiled); return Object.assign({}, r, { eip: e });
      }
      if (LS.on || !cpu.saveState || at() < (STATE.from || 0) || cpu.saveReady()) return r;
      const eip = cpu.saveState.load(cpu, cpu.saveState.fromBytes(new Uint8Array(fs.readFileSync(STATE.load)))); if (globalThis.__wineVclock) globalThis.__wineVclock.real(); lsHook(cpu); return Object.assign({}, r, { eip });
    }
    if (STATE.mark && !stTick.marked && cpu.saveState && at() >= STATE.mark.from && !cpu.saveReady() && !cpu.saveState.blocked(cpu)) {   // 途中多存一份書籤，存完照原來的時鐘接著跑
      stTick.marked = true; const V = globalThis.__wineVclock, v = V && V.get(); if (V) V.start();
      const b = cpu.saveState.toBytes(cpu.saveState.save(cpu, r.eip)); if (V && !v[3]) V.set(v); fs.writeFileSync(STATE.mark.save, b);
      console.error('STATE 書籤 ' + at().toFixed(2) + ' 秒，' + b.length + ' 位元組'); return r;
    }
    if (STATE.load && STATE.again !== undefined && !stateInfo) {
      if (!cpu.saveState || at() < (STATE.from || 0) || cpu.saveReady()) return r;
      if (!stLoaded) { stLoaded = true; stFrames = []; return Object.assign({}, r, { eip: cpu.saveState.load(cpu, cpu.saveState.fromBytes(new Uint8Array(fs.readFileSync(STATE.load)))) }); }
      if (stFrames && stFrames.length < STATE.again) return r; stFrames = null;
    }
    if (STATE.disp && !cpu.entryDiag && !dp.A) dpHook(cpu);
    if (!cpu.saveState || (stateInfo && stateInfo.done) || at() < (STATE.from || 0) || cpu.saveReady()) return r;
    const SS = cpu.saveState, unix = cpu.wineHost(), T = () => performance.now();
    if (!stateInfo) {
      if (!STATE.load || stLoaded) { const why = SS.blocked && SS.blocked(cpu); if (why) { if (why !== stTick.why) console.error('STATE 等待可存：' + why + ' @' + at().toFixed(1)); stTick.why = why; return r; } }
      stateInfo = { at: +at().toFixed(2) }; const t = T();
      if (STATE.load && !stLoaded) {
        const snap = SS.fromBytes(new Uint8Array(fs.readFileSync(STATE.load))); stateInfo.readMs = Math.round(T() - t); const t1 = T(); r = Object.assign({}, r, { eip: SS.load(cpu, snap) });
        stateInfo.loadMs = Math.round(T() - t1); stateInfo.expect = JSON.parse(fs.readFileSync(STATE.expect, 'utf8')); stateInfo.phase = 'B';
      } else {
        globalThis.__wineVclock.start(); const snap = SS.save(cpu, r.eip); stateInfo.saveMs = Math.round(T() - t); stateInfo.snap = snap; stateInfo.phase = 'A';
        Object.assign(stateInfo, { guestMB: +(snap.guest.data.length / 1048576).toFixed(1), srvMB: +(snap.srv.data.length / 1048576).toFixed(1), blobMB: +(snap.blobs.reduce((n, b) => n + b.length, 0) / 1048576).toFixed(1), nodes: snap.graph.nodes.length });
      }
      stFrames = []; stEips = 0; return r;
    }
    stEips++; if (stFrames.length < (STATE.frames || 300)) return r;
    const seg = { frames: stFrames, slices: stEips, eip: r.eip >>> 0, digest: stDigest(cpu, SS, unix), pages: stPages(cpu, SS, unix) }; stFrames = null;
    if (STATE.diff) {   // 逐位元組找出兩段最後狀態不同的地方
      const now = { g: new Uint8Array(cpu.buf, 0, cpu.cacheBase), s: new Uint8Array(unix.srv.mem.buffer, 0, unix.srv.heapTop), r: new Uint8Array(cpu.buf, cpu.stateBase, 118 * 4), list: SS.ranges(cpu, unix) };
      if (stateInfo.phase === 'A') stateInfo.snapA = { list: now.list, g: now.list.map(([a, b]) => now.g.slice(a * 4096, b * 4096)), s: now.s.slice(), r: now.r.slice() };
      else {
        const A = stateInfo.snapA, out = [], cmp = (tag, x, y, base) => { for (let i = 0; i < Math.max(x.length, y.length) && out.length < 60; i++) if (x[i] !== y[i]) { let e = i; while (e + 1 < x.length && e - i < 64 && (x[e + 1] !== y[e + 1] || x[e + 2] !== y[e + 2])) e++; out.push(tag + ' 0x' + (base + i).toString(16) + ' A=' + Buffer.from(x.subarray(i, i + 12)).toString('hex') + ' B=' + Buffer.from(y.subarray(i, i + 12)).toString('hex') + ' 長' + (e - i + 1)); i = e; } };
        if (JSON.stringify(A.list) !== JSON.stringify(now.list)) out.push('範圍不同 ' + JSON.stringify(A.list) + ' ' + JSON.stringify(now.list));
        A.list.forEach(([a, b], k) => cmp('客體', A.g[k], now.g.subarray(a * 4096, b * 4096), a * 4096)); cmp('伺服端', A.s, now.s, 0); cmp('暫存器', A.r, now.r, 0); stateInfo.diffs = out;
      }
      if (stateInfo.phase === 'B') delete stateInfo.snapA;
    }
    if (stateInfo.phase === 'A') {
      stateInfo.expect = seg; const t = T(), bytes = SS.toBytes(stateInfo.snap); stateInfo.fileMB = +(bytes.length / 1048576).toFixed(1);
      if (STATE.save) { fs.writeFileSync(STATE.save, bytes); fs.writeFileSync(STATE.save + '.json', JSON.stringify(seg)); } stateInfo.packMs = Math.round(T() - t);
      const t1 = T(); r = Object.assign({}, r, { eip: SS.load(cpu, SS.fromBytes(bytes)) }); stateInfo.loadMs = Math.round(T() - t1); delete stateInfo.snap; stateInfo.phase = 'B'; stFrames = []; stEips = 0; return r;
    }
    const a = stateInfo.expect, b = seg; let k = 0; while (k < a.frames.length && a.frames[k] === b.frames[k]) k++;
    Object.assign(stateInfo, { done: true, framesA: a.frames.length, framesB: b.frames.length, distinct: new Set(a.frames).size, matchAny: b.frames.filter((x) => a.frames.includes(x)).length, around: k < a.frames.length ? [a.frames.slice(k, k + 4), b.frames.slice(k, k + 4)] : undefined, sameFrames: k, slicesA: a.slices, slicesB: b.slices, sameState: a.digest === b.digest, sameEip: a.eip === b.eip, ok: k === a.frames.length && k === b.frames.length && a.digest === b.digest });
    if (a.pages) { const d = [...new Set([...Object.keys(a.pages), ...Object.keys(b.pages)])].filter((p) => a.pages[p] !== b.pages[p]); stateInfo.diffPages = d.length; stateInfo.diffPageList = d.slice(0, 60).join(' '); }
    if (STATE.dump) stateInfo.cmp = stCmp();
    if (STATE.disp) { cpu.entryDiag = null; stateInfo.done = true; } if (STATE.disp) console.error('DISP ' + JSON.stringify(dpReport(), null, 1));
    if (STATE.clk) console.error('CLK ' + JSON.stringify(clkReport(), null, 1));
    delete stateInfo.expect; console.error('STATE ' + JSON.stringify(stateInfo)); if (STATE.end !== false) finish('state'); return r;
  };
  // SAMPLER_REC=JSON {from, traps, file, mem, ms}（預設關）：滿 from 秒後的第一個可存檔點開始呼叫錄製（call_rec.js），錄滿 traps 次呼叫或 ms 毫秒就寫檔。
  // mem 'diff' 每次呼叫都掃記憶體，遊戲會慢很多：配合 SAMPLER_SLOWCLOCK=<同一秒>,<倍數> 讓客體時間跟著慢。SAMPLER_REC_END=1：寫完就結束整輪。
  const REC = process.env.SAMPLER_REC ? JSON.parse(process.env.SAMPLER_REC) : null; let recState = null, recInfo = null, recT0 = 0;
  const recTick = (cpu) => {
    if (recInfo || recState || !cpu.wineHost || at() < (REC.from || 0) || cpu.saveReady()) return;
    const CR = require('../call_rec.js');
    if (!recState) { recT0 = performance.now(); if (REC.nosnap) cpu.mirrorSnap = false; if (REC.clean) { cpu.flushCache('rec'); for (const k of ['dcache', 'scanCache', 'badEips', 'deferUntil', 'compileCount', 'branchProfile', 'indirectProfile']) if (cpu[k]) cpu[k].clear(); if (REC.clean === 'fpu') { cpu.fpuMirrorOut(); cpu.fpu = null; cpu._mirrorSnap = null; } } recState = CR.start(cpu, { mem: REC.mem, guestMem: REC.guestMem, maxTraps: REC.traps || 2000, yieldMs: REC.yieldMs, names: (n) => cpu.sysName(n), tick: recStop }); }
  };
  const recStop = () => {
    const CR = require('../call_rec.js');
    if (!recState.stats.full && performance.now() - recT0 < (REC.ms || 60000)) return;
    const buf = recState.stop(); fs.writeFileSync(REC.file, buf);
    recInfo = Object.assign({ file: REC.file, bytes: buf.length, endSec: +at().toFixed(2) }, CR.unpack(buf).meta.stats);
    console.error('REC ' + JSON.stringify(recInfo)); if (process.env.SAMPLER_REC_END) finish('rec');
  };
  const toolTick = (cpu, r) => {
    if (savePts && !stateInfo) savePts.note(cpu, r);
    if (STATE && r.reason === 'budget') r = stTick(cpu, r);
    if (REC && r.reason === 'budget') recTick(cpu);
    return r;
  };
  // SAMPLER_SAVEPTS=<起秒>（預設關）：可存檔點統計。可存檔點＝最外層切片以額度用完返回，且 cpu.saveReady()（m0_run.js）回 null：
  // 沒有進行中的系統呼叫／回呼、協作執行緒不在執行、伺服端請求與回覆都已收完。記每秒次數、相鄰兩點的間隔、最長的 20 段與當時最後一個系統呼叫。
  const savePts = process.env.SAMPLER_SAVEPTS === undefined ? null : (() => {
    const from = +process.env.SAMPLER_SAVEPTS || 0, o = { from, n: 0, notReady: {}, longest: [], hist: {}, first: null, last: null };
    let prev = null;
    return { o, note(cpu, r) {
      if (r.reason !== 'budget' || at() < from) return;
      const why = cpu.saveReady ? cpu.saveReady() : 'cpu.saveReady 不存在（執行包太舊）';
      if (why) { o.notReady[why] = (o.notReady[why] || 0) + 1; return; }
      const t = at() * 1000; o.n++; if (o.first === null) o.first = +t.toFixed(1); o.last = +t.toFixed(1);
      if (prev !== null) {
        const g = t - prev, b = g < 1 ? '<1' : g < 5 ? '<5' : g < 20 ? '<20' : g < 50 ? '<50' : g < 100 ? '<100' : g < 250 ? '<250' : g < 1000 ? '<1000' : '>=1000';
        o.hist[b] = (o.hist[b] || 0) + 1;
        if (o.longest.length < 20 || g > o.longest[o.longest.length - 1].ms) {
          o.longest.push({ ms: +g.toFixed(1), endSec: +(t / 1000).toFixed(2), sys: globalThis.__mainLastSys || null });
          o.longest.sort((x, y) => y.ms - x.ms); if (o.longest.length > 20) o.longest.length = 20;
        }
      }
      prev = at() * 1000;
    } };
  })();
  const SLICELOG_MS = +(process.env.SAMPLER_SLICELOG_MS || 0);
  const SLICELOG_FROM = +(process.env.SAMPLER_SLICELOG_FROM || 0), SLICELOG_MAX = +(process.env.SAMPLER_SLICELOG_MAX || 400);   // 只密集取某段時間
  const sliceLog = []; let sliceLogNext = 0;
  let stuck = null;   // DeadlineError 時的現場（stuckInfo）
  // 卡住現場：eip 與所在模組、堆疊上的返回位址鏈，以及等待中的伺服端請求（索引→名稱，名稱表 tools/wine10_req_names.json，由 wine-10.0 server/protocol.def 產生）
  const REQ_NAMES = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'wine10_req_names.json'), 'utf8')).names; } catch (_) { return []; } })();
  function stuckInfo(cpu, e) {
    const mods = ldrModules(cpu), eip = (cpu.lastEip >>> 0);
    const chain = GD.scanStack(cpu, { esp: cpu.S[4] >>> 0, words: 512, max: 8 }).map((f) => GD.describeFrame(cpu, mods, f));
    const rq = e.lastReqCode;
    return { message: e.message, eip: '0x' + eip.toString(16), at: GD.describeAddr ? GD.describeAddr(mods, eip) : null,
      esp: '0x' + (cpu.S[4] >>> 0).toString(16), chain, lastReqCode: rq === undefined ? null : rq, lastReqName: rq === undefined ? null : (REQ_NAMES[rq] || '?'),
      pipeFd: e.pipeFd === undefined ? null : e.pipeFd, interp: cpu.stats ? cpu.stats.interp : null };
  }
  let cpuRef = null, inSliceMs = 0, sliceCalls = 0, nDispatch = 0, gapNs = 0;
  // runSlice 同樣巢狀重入（callback 客體執行走新的切片）：inSliceMs 只計最外層，
  // 否則 inRunSliceSec 會大於牆鐘、outRunSliceSec 為負（npp59-61：66s vs 牆鐘 50s）。
  let sliceDepth = 0, sliceMaxDepth = 0, sliceInclMs = 0, outerSliceStart = null;
  let probeCount = 0, firstSliceAt = null;   // probeCount＝建過幾個 CPU（只追第一個）；firstSliceAt 分開資產載入與客體執行
  let cur = null, curKey = '', tCur = 0;   // cur＝上一個派送的 entry 物件
  let done = false, end = null;
  let tcFlushSync = null, tcPutStats = null;   // §2.458 sampler tcache async put（finish 前 sync drain 殘量）
  let nextDump = Date.now() + DUMP_EVERY_MS;
  // 行程記憶體峰值（MB）：翻譯器吃太多記憶體本身就會拖慢，速度要和記憶體一起看。
  const memPeak = { rssMB: 0, heapMB: 0, bufMB: 0, endRssMB: 0 }; let memNext = 0;
  const sampleMem = () => { memNext = Date.now() + 1000; const m = process.memoryUsage(), mb = (v) => Math.round(v / 1048576);
    memPeak.rssMB = Math.max(memPeak.rssMB, mb(m.rss)); memPeak.heapMB = Math.max(memPeak.heapMB, mb(m.heapUsed)); memPeak.bufMB = Math.max(memPeak.bufMB, mb(m.arrayBuffers)); memPeak.endRssMB = mb(m.rss); };

  // 第一次切片時才設定翻譯器（建構子之後才設：建構子會覆寫 jitFactory／table）
  const arm = (cpu) => {
    if (!jitOn) return;
    if (!cpu.jit) {
      cpu.jit = true; cpu.threshold = +(process.env.SAMPLER_THRESHOLD || 50);   // §2.274 threshold A/B
      if (!cpu.table) cpu.table = new WebAssembly.Table({ element: 'anyfunc', initial: 64 });
      cpu.jitFactory = J.makeFactory();
    }
    // The worker (m0_run) may already have armed JIT with its own factory
    // (opts.jit from the run message); wrap whatever factory is present so
    // SAMPLER_JIT_EXCLUDE actually applies. Wrap once, at first slice.
    if (jitExclude.length && !cpu.jitExcludeWrapped) {
      cpu.jitExcludeWrapped = true;
      const realFactory = cpu.jitFactory || J.makeFactory();
      cpu.jitFactory = (cpu2, eip) => {
        const e = eip >>> 0;
        for (const [a, b] of jitExclude) if (e >= a && e < b) throw new Error('jit excluded range');
        return realFactory(cpu2, eip);
      };
    }
  };

  // 系統呼叫（int 0x2e 等陷阱）的宿主時間：包住 onInt（每次陷阱一次，成本很小）。含宿主等待（例如 GetMessage 等輸入）。
  // exclMs＝本層時間扣掉子系統呼叫，仍含 callback 客體執行（WndProc 等未陷阱的部分）與宿主工作；
  // ms（含巢狀）只適合看「這個呼叫底下總共花多久」，排名要用 exclMs，否則外層呼叫永遠霸榜。
  // excl 再拆（§2.105）：cbMs＝callback 客體執行（巢狀 runSlice 扣子呼叫）、hostMs＝excl-cbMs（宿主工作＋等待）；
  // compileMs／interp 為 excl 口徑的差值（扣子呼叫），看編譯與直譯各佔多少。
  const wrapSys = (cpu) => {
    if (cpu.sysWrapped || !cpu.onInt) return;
    cpu.sysWrapped = true;
    if (globalThis.__wineVclock) {   // 翻譯與宿主繪圖自己的計時不可推動虛擬時鐘：次數隨快取命中而變，同一段程式跑兩次時間就會不同
      const V = globalThis.__wineVclock, hold = (f) => function (...a) { const v = V.get(); try { return f.apply(this, a); } finally { V.set(v); } };
      if (globalThis.__faPcmSink) globalThis.__faPcmSink = hold(globalThis.__faPcmSink);   // 送聲音給頁面也是：查幾次時間要看頁面回覆得多快
      cpu.tryCompile = hold(cpu.tryCompile); const inner = cpu.onInt, draw = hold(inner); cpu.onInt = (vec, c) => (vec === 0xfa ? draw : inner)(vec, c);
    }
    const oi = cpu.onInt;
    cpu.onInt = (vec, c) => {
      const t = performance.now(), k = (cpu.S[0] >>> 0).toString(16);
      const lsStart = (LONGSYS_MS || SYSBUCKET_MS || FADE_TRACE) ? at() : 0; let lsArgs = null;
      let fadeArgs = null, fadeTmo = null;
      if (FADE_TRACE && FADE_EAX.has(k) && lsStart >= FADE_FROM && fadeEvents.length < 60000) {
        try {
          const esp0 = cpu.S[4] >>> 0; fadeArgs = [];
          for (let i = 0; i < 8; i++) fadeArgs.push('0x' + (cpu.dv.getUint32(esp0 + i * 4, true) >>> 0).toString(16));
          const tp = k === '38' ? cpu.dv.getUint32(esp0 + 12, true)
            : k === 'e9' ? cpu.dv.getUint32(esp0 + 24, true)
            : k === 'e6' ? cpu.dv.getUint32(esp0 + 12, true) : 0;
          if (tp) fadeTmo = cpu.dv.getBigInt64(tp >>> 0, true).toString();
        } catch (_) { fadeArgs = null; }
      }
      if (LONGSYS_MS) { try { const esp0 = cpu.S[4] >>> 0; lsArgs = []; for (let i = 0; i < 8; i++) lsArgs.push('0x' + (cpu.dv.getUint32(esp0 + i * 4, true) >>> 0).toString(16)); } catch (_) { lsArgs = null; } }
      const frame = { childMs: 0, cbMs: 0, childCompileMs: 0, childInterp: 0, compile0: cpu.stats.compileMs, interp0: cpu.stats.interp };
      sysStack.push(frame);
      if (sysStack.length > sysMaxDepth) sysMaxDepth = sysStack.length;
      try { return oi(vec, c); } finally {
        const d = performance.now() - t;
        sysStack.pop();
        const parent = sysStack[sysStack.length - 1];
        const compileD = cpu.stats.compileMs - frame.compile0, interpD = cpu.stats.interp - frame.interp0;
        if (parent) { parent.childMs += d; parent.childCompileMs += compileD; parent.childInterp += interpD; } else sysMs += d;
        sysInclMs += d;
        const excl = Math.max(0, d - frame.childMs);
        const cbExcl = Math.min(excl, Math.max(0, frame.cbMs - frame.childMs));
        const s = sysByEax.get(k) || { n: 0, ms: 0, exclMs: 0, cbMs: 0, hostMs: 0, compileMs: 0, interp: 0 };
        s.n++; s.ms += d; s.exclMs += excl; s.cbMs += cbExcl; s.hostMs += excl - cbExcl;
        s.compileMs += Math.max(0, compileD - frame.childCompileMs);
        s.interp += Math.max(0, interpD - frame.childInterp);
        sysByEax.set(k, s);
        if (SYSBUCKET_MS) {
          const bi = Math.floor(lsStart * 1000 / SYSBUCKET_MS);
          let bk = sysBuckets.get(bi);
          if (!bk) { bk = { t: +(bi * SYSBUCKET_MS / 1000).toFixed(3), n: {}, exclMs: {} }; sysBuckets.set(bi, bk); }
          bk.n[k] = (bk.n[k] || 0) + 1;
          bk.exclMs[k] = +(((bk.exclMs[k] || 0) + excl)).toFixed(1);
        }
        if (fadeArgs) fadeEvents.push({ t0: +lsStart.toFixed(3), t1: +at().toFixed(3), eax: '0x' + k, ms: +d.toFixed(1), exclMs: +excl.toFixed(1), depth: sysStack.length, args: fadeArgs, tmo: fadeTmo });
        if (LONGSYS_MS && d >= LONGSYS_MS && lsStart >= +(process.env.SAMPLER_LONGSYS_FROM || 0) && longSys.length < 300) longSys.push({ t0: +lsStart.toFixed(3), t1: +at().toFixed(3), eax: '0x' + k, ms: +d.toFixed(1), exclMs: +excl.toFixed(1), hostMs: +(excl - cbExcl).toFixed(1), cbMs: +cbExcl.toFixed(1), depth: sysStack.length, args: lsArgs });
      }
    };
  };

  // 部分統計（長跑中途寫檔，供判讀；不影響結果）
  const snapshot = () => ({
    partial: true, wallSec: +at().toFixed(1), sliceCalls, dispatches: nDispatch,
    interp: cpuRef ? cpuRef.stats.interp : null, busySec: +(((inSliceMs - sysMs) / 1000)).toFixed(2),
    sysSec: +(sysMs / 1000).toFixed(2), phase, splitAt, ended: !!end,
  });
  const dumpPartial = () => { try { fs.writeFileSync(outJson + '.partial.json', JSON.stringify(snapshot(), null, 1)); } catch (_) { /* 寫檔失敗不影響量測 */ } };

  // PE 匯出表（客體記憶體，PE32）：回傳依 RVA 排序的 [{ rva, name }]；讀不到時回傳空陣列
  const expCache = new Map();
  const exportsOf = (cpu, base) => {
    if (expCache.has(base)) return expCache.get(base);
    const list = [];
    try {
      const dv = cpu.dv, r32 = (a) => dv.getUint32(a >>> 0, true), r16 = (a) => dv.getUint16(a >>> 0, true);
      const pe = base + r32(base + 0x3c);
      const expRva = r32(pe + 0x18 + 0x60);   // DataDirectory[0]（PE32：可選標頭 0x60）
      if (expRva) {
        const ed = base + expRva;
        const nNames = r32(ed + 0x18), aF = base + r32(ed + 0x1c), aN = base + r32(ed + 0x20), aO = base + r32(ed + 0x24);
        for (let i = 0; i < nNames; i++) {
          const nm = base + r32(aN + 4 * i);
          let s = ''; for (let j = 0; j < 256; j++) { const c = dv.getUint8(nm + j); if (!c) break; s += String.fromCharCode(c); }
          list.push({ rva: r32(aF + 4 * r16(aO + 2 * i)), name: s });
        }
      }
    } catch (_) { /* 客體狀態不完整：只保留已讀到的 */ }
    list.sort((a, b) => a.rva - b.rva);
    expCache.set(base, list);
    return list;
  };
  // eip → "模組!最近匯出函式名"（無匯出則「模組!偏移」）
  const fnKeyOf = (cpu, mods, eip) => {
    const v = eip >>> 0;
    const m = mods.find((x) => v >= x.base && v < x.base + x.size);
    if (!m) return 'anon@0x' + ((v >>> 16) << 16).toString(16); // §2.159 生成碼/堆積碼以 64KB 區域分組（原 '?' 全混）
    const off = (v - m.base) >>> 0;
    let best = null;
    for (const x of exportsOf(cpu, m.base)) { if (x.rva <= off) best = x; else break; }
    return m.name + '!' + (best ? best.name : 'off:0x' + off.toString(16));
  };

  const probe = (cpu) => {
    probeCount++;
    if (cpuRef) return;            // 只追第一個 CPU（主行程）；其餘 CPU 的時間落在 outRunSliceSec
    cpuRef = cpu;
    if (process.env.SAMPLER_JITCOUNT) cpu.countJitInstr = true;   // 量測：JIT 內執行的指令數（狀態區 slot 31）；建構後、編譯前設定
    if (process.env.SAMPLER_MAXCOMPILED) cpu.maxCompiled = +process.env.SAMPLER_MAXCOMPILED;
    if (process.env.SAMPLER_X87_INLINE === '0') cpu.x87Inline = false;   // §2.148 inline on/off A/B
    if (process.env.SAMPLER_X87_PC53 === '0') cpu.x87Pc53 = false;   // §2.149 PC53 arith A/B
  if (process.env.SAMPLER_X87_PC64_AS53 === '1') cpu.x87Pc64As53 = true;   // §2.204 PC64 arith f64 A/B（預設關）
    if (process.env.SAMPLER_X87_DISABLE) cpu.x87Disable = process.env.SAMPLER_X87_DISABLE;   // §2.149 bisect
    if (process.env.SAMPLER_JIT_DISABLE) cpu.jitDisable = process.env.SAMPLER_JIT_DISABLE;
    if (process.env.SAMPLER_CPUPROF || process.env.SAMPLER_JIT_NAMES) cpu.jitNames = true;   // 量測：翻譯模組帶客體位址名稱
    if (process.env.SAMPLER_JIT_ENABLE !== undefined) cpu.jitEnable = process.env.SAMPLER_JIT_ENABLE;   // §2.294 空字串＝強制全關（產品預設 tiered 的 A/B 對照）
  if (process.env.SAMPLER_TIER_CAP_SHIFT) cpu.tierCapShift = +process.env.SAMPLER_TIER_CAP_SHIFT;
  if (process.env.SAMPLER_SB_MULTI_MAX !== undefined) cpu.sbMultiMax = +process.env.SAMPLER_SB_MULTI_MAX;   // §2.295 superblock tune
  if (process.env.SAMPLER_SB_MAX_DEPTH !== undefined) cpu.sbMaxDepth = +process.env.SAMPLER_SB_MAX_DEPTH;   // §2.445 superblock 深度上限 tune（預設 4）
  if (process.env.SAMPLER_CHAIN_STATS === '1') cpu.chainStats = true;   // §2.416 dynChain hit/miss/deep 計數（opt-in）
  if (process.env.SAMPLER_SB_COND_MIN !== undefined) cpu.sbCondMin = +process.env.SAMPLER_SB_COND_MIN;   // §2.364 superblock 熱方向拉直樣本門檻 tune（預設 16）
  if (process.env.SAMPLER_SB_COND_SKEW !== undefined) cpu.sbCondSkew = +process.env.SAMPLER_SB_COND_SKEW;   // §2.364 偏斜門檻 tune（預設 0.9；Skew80 缺口 Q 17.9%/D 11.8% declineCond）
  if (process.env.SAMPLER_MAX_CBLOCKS !== undefined) cpu.maxCblocks = +process.env.SAMPLER_MAX_CBLOCKS;
  if (process.env.SAMPLER_OPT_CAP_INSTR !== undefined) cpu.optCapInstr = +process.env.SAMPLER_OPT_CAP_INSTR;   // S2.732 optimizing instr cap A/B (default 0=off)   // §2.431 collect 上限 tune（預設 96）
  if (process.env.SAMPLER_RP_CROSS !== undefined) cpu.rpCross = +process.env.SAMPLER_RP_CROSS;
  if (process.env.SAMPLER_PGO_HOT !== undefined) cpu.pgoHot = +process.env.SAMPLER_PGO_HOT;
  if (process.env.SAMPLER_LTO_EXT_BLOCKS !== undefined) cpu.ltoExtBlocks = +process.env.SAMPLER_LTO_EXT_BLOCKS;   // §2.308 blocklto ext budget tune
  if (process.env.SAMPLER_LTO_EXT_INSTRS !== undefined) cpu.ltoExtInstrs = +process.env.SAMPLER_LTO_EXT_INSTRS;
  if (process.env.SAMPLER_LTO_PROBE_BLOCKS !== undefined) cpu.ltoProbeBlocks = +process.env.SAMPLER_LTO_PROBE_BLOCKS;   // §2.309 blocklto probe cap tune
  if (process.env.SAMPLER_LTO_PROBE_INSTRS !== undefined) cpu.ltoProbeInstrs = +process.env.SAMPLER_LTO_PROBE_INSTRS;
  if (process.env.SAMPLER_LTO_PROBE_SCAN !== undefined) cpu.ltoProbeScan = +process.env.SAMPLER_LTO_PROBE_SCAN;
  if (process.env.SAMPLER_LTO_MAX_TOTAL !== undefined) cpu.ltoMaxTotal = +process.env.SAMPLER_LTO_MAX_TOTAL;   // §2.310 blocklto 展開上限 tune
  if (process.env.SAMPLER_LTO_MAX_BLOCKS !== undefined) cpu.ltoMaxBlocks = +process.env.SAMPLER_LTO_MAX_BLOCKS;
  if (process.env.SAMPLER_LTO_MAX_CONDS !== undefined) cpu.ltoMaxConds = +process.env.SAMPLER_LTO_MAX_CONDS;
  if (process.env.SAMPLER_LTO_MULTI_SITES !== undefined) cpu.ltoMultiSites = +process.env.SAMPLER_LTO_MULTI_SITES;
  if (process.env.SAMPLER_LTO_MULTI_MIN_TOTAL !== undefined) cpu.ltoMultiMinTotal = +process.env.SAMPLER_LTO_MULTI_MIN_TOTAL;
  if (process.env.SAMPLER_LTO_SIDE_EXIT !== undefined) cpu.ltoSideExit = +process.env.SAMPLER_LTO_SIDE_EXIT;   // §2.311 blocklto side-exit A/B
  if (process.env.SAMPLER_LTO_PARTIAL !== undefined) cpu.ltoPartialCollect = +process.env.SAMPLER_LTO_PARTIAL;   // §2.312 blocklto partial collect A/B
  if (process.env.SAMPLER_LTO_PARTIAL_DEFER !== undefined) cpu.ltoPartialDefer = +process.env.SAMPLER_LTO_PARTIAL_DEFER;   // §2.313 blocklto partial defer claim A/B
  if (process.env.SAMPLER_LTO_MULTI_COST !== undefined) cpu.ltoMultiCostCap = +process.env.SAMPLER_LTO_MULTI_COST;   // §2.314 blocklto MultiSite cost cap A/B   // §2.297 pgo tune   // §2.296 regpromo tune   // §2.293 tiered baseline cap tune   // §2.284 BFS 骨架 counters（lazyflags,regpromo,superblock,tiered,pgo,heuristic）   // §2.192 bisect str175/misc175/x87new/strall
  if (process.env.SAMPLER_LTO_SEED_HITS !== undefined) cpu.ltoSeedHitsMin = +process.env.SAMPLER_LTO_SEED_HITS;   // §2.319 blocklto seed hits 門檻 A/B
    if (process.env.SAMPLER_VALIDATE_OFF) cpu.validateOff = true;   // §2.154 SMC validate on/off A/B（量測專用）
    if (process.env.SAMPLER_VALIDATE_TIMING) cpu.validateTiming = true;   // §2.155 validate in-situ 計時（量測專用）
    if (process.env.SAMPLER_PATTERN) cpu.patternDiag = true;
    if (process.env.SAMPLER_ENTRYDIAG) { cpu.entryDiag = new Map(); cpu.countJitInstr = true; }
    if (process.env.SAMPLER_BRANCH_PROFILE) cpu.branchProfile = new Map();   // §2.320 分支方向計數（見下行間接目標）
    if (process.env.SAMPLER_INDIRECT_PROFILE) cpu.indirectProfile = new Map();   // pgo 間接目標集中度（opt-in；只計直譯 calli/jmpi，時序不可與未開時比）   // §2.320 interp jcc taken/fall 方向計數（opt-in；JIT 內分支不計，量的是直譯期/未編譯段偏斜，時序不可與未開時比）   // §2.238/2.239 熱入口計數＋實際執行指令歸屬（JITCOUNT 逐指令計數，時序不可與未開時比）   // §2.154 指令序列 n-gram 量測
  if (process.env.SAMPLER_IND_GUARD !== undefined) cpu.indGuard = +process.env.SAMPLER_IND_GUARD;   // §2.406 間接 guard A/B（0=關）
  if (process.env.SAMPLER_IND_ROOT_MAX !== undefined) cpu.indRootMax = +process.env.SAMPLER_IND_ROOT_MAX;   // §2.411 indGuard root/Size 上限 A/B（預設 48）
  if (process.env.SAMPLER_IND_COLLECT_MAX_INSTR !== undefined) cpu.indCollectMaxInstr = +process.env.SAMPLER_IND_COLLECT_MAX_INSTR;   // §2.451 indCollect 每複合總指令預算 A/B（預設 64）
  if (process.env.SAMPLER_IND_COLLECT_MAX_BLOCKS !== undefined) cpu.indCollectMaxBlocks = +process.env.SAMPLER_IND_COLLECT_MAX_BLOCKS;   // §2.453 indCollect 每複合區塊上限 A/B（預設 8）
if (process.env.SAMPLER_IND_SMC !== undefined) cpu.indSmcCollect = +process.env.SAMPLER_IND_SMC;   // §2.455 ind collect 放行 SMC seed A/B（1=放行、預設關）
if (process.env.SAMPLER_SCAN_CACHE_OFF) cpu.scanCacheOff = 1;   // §2.459 collect scanCache A/B（1=關）
if (process.env.SAMPLER_SCAN_TIMING) cpu.scanTiming = 1;
if (process.env.SAMPLER_MOD_DEDUP_STATS) cpu.modDedupStats = new Map();
if (process.env.SAMPLER_BATCH_COMPILE) cpu.batchCompile = 1;   // §2.560 batch compile A/B（1=開、預設關）   // mod bytes dedup sizing (analysis-only)   // §2.463 collectMs 分拆 scanHitMs/scanMissMs（analysis-only）
    if (process.env.SAMPLER_COMPILE_LOG) cpu.compileLog = [];   // 逐次編譯事件（欄位見 x86_jit compileLog），寫進 result.json 的 compileLog
    if (process.env.SAMPLER_TCACHE) {   // §2.154 翻譯快取檔案後端（目錄；key.wasm＋key.json）
      const dir = process.env.SAMPLER_TCACHE;
      try { fs.mkdirSync(dir, { recursive: true }); } catch (_) { /* 目錄已存在 */ }
      // §2.154 預載：逐檔 sync 讀在執行中太貴（Quake 暖啟 tcacheMs 2.3s）；啟動時整批讀進 Map，
      // get 只查 Map（瀏覽器 IndexedDB 後端同型：非同步預載後同步查詢）。put 寫檔＋進 Map。
      const tcMap = new Map(); const tcPre0 = performance.now();
      // §2.276 lazy preload（SAMPLER_TCACHE_LAZY=1）：啟動只建 key 索引（readdir），
      // 命中才 sync 讀該條並進 Map；未命中條目（實測約 40%）永不讀，省啟動秒數。
      const tcLazy = process.env.SAMPLER_TCACHE_LAZY === '1';
      const tcIndex = new Set();
      try {
        const tcPrefix = 'tc' + (J.TCACHE_VERSION || 0) + '-';
        for (const f of fs.readdirSync(dir)) {
          if (!f.endsWith('.wasm') || !f.startsWith(tcPrefix)) continue;   // 舊版 key 永遠不會命中，跳過預載
          const key = f.slice(0, -5);
          if (tcLazy) { tcIndex.add(key); continue; }
          try {
            const meta = JSON.parse(fs.readFileSync(path.join(dir, key + '.json'), 'utf8'));
            tcMap.set(key, { bytes: new Uint8Array(fs.readFileSync(path.join(dir, f))), escRecs: meta.escRecs, reexec: meta.reexec });
          } catch (_) { /* 損壞條目略過，當 miss */ }
        }
      } catch (_) { /* 目錄不存在＝冷啟 */ }
      cpu.stats.tcachePreloadMs = +(performance.now() - tcPre0).toFixed(1);
      cpu.stats.tcachePreloaded = tcLazy ? tcIndex.size : tcMap.size;
      // §2.461 SAMPLER_MOD_PRECOMPILE=1：preload 後背景 WebAssembly.compile 預編 ent.mod
      // （bytes 大者優先＝modMs 大者先，預算 SAMPLER_MOD_PRECOMPILE_MB 預設 64），
      // 命中跳過同步 Module；=0/未設原行為。lazy 模式條目未讀入，不預編。
      if (process.env.SAMPLER_MOD_PRECOMPILE === '1' && !tcLazy) {
        const mpStats = { queued: 0, done: 0, errors: 0, bytes: 0 };
        cpu.stats.modPrecompile = mpStats;
        const budget = (+(process.env.SAMPLER_MOD_PRECOMPILE_MB || 64)) * 1024 * 1024;
        const conc = Math.max(1, +(process.env.SAMPLER_MOD_PRECOMPILE_CONC || 8));
        const queue = [...tcMap.values()].filter((e) => !e.mod).sort((a, b) => b.bytes.length - a.bytes.length);
        let active = 0;
        const pump = () => {
          while (active < conc && queue.length) {
            const ent = queue.shift();
            if (mpStats.bytes + ent.bytes.length > budget) continue;
            mpStats.bytes += ent.bytes.length; mpStats.queued++; active++;
            WebAssembly.compile(ent.bytes).then((mod) => { if (!ent.mod) { ent.mod = mod; mpStats.done++; } })
              .catch(() => { mpStats.errors++; })
              .finally(() => { active--; pump(); });
          }
        };
        pump();
      }
      // §2.458 SAMPLER_TCACHE_ASYNC_PUT=1：put 只入佇列、非同步批次寫檔（比照產品
      // tcache_store fire-and-forget），避免同步 writeFileSync 灌水 compileMs（§2.457 後盤點：
      // 冷跑 tcacheMs 約 4.4-4.9s 屬量測工具成本）。finish 前 await flush，暖臂重用完整性不變。
      // 預設關＝原同步行為。並發 128：libuv threadpool 佇列在客體同步迴圈期間仍推進
      // （並發太小則 callback 被客體餓死、佇列不動，實測 8 時冷跑只寫完約 2000/2700）。
      // finish 不可 async 等待：客體會繼續跑切片餓死事件迴圈（實測撞 60s 上限）。
      // 故 finish 時 sync drain 殘量（tcPending 含佇列＋進行中，同 key 同內容重寫無害），
      // flushMs 另計、不入 busy/compileMs。
      const tcAsyncPut = process.env.SAMPLER_TCACHE_ASYNC_PUT !== '0';   // §2.458 預設開（冷 tcacheMs -83%、暖 hits 完整），=0 退回同步
      const tcQueue = []; let tcActive = 0; const tcPending = new Map();
      tcPutStats = { async: tcAsyncPut, queued: 0, written: 0, errors: 0, flushMs: 0, flushedSync: 0 };
      const tcPump = () => {
        while (tcActive < 128 && tcQueue.length) {
          const [k, e] = tcQueue.shift(); tcActive++;
          fs.writeFile(path.join(dir, k + '.wasm'), Buffer.from(e.bytes), (err1) => {
            if (err1) { tcPutStats.errors++; if (tcPending.get(k) === e) tcPending.delete(k); tcActive--; tcPump(); return; }
            fs.writeFile(path.join(dir, k + '.json'), JSON.stringify({ escRecs: e.escRecs, reexec: e.reexec }), (err2) => {
              if (err2) tcPutStats.errors++; else tcPutStats.written++;
              if (tcPending.get(k) === e) tcPending.delete(k);
              tcActive--; tcPump();
            });
          });
        }
      };
      tcFlushSync = () => {
        if (!tcAsyncPut || !tcPending.size) return;
        const f0 = performance.now();
        for (const [k, e] of tcPending) {
          try {
            fs.writeFileSync(path.join(dir, k + '.wasm'), Buffer.from(e.bytes));
            fs.writeFileSync(path.join(dir, k + '.json'), JSON.stringify({ escRecs: e.escRecs, reexec: e.reexec }));
            tcPutStats.flushedSync++;
          } catch (_) { tcPutStats.errors++; }
        }
        tcPending.clear(); tcQueue.length = 0;
        tcPutStats.flushMs = +(performance.now() - f0).toFixed(1);
      };
      cpu.translationCache = {
        get(key) {
          const hit = tcMap.get(key);
          if (hit) return hit;
          if (tcLazy && tcIndex.has(key)) {
            tcIndex.delete(key);
            try {
              const meta = JSON.parse(fs.readFileSync(path.join(dir, key + '.json'), 'utf8'));
              const ent = { bytes: new Uint8Array(fs.readFileSync(path.join(dir, key + '.wasm'))), escRecs: meta.escRecs, reexec: meta.reexec };
              tcMap.set(key, ent);
              return ent;
            } catch (_) { return null; }
          }
          return null;
        },
        put(key, ent) {
          tcMap.set(key, ent);
          if (tcAsyncPut) { tcPutStats.queued++; tcPending.set(key, ent); tcQueue.push([key, ent]); tcPump(); return; }
          try {
            fs.writeFileSync(path.join(dir, key + '.wasm'), Buffer.from(ent.bytes));
            fs.writeFileSync(path.join(dir, key + '.json'), JSON.stringify({ escRecs: ent.escRecs, reexec: ent.reexec }));
          } catch (_) { /* 快取寫入失敗不影響量測 */ }
        },
      };
    }
    if (process.env.SAMPLER_GATE_DIAG) cpu.gateDiag = true;   // §2.148 gate fallback 分桶   // 量測：翻譯快取上限（§2.106，預設 2048 滿了全清）
    const rs = cpu.runSlice.bind(cpu);
    cpu.runSlice = (eip, budget) => {
      arm(cpu);
      wrapSys(cpu);
      if (globalThis.__faGfx) globalThis.__faGfx.install(cpu); // 顯示卡轉送（只有 gl-run 會掛）
      sliceCalls++;
      if (Date.now() >= memNext) sampleMem();
      const tn = Date.now();
      if (tn >= nextDump) { nextDump = tn + DUMP_EVERY_MS; dumpPartial(); }
      const t = performance.now(), outer = sliceDepth === 0;
      const sysFrameAtEntry = sysStack[sysStack.length - 1] || null;   // callback 切片歸屬（§2.105）
      if (outer) { outerSliceStart = t; if (firstSliceAt === null) firstSliceAt = +at().toFixed(2); }
      sliceDepth++;
      if (sliceDepth > sliceMaxDepth) sliceMaxDepth = sliceDepth;
      const leaveSlice = () => {
        const d = performance.now() - t;
        if (sysFrameAtEntry) sysFrameAtEntry.cbMs += d;
        sliceInclMs += d;
        if (outer) { inSliceMs += d; outerSliceStart = null; }
        sliceDepth--;
      };
      let r, ended = null;
      if (outer && LS.on) lsBegin(cpu, eip);
      try { r = rs(eip, budget); }
      catch (e) {
        // 牆鐘截止：客體卡在等待伺服端回覆。記錄卡住的現場（eip、返回位址鏈、等待中的請求名稱）後收尾
        // 事件結束（SAMPLER_END=event）：閒置鉤子丟出 IdleEnd；這時還要把這個切片的時間算進去，所以先不收尾
        if (e && (e.name === 'DeadlineError' || e.name === 'IdleEnd')) ended = e;
        else { leaveSlice(); throw e; }
      }
      leaveSlice();
      if (outer && LS.cur && r) lsEnd(cpu, r.eip);
      // 存檔、錄製都從主迴圈的停點進來（cpu.stopPoint，m0_run.js）；舊執行包沒有它，就照舊在最外層切片返回時
      if ((savePts || STATE || REC) && outer && r && !ended) {
        if ('stopPoint' in cpu) { if (!cpu.stopPoint) cpu.stopPoint = (ev) => toolTick(cpu, { eip: ev, reason: "budget" }).eip; }
        else r = toolTick(cpu, r);
      }
      if (ended) {
        if (ended.name === 'DeadlineError') { stuck = stuckInfo(cpu, ended); finish('deadline'); }
        else finish('idle');
      }
      // SAMPLER_CPUPROF=起秒,迄秒：只在這段時間開 V8 取樣器，結果寫到 <result.json>.cpuprofile
      if (CPUPROF && outer) {
        if (!cpuProf && at() >= CPUPROF[0] && at() < CPUPROF[1]) {
          cpuProf = new (require('inspector').Session)(); cpuProf.connect();
          profMark = profCounters(cpu);
          profMark.startAt = +at().toFixed(3);
          if (cpu.stats.bkEip) cpu.stats.bkEip.clear();   // 邊界計時版（量測副本）才有
          cpuProf.post('Profiler.enable'); cpuProf.post('Profiler.setSamplingInterval', { interval: 500 }); cpuProf.post('Profiler.start');
        } else if (cpuProf && cpuProf !== true && at() >= CPUPROF[1]) {
          cpuProf.post('Profiler.stop', (err, res) => { if (!err) require('fs').writeFileSync(process.argv[6] + '.cpuprofile', JSON.stringify(res.profile)); });
          const end = profCounters(cpu);
          if (cpu.stats.bkEip) require('fs').writeFileSync(process.argv[6] + '.eips.json', JSON.stringify([...cpu.stats.bkEip]));
          require('fs').writeFileSync(process.argv[6] + '.counters.json', JSON.stringify({ sec: CPUPROF[1] - CPUPROF[0], startAt: profMark.startAt, endAt: +at().toFixed(3), delta: Object.fromEntries(Object.keys(end).map((k) => [k, end[k] - profMark[k]])) }));
          cpuProf = true;
        }
      }
      if (SLICELOG_MS && outer && r && sliceLog.length < SLICELOG_MAX && at() >= SLICELOG_FROM && Date.now() >= sliceLogNext) {
        sliceLogNext = Date.now() + SLICELOG_MS;
        try {
          const mods = ldrModules(cpu), eipv = (r.eip >>> 0), sp = cpu.S[4] >>> 0;
          const chain = GD.scanStack(cpu, { esp: sp, words: 512, max: 8 }).map((f) => GD.describeFrame(cpu, mods, f));
          sliceLog.push({ t: +at().toFixed(2), eip: '0x' + eipv.toString(16),
            at: GD.describeAddr ? GD.describeAddr(mods, eipv) : null, reason: r.reason,
            esp: '0x' + sp.toString(16),
            regs: Array.from(cpu.S.slice(0, 8)).map((v) => '0x' + (v >>> 0).toString(16)),
            chain, coop: (typeof globalThis.__wineCoopState === 'function') ? globalThis.__wineCoopState() : null,
            sliceLogMem: (() => { const o = {}; for (const [nm, v] of [['eax', cpu.S[0]], ['ecx', cpu.S[1]], ['edx', cpu.S[2]], ['esi', cpu.S[6]], ['edi', cpu.S[7]]]) {
              const ptr = v >>> 0; if (ptr < 0x10000 || ptr > 0x7f000000) continue;
              try { const w = []; for (let j = 0; j < 32; j++) w.push('0x' + (cpu.dv.getUint32(ptr + 4 * j, true) >>> 0).toString(16)); /* 32w: +0x54/0x58 */ o[nm + '@0x' + ptr.toString(16)] = w; } catch (_) {} } return o; })(),
            interp: cpu.stats ? cpu.stats.interp : null });
        } catch (_) { /* 取樣失敗不影響量測 */ }
      }
      // 長跑結束判斷：客體同步迴圈裡 setTimeout 不會觸發，所以在切片返回後檢查牆鐘
      if (Date.now() - t0 >= deadlineMs) finish('wall');
      return r;
    };
    // §2.217 lite+CALLS/BTAT/WATCH/EIPTRACE：仍裝 dispatch hook（否則 SAMPLER_CALLS 在 lite 下靜默失效），
    // 但跳過 phase/gap 計帳保留 lite 速度。
    if (lite && !CALL_LIST.length && BTAT === null && !WATCH && !EIPTRACE_N) return;
    const blocks = cpu.blocks, g = blocks.get.bind(blocks);
    blocks.get = (eip) => {
      const now = performance.now();
      if (!lite && cur !== null) {
        const gap = now - tCur;
        if (gap <= GAP_MS) cur.ns += gap;
        else {
          gapNs += gap;
          const s = gaps.get(curKey) || { n: 0, ms: 0 }; s.n++; s.ms += gap; gaps.set(curKey, s);
        }
      }
      const f = g(eip);
      if (EIPTRACE_N || WATCH) {
        const esp0 = cpu.S[4] >>> 0;
        if (WATCH && !watchHit && eip >= WATCH[0] && eip < WATCH[1]) {
          const stack = []; for (let i = 0; i < 32; i++) { try { stack.push('0x' + (cpu.dv.getUint32(esp0 + i * 4, true) >>> 0).toString(16)); } catch (_) { stack.push('?'); } }
          watchHit = { eip: '0x' + eip.toString(16), regs: Array.from(cpu.S.slice(0, 8)).map((v) => '0x' + (v >>> 0).toString(16)), stack, prevTrace: traceSlice(3000), interp: cpu.stats ? cpu.stats.interp : null, t: +at().toFixed(2) };
        }
        if (EIPTRACE_N) { eipTrace[eipTraceHead] = ['0x' + eip.toString(16), '0x' + esp0.toString(16), '0x' + (cpu.S[0] >>> 0).toString(16), '0x' + (cpu.S[5] >>> 0).toString(16)]; eipTraceHead = (eipTraceHead + 1) % EIPTRACE_N; if (eipTraceCount < EIPTRACE_N) eipTraceCount++; }
      }
      if (BTAT !== null && eip === BTAT && (++btHits % 2048) === 0) {
        const mods2 = ldrModules(cpu);
        const key = GD.scanStack(cpu, { esp: cpu.S[4] >>> 0, words: 512, max: 6 }).map((f) => GD.describeFrame(cpu, mods2, f)).join(" <- ") || "（無有效框）";
        btCount.set(key, (btCount.get(key) || 0) + 1);
      }
      for (const ct of callTrs) {
        const cfg = ct.cfg, tr = ct.tr;
        if (tr.stopped) continue;
        if (ct.addr === null && (nDispatch & 1023) === 0) {
          const ad = cfg.rva ? ((() => { const mm = ldrModules(cpu).find((m) => m.name === String(cfg.mod || '').toLowerCase()); return mm ? (mm.base + parseInt(cfg.rva, 16)) >>> 0 : null; })())
                               : GD.exportAddr(cpu, ldrModules(cpu), cfg.spec);
          if (ad !== null) { ct.addr = ad; if (ct === callTrs[0]) callAddr = ad; }
        }
        if (ct === callTrs[0] && LOOP_OFF !== null && ct.addr !== null && eip === ((ct.addr + LOOP_OFF) >>> 0)) loopTotal++;
        let onlyIfOk = true;
        if (cfg.onlyIf && ct.addr === eip) { const oi = cfg.onlyIf, esp0 = cpu.S[4] >>> 0; onlyIfOk = false;
          if (oi.espBelow !== undefined && esp0 < parseInt(oi.espBelow, 16)) onlyIfOk = true;
          for (const ai of oi.coordArgs || []) { const ptr0 = cpu.dv.getUint32(esp0 + 4 + 4 * ai, true) >>> 0;
            for (const fi of oi.coordFields || [0, 1]) { const v = cpu.dv.getInt32(ptr0 + 4 * fi, true); if (v < (oi.coordMin ?? -64) || v > (oi.coordMax ?? 1024)) onlyIfOk = true; } } }
        if (ct.addr === eip && onlyIfOk) { const n0 = tr.seq; tr.hit(cpu, ldrModules(cpu), cpu.stats.interp); if (cfg.time) callLines.push("T " + at().toFixed(1)); if (tr.seq > n0 && ct === callTrs[0]) loopSnap.push(loopTotal);
          if (cfg.argMem) { const esp0 = cpu.S[4] >>> 0; const ptr0 = cpu.dv.getUint32(esp0 + 4 + 4 * cfg.argMem.arg, true) >>> 0; const w0 = []; for (let j = 0; j < (cfg.argMem.len || 64); j += 4) w0.push('0x' + (cpu.dv.getUint32(ptr0 + j, true) >>> 0).toString(16)); callLines.push('ARGMEM @0x' + ptr0.toString(16) + ': ' + w0.join(' ')); }
          if (cfg.argsMem) { const esp0 = cpu.S[4] >>> 0; for (const am of cfg.argsMem) { const ptr0 = cpu.dv.getUint32(esp0 + 4 + 4 * am.arg, true) >>> 0; const w0 = []; for (let j = 0; j < (am.len || 64); j += 4) w0.push(String(cpu.dv.getInt32(ptr0 + j, true))); callLines.push('ARGMEM' + am.arg + ' @0x' + ptr0.toString(16) + ': ' + w0.join(' ')); } }
          if (cfg.argStr !== undefined) { const esp0 = cpu.S[4] >>> 0; const ptr0 = cpu.dv.getUint32(esp0 + 4 + 4 * cfg.argStr, true) >>> 0; let s0 = ''; try { for (let j = 0; j < 160; j++) { const c0 = cpu.dv.getUint8(ptr0 + j); if (!c0) break; s0 += String.fromCharCode(c0); } } catch (_) {} callLines.push('ARGSTR' + cfg.argStr + ' @0x' + ptr0.toString(16) + ': ' + JSON.stringify(s0)); }
          if (cfg.thisMem) { const tp = cpu.S[1] >>> 0; const tw = []; for (let j = 0; j < (cfg.thisMem.len || 64); j += 4) tw.push('0x' + (cpu.dv.getUint32(tp + j, true) >>> 0).toString(16)); callLines.push('THISMEM @0x' + tp.toString(16) + ': ' + tw.join(' ')); }
          if (cfg.retMem) { const esp = cpu.S[4] >>> 0; pendingRets.push({ ret: cpu.dv.getUint32(esp, true) >>> 0, ptr: cpu.dv.getUint32(esp + 4 + 4 * cfg.retMem.arg, true) >>> 0, len: cfg.retMem.len || 64, seq: tr.seq, spec: cfg.spec }); }
          if (cfg.retVal) { const esp = cpu.S[4] >>> 0; pendingRets.push({ ret: cpu.dv.getUint32(esp, true) >>> 0, ptr: 0, len: 0, seq: tr.seq, spec: cfg.spec }); } }
      }
      for (let i = pendingRets.length - 1; i >= 0; i--) if (pendingRets[i].ret === eip) {
        const pr = pendingRets.splice(i, 1)[0];
        const words = []; for (let j = 0; j < pr.len; j += 4) words.push('0x' + (cpu.dv.getUint32(pr.ptr + j, true) >>> 0).toString(16));
        callLines.push('#' + pr.seq + ' RET ' + (pr.spec || '') + ' eax=0x' + (cpu.S[0] >>> 0).toString(16) + (pr.len ? ' mem@0x' + pr.ptr.toString(16) + ': ' + words.join(' ') : ''));
      }
      nDispatch++;
      if (!lite) {
        const M = phases[phase];
        let e = M.get(eip);
        if (!e) { e = { jit: 0, interp: 0, ns: 0 }; M.set(eip, e); }
        if (f) e.jit++; else e.interp++;
        cur = e; tCur = performance.now();
        curKey = eip.toString(16) + ' eax=0x' + (cpu.S[0] >>> 0).toString(16);
      }
      return f;
    };
  };

  // 沙箱（與 web/node_vm_test.js 相同的全域清單，另加 __wineX86Probe）
  const out = []; const timeline = []; const surfaces = new Map(); const fileOut = [];
  const inputEvents = []; const shots = []; const audioLog = []; const audioPer10 = [];   // 每 10 秒收到幾秒的聲音（跟得上實際時間應接近 10）
  // §2.348 overlay 跨 session 驗證 knob（預設全關，零行為差）：SAMPLER_OVERLAY_PERSIST=1
  // 讓 worker 結束 post overlay_export；SAMPLER_OVERLAY_EXPORT=<檔> 另把 bundle 存檔；
  // SAMPLER_OVERLAY_IMPORT=<檔> 啟動把存好的 bundle 以 msg.overlayImport 帶回還原。
  // 摘要進 res.overlayImport/overlayExport（路徑清單上限 200，內容只存檔不進結果）。
  let overlayImportBundle = null; let overlayImportInfo = null; let overlayExportInfo = null;
  if (process.env.SAMPLER_OVERLAY_IMPORT) {
    try {
      overlayImportBundle = JSON.parse(fs.readFileSync(process.env.SAMPLER_OVERLAY_IMPORT, 'utf8'));
      overlayImportInfo = { file: process.env.SAMPLER_OVERLAY_IMPORT, files: (overlayImportBundle.files || []).length, whiteouts: (overlayImportBundle.whiteouts || []).length, totalBytes: overlayImportBundle.totalBytes || 0, paths: (overlayImportBundle.files || []).slice(0, 200).map((f) => f.path) };
    } catch (e) { overlayImportInfo = { file: process.env.SAMPLER_OVERLAY_IMPORT, error: e.message }; }
  }
  const frameHashFile = process.env.SAMPLER_FRAMEHASH || null; let frameSeq = 0;
  if (frameHashFile) fs.writeFileSync(frameHashFile, '');
  const materializeSurface = (f) => {
    if (!f || !f.pendingRgba) return f;
    const rgba = f.pendingRgba; f.pendingRgba = null;
    if ((rgba.byteOffset & 3) === 0) {
      const src = new Uint32Array(rgba.buffer, rgba.byteOffset, f.sw * f.sh);
      const dst = new Uint32Array(f.bits.buffer, f.bits.byteOffset, f.sw * f.sh);
      for (let i = 0; i < src.length; i++) { const v = src[i]; dst[i] = ((v & 0xff) << 16) | (v & 0xff00) | ((v >>> 16) & 0xff) | 0xff000000; }
    } else {
      for (let i = 0; i < rgba.length; i += 4) { f.bits[i] = rgba[i + 2]; f.bits[i + 1] = rgba[i + 1]; f.bits[i + 2] = rgba[i]; f.bits[i + 3] = 255; }
    }
    return f;
  };
  // §2.166 實玩錄影：SAMPLER_FRAME_DIR 設定時，每個 gui_frame 合成後存 PNG
  // （SAMPLER_FRAME_FROM 秒之後），frames 清單含 t/file 供 record_playtest 組影片。
  const frameDir = process.env.SAMPLER_FRAME_DIR || null;
  const frameFrom = +(process.env.SAMPLER_FRAME_FROM || 0);
  const frameEveryMs = +(process.env.SAMPLER_FRAME_EVERY_MS || 0); // §2.243 錄影節流，降 PNG 開銷對 loading/音訊的干擾
  const recFrames = []; let recSeq = 0; let lastRecT = -1e9;
  if (frameDir) { try { require('fs').mkdirSync(frameDir, { recursive: true }); } catch (e) {} }
  // §2.166：SAMPLER_PCM_WAV 設定時把 cd_audio queue PCM（44100 stereo s16le）存 wav
  const pcmChunks = []; // {t,id,pcm}，寫 wav 時依時間戳分路混音補零（2.191）
  // §2.158：cd_audio 出口統計（queue 的 base64 PCM 解回 s16le 算 RMS/peak/nonzero）
  const cdAudio = { events: [], chunks: 0, bytes: 0, samples: 0, sumSq: 0, peak: 0, nonzero: 0, firstT: null, lastT: null };
  const noteAudioLog = (text) => { for (const m of String(text).matchAll(/PCM_AUDIO stream=(\d+)[^\n]*audioSec=([\d.]+)/g)) { const k = Math.floor(at() / 10), o = (audioPer10[k] = audioPer10[k] || {}); o[m[1]] = +((o[m[1]] || 0) + +m[2]).toFixed(3); } for (const line of String(text).split(/\r?\n/)) if (/CD_AUDIO|PCM_AUDIO|waveOut|DirectSound|dsound|MCI/i.test(line) && line.trim()) audioLog.push({ t: +at().toFixed(2), line: line.trim().slice(0, 300) }); };
  let auxWorker = null;   // WINE_AUDIO_WORKER=1：宿主居中 spawn 的 aux worker（worker_threads，同一份 bundle）
  const self_ = {
    postMessage: (m) => {
      if (m.type === 'record') { if (m.bytes) fs.writeFileSync(path.join(path.dirname(process.env.SAMPLER_PNG || 'shot'), 'rlog.txt'), Buffer.from(m.bytes)); else console.log('record', JSON.stringify(m)); return; }
      if (m.type === 'gui_window') { timeline.push({ t: at(), k: 'win', hwnd: m.hwnd, x: m.x, y: m.y, w: m.w, h: m.h, gone: !!m.gone }); if (m.gone) surfaces.delete(m.hwnd); /* destroyed window: drop stale surface so shots/dump/hash do not retain it */ }
      else if (m.type === 'gui_frame') {
        if (stFrames && m.rgba) stFrames.push(stHash(m)); if (LS.frames && (m.rgba || m.bitmap)) lsFrame();
        timeline.push({ t: at(), k: 'frame', hwnd: m.hwnd, x: m.x, y: m.y, w: m.w, h: m.h, sw: m.sw, sh: m.sh });
        // SAMPLER_FRAMEHASH=<檔>（預設關）：每個 present 一行「序號 秒 hwnd 矩形 雜湊」，供兩次執行比對畫面序列
        if (frameHashFile && m.rgba) {
          let hx = 0x811c9dc5; const px = m.rgba;
          for (let i = 0; i < px.length; i++) hx = Math.imul(hx ^ px[i], 16777619);
          fs.appendFileSync(frameHashFile, `${frameSeq++} ${at().toFixed(2)} ${m.hwnd} ${m.x},${m.y},${m.w}x${m.h}/${m.sw}x${m.sh} ${(hx >>> 0).toString(16)}\n`);
        }
        let f = surfaces.get(m.hwnd);
        if (!f || f.sw !== m.sw || f.sh !== m.sh) { f = { sw: m.sw, sh: m.sh, bits: new Uint8Array(m.sw * m.sh * 4), pendingRgba: null }; surfaces.set(m.hwnd, f); }
        // §2.281 sampler gui copy lazy: full-frame gui_frame only retains the
        // rgba reference (worker_entry allocates a fresh rgba per flush and
        // never reuses it); the per-pixel RGBA->BGRA copy into f.bits
        // (~5.0ms/frame at 1024x768, bench 342) is deferred to shot/dump/end
        // via materializeSurface(). Partial rects materialize first, then
        // composite. SAMPLER_GUI_LAZY=0 restores the old per-pixel copy (A/B).
        if (process.env.SAMPLER_GUI_LAZY !== '0' && m.x === 0 && m.y === 0 && m.w === m.sw && m.h === m.sh && m.rgba && m.rgba.length === m.sw * m.sh * 4) {
          f.pendingRgba = m.rgba;
        } else {
          materializeSurface(f);
  for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) { const si = (y * m.w + x) * 4, di = ((m.y + y) * m.sw + m.x + x) * 4; f.bits[di] = m.rgba[si + 2]; f.bits[di + 1] = m.rgba[si + 1]; f.bits[di + 2] = m.rgba[si]; f.bits[di + 3] = 255; }
        }
        if (frameDir && at() >= frameFrom && (at() - lastRecT) * 1000 >= frameEveryMs) {
          lastRecT = at();
          const file = frameDir + '/f' + String(recSeq++).padStart(4, '0') + '.png';
          try { materializeSurface(f); require('./gui_png.js').save(file, f, 1); recFrames.push({ t: +at().toFixed(3), file, hwnd: m.hwnd }); } catch (e) {}
        }
      }
      else if (m.type === 'cd_audio') {
        const t = at();
        if (cdAudio.firstT === null) cdAudio.firstT = +t.toFixed(2);
        cdAudio.lastT = +t.toFixed(2);
        let bytes = 0;
        if (m.action === 'queue' && m.data) {
          const pcm = Buffer.from(m.data, 'base64'); bytes = pcm.length;
          cdAudio.chunks++; cdAudio.bytes += bytes; if (process.env.SAMPLER_PCM_WAV) { if (!pcmChunks.length) cdAudio.pcmT0 = +t.toFixed(3); /* wav 第 0 秒＝這個時刻，合成影片時要補這段靜音 */ pcmChunks.push({ t, id: m.id || '', pcm }); }
          for (let i = 0; i + 1 < pcm.length; i += 2) { const v = pcm.readInt16LE(i); cdAudio.samples++; cdAudio.sumSq += v * v; const a = Math.abs(v); if (a > cdAudio.peak) cdAudio.peak = a; if (v) cdAudio.nonzero++; }
        }
        cdAudio.events.push({ t: +t.toFixed(2), action: m.action, id: m.id || '', bytes });
      }
      else if (m.type === 'aux_spawn') {   // guest 音訊緒切換：用同一份 worker bundle 開 aux worker（產品頁面同形狀）
        try {
          const { Worker } = require('worker_threads');
          if (auxWorker) auxWorker.terminate();
          const prelude = "const { parentPort } = require('worker_threads'); globalThis.self = globalThis; self.postMessage = (x) => parentPort.postMessage(x); parentPort.on('message', (data) => { if (self.onmessage) self.onmessage({ data }); });\n";
          auxWorker = new Worker(prelude + fs.readFileSync(workerJs, 'utf8'), { eval: true });
          let started = false;
          auxWorker.on('message', (a) => { if (a && a.type === 'aux_started') started = true; else if (a && a.type === 'aux_end') console.log('AUX_END', JSON.stringify(a)); });
          auxWorker.on('error', (e) => { console.log('AUX_ERROR', e.message); self_.onmessage({ data: { type: started ? 'aux_died' : 'aux_spawn_failed', tid: m.thread && m.thread.tid, error: e.message } }); });
          auxWorker.postMessage({ type: 'aux_run', memory: m.memory, mailboxSab: m.mailboxSab, memBytes: m.memBytes, topOffset: m.topOffset, cacheEntries: m.cacheEntries, thread: m.thread, jit: m.jit, jitEnable: m.jitEnable });
          console.log('AUX_SPAWN tid=' + (m.thread && m.thread.tid));
        } catch (e) { console.log('AUX_SPAWN_FAIL', e.message); self_.onmessage({ data: { type: 'aux_spawn_failed', tid: m.thread && m.thread.tid, error: e.message } }); }
      }
      else if (m.type === 'aux_stop') { if (auxWorker) { auxWorker.terminate(); auxWorker = null; } }
      else if (m.type === 'stdout') out.push(Buffer.from(m.bytes));
      else if (m.type === 'stderr') { const b = m.bytes ? Buffer.from(m.bytes) : Buffer.from(m.text || '', 'latin1'); out.push(b); noteAudioLog(b.toString('latin1')); } // FDBG 的 Wine debug 輸出（§2.121）
      else if (m.type === 'end') { end = m; if (process.env.SAMPLER_EXIT_ON_END) setTimeout(() => finish('end'), 300); }   // 客體結束就收工，不等到期限
      else if (m.type === 'file') fileOut.push({ t: at(), path: m.path, len: m.bytes.length, text: Buffer.from(m.bytes).toString('latin1').slice(0, 4000) });
      else if (m.type === 'overlay_export') {   // §2.348 存 bundle 供下一 run SAMPLER_OVERLAY_IMPORT 還原
        const b = m.bundle || {};
        overlayExportInfo = { t: +at().toFixed(2), files: (b.files || []).length, whiteouts: (b.whiteouts || []).length, totalBytes: b.totalBytes || 0, paths: (b.files || []).slice(0, 200).map((f) => f.path), whiteoutPaths: (b.whiteouts || []).slice(0, 200) };
        if (process.env.SAMPLER_OVERLAY_EXPORT) {
          try { fs.writeFileSync(process.env.SAMPLER_OVERLAY_EXPORT, JSON.stringify(b)); overlayExportInfo.file = process.env.SAMPLER_OVERLAY_EXPORT; }
          catch (e) { overlayExportInfo.error = e.message; }
        }
      }
    },
  };
  // 牆鐘截止（毫秒）：wsrv_host 的管線等待迴圈每次檢查，客體卡在等待伺服端時也能收尾（見 DeadlineError）
  const sandbox = { self: self_, __wineX86Probe: probe, __winePhase: (name, data) => { loadPhases[name] = +at().toFixed(2); if (data) loadPhases[name + 'Data'] = data; }, __wineWallDeadline: t0 + deadlineMs, WebAssembly, TextEncoder, TextDecoder, console, performance, Intl, Date, Math, Uint8Array, Uint16Array, Uint32Array, Int32Array, Int16Array, Int8Array, Float64Array, Float32Array, BigInt, BigInt64Array, BigUint64Array, DataView, ArrayBuffer, SharedArrayBuffer, Map, Set, Object, Array, String, Number, JSON, Error, Promise, Symbol, setTimeout, clearTimeout, MessageChannel, parseInt, parseFloat, isNaN, RegExp, Reflect, Proxy, WeakMap };
  // §2.155：vm.createContext 的 contextified sandbox 內 JS 不進最佳化層（微基準 validate
  // loop 23.5 秒 vs 本 context 1.2 秒、約 20 倍；Diablo validateMs in-situ 14.6 秒/35 秒場）。
  // 瀏覽器 Worker 無此問題，舊 sampler 秒數系統性高估 JS 成本（validate/直譯/host/codegen）。
  // 預設改在本 context 執行（sandbox 全域掛上 globalThis，單次行程無污染問題）；
  // SAMPLER_SLOW_VM=1 保留舊路徑供歷史對照。
  if (process.env.SAMPLER_SLOW_VM) {
    const ctx = vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(workerJs, 'utf8'), ctx);
  } else {
    // 在真的 Web Worker 裡（gl-run）self 只有 getter，改用自有屬性蓋掉；其他環境與 Object.assign 等效
    Object.defineProperty(globalThis, 'self', { value: self_, configurable: true, writable: true });
    Object.assign(globalThis, sandbox);
    // SAMPLER_VCLOCK=<每次查詢前進的毫秒>（預設關）：只讓 Worker 看到虛擬時鐘（Date.now／performance.now
    // 每查一次前進固定步長），取樣器自己仍用真實時間；供畫面一致性比對。
    const vstep = +(process.env.SAMPLER_VCLOCK || 0);
    if (vstep > 0) {
      // SAMPLER_VCLOCK_LATE=1：先走真時鐘，直到存檔或讀檔那一刻（__wineVclock.start／set）才換成虛擬時鐘並接續當下的讀數。長遊戲要照真實速度跑到場景時用
      let shP = 0, shD = 0, vt = 1000, off = 1.7e12, on = !process.env.SAMPLER_VCLOCK_LATE; const rp = performance, tick = () => { if (!on) return rp.now() + shP; if (globalThis.__wineClkLog) globalThis.__wineClkLog(vt); return vt += vstep; };
      // 亂數也改成有種子的，和時鐘一起存讀（savestate.js）：同樣輸入就有同樣結果
      let seed = 0x2545f491; Math.random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
      globalThis.__wineVclock = { get: () => [vt, seed, off, on], set: ([a, b, c, d]) => { vt = a; seed = b; off = c; on = d; }, start() { if (!on) { vt = rp.now() + shP; off = Math.round(Date.now() + shD - vt); on = true; } },
        real() { if (on) { shP = vt - rp.now(); shD = Math.round(vt + off - Date.now()); on = false; } } };   // 從虛擬時鐘現在的讀數接著用真實速度走
      const VDate = class extends Date { constructor(...a) { if (a.length) super(...a); else super(on ? Math.floor(vt + off) : Date.now() + shD); } static now() { return on ? Math.floor(tick() + off) : Date.now() + shD; } };
      const vperf = { now: tick, timeOrigin: 1.7e12 };
      vm.runInThisContext('(function(Date,performance){' + fs.readFileSync(workerJs, 'utf8') + '\n})')(VDate, vperf);
    } else if (process.env.SAMPLER_SLOWCLOCK) {
      // SAMPLER_SLOWCLOCK=<秒>,<倍數>（預設關）：執行滿 <秒> 之後，Worker 看到的時間只走真實的 1/<倍數>。
      // 遊戲照時鐘推進動畫，畫得慢時短特效會整段落在兩格之間；放慢時鐘才能逐格檢查畫得對不對。
      const [from, k] = process.env.SAMPLER_SLOWCLOCK.split(',').map(Number), rp = performance, p0 = rp.now(), d0 = Date.now(), cut = from * 1000;
      const el = () => { const e = rp.now() - p0; return e <= cut ? e : cut + (e - cut) / k; };
      const VDate = class extends Date { constructor(...a) { if (a.length) super(...a); else super(d0 + el()); } static now() { return Math.floor(d0 + el()); } };
      const vperf = { now: () => p0 + el(), timeOrigin: rp.timeOrigin };
      vm.runInThisContext('(function(Date,performance){' + fs.readFileSync(workerJs, 'utf8') + '\n})')(VDate, vperf);
    } else vm.runInThisContext(fs.readFileSync(workerJs, 'utf8'));
  }
  loadPhases.workerEvalAt = +at().toFixed(2);

  // 50 個檔案的資料夾（另存對話框列出它們）；按鍵：Alt(18)、F(70)、A(65)
  const files = {}; for (let i = 1; i <= 50; i++) files['/work50/f' + String(i).padStart(2, '0') + '.txt'] = new Uint8Array(Buffer.from('x' + i));
  const K = (vk, up) => ({ t: 'key', vk, up: !!up });
  // SAMPLER_KEYS=[[ms,vk],…]：追加的按鍵（按下後立刻放開）；例如 PageDown 反覆捲動、強迫重繪
  const extra = process.env.SAMPLER_KEYS ? JSON.parse(process.env.SAMPLER_KEYS).flatMap(([ms, vk]) => [[ms, K(vk)], [ms + 100, K(vk, 1)]]) : [];
  // SAMPLER_SCRIPT=[[ms,vk,up?],…]：完全取代預設按鍵（可按住、可打字），例如 H、I、Alt+F、A、Enter、Alt+F4
  const script = process.env.SAMPLER_SCRIPT ? JSON.parse(process.env.SAMPLER_SCRIPT).map(([ms, vk, up]) => [ms, K(vk, up)]) : [[2000, K(18)], [2300, K(70)], [2400, K(70, 1)], [2600, K(18, 1)], [2900, K(65)], [3000, K(65, 1)], ...extra];
  // §2.158 通用輸入 script（滑鼠＋鍵盤＋截圖）；有設就完全取代上面的按鍵 script
  const inputScript = process.env.SAMPLER_INPUT_SCRIPT ? JSON.parse(process.env.SAMPLER_INPUT_SCRIPT).map((e) => Array.isArray(e) ? { at: e[0], ev: e[1], label: e[2] } : e) : null;
  const takeShot = (label, scheduledMs) => {
    const files = [];
    for (const [h, f] of surfaces.entries()) { materializeSurface(f);
      let x = 0x811c9dc5; for (let i = 0; i < f.bits.length; i++) x = Math.imul(x ^ f.bits[i], 16777619);
      const rec = { hwnd: h, w: f.sw, h: f.sh, hash: (x >>> 0).toString(16) };
      if (process.env.SAMPLER_PNG) { rec.file = process.env.SAMPLER_PNG + '-' + label + '_' + h + '.png'; try { require('./gui_png.js').save(rec.file, f); } catch (e) { rec.err = e.message; } }
      files.push(rec);
    }
    shots.push({ label, scheduledMs, t: +at().toFixed(2), files });
    console.log('shot', label, 'at', at().toFixed(2), 's', JSON.stringify(files));
  };
  const splitNow = () => {
    if (phase === 0) {
      phase = 1; splitAt = +at().toFixed(2); if (process.env.SAMPLER_ENTRYDIAG_CLEAR === 'split' && cpuRef && cpuRef.entryDiag) cpuRef.entryDiag.clear(); // §2.238 只量分段後（town）
      // 固定工作量起點（Enter 注入時）：直譯指令數、客體忙碌時間（不含系統呼叫）、牆鐘
      if (cpuRef) splitStat = { interp: cpuRef.stats.interp, busyMs: inSliceMs - sysMs, wall: at() };
      lastWorkMs = Date.now(); lastIdleInterp = -1;
    }
  };
  // 事件結束（SAMPLER_END=event）：Enter 之後，客體回到閒置等待（管線空、無計時器）且連續 IDLE_MS 毫秒沒有新指令工作，就收尾。
  // 閒置鉤子在 wsrv_host 的管線等待迴圈裡呼叫；丟出 IdleEnd 讓 runSlice 的 catch 收尾（與 DeadlineError 同一路徑）。
  let splitStat = null, lastWorkMs = 0, lastIdleInterp = -1, idleInfo = null;
  const EVENT_END = process.env.SAMPLER_END === 'event';
  const IDLE_MS = +(process.env.SAMPLER_IDLE_MS || 5000);
  const onIdle = (reqCode, pendMs) => {
    if (!EVENT_END || phase !== 1 || done || !cpuRef) return;
    const now = Date.now(), n = cpuRef.stats.interp;
    if (n !== lastIdleInterp) { lastIdleInterp = n; lastWorkMs = now; }   // 兩次閒置觀察之間有新指令工作：重新計時
    if (now - lastWorkMs >= IDLE_MS) {
      idleInfo = { lastReqCode: reqCode === undefined ? null : reqCode, lastReqName: reqCode === undefined ? null : (REQ_NAMES[reqCode] || '?'), timerPendingMs: pendMs, quietMs: now - lastWorkMs };
      const e = new Error('IdleEnd：事件結束（Enter 之後客體閒置且無新指令工作）'); e.name = 'IdleEnd'; throw e;
    }
  };
  // 閒置鉤子只在事件結束模式下設定（沒設定時 wsrv_host 的 typeof 檢查為假，不呼叫）；run 訊息之前設定即可
  if (EVENT_END) { sandbox.__wineIdleHook = onIdle; globalThis.__wineIdleHook = onIdle; }
  if (inputScript) {
    // 事件到期送出；setTimeout 為主路徑，客體阻塞等待（GetMessage）時由 wsrv_host 等待迴圈的
    // __wineScriptHook 補送（§2.160）——卡住也要能截圖／按鍵，fired 旗標防重複。
    const fireItem = (item) => {
      if (item.__fired) return; item.__fired = true;
      const ev = item.ev || {};
      inputEvents.push({ scheduledMs: item.at, t: +at().toFixed(2), label: item.label || ev.label || null, ev });
      if (ev.t === 'shot') { takeShot(ev.label || item.label || 'shot', item.at); return; }
      if (ev.t === 'rlog') { self_.onmessage({ data: { type: 'record', op: ev.op, level: ev.level } }); return; }   // 執行紀錄：{t:'rlog',op:'start'|'stop',level}，停止時寫到截圖資料夾的 rlog.txt
      if (ev.t === 'key' && !ev.up && ev.vk === SPLIT_VK && (!SPLIT_LABEL || item.label === SPLIT_LABEL)) splitNow();
      self_.onmessage({ data: { type: 'input', ev } });
    };
    // 順序佇列（§2.160）：只送佇列頭，到期且等待條件滿足才送下一個——固定時序在機器負載變異下會錯位
    // （名字打進還沒出現的畫面）。item.waitWins=N：等第 N 個大視窗出現；item.waitFrames=N：等 GUI 幀數達 N；
    // item.at 仍為最早送出時刻。setInterval 輪詢＋等待迴圈鉤子雙路徑，fireItem 的 fired 旗標防重複。
    let scriptIdx = 0;
    const scriptHook = () => {
      const now = Date.now() - t0;
      while (scriptIdx < inputScript.length && !stateInfo && !stLoaded) {   // 存檔驗收開始後不再送輸入：時間表照真實時間，兩段會插在不同的地方
        const item = inputScript[scriptIdx];
        if (item.at > now) break;
        if (item.waitWins) { const seen = new Set(); for (const e of timeline) if (e.k === 'win' && !e.gone && e.w >= 300 && e.h >= 300) seen.add(e.hwnd); if (seen.size < item.waitWins) break; }
        if (item.waitFrames) { let n = 0; for (const e of timeline) if (e.k === 'frame') n++; if (n < item.waitFrames) break; }
        if (item.delayMs) { if (!item.__readyAt) item.__readyAt = now; if (now - item.__readyAt < item.delayMs) break; }
        scriptIdx++; fireItem(item);
      }
    };
    const scriptTimer = setInterval(scriptHook, 100); if (scriptTimer.unref) scriptTimer.unref();
    sandbox.__wineScriptHook = scriptHook; globalThis.__wineScriptHook = scriptHook;
  } else for (const [ms, ev] of script)
    setTimeout(() => {
      inputEvents.push({ scheduledMs: ms, t: +at().toFixed(2), label: null, ev });
      // 分段點在客體實際收到按鍵時記錄（時間點取定在注入的那一刻）
      if (ev.t === 'key' && !ev.up && ev.vk === SPLIT_VK) splitNow();
      self_.onmessage({ data: { type: 'input', ev } });
    }, ms);
  // SAMPLER_APP_DIR=<目錄>：把程式資料夾的附帶檔案（遞迴，單檔 ≤4MB、總量 ≤16MB，略過 exe 本身）
  // 以 appFiles 交給 Worker，掛在 exe 旁邊（/.wine-exe）。SAMPLER_APP_SKIP=逗號分隔的相對目錄名可略過子目錄。
  // SAMPLER_APP_MAXFILE_MB／SAMPLER_APP_MAXTOTAL_MB 可調上限（Quake pak0.pak 18.7MB 需要）；超限略過的檔案會印出來。
  let appFiles;
  if (process.env.SAMPLER_APP_DIR) {
    appFiles = {};
    const skip = new Set((process.env.SAMPLER_APP_SKIP || '').split(',').filter(Boolean));
    let total = 0;
    const walk = (dir, rel) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const r = rel ? rel + '/' + e.name : e.name;
        if (e.isDirectory()) { if (!skip.has(r)) walk(path.join(dir, e.name), r); continue; }
        if (r === path.basename(exePath) || skip.has(r)) continue;   // 略過清單也適用單一檔案
        const st = fs.statSync(path.join(dir, e.name));
        // SAMPLER_APP_LAZY_MB=<n>（預設關）：大於 n MB 的檔案不載入記憶體，給覆蓋層一個按需讀磁碟的物件
        // （覆蓋層只用 .length 與 .subarray(start,end)）。Diablo II 的資料檔約 2 GB，整包載入放不下。
        const lazyMB = +process.env.SAMPLER_APP_LAZY_MB || 0;
        if (lazyMB && st.size > lazyMB * 1024 * 1024) {
          const hfd = fs.openSync(path.join(dir, e.name), 'r');
          appFiles[r] = { length: st.size, subarray: (a, b) => { const n = Math.max(0, Math.min(b === undefined ? st.size : b, st.size) - a); const buf = Buffer.allocUnsafe(n); return buf.subarray(0, fs.readSync(hfd, buf, 0, n, a)); } };
          continue;
        }
        const maxFile = (+process.env.SAMPLER_APP_MAXFILE_MB || 4) * 1024 * 1024;
        const maxTotal = (+process.env.SAMPLER_APP_MAXTOTAL_MB || 16) * 1024 * 1024;
        if (st.size > maxFile || total + st.size > maxTotal) { console.log('appFiles 略過（超限）', r, st.size); continue; }
        appFiles[r] = new Uint8Array(fs.readFileSync(path.join(dir, e.name)));
        total += st.size;
      }
    };
    walk(process.env.SAMPLER_APP_DIR, '');
    console.log('appFiles', Object.keys(appFiles).length, '檔', total, '位元組');
  }
  // SAMPLER_CDROM_DIR / SAMPLER_CDROM_ISO (HANDOFF 2.124): mount virtual CD-ROM D:
  // (SAMPLER_CDROM_LETTER overrides). DIR sends a file snapshot, ISO sends raw
  // bytes parsed by virtual_media ISO9660 in the worker; same dosdevice wiring.
  // SAMPLER_REGISTRY_JSON=<registry.json 路徑>：安裝引擎寫入 prefix 保存區的登錄 journal，帶入 msg.registryJournal
  let registryJournal;
  if (process.env.SAMPLER_REGISTRY_JSON) {
    registryJournal = JSON.parse(fs.readFileSync(process.env.SAMPLER_REGISTRY_JSON, 'utf8'));
    console.log('registryJournal', process.env.SAMPLER_REGISTRY_JSON, (registryJournal.keys || []).length, 'keys');
  }
  let cdromFiles, cdromIso;
  if (process.env.SAMPLER_CDROM_ISO) {
    cdromIso = new Uint8Array(fs.readFileSync(process.env.SAMPLER_CDROM_ISO));
    console.log('cdromIso', process.env.SAMPLER_CDROM_ISO, cdromIso.length, 'bytes');
  } else if (process.env.SAMPLER_CDROM_DIR) {
    cdromFiles = {}; let cdTotal = 0;
    const walkCd = (dir, rel) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const r = rel ? rel + '/' + e.name : e.name;
        if (e.isDirectory()) { walkCd(path.join(dir, e.name), r); continue; }
        const st = fs.statSync(path.join(dir, e.name));
        if (cdTotal + st.size > (+process.env.SAMPLER_CDROM_MAXTOTAL_MB || 256) * 1024 * 1024) { console.log('cdromFiles skip (over limit)', r, st.size); continue; }
        cdromFiles[r] = new Uint8Array(fs.readFileSync(path.join(dir, e.name))); cdTotal += st.size;
      }
    };
    walkCd(process.env.SAMPLER_CDROM_DIR, '');
    console.log('cdromFiles', Object.keys(cdromFiles).length, 'files', cdTotal, 'bytes');
  }
  // SAMPLER_CDROM_SINE=<秒>（HANDOFF 2.125）：合成一條 440Hz audio track PCM 掛上虛擬光碟，
  // 供 mcicda TOC/MCI 驗證（RMS 非零可驗）；不設就沒有 audio track。
  // SAMPLER_CDROM_AUDIO_DIR=<資料夾>：依檔名順序把 *.wav（16 位元立體聲 44.1／22.05 kHz）當成光碟音軌
  // （第 2 軌起）；SAMPLER_CDROM_AUDIO_SEC 限每軌秒數（省記憶體）。
  let cdromAudioTracks;
  if (process.env.SAMPLER_CDROM_AUDIO_DIR) {
    const dir = process.env.SAMPLER_CDROM_AUDIO_DIR, limit = +process.env.SAMPLER_CDROM_AUDIO_SEC || 0;
    cdromAudioTracks = fs.readdirSync(dir).filter((f) => /\.wav$/i.test(f)).sort().map((f) => {
      const b = fs.readFileSync(path.join(dir, f));
      let off = 12, rate = 0, data = null;
      while (off + 8 <= b.length) {
        const id = b.toString('ascii', off, off + 4), n = b.readUInt32LE(off + 4);
        if (id === 'fmt ') { if (b.readUInt16LE(off + 10) !== 2 || b.readUInt16LE(off + 22) !== 16) throw new Error('只支援 16 位元立體聲：' + f); rate = b.readUInt32LE(off + 12); }
        if (id === 'data') data = b.subarray(off + 8, off + 8 + n);
        off += 8 + n + (n & 1);
      }
      const dup = 44100 / rate; if (!data || (dup !== 1 && dup !== 2)) throw new Error('不支援的取樣率或缺資料：' + f);
      const frames = Math.min(data.length >> 2, limit ? limit * rate : Infinity);
      const pcm = new Uint8Array(frames * dup * 4);
      for (let i = 0; i < frames; i++) for (let k = 0; k < dup; k++) pcm.set(data.subarray(i * 4, i * 4 + 4), (i * dup + k) * 4);
      return { title: f, pcm };
    });
    console.log('cdromAudioTracks', cdromAudioTracks.length, '軌');
  }
  if (process.env.SAMPLER_CDROM_SINE) {
    const secs = Math.max(1, +process.env.SAMPLER_CDROM_SINE || 3);
    const pcm = new Uint8Array(Math.floor(secs * 44100) * 4);
    const dv = new DataView(pcm.buffer);
    for (let i = 0; i < secs * 44100; i++) {
      const v = Math.round(Math.sin(2 * Math.PI * 440 * i / 44100) * 12000);
      dv.setInt16(i * 4, v, true); dv.setInt16(i * 4 + 2, v, true);
    }
    cdromAudioTracks = [{ title: 'sine440', pcm }];
    console.log('cdromAudioTracks sine440', secs, 's', pcm.length, 'bytes');
  }
  if (!process.env.WINE_AUDIO_STATS) process.env.WINE_AUDIO_STATS = '1';   // 產品預設不印聲音統計行；取樣器靠它驗證聲音真的到出口（設 0 可關）
  loadPhases.runMsgAt = +at().toFixed(2);
  // SAMPLER_MODWARM=1 或 JSON（預設關）：背景暖機（mod_warm.js）；統計在結果檔 modWarm 與 STATE play 的 LONG 行
  self_.onmessage({ data: { type: 'run', modWarm: process.env.SAMPLER_MODWARM ? (process.env.SAMPLER_MODWARM === '1' ? true : JSON.parse(process.env.SAMPLER_MODWARM)) : undefined, assets, exe, exeName: path.basename(exePath), appFiles, cdromFiles, cdromIso, registryJournal, cdromAudioTracks, cdromLetter: process.env.SAMPLER_CDROM_LETTER || undefined, screen: process.env.SAMPLER_SCREEN ? process.env.SAMPLER_SCREEN.split('x').map(Number) : undefined, args: process.env.SAMPLER_ARGS ? JSON.parse(process.env.SAMPLER_ARGS) : [], files, cwd: '/work50', env: Object.fromEntries(['EXCDBG', 'GUIDBG', 'UNIX_TRACE', 'REQSTATS', 'CBDBG', 'WINEDEBUG', 'WINEDLLOVERRIDES', 'WINE_HOST_SHIMS', 'WINE_MCI_ALL', 'WINE_WINVER', 'WINE_DISK_CAP_MB', 'WINE_SMC_RO', 'WINE_RASTER_HOST', 'WINE_OPT', 'WINE_STRCMP_ACCEL', 'WINE_COOP_TIMED_YIELD', 'WINE_STALL_TRACE', 'FDBG', 'MAPDBG', 'CDDBG', 'FREERANGE_DEBUG', 'WINE_FAKE_PTHREAD', 'WINE_COOP_PTHREAD', 'WINE_COOP_DEBUG', 'WINE_COOP_SLEEP_YIELD', 'WINE_STALL_TRACE', 'WINE_PACE_TRACE', 'WINE_COOP_YIELD_MS', 'WINE_COOP_PENDING_MS', 'WINE_COOP_SLICE_INSTR', 'WINE_SELECT_COOP_MIN_MS', 'WINE_HOST_SLEEP_BUSY_MS', 'WINE_PEEK_CACHE_MS', 'WINE_PEEK_FAST', 'WINE_CALLONE_TRACE', 'WINE_CURSOR_CACHE_MS', 'WINE_PROP_FAST', 'WINE_SHAPE_TRACE', 'WINE_MIRROR_SNAP', 'WINE_SHARED_HOT_BYTES', 'WINE_SELECT_TRACE', 'WINE_FERASE_MIN_ORDER', 'WINE_FERASE_PARENT', 'WINE_FERASE_ALL', 'WINE_SHELL_INVALIDATE', 'WINE_YIELD_MC', 'M1_JIT_ENABLE', 'WINE_STALL_LOG', 'WINE_GHOSTDBG', 'SAMPLER_CHAIN_ENTRIES', 'WINE_NATIVE_SCREEN', 'WINE_GFX_TRACE', 'WINE_AUDIO_STATS', 'WINE_AUDIO_WORKER', 'WINE_AUDIO_PULL'] /* r749 */.filter((k) => process.env[k]).map((k) => [k, process.env[k]])), live: true, auxSpawn: process.env.WINE_AUDIO_WORKER === '1' || undefined, inputDebug: !!process.env.SAMPLER_INPUTDBG || undefined, jit: jitOn, accel: !!process.env.M1_ACCEL, audioGain: process.env.SAMPLER_AUDIO_GAIN !== undefined ? +process.env.SAMPLER_AUDIO_GAIN : undefined, presentMode: process.env.SAMPLER_PRESENT_MODE || undefined, jitThreshold: +(process.env.SAMPLER_THRESHOLD || 0) || undefined, jitDeferInstr: process.env.SAMPLER_DEFER_INSTR !== undefined ? +process.env.SAMPLER_DEFER_INSTR : undefined, jitDeferThreshold: +(process.env.SAMPLER_DEFER_THR || 0) || undefined, overlayPersist: (process.env.SAMPLER_OVERLAY_PERSIST && process.env.SAMPLER_OVERLAY_PERSIST !== '0') || !!process.env.SAMPLER_OVERLAY_EXPORT || undefined, overlayImport: overlayImportBundle || undefined } });

  // 結束：寫出結果（只執行一次）。由 runSlice 返回後（牆鐘到期）或後備計時器呼叫。
  function finish(why) {
    if (done) return; done = true;
    // §2.348 牆鐘截止時客體未正常結束，worker 結束路徑的 overlay_export 跑不到；
    // 收尾前先呼叫 worker 掛的 hook 匯出存檔 bundle（未開 overlay 時 hook 不存在/no-op）。
    if (!overlayExportInfo && (process.env.SAMPLER_OVERLAY_PERSIST || process.env.SAMPLER_OVERLAY_EXPORT)) {
      try { const hook = globalThis.__wineOverlayExportNow || sandbox.__wineOverlayExportNow; if (hook) hook(); } catch (e) { overlayExportInfo = { error: e.message }; }
    }
    if (outerSliceStart !== null) { inSliceMs += performance.now() - outerSliceStart; outerSliceStart = null; }
    if (tcFlushSync) tcFlushSync();   // §2.458 sync drain 殘量，不計入 busy（inSlice 已結算）
    const wall = at();
    const cpu = cpuRef;
    const mods = cpu ? ldrModules(cpu) : [];
    const modOf = (eip) => {
      for (const m of mods) if (eip >= m.base && eip < m.base + m.size) return m.name + '+0x' + (eip - m.base).toString(16);
      return '0x' + (eip >>> 0).toString(16);
    };
    // 合併兩段（逐 eip）供 top／byModule；分段各自的直方圖另列
    const comb = new Map();
    for (const M of phases) for (const [eip, e] of M) { const c = comb.get(eip) || { jit: 0, interp: 0, ns: 0 }; c.jit += e.jit; c.interp += e.interp; c.ns += e.ns; comb.set(eip, c); }
    const full = Array.from(comb.entries()).map(([eip, e]) => ({ eip: '0x' + (eip >>> 0).toString(16), where: modOf(eip), jit: e.jit, interp: e.interp, ms: +e.ns.toFixed(1) }));
    if (process.env.SAMPLER_FULL) fs.writeFileSync(process.env.SAMPLER_FULL, JSON.stringify(full));
    if (process.env.SAMPLER_PCM_WAV) {
      // 依 id 分路、依到達時間戳混音補零：同路 chunk 依序排（不早於到達
      // 時間），不同路（wine-pcm/wine-cdaudio）相加而非串接，間隔補靜音。
      // 舊版直接 append 會把間隔吃掉、兩路串接，錄影 wav 不是即時混音。
      let pcm = Buffer.alloc(0);
      if (pcmChunks.length) {
        const t0 = pcmChunks[0].t;
        const cursor = new Map(); let totalFrames = 0;
        const placed = pcmChunks.map((c) => {
          const frames = Math.floor(c.pcm.length / 4);
          const start = Math.max(Math.round((c.t - t0) * 44100), cursor.get(c.id) || 0);
          cursor.set(c.id, start + frames);
          totalFrames = Math.max(totalFrames, start + frames);
          return { start, frames, pcm: c.pcm };
        });
        const mix = new Int32Array(totalFrames * 2);
        for (const c of placed) for (let f = 0; f < c.frames; f++) {
          mix[(c.start + f) * 2] += c.pcm.readInt16LE(f * 4);
          mix[(c.start + f) * 2 + 1] += c.pcm.readInt16LE(f * 4 + 2);
        }
        pcm = Buffer.alloc(totalFrames * 4);
        for (let i = 0; i < mix.length; i++) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, mix[i])), i * 2);
      }
      const hdr = Buffer.alloc(44);
      hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + pcm.length, 4); hdr.write('WAVEfmt ', 8);
      hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(2, 22);
      hdr.writeUInt32LE(44100, 24); hdr.writeUInt32LE(44100 * 4, 28); hdr.writeUInt16LE(4, 32);
      hdr.writeUInt16LE(16, 34); hdr.write('data', 36); hdr.writeUInt32LE(pcm.length, 40);
      fs.writeFileSync(process.env.SAMPLER_PCM_WAV, Buffer.concat([hdr, pcm])); }
    const rows = full.slice().sort((a, b) => b.ms - a.ms);
    const byMod = {};
    for (const r of full) { const k = r.where.split('+')[0]; const b = byMod[k] || (byMod[k] = { ms: 0, jit: 0, interp: 0 }); b.ms += r.ms; b.jit += r.jit; b.interp += r.interp; }
    for (const k of Object.keys(byMod)) byMod[k].ms = +byMod[k].ms.toFixed(1);
    // 熱點直方圖：每段一份，依（模組，最近匯出函式名）彙總前 HOT_N 名與佔比（佔比以該段總時間為分母）
    const hotOf = (M) => {
      if (!cpu) return null;
      let total = 0; const agg = new Map();
      for (const [eip, e] of M) {
        total += e.ns;
        const k = fnKeyOf(cpu, mods, eip);
        const a = agg.get(k) || { ms: 0, jit: 0, interp: 0, eips: 0 };
        a.ms += e.ns; a.jit += e.jit; a.interp += e.interp; a.eips++; agg.set(k, a);
      }
      return {
        totalMs: +total.toFixed(1),
        top: Array.from(agg.entries()).sort((a, b) => b[1].ms - a[1].ms).slice(0, HOT_N).map(([k, a]) => ({
          fn: k, ms: +a.ms.toFixed(1), pct: total ? +(100 * a.ms / total).toFixed(2) : 0, jit: a.jit, interp: a.interp, eips: a.eips,
        })),
      };
    };
    const hot = lite ? null : { before: hotOf(phases[0]), after: hotOf(phases[1]), splitAt, splitVk: SPLIT_VK, splitLabel: SPLIT_LABEL };
    const compileLog = cpu && cpu.compileLog ? cpu.compileLog.map((r) => [...r, modOf(r[1])]) : undefined;
    const stats = cpu ? {
      interp: cpu.stats.interp, jitCalls: cpu.stats.jitCalls, compiled: cpu.stats.compiled, compileMs: +cpu.stats.compileMs.toFixed(1),
      flushes: cpu.stats.flushes || 0, flushWhy: cpu.stats.flushWhy || {}, smc: cpu.stats.smc || 0, smcPages: cpu.smcPages ? cpu.smcPages.size : 0, evicted: cpu.stats.evicted || 0, validateCalls: cpu.stats.validateCalls || 0, validateSkipped: cpu.stats.validateSkipped || 0, blockCounts: cpu.__cnt ? cpu.__cnt.out() : undefined, validateBytes: cpu.stats.validateBytes || 0, blocksSize: cpu.blocks.size, rerun: cpu.stats.rerun || 0, failed: cpu.stats.failed.length, escapeHits: cpu.stats.escape || 0,
      validateMs: +(cpu.stats.validateMs || 0).toFixed(1), validateRanges: cpu.stats.validateRanges || 0, validateMaxMs: +(cpu.stats.validateMaxMs || 0).toFixed(2), validateMaxEip: cpu.stats.validateMaxEip ? '0x' + cpu.stats.validateMaxEip.toString(16) : null, validateMaxBytes: cpu.stats.validateMaxBytes || 0, validateMaxRanges: cpu.stats.validateMaxRanges || 0, validateSlowCalls: cpu.stats.validateSlowCalls || 0, validateSlowMs: +(cpu.stats.validateSlowMs || 0).toFixed(1), memBytes: cpu.memBytes, smcPageList: cpu.smcPages ? Array.from(cpu.smcPages).map((x) => '0x' + (x << 12).toString(16)) : [],
      gateWhy: cpu.stats.gateWhy || null,
      jitBfs: cpu.stats.jitBfs || null,   // §2.284 BFS 骨架 counters
      optCapInstr: cpu.optCapInstr == null ? 512 : cpu.optCapInstr | 0, optCapTrunc: cpu.stats.optCapTrunc || 0, optCapDroppedInstr: cpu.stats.optCapDroppedInstr || 0, optCapKeptInstr: cpu.stats.optCapKeptInstr || 0,   // S2.736 export (was missing)
      chainStats: cpu.chainStats ? { hit: cpu.S[118] >>> 0, miss: cpu.S[119] >>> 0, deep: cpu.S[120] >>> 0 } : null,   // §2.416
      chainEntries: cpu.cacheEntries || 2048, chainPublish: cpu.stats.chainPublish || 0,   // §2.418 chainEvictOther: cpu.stats.chainEvictOther || 0, chainRepublishSame: cpu.stats.chainRepublishSame || 0,   // §2.416
      tcacheHits: cpu.stats.tcacheHits || 0, tcacheMisses: cpu.stats.tcacheMisses || 0,
    scanCacheHits: cpu.stats.scanCacheHits || 0, scanCacheMisses: cpu.stats.scanCacheMisses || 0,   // §2.459
      scanHitMs: +(cpu.stats.scanHitMs || 0).toFixed(1), scanMissMs: +(cpu.stats.scanMissMs || 0).toFixed(1),   // §2.463
      scanDecodeHits: cpu.stats.scanDecodeHits || 0, scanDecodeMisses: cpu.stats.scanDecodeMisses || 0, scanDecodeSmc: cpu.stats.scanDecodeSmc || 0, scanInstrs: cpu.stats.scanInstrs || 0, scanBytes: cpu.stats.scanBytes || 0,
      tcacheHitBytes: cpu.stats.tcacheHitBytes || 0, tcacheMs: +(cpu.stats.tcacheMs || 0).toFixed(1),
      tcachePreloadMs: cpu.stats.tcachePreloadMs || 0, tcachePreloaded: cpu.stats.tcachePreloaded || 0,
      modCacheHits: cpu.stats.modCacheHits || 0, modCacheMisses: cpu.stats.modCacheMisses || 0, modPrecompile: cpu.stats.modPrecompile || null,   // §2.460/§2.461
      modDedup: cpu.modDedupStats ? (() => { let total = 0, totalBytes = 0, dupCount = 0, dupBytes = 0, maxN = 0; for (const e of cpu.modDedupStats.values()) { total += e.n; totalBytes += e.n * e.bytes; dupCount += e.n - 1; dupBytes += (e.n - 1) * e.bytes; if (e.n > maxN) maxN = e.n; } return { total, totalBytes, distinct: cpu.modDedupStats.size, dupCount, dupBytes, dupByteSharePct: totalBytes ? +(100 * dupBytes / totalBytes).toFixed(2) : 0, maxN }; })() : null,
      modHist: cpu.stats.modHist ? Object.fromEntries(Object.entries(cpu.stats.modHist).map(([k, v]) => [k, { n: v.n, bytes: v.bytes, ms: +v.ms.toFixed(1) }])) : null,
      batch: cpu.batchCompile ? { queued: cpu.stats.batchQueued || 0, flushes: cpu.stats.batchFlushes || 0, merged: cpu.stats.batchMerged || 0, dropped: cpu.stats.batchDropped || 0, fallback: cpu.stats.batchFallback || 0, fallbackFail: cpu.stats.batchFallbackFail || 0, pending: cpu._batchQ ? cpu._batchQ.size : 0 } : null,
      tcacheKeyMs: +(cpu.stats.tcacheKeyMs || 0).toFixed(1),
      collectPush: cpu.stats.collectPush || 0, collectDup: cpu.stats.collectDup || 0, collectCapInstr: cpu.stats.collectCapInstr || 0,
      keyCacheHit: cpu.stats.keyCacheHit || 0, keyCacheMiss: cpu.stats.keyCacheMiss || 0, keyBlocks: cpu.stats.keyBlocks || 0,   // §2.467
      tcacheKeyBytes: cpu.stats.tcacheKeyBytes || 0,
      tcachePut: tcPutStats,   // §2.458 async put 統計（queued/written/errors/flushMs）
      liveBlocks: Array.from(cpu.blocks.values()).filter(Boolean).length, jitInstr: cpu.countJitInstr ? cpu.S[31] : null,
      threshold: cpu.threshold, maxCompiled: cpu.maxCompiled,
      compileHist: (() => { const h = {}; let recompiles = 0; for (const n of cpu.compileCount.values()) { h[n] = (h[n] || 0) + 1; recompiles += Math.max(0, n - 1); } return { uniqueEips: cpu.compileCount.size, recompiles, hist: h }; })(),
      compileParts: cpu.stats.compileParts ? { genMs: +cpu.stats.compileParts.genMs.toFixed(1), modMs: +cpu.stats.compileParts.modMs.toFixed(1), instMs: +cpu.stats.compileParts.instMs.toFixed(1), bytes: cpu.stats.compileParts.bytes, cblocks: cpu.stats.compileParts.cblocks, collectMs: +(cpu.stats.compileParts.collectMs || 0).toFixed(1), setupMs: +(cpu.stats.compileParts.setupMs || 0).toFixed(1), liveMs: +(cpu.stats.compileParts.liveMs || 0).toFixed(1), emitMs: +(cpu.stats.compileParts.emitMs || 0).toFixed(1) } : null,
    } : null;
    // 逃脫前 N 名（SAMPLER_ESC_N，預設 10）；全部逃脫的命中數合計與各 reason 的彙總一併輸出
    const ESC_N = +(process.env.SAMPLER_ESC_N || 10);
    const escAll = cpu && cpu.escInfo ? Array.from(cpu.escInfo.values()).sort((a, b) => b.hits - a.hits) : [];
    const escapes = escAll.slice(0, ESC_N).map((r) => ({ eip: '0x' + (r.eip >>> 0).toString(16), where: modOf(r.eip), desc: r.desc, reason: r.reason, hits: r.hits }));
    const escTotal = escAll.reduce((s, r) => s + r.hits, 0);
    const escByReason = {};
    for (const r of escAll) { const k = String(r.reason || '').slice(0, 80); escByReason[k] = (escByReason[k] || 0) + r.hits; }
    // 編譯失敗（stats.failed）的原因彙總：與 escByReason 對稱，否則只有總數看不出是驗證失敗還是次數上限
    const failedByReason = {}; const failedSamples = cpu ? cpu.stats.failed.slice(0, 24).map((f) => ({ eip: f.eip, why: f.why, stack: f.stack })) : [];   // §2.270
    if (cpu) for (const f of cpu.stats.failed) { const k = String(f.why || '').slice(0, 4000); failedByReason[k] = (failedByReason[k] || 0) + 1; }
    const gapTop = Array.from(gaps.entries()).map(([k, g]) => ({ at: k, n: g.n, ms: +g.ms.toFixed(0) })).sort((a, b) => b.ms - a.ms).slice(0, 15);
    const inSec = inSliceMs / 1000;
    const winAppear = [];   // 首次出現的 (hwnd, 尺寸) 與時間（寬高都 ≥ 300）
    const seenW = new Set();
    for (const e of timeline) if (e.k === 'win' && !e.gone && e.w >= 300 && e.h >= 300 && !seenW.has(e.hwnd)) { seenW.add(e.hwnd); winAppear.push({ t: +e.t.toFixed(2), hwnd: e.hwnd, w: e.w, h: e.h }); }
    if (process.env.SAMPLER_DUMP) for (const [h, f] of surfaces.entries()) { materializeSurface(f); fs.writeFileSync(process.env.SAMPLER_DUMP + '_' + h + '.bin', Buffer.from(f.bits.buffer, f.bits.byteOffset, f.bits.byteLength)); }
    // SAMPLER_MEMDUMP="330000:16384:C:\\path\\gen.bin,..." hex addr:len:file, dump guest memory at end (Diablo generated blitter, HANDOFF 2.133)
    if (process.env.SAMPLER_MEMDUMP && (cpuRef||cpu)) for (const spec of process.env.SAMPLER_MEMDUMP.split(',')) {
      const [a, n, ...rest] = spec.split(':'); const addr = parseInt(a, 16) >>> 0, len = parseInt(n, 10);
      fs.writeFileSync(rest.join(':'), Buffer.from(new Uint8Array((cpuRef||cpu).dv.buffer, addr, len)));
      console.log('memdump', a, len, rest.join(':'));
    }
    // SAMPLER_MEMSCAN="d6314e47:10240:C:\\path\\ring.bin"（§2.182）：掃 guest memory 找 magic
    // header {magic,ringPtr,countPtr,entries}，dump ring 並把 header/計數寫進 res.memscan。
    // 通用診斷匯出：guest diag ring 無 log 通道時用（ddraw shim dg_ring）。
    let memscan = null;
    if (process.env.SAMPLER_MEMSCAN && (cpuRef || cpu)) {
      const [mg, ln, ...rest] = process.env.SAMPLER_MEMSCAN.split(':');
      const magic = parseInt(mg, 16) >>> 0, len = parseInt(ln, 10);
      const dv = (cpuRef || cpu).dv, u32 = new Uint32Array(dv.buffer);
      for (let i = 0; i + 3 < u32.length; i++) {
        if (u32[i] !== magic) continue;
        const ringPtr = u32[i + 1] >>> 0, cntPtr = u32[i + 2] >>> 0, entries = u32[i + 3] >>> 0;
        if (!ringPtr || ringPtr + len > dv.byteLength || !cntPtr || cntPtr + 4 > dv.byteLength || entries > 65536) continue;
        fs.writeFileSync(rest.join(':'), Buffer.from(new Uint8Array(dv.buffer, ringPtr, len)));
        memscan = { hdrWords: Array.from(u32.subarray(i, i + 16)).map((v) => '0x' + (v >>> 0).toString(16)), hdr: '0x' + (i * 4).toString(16), ringPtr: '0x' + ringPtr.toString(16), count: dv.getUint32(cntPtr, true), entries, len, file: rest.join(':') };
        console.log('memscan', JSON.stringify(memscan));
        break;
      }
      if (!memscan) console.log('memscan magic not found', mg);
    }
    // SAMPLER_SURFSCAN="640x482:C:\\path\\surf.bin"（§2.183）：掃 shared memory 找
    // BITMAPINFOHEADER{40,W,-H,1|32<<16,0,W*H*4}（win32u window_surface 的 color_info），
    // 回報命中位址/周邊 words 與候選 color_bits 指標的內容統計，並 dump 最佳候選 raw BGRA。
    // 用途：dialog surface 從未 surf_flush 到宿主（§2.182）時，證明 surface 存在且內容正確，
    // 並量出 struct 佈局偏移，供宿主 reflush 註冊未 flush 的 surface（免重建 unix_min）。
    let surfscan = null;
    if (process.env.SAMPLER_SURFSCAN && (cpuRef || cpu)) {
      const [dim, ...rest] = process.env.SAMPLER_SURFSCAN.split(':');
      const [sw, sh] = dim.split('x').map(Number), outFile = rest.join(':');
      const dv = (cpuRef || cpu).dv, u32 = new Uint32Array(dv.buffer), u8 = new Uint8Array(dv.buffer);
      const len = sw * sh * 4, hits = [], allDims = {};
      for (let i = 0; i + 5 < u32.length; i++) {
        if (u32[i] === 40 && u32[i + 3] === (1 | (32 << 16)) && u32[i + 4] === 0 &&
            u32[i + 1] >= 300 && u32[i + 1] <= 4096 && Math.abs(u32[i + 2] | 0) >= 200 && Math.abs(u32[i + 2] | 0) <= 4096) {
          const k = u32[i + 1] + 'x' + (u32[i + 2] | 0) + ':' + u32[i + 5];
          (allDims[k] = allDims[k] || []).push('0x' + (i * 4).toString(16));
        }
        if (u32[i] !== 40 || u32[i + 1] !== sw || Math.abs(u32[i + 2] | 0) !== sh ||
            u32[i + 3] !== (1 | (32 << 16)) || u32[i + 4] !== 0) continue;
        const hdr = i * 4, around = [];
        for (let j = -16; j < 24; j++) around.push((u32[i + j] >>> 0).toString(16));
        const cands = [];
        for (let j = -16; j < 24; j++) {
          const p = u32[i + j] >>> 0;
          if (!p || (p & 3) || p + len > dv.byteLength || p === hdr) continue;
          let nz = 0, alpha0 = 0, n = 0;
          for (let k = 0; k < len; k += 16) { n++; if (u8[p + k] | u8[p + k + 1] | u8[p + k + 2]) nz++; if (!u8[p + k + 3]) alpha0++; }
          cands.push({ off: j * 4, ptr: '0x' + p.toString(16), nzPct: +(100 * nz / n).toFixed(1), alpha0Pct: +(100 * alpha0 / n).toFixed(1) });
        }
        hits.push({ hdr: '0x' + hdr.toString(16), around, cands });
        if (hits.length >= 8) break;
      }
      let best = null;
      // §2.183 佈局（1024x768 對照驗證）：color_bits 指標在 color_info 前 4 bytes（hdr-4），
      // 其前依序為 width/height；優先 dump 該指標，即使內容全零（全零本身就是證據）。
      for (const h of hits) for (const c of h.cands)
        if (c.off === -4 && parseInt(c.ptr, 16) > 0x100000) best = { ...c, hdr: h.hdr };
      if (!best) for (const h of hits) for (const c of h.cands)
        if (c.nzPct > 1 && c.alpha0Pct > 90 && (!best || c.nzPct > best.nzPct)) best = { ...c, hdr: h.hdr };
      if (best && outFile) fs.writeFileSync(outFile, Buffer.from(u8.subarray(parseInt(best.ptr, 16), parseInt(best.ptr, 16) + len)));
      surfscan = { dim, hits, best, allDims, file: outFile || null };
      console.log('surfscan', JSON.stringify(surfscan).slice(0, 2000));
    }
    // SAMPLER_PNG=<前綴>：每個 GUI 表面另存 PNG（<前綴>_<hwnd>.png），便於肉眼檢查（量測工具，預設關閉）
    if (process.env.SAMPLER_PNG) for (const [h, f] of surfaces.entries()) { materializeSurface(f); require('./gui_png.js').save(process.env.SAMPLER_PNG + '_' + h + '.png', f); }
    const hashes = Array.from(surfaces.entries()).sort((a, b) => a[0] - b[0]).map(([h, f]) => { materializeSurface(f); let x = 0x811c9dc5; for (let i = 0; i < f.bits.length; i++) x = Math.imul(x ^ f.bits[i], 16777619); return h + ':' + (x >>> 0).toString(16); });
    const surfHash = (() => { let x = 0x811c9dc5; for (const s of hashes) for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 16777619); return (x >>> 0).toString(16); })();
    // §2.156 系統呼叫號→名稱：掃各模組匯出存根（b8 <num> ba <disp> ff d2，同 nt_table.js），
    // win32u 的 NtUser* 與 ntdll 的 Nt* 都在此形；同號取第一個（Zw 正規化為 Nt）。
    const sysNameByNum = new Map();
    if (cpuRef) for (const m of mods) for (const x of exportsOf(cpuRef, m.base)) {
      const a = (m.base + x.rva) >>> 0;
      try {
        if (cpuRef.dv.getUint8(a) !== 0xb8 || cpuRef.dv.getUint8(a + 5) !== 0xba || cpuRef.dv.getUint8(a + 10) !== 0xff || cpuRef.dv.getUint8(a + 11) !== 0xd2) continue;
        const num = cpuRef.dv.getUint32(a + 1, true);
        if (!sysNameByNum.has(num)) sysNameByNum.set(num, m.name + '!' + x.name.replace(/^Zw/, 'Nt'));
      } catch (_) { /* 客體狀態不完整 */ }
    }
    const sysAll = Array.from(sysByEax.entries()).map(([k, s]) => ({ eax: "0x" + k, name: sysNameByNum.get(parseInt(k, 16)) || null, n: s.n, ms: +s.ms.toFixed(0), exclMs: +s.exclMs.toFixed(0), cbMs: +s.cbMs.toFixed(0), hostMs: +s.hostMs.toFixed(0), compileMs: +s.compileMs.toFixed(0), interp: s.interp }));
    const sysTop = sysAll.slice().sort((a, b) => b.ms - a.ms).slice(0, 10);
    const sysTopExcl = sysAll.slice().sort((a, b) => b.exclMs - a.exclMs).slice(0, 10);
    const sysExclSumMs = sysAll.reduce((a, s) => a + s.exclMs, 0);   // 應≈sysMs（望遠鏡加總＝最外層總和）
    const busySec = (inSliceMs - sysMs) / 1000;
    // 固定工作量（事件結束模式）：Enter 注入到閒置收尾之間的直譯指令數與客體忙碌時間
    const fixed = EVENT_END && splitStat && cpu ? {
      splitAtWallSec: +splitStat.wall.toFixed(2), endWallSec: +wall.toFixed(2),
      interpFromEnter: cpu.stats.interp - splitStat.interp,
      busySecFromEnter: +(((inSliceMs - sysMs) - splitStat.busyMs) / 1000).toFixed(2),
      idleQuietMs: IDLE_MS, idle: idleInfo, interpTotal: cpu.stats.interp,
    } : null;
    // §2.154 pattern 彙總：n-gram 靜態次數＋以進入點 jit 次數加權的動態次數（複合區塊內迴圈會低估，屬排名訊號）
    const pattern = (() => {
      if (!cpu || !cpu.blockPatterns) return null;
      const grams = { 2: new Map(), 3: new Map(), 4: new Map() };
      let totInstr = 0, maxInstr = 0, totWasm = 0;
      const hotEntries = [];
      for (const [eip, bp] of cpu.blockPatterns) {
        totInstr += bp.ninstr; maxInstr = Math.max(maxInstr, bp.ninstr); totWasm += bp.wasmBytes;
        const dyn = (comb.get(eip) || {}).jit || 0;
        hotEntries.push({ eip: '0x' + (eip >>> 0).toString(16), where: modOf(eip), jit: dyn, ninstr: bp.ninstr, nblocks: bp.nblocks, wasmKB: +(bp.wasmBytes / 1024).toFixed(1) });
        for (const n of [2, 3, 4]) {
          const M = grams[n];
          for (let i = 0; i + n <= bp.seq.length; i++) {
            const k = bp.seq.slice(i, i + n).join(' ');
            const g = M.get(k) || { s: 0, d: 0 }; g.s++; g.d += dyn; M.set(k, g);
          }
        }
      }
      const topG = (n) => Array.from(grams[n].entries()).map(([seq, g]) => ({ seq, static: g.s, dyn: g.d }))
        .sort((a, b) => b.dyn - a.dyn).slice(0, 15);
      return {
        entries: cpu.blockPatterns.size, totInstr, avgInstr: +(totInstr / Math.max(1, cpu.blockPatterns.size)).toFixed(1),
        maxInstr, totWasmMB: +(totWasm / 1048576).toFixed(1),
        hotEntries: hotEntries.sort((a, b) => b.jit - a.jit).slice(0, 12),
        ngram2: topG(2), ngram3: topG(3), ngram4: topG(4),
      };
    })();
    const res = {
      mode: lite ? 'lite' : 'full', jit: jitOn, stuck, fixed, accel: !!process.env.M1_ACCEL, accelStats: cpuRef && cpuRef.accel ? cpuRef.accel.stats : null, stopReason: why, winAppear, surfHash, hashes, fileOut, overlayImport: overlayImportInfo, overlayExport: overlayExportInfo, endMsg: end,
      // SAMPLER_CRASHDUMP=1：結束時 dump CPU 現場（暫存器／lastEip 附近 bytes／stack／decode），診斷客體 crash 用（§2.107）
      crashDump: process.env.SAMPLER_CRASHDUMP && cpu ? (() => { try {
        const eip = cpu.lastEip >>> 0, u8 = new Uint8Array(cpu.dv.buffer);
        const hex = (a, n) => Array.from(u8.subarray(a, a + n)).map((b) => b.toString(16).padStart(2, '0')).join(' ');
        let dec = null; try { dec = JSON.stringify(cpu.decodeAt(eip)).slice(0, 500); } catch (e) { dec = 'decode err ' + e.message; }
        const esp = cpu.S[4] >>> 0, stack = [];
        for (let i = 0; i < 64; i++) stack.push('0x' + (cpu.dv.getUint32(esp + i * 4, true) >>> 0).toString(16));
        const words = (a, n) => { const o = []; for (let i = 0; i < n; i++) o.push('0x' + (cpu.dv.getUint32(a + i * 4, true) >>> 0).toString(16)); return o; };
        const ecx = cpu.S[1] >>> 0;
        return { excRecord: words(cpu.dv.getUint32(esp + 4, true) >>> 0, 20), context: words(cpu.dv.getUint32(esp + 8, true) >>> 0, 60),
          bytesEcx: hex(Math.max(0, ecx - 32), 96), globals4f6c80: words(0x4f6c80, 96),
          eip: '0x' + eip.toString(16), regs: Array.from(cpu.S.slice(0, 8)).map((v) => '0x' + (v >>> 0).toString(16)),
          bytesBefore: hex(Math.max(0, eip - 64), 64), bytesAt: hex(eip, 128), decode: dec, esp: '0x' + esp.toString(16), stack };
      } catch (e) { return { err: e.message }; } })() : null,
      stdout: Buffer.concat(out).toString('latin1').slice(0, +(process.env.SAMPLER_STDOUT_MAX || 200)), wallSec: +wall.toFixed(1),
      inRunSliceSec: +inSec.toFixed(2), outRunSliceSec: +(wall - inSec).toFixed(2), sliceCalls,
      sliceInclSec: +(sliceInclMs / 1000).toFixed(2), sliceMaxDepth, probeCount, firstSliceAt, loadPhases,
      sysSec: +(sysMs / 1000).toFixed(2), sysInclSec: +(sysInclMs / 1000).toFixed(2),
      sysExclSumSec: +(sysExclSumMs / 1000).toFixed(2), sysMaxDepth,
      busySec: +busySec.toFixed(2), sysTop, sysTopExcl, longSys,
      copyIdiom: cpu ? { hits: cpu.S[27] >>> 0, bytes: cpu.S[28] >>> 0, declines: cpu.S[29] >>> 0, declinesBig: cpu.S[30] >>> 0 } : null,   // §2.240
      fadeEvents: FADE_TRACE ? fadeEvents : null,
      sysBuckets: SYSBUCKET_MS ? { bucketMs: SYSBUCKET_MS, buckets: Array.from(sysBuckets.values()).sort((a, b) => a.t - b.t) } : null,
      sysNames: SYSBUCKET_MS ? Object.fromEntries(Array.from(sysByEax.keys()).map((k) => [k, sysNameByNum.get(parseInt(k, 16)) || null])) : null,
      hostStats: globalThis.__wineHostStats || null, guiDiag: globalThis.__wineGuiDiag || null,   // §2.174 GetProp 快取/Peek 分布
      reqStats: globalThis.__wineReqStats ? (() => { const s = globalThis.__wineReqStats; const by = Object.entries(s.byCode || {}).map(([name, e]) => ({ name, n: e.n, ms: +e.ms.toFixed(1), varBytes: e.varBytes, replyVarBytes: e.replyVarBytes })).sort((a, b) => b.ms - a.ms); return { ...s, byCode: undefined, codeNames: undefined, reqTop: by.slice(0, 15), reqTopByN: by.slice().sort((a, b) => b.n - a.n).slice(0, 15) }; })() : null,
      interpInstrPerBusySec: stats && busySec > 0 ? Math.round(stats.interp / busySec) : null,
      dispatches: nDispatch, hostGapMs: +gapNs.toFixed(0), gapTop, byModule: byMod, hot,
      entryDiag: (() => { if (!cpu || !cpu.entryDiag) return null; let tot = 0, totJit = 0; const rows = [];
        for (const [eip, e] of cpu.entryDiag) { tot += e.n; totJit += e.jit; const bp = cpu.blockPatterns && cpu.blockPatterns.get(eip);
          rows.push({ eip: '0x' + (eip >>> 0).toString(16), where: modOf(eip), n: e.n, jit: e.jit, exec: e.exec || 0, avgExec: e.n ? +((e.exec || 0) / e.n).toFixed(1) : 0, ninstr: bp ? bp.ninstr : null, est: bp ? e.n * bp.ninstr : null }); }
        rows.sort((a, b) => b.n - a.n); const byEst = rows.slice().sort((a, b) => (b.est || 0) - (a.est || 0)); const byExec = rows.slice().sort((a, b) => b.exec - a.exec); const totExec = rows.reduce((a, r) => a + r.exec, 0);
        return { entries: cpu.entryDiag.size, totalDispatch: tot, totalJit: totJit, totalExec: totExec, topByN: rows.slice(0, 40), topByEst: byEst.slice(0, 40), topByExec: byExec.slice(0, 40), top10ExecSharePct: totExec ? +(100 * byExec.slice(0, 10).reduce((a, r) => a + r.exec, 0) / totExec).toFixed(2) : 0,
          top10SharePct: tot ? +(100 * rows.slice(0, 10).reduce((a, r) => a + r.n, 0) / tot).toFixed(2) : 0 }; })(),
      branchProfile: (() => { if (!cpu || !cpu.branchProfile) return null; let samples = 0, skew90 = 0, skew99 = 0, skew90Samples = 0; const rows = [];
        for (const [eip, e] of cpu.branchProfile) { const n = e.taken + e.fall; samples += n; const mx = Math.max(e.taken, e.fall);
          if (n >= 10 && mx / n >= 0.9) { skew90++; skew90Samples += n; } if (n >= 10 && mx / n >= 0.99) skew99++;
          rows.push({ eip: '0x' + (eip >>> 0).toString(16), where: modOf(eip), taken: e.taken, fall: e.fall }); }
        rows.sort((a, b) => (b.taken + b.fall) - (a.taken + a.fall));
        // §2.436 declineCond NoProfile/LowSamples 站點交叉：編譯時無/少 profile 的站點，
        // 到跑完有多少長出 >=16 樣本且偏斜>=0.9（重編譯可回收上限）vs 仍無 profile。
        const sbC = cpu.stats && cpu.stats.jitBfs && cpu.stats.jitBfs.superblock;
        const cross = (set) => { if (!set) return null; let later16 = 0, laterSkew90 = 0, stillNone = 0, laterSamples = 0;
          for (const eip of set) { const e = cpu.branchProfile.get(eip); if (!e) { stillNone++; continue; }
            const n = e.taken + e.fall; laterSamples += n;
            if (n >= 16) { later16++; if (Math.max(e.taken, e.fall) >= 0.9 * n) laterSkew90++; } }
          return { uniqueSites: set.size, later16, laterSkew90, stillNone, laterSamples }; };
        const npCross = sbC ? cross(sbC._npSites) : null, lsCross = sbC ? cross(sbC._lsSites) : null;
        if (sbC) { delete sbC._npSites; delete sbC._lsSites; }
        return { sites: cpu.branchProfile.size, samples, skew90Sites: skew90, skew99Sites: skew99,
          skew90SampleSharePct: samples ? +(100 * skew90Samples / samples).toFixed(2) : 0, npCross, lsCross, top: rows.slice(0, 40) }; })(),
      indirectProfile: (() => { if (!cpu || !cpu.indirectProfile) return null; let samples = 0, callSites = 0, jmpSites = 0, single = 0, singleSamples = 0, top90 = 0, top90Samples = 0, topTargetSamples = 0, top90TargetSamples = 0, overflow = 0; const rows = [];
        const byKind = { call: { sites: 0, samples: 0, top90Sites: 0, top90TargetSamples: 0 }, jmp: { sites: 0, samples: 0, top90Sites: 0, top90TargetSamples: 0 } };
        for (const [eip, e] of cpu.indirectProfile) { samples += e.total; overflow += e.overflow; if (e.kind === 'call') callSites++; else jmpSites++;
          const bk = byKind[e.kind] || byKind.jmp; bk.sites++; bk.samples += e.total;
          let topTarget = null, topN = 0; for (const [t, n] of e.targets) if (n > topN) { topN = n; topTarget = t; }
          if (e.targets.size === 1 && !e.overflow) { single++; singleSamples += e.total; }
          topTargetSamples += topN; if (e.total >= 10 && topN / e.total >= 0.9) { top90++; top90Samples += e.total; top90TargetSamples += topN; bk.top90Sites++; bk.top90TargetSamples += topN; }
          rows.push({ eip: '0x' + (eip >>> 0).toString(16), where: modOf(eip), kind: e.kind, total: e.total, distinct: e.targets.size, overflow: e.overflow,
            topTarget: topTarget === null ? null : '0x' + (topTarget >>> 0).toString(16), topWhere: topTarget === null ? null : modOf(topTarget),
            topSharePct: e.total ? +(100 * topN / e.total).toFixed(2) : 0 }); }
        rows.sort((a, b) => b.total - a.total);
        return { sites: cpu.indirectProfile.size, callSites, jmpSites, samples, overflow,
          singleTargetSites: single, singleTargetSampleSharePct: samples ? +(100 * singleSamples / samples).toFixed(2) : 0,
          top90Sites: top90, top90SampleSharePct: samples ? +(100 * top90Samples / samples).toFixed(2) : 0, topTargetSampleSharePct: samples ? +(100 * topTargetSamples / samples).toFixed(2) : 0, top90TargetSampleSharePct: samples ? +(100 * top90TargetSamples / samples).toFixed(2) : 0,
          byKind: { call: { sites: byKind.call.sites, samples: byKind.call.samples, top90Sites: byKind.call.top90Sites, top90TargetSampleSharePct: byKind.call.samples ? +(100 * byKind.call.top90TargetSamples / byKind.call.samples).toFixed(2) : 0 },
            jmp: { sites: byKind.jmp.sites, samples: byKind.jmp.samples, top90Sites: byKind.jmp.top90Sites, top90TargetSampleSharePct: byKind.jmp.samples ? +(100 * byKind.jmp.top90TargetSamples / byKind.jmp.samples).toFixed(2) : 0 } },
          top: rows.slice(0, 40) }; })(),
      btSamples: Array.from(btCount.entries()).map(([k, n]) => ({ n, chain: k })).sort((a, b) => b.n - a.n).slice(0, 10), btHits,
      callAddr: callAddr === null ? null : '0x' + (callAddr >>> 0).toString(16), callDispatchHits: callTr ? callTr.seq : null, calls: callLines, callSummary: callTr ? callTr.summary() : null, callHits: callTrs.map((ct) => ({ spec: ct.cfg.spec, addr: ct.addr === null ? null : '0x' + (ct.addr >>> 0).toString(16), seq: ct.tr.seq, summary: ct.tr.summary() })),
      callLoop: LOOP_OFF === null ? null : { loopTotal, snapAtEntry: loopSnap },
      eipTrace: EIPTRACE_N ? traceSlice(EIPTRACE_N) : null, watchHit,
      sliceLog: SLICELOG_MS ? sliceLog : null,
      rec: recInfo, state: stateInfo && Object.assign({}, stateInfo, { snap: undefined, snapA: undefined, expect: undefined }),
      modWarm: globalThis.__faModWarm ? globalThis.__faModWarm.stats : null,
      aux: globalThis.__wineAuxManager ? { shared: !!globalThis.__wineAudioWorkerShared, stats: globalThis.__wineAuxManager.stats, active: !!globalThis.__wineAuxManager.aux } : { shared: !!globalThis.__wineAudioWorkerShared, stats: null, active: false },
      savePoints: savePts ? Object.assign({ perSec: +(savePts.o.n / Math.max(0.001, (savePts.o.last - savePts.o.first) / 1000)).toFixed(1) }, savePts.o) : null,
      opt: cpuRef && cpuRef.opt ? cpuRef.opt.report() : null,
      compileLog, stats, pattern, mods: mods.map((m) => ({ name: m.name, base: '0x' + (m.base >>> 0).toString(16), size: m.size })),
      top: rows.slice(0, TOP_N), escapes, escTotal, escByReason, failedByReason, failedSamples, gui: timeline.filter((e) => e.k === 'win').length,
      // GUI frame 計數與首末時間（§2.110：demo 幀率基準；frame＝gui_frame 訊息）
      audioPer10,
      guiFrames: (() => { const fr = timeline.filter((e) => e.k === 'frame'); return { n: fr.length, firstT: fr.length ? +fr[0].t.toFixed(2) : null, lastT: fr.length ? +fr[fr.length - 1].t.toFixed(2) : null, perSec: fr.reduce((a, e) => { const i = Math.floor(e.t); while (a.length <= i) a.push(0); a[i]++; return a; }, []) }; })(),
      // §2.158 實玩驗證輸出：實際注入秒數、階段截圖、逐幀秒數與間隔分布、cd_audio PCM
      inputEvents, shots, recFrames, memscan, surfscan, audioLog: audioLog.slice(0, 100),
      presentStats: (typeof sandbox !== 'undefined' && sandbox.__winePresentStats) || globalThis.__winePresentStats || null,   // §2.466 worker_entry BGRA->RGBA convert timing
      shimStats: (() => { try { const f = globalThis.__wineShimStats; return typeof f === 'function' ? f() : (f || null); } catch (e) { return { err: e.message }; } })(),   // r743 guest shim draw/blit counters (0x00f01000)
    trace: (() => { try { const f = globalThis.__wineTrace; return typeof f === 'function' ? f() : null; } catch (e) { return { err: e.message }; } })(),   // r749 gfx command trace
    frameStats: (() => {
        const fr = timeline.filter((e) => e.k === 'frame');
        const byHwnd = {};
        for (const e of fr) { const k = e.hwnd + ':' + e.sw + 'x' + e.sh; (byHwnd[k] = byHwnd[k] || []).push(+e.t.toFixed(3)); }
        const summarize = (ts) => {
          const iv = []; for (let i = 1; i < ts.length; i++) iv.push(ts[i] - ts[i - 1]);
          const sorted = iv.slice().sort((a, b) => a - b);
          const q = (p) => sorted.length ? +sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))].toFixed(3) : null;
          return { n: ts.length, firstT: ts.length ? ts[0] : null, lastT: ts.length ? ts[ts.length - 1] : null,
            meanSecPerFrame: iv.length ? +((ts[ts.length - 1] - ts[0]) / iv.length).toFixed(3) : null,
            medianSec: q(0.5), p90Sec: q(0.9), maxSec: sorted.length ? +sorted[sorted.length - 1].toFixed(3) : null, times: ts };
        };
        const out = {}; for (const k of Object.keys(byHwnd)) out[k] = summarize(byHwnd[k]);
        return out;
      })(),
      cdAudio: { events: cdAudio.events, chunks: cdAudio.chunks, bytes: cdAudio.bytes, samples: cdAudio.samples,
        rms: cdAudio.samples ? +(Math.sqrt(cdAudio.sumSq / cdAudio.samples)).toFixed(1) : 0,
        peak: cdAudio.peak, nonzero: cdAudio.nonzero, firstT: cdAudio.firstT, lastT: cdAudio.lastT, pcmT0: cdAudio.pcmT0 }, 
      // x87 狀態（§2.111：確認客體 CW 的 PC/RC，決定 f64 fast path 條件）
      fpu: cpuRef && cpuRef.fpu ? { cw: '0x' + cpuRef.fpu.cw.toString(16), sw: '0x' + cpuRef.fpu.sw.toString(16), tw: '0x' + cpuRef.fpu.tw.toString(16), top: (cpuRef.fpu.sw >> 11) & 7 } : null,
    };
    if (auxWorker) { try { auxWorker.terminate(); } catch (_) {} auxWorker = null; }
    sampleMem(); res.mem = memPeak;
    fs.writeFileSync(outJson, JSON.stringify(res, null, 1));
    try { fs.unlinkSync(outJson + '.partial.json'); } catch (_) { /* 沒有部分檔就略過 */ }
    console.log('mode', res.mode, 'jit', jitOn, 'stop', why, 'wall', res.wallSec, 's；客體在跑', res.inRunSliceSec, 's；宿主', res.outRunSliceSec, 's');
    console.log('系統呼叫最外層（含宿主等待）', res.sysSec, 's（逐層加總', res.sysInclSec, 's、最大巢狀', sysMaxDepth, '層）；客體忙碌（不含系統呼叫）', res.busySec, 's');
    console.log('系統呼叫 excl 前幾名', JSON.stringify(sysTopExcl.slice(0, 5)));
    if (stats && stats.jitInstr != null) console.log('JIT 內指令', stats.jitInstr);
    if (stats) console.log('直譯指令', stats.interp, '；每秒（忙碌時間內）', res.interpInstrPerBusySec, '；JIT 呼叫', stats.jitCalls, '；編譯', stats.compiled, '（' + stats.compileMs + ' ms）；逃脫', stats.escapeHits);
    for (const r of gapTop.slice(0, 3)) console.log('  長間隔', r.at, 'n', r.n, 'ms', r.ms);
    if (globalThis.__faGfx) console.log('顯示卡轉送', JSON.stringify(globalThis.__faGfx.stats));
    process.exit(0);
  }

  // 後備：若客體讓出控制，計時器也會到期
  setTimeout(() => finish('timer'), deadlineMs);
})().catch((e) => { console.error(e); process.exit(1); });
