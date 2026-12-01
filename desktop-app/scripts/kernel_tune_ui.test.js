// 運算變體調校設定頁（O9）的 node 測試：
// 1. floating-assistant.js 裡嵌入的 FA_KERNEL_TUNE_SRC 真的能跑，並回傳 FaKernelRace（createKernelRace 等）。
// 2. 用嵌入的 kernel_race 做 snapshot／force／unforce／reset，確認設定頁要的資料形狀。
// 3. 純函式 faKernelTuneRows（設定頁列的資料轉換）：變體、來源文字、強制、重跑（沒有真 GPU 裝置時不能按）。
// 不碰 GPU、不碰 DOM。
'use strict';
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/src/floating-assistant.js'), 'utf8').split('\r\n').join('\n');
let pass = 0, fail = 0;
const ok = (c, n, x) => { if (c) { pass++; console.log('ok   ' + n); } else { fail++; console.log('FAIL ' + n + (x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 300))); } };

// 瀏覽器環境：嵌入的程式用 self 當根物件
global.self = global;

// 1. 嵌入的 FA_KERNEL_TUNE_SRC（一行 JSON 字串）
const m = /const FA_KERNEL_TUNE_SRC = ("(?:[^"\\]|\\.)*");/.exec(src);
ok(!!m, '找得到 FA_KERNEL_TUNE_SRC 常數');
let KR = null;
try { KR = new Function(JSON.parse(m[1]))(); } catch (e) { KR = null; console.log('   載入錯誤：' + (e && e.message)); }
ok(KR && typeof KR.createKernelRace === 'function', '嵌入的原始碼回傳 FaKernelRace（有 createKernelRace）', KR && Object.keys(KR));

// 2. 資料 API（用記憶體假儲存，不碰 localStorage）
const mem = () => { const d = {}; return { getItem: (k) => (k in d ? d[k] : null), setItem: (k, v) => { d[k] = String(v); } }; };
const kr = KR.createKernelRace({ adapter: 'test-adapter', storage: mem() });
const snap0 = kr.snapshot({});
ok(Array.isArray(snap0) && snap0.length > 0, 'snapshot 回傳每個運算一列', snap0 && snap0.length);
ok(snap0.every((r) => r.op && r.choice && ['forced', 'tuned', 'rule'].indexOf(r.source) >= 0 && Array.isArray(r.eligible)), 'snapshot 列都有 op／choice／source／eligible');
const first = snap0[0];
ok(first.eligible.indexOf(first.choice) >= 0, '目前選擇的變體在可選清單裡', first);
const pick = first.eligible.find((id) => id !== first.choice) || first.eligible[0];
kr.force(first.op, pick);
const snap1 = kr.snapshot({});
const r1 = snap1.find((r) => r.op === first.op);
ok(r1.source === 'forced' && r1.choice === pick && r1.forced === pick, '強制指定後 snapshot 顯示 forced', r1);
kr.unforce(first.op);
ok(kr.snapshot({}).find((r) => r.op === first.op).forced === null, '取消強制後恢復規則');
let threw = false; try { kr.force(first.op, 'no-such-variant'); } catch (_) { threw = true; }
ok(threw, '強制不存在的變體會丟錯（設定頁要顯示原因）');
kr.force(first.op, pick);
kr.reset();
ok(kr.snapshot({}).every((r) => r.forced === null), '恢復預設清掉所有強制指定');

// 3. 純函式 faKernelTuneRows（從 floating-assistant.js 切出來）
const vs = src.indexOf('/* KTUNE-VIEW-BEGIN */'), ve = src.indexOf('/* KTUNE-VIEW-END */');
ok(vs >= 0 && ve > vs, '找得到 KTUNE-VIEW 區塊');
const faKernelTuneRows = new Function(src.slice(vs, ve) + '\nreturn faKernelTuneRows;')();
const rows = faKernelTuneRows([
    { op: 'opA', choice: 'v1', source: 'rule', reason: '規則', forced: null, cached: null, cachedMedian: null, running: false, eligible: ['v1', 'v2'] },
    { op: 'opB', choice: 'v2', source: 'forced', reason: '強制指定', forced: 'v2', cached: 'v2', cachedMedian: 1.5, running: false, eligible: ['v1', 'v2'] },
    { op: 'opC', choice: 'v1', source: 'tuned', reason: '調校', forced: null, cached: 'v1', cachedMedian: 0.25, running: true, eligible: ['v1'] },
]);
ok(rows.length === 3 && rows[0].op === 'opA', '每列一個運算，順序不變');
ok(rows[0].sourceText === '規則（預設）' && rows[1].sourceText === '強制指定' && rows[2].sourceText === '調校結果（快取）', '來源文字對應', rows.map((r) => r.sourceText));
ok(rows[1].forcedId === 'v2' && rows[0].forcedId === '', '強制欄位：有強制才有 id');
ok(rows[0].cachedText === '尚未調校' && /1\.5/.test(rows[1].cachedText) && /v2/.test(rows[1].cachedText), '快取文字：沒有快取顯示尚未調校，有就顯示變體與中位數');
ok(rows.every((r) => r.canRerun === false && /裝置/.test(r.rerunHint)), '沒有快照的重跑欄位（或為假）時重跑不能按，並說明原因', rows.map((r) => r.canRerun));
const rowsR = faKernelTuneRows([{ op: 'matmul', choice: 'mm_vec4_f32', source: 'tuned', reason: 'r', forced: null, cached: 'mm_vec4_f32', cachedMedian: 0.4857, running: false, eligible: ['mm_vec4_f32'], canRerun: true, rerunHint: '清掉後重新競賽' }]);
ok(rowsR[0].canRerun === true && rowsR[0].rerunHint === '清掉後重新競賽', '快照給 canRerun 時窗格照用（不再寫死）', rowsR[0]);
ok(rows[2].running === true && rows[0].eligibleIds.join() === 'v1,v2', '競賽中狀態與可選變體清單');
ok(Array.isArray(faKernelTuneRows(null)) && faKernelTuneRows(null).length === 0, '沒有快照時回傳空陣列（不丟錯）');


