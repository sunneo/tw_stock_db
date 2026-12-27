// 重新啟動流程的 node 測試（純函式：假的 desktopAPI、假的確認與 relaunch，不真的重啟任何程式）。
// 真桌面版的按鈕、確認對話框與真的重啟另外用 Electron 評估檔驗證。
'use strict';
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/src/floating-assistant.js'), 'utf8').split('\r\n').join('\n');
let pass = 0, fail = 0;
const ok = (c, n, x) => { if (c) { pass++; console.log('ok   ' + n); } else { fail++; console.log('FAIL ' + n + (x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 300))); } };

const s0 = src.indexOf('/* RESTART-BEGIN */'), s1 = src.indexOf('/* RESTART-END */');
ok(s0 > 0 && s1 > s0, '找得到 RESTART 區段');
const R = new Function(src.slice(s0, s1) + '\nreturn { faRestartPlan, faRestartConfirmText, faRestartRun, faWineRelaunchAdvice, faWineRecycleDecision, FA_RESTART_LEAD_DEFAULT, FA_RESTART_NOTE };')();

(async () => {
  // 1. 計畫：有沒有 desktopAPI.app.relaunch
  let p = R.faRestartPlan(undefined);
  ok(p.canRelaunch === false && /瀏覽器/.test(p.manualSteps[1]), '網頁版（沒有 desktopAPI）：不能按按鈕，手動步驟是瀏覽器', p);
  p = R.faRestartPlan({ webnn: {} });
  ok(p.canRelaunch === false && /關閉桌面版/.test(p.manualSteps[1]), '舊版主程式（有 desktopAPI 但沒有 app）：不能按按鈕，手動步驟是桌面版', p);
  p = R.faRestartPlan({ app: {} });
  ok(p.canRelaunch === false, 'app 沒有 relaunch 函式：不能按按鈕', p);
  p = R.faRestartPlan({ app: { relaunch: async () => ({ ok: true }) } });
  ok(p.canRelaunch === true, '有 desktopAPI.app.relaunch：可以按按鈕', p);

  // 2. 確認文字
  ok(/重新開啟桌面版/.test(R.faRestartConfirmText()) && /可能遺失/.test(R.faRestartConfirmText()), '確認文字說明會重新開啟、可能遺失');

  // 3. 執行：沒有 API 也沒有 relaunchFn → unavailable，不呼叫確認
  let asked = 0;
  let r = await R.faRestartRun({ api: undefined, confirmFn: () => { asked++; return true; } });
  ok(r.status === 'unavailable' && asked === 0, '沒有 API：unavailable，不跳確認', { r, asked });

  // 4. 取消：確認回傳 false → 不呼叫 relaunch
  let calls = [];
  const api = { app: { relaunch: async (x) => { calls.push(x); return { ok: true }; } } };
  r = await R.faRestartRun({ api, landing: 'webnn-accel', confirmFn: () => false });
  ok(r.status === 'cancelled' && calls.length === 0, '確認按取消：cancelled、relaunch 沒有被呼叫', { r, calls });

  // 5. 確定：呼叫 relaunch 並帶上 landing
  calls = [];
  r = await R.faRestartRun({ api, landing: 'webnn-accel', confirmFn: () => true });
  ok(r.status === 'relaunched' && calls.length === 1 && calls[0].landing === 'webnn-accel', '確認按確定：relaunched，landing 帶到 relaunch', { r, calls });

  // 6. relaunch 丟錯 → failed，附錯誤訊息
  const bad = { app: { relaunch: async () => { throw new Error('boom relaunch'); } } };
  r = await R.faRestartRun({ api: bad, landing: '', confirmFn: () => true });
  ok(r.status === 'failed' && /boom relaunch/.test(r.error), 'relaunch 丟錯：failed 並帶錯誤訊息', r);

  // 7. relaunch 回傳 ok:false → failed
  const notOk = { app: { relaunch: async () => ({ ok: false, error: 'no exec path' }) } };
  r = await R.faRestartRun({ api: notOk, landing: '', confirmFn: () => true });
  ok(r.status === 'failed' && r.error === 'no exec path', 'relaunch 回傳 ok:false：failed', r);

  // 8. 注入的 relaunchFn 優先（評估用的假 relaunch），沒有確認函式時直接執行
  let injected = [];
  r = await R.faRestartRun({ api: undefined, relaunchFn: async (x) => { injected.push(x); return { ok: true }; }, landing: 'desktop-app' });
  ok(r.status === 'relaunched' && injected.length === 1 && injected[0].landing === 'desktop-app', '注入的 relaunchFn：沒有 API 也能跑，且沒有確認函式時直接執行', { r, injected });

  // 9. landing 缺省變成空字串
  let got;
  await R.faRestartRun({ api, confirmFn: () => true, relaunchFn: async (x) => { got = x; return { ok: true }; } });
  ok(got && got.landing === '', '沒給 landing：傳空字串', got);

  // 10. 橫幅第一行的預設文字
  ok(R.FA_RESTART_LEAD_DEFAULT === '已儲存，需要重新啟動才會生效', '橫幅預設文字');
  ok(/未儲存的內容可能遺失/.test(R.FA_RESTART_NOTE), '按鈕旁的說明包含「未儲存的內容可能遺失」');

  // 11. Wine 結束後的 relaunch 建議門檻：第一次 1536 MB、跑過兩次後 1024 MB，只建議不自動重啟
  ok(R.faWineRelaunchAdvice(900, 1).suggest === false, 'heap 900 MB 第一次：不建議重啟');
  ok(R.faWineRelaunchAdvice(1600, 1).suggest === true, 'heap 1600 MB 第一次：建議重啟');
  ok(R.faWineRelaunchAdvice(1100, 2).suggest === true && R.faWineRelaunchAdvice(1100, 2).thresholdMB === 1024, 'heap 1100 MB 跑過兩次：門檻 1024，建議重啟');
  ok(R.faWineRelaunchAdvice(null, 5).suggest === false, '量不到 heap（非 Chromium）：不建議');

  // 12. Wine 結束後自動回收 renderer：以程序工作集／私有記憶體為準（JS heap 量不到 worker wasm）
  ok(R.faWineRecycleDecision({ wsMB: 2375, privMB: 2200, wineRunsActive: 0 }).recycle === false, 'v860 收緊：關遊戲後 2375 MB 不自動回收 renderer（只回收 worker）');
  ok(R.faWineRecycleDecision({ wsMB: 2600, privMB: 2500, wineRunsActive: 0 }).recycle === true, '極端殘留 2600 MB：才回收');
  ok(R.faWineRecycleDecision({ wsMB: 263, privMB: 179, wineRunsActive: 0 }).recycle === false, '閒置約 263 MB：不回收');
  ok(R.faWineRecycleDecision({ wsMB: 2375, privMB: 2200, wineRunsActive: 1 }).recycle === false, '還有 Wine 在跑：不回收');
  ok(R.faWineRecycleDecision({ wsMB: null, privMB: null, heapMB: 2000, wineRunsActive: 0 }).recycle === false, '量不到程序記憶體：不自動回收（退回 heap 建議）');
  ok(R.faWineRecycleDecision({ wsMB: 300, privMB: 1500, wineRunsActive: 0 }).recycle === false, 'v860 收緊：私有 1500 MB 不自動回收');

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  if (fail) process.exit(1);
})().catch((e) => { console.log('FAIL 未預期的例外 ' + (e && e.stack)); process.exit(1); });
