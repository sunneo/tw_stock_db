// O9 真應用驗收（真 Electron 桌面版）：AI 助理設定 → GPU 相容層窗格 → 「運算變體（自動調校）」區塊的按鈕真的點過一次。
// 依序：重跑（矩陣乘競賽，勝者出現）→ 強制指定另一變體（來源顯示「強制指定」）→ 恢復預設（回到「規則（預設）」、快取清空）。
// 每一步有斷言與截圖（[shot] 名稱，由執行器存成 PNG）。另外記錄派發端（mm_ops.pickMatmulKernel）的實際選擇，供判斷「強制」是否影響派發。
// 用法：FA_EVAL=o9_kernel_tune_buttons node scripts/eval/studio_guided_flow.run.js 18777 <截圖資料夾>
// 注意：執行器會在隔離的 --user-data-dir 寫入 desktop-settings.json（execEnabled），這是既有評估的慣例，只作用於這次的暫存資料夾。
const fa = window.fa;
const R = { checks: [], ok: true, dispatch: {} };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await f(); if (v) return v; } catch (_) { /* */ } await wait(200); } return null; };
const check = (name, cond, detail) => { R.checks.push({ name: name, ok: !!cond, detail: detail === undefined ? null : detail }); if (!cond) R.ok = false; };
const shot = async (name) => { console.log('[shot] ' + name); await wait(3000); };
const pane = () => document.querySelector('#ai-advanced-modal .ai-advanced-pane[data-pane="gpu-compat"]');
// 「運算變體」區塊：以「恢復預設」按鈕為錨點，它的父節點就是區塊（children: 說明、列清單、恢復預設）
const block = () => { const p = pane(); if (!p) return null; const b = Array.from(p.querySelectorAll('button')).find((x) => x.textContent === '恢復預設（清除調校結果與強制指定）'); return b ? b.parentElement : null; };
const rows = () => { const bl = block(); return bl ? Array.from(bl.children[1].children) : []; };
const rowOf = (op) => rows().find((r) => r.children[0] && r.children[0].textContent.startsWith(op + '：')) || null;
const info = (op) => {
  const r = rowOf(op); if (!r) return null;
  const head = r.children[0].textContent, why = r.children[1].textContent;
  const sel = r.querySelector('select'), btn = r.querySelector('button');
  return {
    head: head, why: why,
    choice: (head.match(/^[^：]+：([^（]+)（/) || [])[1] || null,
    source: (head.match(/（(規則（預設）|強制指定|調校結果（快取）)）/) || [])[1] || null,
    options: sel ? Array.from(sel.options).map((o) => o.value) : [],
    forcedSel: sel ? sel.value : null,
    rerunEnabled: btn ? !btn.disabled : null
  };
};
const noteText = () => { const bl = block(); return bl ? bl.children[0].textContent : ''; };

