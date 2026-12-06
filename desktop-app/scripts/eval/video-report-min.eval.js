// video-report-min.eval.js — 最小真機檢查：熱更新相容的新位置（renderer/video-report/）是否真的能被主行程的 fa:videoReport:run 找到並跑完一支影片。
// 臨時存取點：E:/Temp/video-report-test/min-roots/{in,out}（用 roots.addByPath，不跳對話框）。
// 結果：E:/Temp/video-report-test/min/result.json（每一步寫入）。
return (async function () {
  const fa = window.fa, raw = window.desktopAPI.rawfs;
  const OUT = 'E:/Temp/video-report-test/min';
  const BASE = 'E:/Temp/video-report-test/min-roots';
  const SRC = 'D:/Downloads/videos/蒙特梭利/StepIntoEnglish蒙式美語概論線上課程/4-2 My Sound Book no.1.mp4';
  const R = { steps: [] };
  const save = async () => { await raw.mkdir(OUT); await raw.writeFile(OUT + '/result.json', { text: JSON.stringify(R, null, 2) }); };
  const step = async (k, v) => { R.steps.push({ k: k, v: v }); await save(); };

  await raw.remove(BASE, true).catch(() => {});
  await raw.mkdir(BASE + '/in'); await raw.mkdir(BASE + '/out');
  const b64 = (await raw.readFile(SRC, 'base64')).base64;
  await raw.writeFile(BASE + '/in/4-2 My Sound Book no.1.mp4', { base64: b64 });
  await window.desktopAPI.roots.addByPath(BASE + '/in', 'vr-min-in');
  await window.desktopAPI.roots.addByPath(BASE + '/out', 'vr-min-out');
  await step('access_points', (await fa.fileAccessPoints.getAll()).map((r) => r.label));

  const lines = []; const origLog = fa._log.bind(fa);
  fa._log = (t) => { lines.push(String(t)); return origLog(t); };
  const callTool = (args) => fa.tools.video_report.callback(JSON.stringify(args));
  const t0 = Date.now(); let done = null;
  const start = await callTool({ inputs: ['fap:vr-min-in/4-2 My Sound Book no.1.mp4'], output: 'fap:vr-min-out/run', prompt: '' });
  await step('tool_start_result', start);
  while (Date.now() - t0 < 25 * 60 * 1000) {
    done = lines.find((l) => l.indexOf('🎬 影片報告完成') === 0 || l.indexOf('🎬 影片報告失敗') === 0);
    if (done) break;
    await new Promise((r) => setTimeout(r, 3000));
  }
  await step('done_line', done || 'TIMEOUT');
  await step('log', lines.slice(-8));
  const listed = [];
  try {
    const rec = (await fa.fileAccessPoints.getAll()).find((r) => r.label === 'vr-min-out');
    const sub = await rec.handle.getDirectoryHandle('run');
    for await (const [name, h] of sub.entries()) if (h.kind === 'file') listed.push({ name, size: (await h.getFile()).size });
  } catch (e) { listed.push('列出失敗：' + String((e && e.message) || e)); }
  await step('output_files', listed);
  R.done = true;
  await save();
  fa._log = origLog;
})().catch(async (e) => {
  try { await window.desktopAPI.rawfs.mkdir('E:/Temp/video-report-test/min'); await window.desktopAPI.rawfs.writeFile('E:/Temp/video-report-test/min/error.txt', { text: String((e && e.stack) || e) }); } catch (_) {}
});
