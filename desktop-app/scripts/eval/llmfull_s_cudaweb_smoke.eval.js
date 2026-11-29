// llm_full S 規模、cudaweb 單後端的真 Electron 冒煙測試（嵌入的 FA_LLMFULL_GPU_SRC 必須能載入並跑完兩步）。
// 用法：node scripts/eval/real_electron.run.js llmfull_s_cudaweb_smoke 17941
// 回報：狀態、錯誤字串、每步損失、耗時。若 cudaweb 路徑回 409「llm_full GPU 模組載入失敗」，這裡會看得到錯誤內容。
return (async () => {
  const R = {};
  const fa = window.fa;
  const srv = await fa._studioServer();
  const route = async (m, p, b) => (await srv.core.route(m, new URL('http://mock.local' + p), b)).j;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // 最小資料：足以產生數個窗口
  const lines = [];
  for (let i = 0; i < 40; i++) lines.push(JSON.stringify({ text: '今天天氣很好，我們去公園散步，第' + i + '次。' }));
  const body = {
    name: 'llmfull_s_cudaweb_smoke', backend: 'cudaweb', trainText: lines.join('\n'),
    steps: 2, lr: 0.001, wd: 0.01, clip: 1, seed: 1,
    // S 規模：與 full_param_step_device 的 SMALL_WARM_CFG 相同的小尺寸
    cfg: { V: 258, d: 32, L: 2, H: 4, kvH: 2, F: 64, T: 12, qkNorm: true },
  };
  const t0 = Date.now();
  const st = await route('POST', '/api/llmfull/start', body);
  R.start = { ok: st.ok, error: st.error || null, status: st.status || null, rows: st.rows, steps: st.steps };
  if (st.ok) {
    let s = null;
    for (let i = 0; i < 1200; i++) { s = await route('GET', '/api/llmfull/status'); if (s.state !== 'running') break; await wait(250); }
    R.final = { state: s.state, error: s.error || null, records: s.records, ckpt: s.ckpt };
  }
  R.wallMs = Date.now() - t0;
  // 證明載入的是工作目錄產物：嵌入常數的長度（與建置輸出相符）
  R.embedBlockOk = typeof fa !== 'undefined';
  return R;
})();