return (async () => {
  try {
    // 起始狀態：這次執行一開始「已經」存在的快取與強制（實測：新的 --user-data-dir 仍看到上次留下的值）。先記錄、再清空，確保下面的斷言從已知狀態開始。
    const QMs = fa._qwenModule();
    const KSs = QMs.kernel;
    R.preStart = { overrides: KSs.readOverrides(localStorage.getItem(KSs.WINNER_KEY)), cacheEntries: Object.keys((JSON.parse(localStorage.getItem(KSs.WINNER_KEY) || 'null') || {}).entries || {}) };
    localStorage.removeItem(KSs.WINNER_KEY);
    QMs.mm.setMatmulWinners([]);
    fa._openAdvancedModal();                       // AI 助理設定（與按鈕同一路徑）
    await wait(500);
    const cat = await until(() => document.querySelector('#ai-advanced-modal .ai-advanced-cat[data-cat="gpu-compat"]'), 8000);
    check('側欄有「GPU 相容層」（gpu-compat）分類', !!cat);
    if (cat) cat.click();
    await wait(800);
    check('GPU 相容層窗格顯示', !!pane());
    const ready = await until(() => { const i = info('matmul'); return i && i.source && !/讀取中/.test(noteText()) ? i : null; }, 30000);
    check('「運算變體」區塊出現矩陣乘列（matmul）', !!ready, ready);
    await shot('o9-01-pane-initial');
    // 窗格的列是啟動時畫的（之後只在自己的動作後重畫）：用「恢復預設」讓窗格從清空後的儲存重畫，起點才真的是全新狀態
    const rb0 = Array.from(pane().querySelectorAll('button')).find((x) => x.textContent === '恢復預設（清除調校結果與強制指定）');
    if (rb0) rb0.click();
    await until(() => { const i = info('matmul'); return i && i.source === '規則（預設）' ? i : null; }, 8000);
    const first = info('matmul');
    check('全新設定檔：矩陣乘還沒有勝者（來源：規則）', !!first && first.source === '規則（預設）', first);
    check('重跑按鈕可按（有 GPU 裝置）', !!first && first.rerunEnabled === true, first);

    // ---- 1. 重跑 ----
    const btnRerun = rowOf('matmul') && rowOf('matmul').querySelector('button');
    if (btnRerun) btnRerun.click();
    await until(() => /重跑中/.test(noteText()), 4000);
    const won = await until(() => { const i = info('matmul'); return i && i.source === '調校結果（快取）' ? i : null; }, 180000);
    check('重跑後矩陣乘勝者出現（來源：調校結果（快取））', !!won, won);
    check('勝者列含中位數（ms）', !!won && /中位數 [0-9.]+/.test(won.why), won && won.why);
    await shot('o9-02-after-rerun');
    R.winnerAfterRerun = won && { choice: won.choice, why: won.why };
    const A64 = Float32Array.from({ length: 64 * 1024 }, (_, i) => (i % 7) * 0.01), B1024 = Float32Array.from({ length: 1024 * 1024 }, (_, i) => (i % 5) * 0.01);
    const runKernel = async () => { const ops = { navigator: navigator }; await fa._qwenModule().mm.matmul(A64, [64, 1024], B1024, [1024, 1024], ops); return ops.lastKernel; };
    const disp = () => { const r = fa._qwenModule().mm.pickMatmulKernel(64, 1024, 1024, {}); return { id: r.id, source: r.source }; };
    R.dispatchAfterRerun = disp();
    R.kernelAfterRerun = await runKernel();
    check('實際派發的核心 id（mm_ops.matmul lastKernel）= 勝者', R.kernelAfterRerun === won.choice, { kernel: R.kernelAfterRerun, winner: won.choice });
    check('派發端在重跑後使用勝者（source: tuned）', R.dispatchAfterRerun.source === 'tuned', R.dispatchAfterRerun);

    // ---- 2. 強制指定另一變體 ----
    const other = won ? won.options.find((o) => o && o !== won.choice) : null;
    check('有另一個可選變體可強制指定', !!other, won && won.options);
    if (other) {
      const sel = rowOf('matmul').querySelector('select');
      sel.value = other;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const forced = await until(() => { const i = info('matmul'); return i && i.source === '強制指定' ? i : null; }, 10000);
    check('強制指定後來源顯示「強制指定」，且選擇為該變體', !!forced && forced.choice === other, forced);
    await shot('o9-03-forced');
    // 記錄而不判定：目前強制指定只寫進窗格的快取覆蓋，派發端 pickMatmulKernel 不讀它（見清單 O9 缺口）
    R.dispatchAfterForce = disp();
    R.kernelAfterForce = await runKernel();
    R.forceStatus = fa._qwenModule().mm.matmulForceStatus();
    check('強制後實際派發的核心 id = 被強制的變體', !!other && R.kernelAfterForce === other, { kernel: R.kernelAfterForce, forced: other, status: R.forceStatus });
    R.forcedVsDispatch = { forcedTo: other, dispatchSaysSource: R.dispatchAfterForce.source, dispatchId: R.dispatchAfterForce.id };

    // ---- 3. 恢復預設 ----
    const resetB = Array.from(pane().querySelectorAll('button')).find((x) => x.textContent === '恢復預設（清除調校結果與強制指定）');
    check('找到「恢復預設」按鈕', !!resetB);
    if (resetB) resetB.click();
    const back = await until(() => { const i = info('matmul'); return i && i.source === '規則（預設）' ? i : null; }, 10000);
    check('恢復預設後回到「規則（預設）」且快取清空（尚未調校）', !!back && /尚未調校/.test(back.why), back);
    await shot('o9-04-after-reset');
    R.dispatchAfterReset = disp();
    R.kernelAfterReset = await runKernel();
    check('恢復預設後實際派發回到規則（mm_vec4_f32，此形狀的第一個適用變體）', R.kernelAfterReset === 'mm_vec4_f32', { kernel: R.kernelAfterReset });
    check('恢復預設後派發端回到規則（source: rule），不再用舊勝者', R.dispatchAfterReset.source === 'rule', R.dispatchAfterReset);
  } catch (e) { R.error = String((e && e.stack) || e).slice(0, 800); R.ok = false; }
  R.summary = R.checks.filter((c) => c.ok).length + '/' + R.checks.length;
  console.log('[o9-result] ' + JSON.stringify(R));
  window.__o9 = R;
  return R;
})();
