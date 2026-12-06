// video-report-fap.eval.js — 「影片→逐字稿投影片報告」在桌面版存取點上的真機檢查（真實 Electron）。
// 臨時存取點都建在 OPFS（瀏覽器私有暫存，不是使用者的資料夾），不碰使用者既有的存取點與檔案。
// 來源影片：讀取本機兩支短影片（由 rawfs 讀入後寫進輸入存取點）；結果複製到 E:/Temp/video-report-test/fap/。
// 用法（獨立的 user-data-dir、換埠，不用 17923）：
//   set FA_DEBUG_EVAL_FILE=scripts/eval/video-report-fap.eval.js
//   set FA_BROWSER_CONTROL_PORT=17931
//   electron . --user-data-dir=E:/Temp/vr-eval-profile
// 結果：E:/Temp/video-report-test/fap/result.json
(async function () {
  const fa = window.fa, raw = window.desktopAPI.rawfs, vr = window.desktopAPI.videoReport;
  const OUT = 'E:/Temp/video-report-test/fap';
  const SRC = 'D:/Downloads/videos/蒙特梭利/StepIntoEnglish蒙式美語概論線上課程/';
  const VIDEOS = ['4-2 My Sound Book no.1.mp4', '4-5 My Sound Book no.4.mp4'];
  const R = { steps: [] };
  const save = async () => { await raw.mkdir(OUT); await raw.writeFile(OUT + '/result.json', { text: JSON.stringify(R, null, 2) }); };
  const step = (k, v) => { R.steps.push({ k: k, v: v }); return save(); };

  // 1. 臨時存取點（OPFS）：輸入、輸出、唯讀各一個
  const root = await navigator.storage.getDirectory();
  const inDir = await root.getDirectoryHandle('vr-test-in', { create: true });
  const outDir = await root.getDirectoryHandle('vr-test-out', { create: true });
  const roDir = await root.getDirectoryHandle('vr-test-ro', { create: true });
  for (const d of [inDir, outDir, roDir]) { for await (const [name] of d.entries()) await d.removeEntry(name, { recursive: true }); }
  for (const name of VIDEOS) {
    const b64 = (await raw.readFile(SRC + name, 'base64')).base64;
    const u8 = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const fh = await inDir.getFileHandle(name, { create: true }); const w = await fh.createWritable(); await w.write(u8); await w.close();
  }
  { const fh = await inDir.getFileHandle('readme.txt', { create: true }); const w = await fh.createWritable(); await w.write('not a video'); await w.close(); }
  await fa.fileAccessPoints.add('vr-test-in', inDir, '');
  await fa.fileAccessPoints.add('vr-test-out', outDir, '');
  await fa.fileAccessPoints.add('vr-test-ro', roDir, '');
  // 唯讀的模擬：只對這個名稱的目錄，寫入權限回報 prompt（真實 API 對只讀授權的回覆）；讀取仍是 granted
  const proto = Object.getPrototypeOf(inDir), origQP = proto.queryPermission;
  proto.queryPermission = async function (o) { if (this.name === 'vr-test-ro' && o && o.mode === 'readwrite') return 'prompt'; return origQP.call(this, o); };
  await step('access_points', ['vr-test-in', 'vr-test-out', 'vr-test-ro']);

  // 2. 捕捉背景進度，等到「完成」或「失敗」那一行
  const lines = []; const origLog = fa._log.bind(fa);
  fa._log = (t) => { lines.push(String(t)); return origLog(t); };
  const waitDone = async (maxMs) => {
    const t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      const hit = lines.find((l) => l.indexOf('🎬 影片報告完成') === 0 || l.indexOf('🎬 影片報告失敗') === 0);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 2000));
    }
    return 'TIMEOUT';
  };
  const callTool = (args) => fa.tools.video_report.callback(JSON.stringify(args));
  const cut = (arr) => arr.slice(-30);
  const listOut = async (dir) => { const out = []; for await (const [name, h] of dir.entries()) { if (h.kind === 'file') out.push({ name, size: (await h.getFile()).size }); } return out.sort((a, b) => a.name < b.name ? -1 : 1); };
  const subDir = async (dir, path) => { let d = dir; for (const p of path.split('/').filter(Boolean)) d = await d.getDirectoryHandle(p); return d; };

  // 3. 資料夾輸入（名稱）＋輸出存取點（名稱）：三格式
  lines.length = 0;
  R.run1_start = await callTool({ inputs: ['fap:vr-test-in'], output: 'fap:vr-test-out/run1' });
  R.run1_end = await waitDone(40 * 60 * 1000);
  R.run1_log = cut(lines);
  R.run1_files = await listOut(await subDir(outDir, 'run1'));

  // 4. 續跑：同一份再跑一次，應全部跳過
  lines.length = 0;
  R.run2_start = await callTool({ inputs: ['fap:vr-test-in'], output: 'fap:vr-test-out/run1' });
  R.run2_end = await waitDone(5 * 60 * 1000);
  R.run2_log = cut(lines);

  // 5. 單檔輸入（存取點內的相對路徑）＋只要 pdf（pptx 保留）
  lines.length = 0;
  R.single_start = await callTool({ inputs: ['fap:vr-test-in/4-5 My Sound Book no.4.mp4'], output: 'fap:vr-test-out/single', prompt: '只要 pdf' });
  R.single_end = await waitDone(40 * 60 * 1000);
  R.single_log = cut(lines);
  R.single_files = await listOut(await subDir(outDir, 'single'));

  // 6. 唯讀輸出存取點：必須明確報錯、不寫到別處
  lines.length = 0;
  R.ro_start = await callTool({ inputs: ['fap:vr-test-in'], output: 'fap:vr-test-ro/x' });
  R.ro_end = await waitDone(5 * 60 * 1000);
  R.ro_log = cut(lines);
  R.ro_outdir_untouched = (await listOut(roDir)).length === 0;

  // 7. 把結果複製到 E:/Temp 供外部核對（pptx／docx／pdf 的內容）
  const copyOut = async (sub, dir) => {
    await raw.mkdir(OUT + '/' + sub);
    for (const f of await listOut(dir)) {
      const fh = await dir.getFileHandle(f.name); const u8 = new Uint8Array(await (await fh.getFile()).arrayBuffer());
      let bin = ''; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      await raw.writeFile(OUT + '/' + sub + '/' + f.name, { base64: btoa(bin) });
    }
  };
  await copyOut('run1', await subDir(outDir, 'run1'));
  await copyOut('single', await subDir(outDir, 'single'));
  R.done = true;
  await save();
  fa._log = origLog;
})().catch(async (e) => { window.__vrErr = String((e && e.stack) || e); try { await window.desktopAPI.rawfs.writeFile('E:/Temp/video-report-test/fap/error.txt', { text: window.__vrErr }); } catch (_) {} });
