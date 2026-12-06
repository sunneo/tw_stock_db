// video-report-probe.eval.js — 探針：只確認「工具登錄形狀」「存取點註冊與列舉」「對不存在的檔案叫 video_report 會得到明確錯誤」。
// 結果每一步寫入 E:/Temp/video-report-test/probe/result.json（不靠視窗 stdout）。
return (async function () {
  const fa = window.fa, raw = window.desktopAPI.rawfs;
  const OUT = 'E:/Temp/video-report-test/probe';
  const R = { steps: [] };
  const save = async () => { await raw.mkdir(OUT); await raw.writeFile(OUT + '/result.json', { text: JSON.stringify(R, null, 2) }); };
  const step = async (name, fn) => {
    try { R.steps.push({ name: name, ok: true, value: await fn() }); }
    catch (e) { R.steps.push({ name: name, ok: false, error: String((e && e.stack) || e) }); }
    await save();
  };

  // 1. 工具登錄形狀
  await step('tools_shape', () => {
    const names = ['images_to_pdf', 'video_report', 'fap_list_files', 'transcribe_media', 'terminal_run'];
    return names.map((n) => ({ name: n, present: !!(fa.tools && fa.tools[n]), callback: !!(fa.tools && fa.tools[n] && typeof fa.tools[n].callback === 'function') }));
  });
  await step('tools_count', () => ({ total: Object.keys(fa.tools || {}).length, sampleVideo: Object.keys(fa.tools || {}).filter((k) => /video|report|images/.test(k)) }));

  // 2. 臨時存取點（只註冊一個，唯讀探針不需要）
  const BASE = 'E:/Temp/video-report-test/probe-root';
  await raw.remove(BASE, true).catch(() => {});
  await raw.mkdir(BASE);
  await raw.writeFile(BASE + '/a.txt', { text: 'probe' });
  await step('addByPath', async () => window.desktopAPI.roots.addByPath(BASE, 'vr-probe'));
  await step('access_points', async () => (await fa.fileAccessPoints.getAll()).map((r) => r.label));

  // 3. 列出一個檔案（用既有 fap 列舉）
  await step('list_probe', async () => fa._fapListFiles('fap:vr-probe', { depth: 1 }));

  // 4. 對不存在的檔案叫 video_report：應該得到明確錯誤，不是 not a function
  const logs = []; const origLog = fa._log.bind(fa); fa._log = (t) => { logs.push(String(t)); return origLog(t); };
  await step('call_missing_file', async () => {
    if (!fa.tools || !fa.tools.video_report || typeof fa.tools.video_report.callback !== 'function') throw new Error('video_report 沒有可呼叫的 callback');
    const r = await fa.tools.video_report.callback(JSON.stringify({ inputs: ['fap:vr-probe/missing.mp4'], output: 'fap:vr-probe/out' }));
    return r;
  });
  // 背景執行的錯誤會寫到對話日誌；等一下看日誌
  await new Promise((r) => setTimeout(r, 15000));
  fa._log = origLog;
  R.logs = logs.filter((l) => l.indexOf('影片報告') >= 0 || l.indexOf('video') >= 0).slice(-10);
  R.done = true;
  await save();
})().catch(async (e) => {
  try { await raw.mkdir('E:/Temp/video-report-test/probe'); await raw.writeFile('E:/Temp/video-report-test/probe/error.txt', { text: String((e && e.stack) || e) }); } catch (_) {}
});