// 4. 位置：運算變體是 GPU 相容層（gpu-compat 窗格）的一個區塊，不是 ai 分組裡獨立的一頁
{
    const a = src.indexOf("    _gpuCompatRegisterPane() {");
    const b = src.indexOf("\n    }\n", a);
    const body = a >= 0 && b > a ? src.slice(a, b) : "";
    ok(body.indexOf("this._kernelTuneControls()") > 0, "運算變體區塊掛在 _gpuCompatRegisterPane（gpu-compat 窗格）內", body.length);
    ok(body.indexOf("registerAdvancedSettingsTab('ai', 'gpu-compat'") > body.indexOf("this._kernelTuneControls()"), "區塊在 gpu-compat 窗格註冊之前加入同一個 root");
    ok(src.indexOf("'kernel-tune'") < 0, "不再有獨立的 kernel-tune 分頁（ai 分組）");
    ok(src.indexOf("_kernelTuneRegisterPane") < 0, "不再有 _kernelTuneRegisterPane");
}
// 5. 快取鍵一致：窗格用的嵌入 kernel_race 與 mm_ops 用的 kernel_select（gpgpu core，同一份原始碼）對同一個 adapter／能力表／形狀算出的鍵必須相同
const KSc = require(path.join(__dirname, '..', 'renderer', 'src', 'gpgpu', 'core', 'kernel_select.js'));
const capsA = KSc.probeCaps({ features: new Set(['shader-f16']) }, { limits: { maxComputeWorkgroupStorageSize: 32768, maxComputeInvocationsPerWorkgroup: 1024, maxComputeWorkgroupSizeX: 1024 }, features: new Set(['shader-f16']) });
const ADP = 'intel xe-lpg';
const SHA = { M: 64, K: 1024, N: 1024 };
const krA = KR.createKernelRace({ adapter: ADP, caps: capsA, storage: mem() });
const keyA = KSc.cacheKey(ADP, 'matmul', SHA, capsA);
ok(krA.key('matmul', SHA) === keyA, '窗格的快取鍵與 mm_ops 的 cacheKey 相同（同一個函式來源）', [krA.key('matmul', SHA), keyA]);
ok(krA.capsHash === KSc.capsHash(capsA), '能力雜湊相同');
// 6. mm_ops 寫進同一份儲存的勝者，窗格快照要看得到勝者與中位數（對應真 Chrome 的 64×1024×1024 結果）
const stW = mem(); stW.setItem(KR.STORE_KEY, JSON.stringify({ v: 1, entries: { [keyA]: { id: 'mm_vec4_f32', median: 0.4857 } }, overrides: {} }));
const rowW = KR.createKernelRace({ adapter: ADP, caps: capsA, storage: stW }).snapshot({ matmul: SHA }).find((r) => r.op === 'matmul');
ok(rowW.cached === 'mm_vec4_f32' && rowW.cachedMedian === 0.4857 && rowW.source === 'tuned' && rowW.choice === 'mm_vec4_f32', '窗格快照顯示 mm_ops 寫入的勝者、中位數與來源 tuned', rowW);
const rowsW = faKernelTuneRows(KR.createKernelRace({ adapter: ADP, caps: capsA, storage: stW }).snapshot({ matmul: SHA }));
ok(/0.49|0.48/.test(rowsW.find((r) => r.op === 'matmul').cachedText) && /mm_vec4_f32/.test(rowsW.find((r) => r.op === 'matmul').cachedText), '窗格文字顯示勝者與中位數', rowsW.find((r) => r.op === 'matmul').cachedText);
console.log('kernel_tune_ui: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
