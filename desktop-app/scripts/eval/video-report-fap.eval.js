// video-report-fap.eval.js — 「影片→逐字稿投影片報告」在桌面版存取點上的真機檢查（真實 Electron）。
// 臨時存取點：E:/Temp/video-report-test/fap-roots/ 底下三個新資料夾，用 roots.addByPath 註冊（不跳對話框）。
// 不碰使用者既有的存取點與資料夾；獨立 user-data-dir 每次都是新的，註冊的存取點只存在這個 profile。
// 唯讀的模擬：只對名稱 vr-test-ro 的存取點，寫入權限回報 prompt（讀取仍是 granted）。
// 注意：main.js 的 FA_DEBUG_EVAL_FILE 會把這份內容包進 async 函式並「等它的回傳值」，所以要 return。
return (async function () {
  const fa = window.fa, raw = window.desktopAPI.rawfs;
  const OUT = 'E:/Temp/video-report-test/fap';
  const BASE = 'E:/Temp/video-report-test/fap-roots';
  const SRC = 'D:/Downloads/videos/蒙特梭利/StepIntoEnglish蒙式美語概論線上課程/';
  const VIDEOS = ['4-2 My Sound Book no.1.mp4', '4-5 My Sound Book no.4.mp4'];
  const R = { steps: [] };
  const save = async () => { await raw.mkdir(OUT); await raw.writeFile(OUT + '/result.json', { text: JSON.stringify(R, null, 2) }); };
  const step = async (k, v) => { R.steps.push({ k: k, v: v }); await save(); };

  // 1. 臨時資料夾與存取點
  await raw.remove(BASE, true).catch(() => {});
  const dirs = { in: BASE + '/in', out: BASE + '/out', ro: BASE + '/ro' };
  for (const p of Object.values(dirs)) await raw.mkdir(p);
  for (const name of VIDEOS) {
    const b64 = (await raw.readFile(SRC + name, 'base64')).base64;
    await raw.writeFile(dirs.in + '/' + name, { base64: b64 });
  }
  await raw.writeFile(dirs.in + '/readme.txt', { text: 'not a video' });
  await window.desktopAPI.roots.addByPath(dirs.in, 'vr-test-in');
  await window.desktopAPI.roots.addByPath(dirs.out, 'vr-test-out');
  await window.desktopAPI.roots.addByPath(dirs.ro, 'vr-test-ro');
  const recs = await fa.fileAccessPoints.getAll();
  const handleOf = (label) => { const r = recs.find((x) => x.label === label); if (!r) throw new Error('存取點未註冊：' + label); return r.handle; };
  const inDir = handleOf('vr-test-in'), outDir = handleOf('vr-test-out'), roDir = handleOf('vr-test-ro');
  const origQP = ElectronDirectHandle.prototype.queryPermission;
  ElectronDirectHandle.prototype.queryPermission = async function (o) {
    if (this.name === 'vr-test-ro' && o && o.mode === 'readwrite') return 'prompt';
    return origQP.call(this, o);
  };
  await step('access_points', recs.map((r) => r.label));

  // 2. 捕捉背景進度，等到「完成」或「失敗」那一行
  const lines = []; const origLog = fa._log.bind(fa);
  fa._log = (t) => { lines.push(String(t)); return origLog(t); };
  const waitDone = async (maxMs) => {
    const t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      const hit = lines.find((l) => l.indexOf('🎬 影片報告完成') === 0 || l.indexOf('🎬 影片報告失敗') === 0);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 3000));
    }
    return 'TIMEOUT';
  };
  const callTool = (args) => fa.tools.video_report.callback(JSON.stringify(args));
  const listOut = async (dir) => { const out = []; for await (const [name, h] of dir.entries()) { if (h.kind === 'file') out.push({ name, size: (await h.getFile()).size }); } return out.sort((a, b) => (a.name < b.name ? -1 : 1)); };
  const subDir = async (dir, path) => { let d = dir; for (const p of path.split('/').filter(Boolean)) d = await d.getDirectoryHandle(p); return d; };
  const cut = (arr) => arr.slice(-40);

  // 3. 資料夾輸入（存取點名稱）＋輸出存取點（名稱）：三格式
  lines.length = 0;
  R.run1_start = await callTool({ inputs: ['fap:vr-test-in'], output: 'fap:vr-test-out/run1' });
  R.run1_end = await waitDone(40 * 60 * 1000);
  R.run1_log = cut(lines);
  R.run1_files = await listOut(await subDir(outDir, 'run1'));
  await save();

  // 4. 續跑：同一份再跑一次，應全部跳過
  lines.length = 0;
  R.run2_start = await callTool({ inputs: ['fap:vr-test-in'], output: 'fap:vr-test-out/run1' });
  R.run2_end = await waitDone(5 * 60 * 1000);
  R.run2_log = cut(lines);
  await save();

  // 5. 單檔輸入（存取點內的相對路徑）＋只要 pdf（pptx 保留）
  lines.length = 0;
  R.single_start = await callTool({ inputs: ['fap:vr-test-in/4-5 My Sound Book no.4.mp4'], output: 'fap:vr-test-out/single', prompt: '只要 pdf' });
  R.single_end = await waitDone(40 * 60 * 1000);
  R.single_log = cut(lines);
  R.single_files = await listOut(await subDir(outDir, 'single'));
  await save();

  // 6. 唯讀輸出存取點：必須明確報錯、不寫到別處
  lines.length = 0;
  R.ro_start = await callTool({ inputs: ['fap:vr-test-in'], output: 'fap:vr-test-ro/x' });
  R.ro_end = await waitDone(5 * 60 * 1000);
  R.ro_log = cut(lines);
  R.ro_outdir_untouched = (await listOut(roDir)).length === 0;
  await save();

  // 7. 把結果複製到 E:/Temp 供外部核對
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
  ElectronDirectHandle.prototype.queryPermission = origQP;
})().catch(async (e) => {
  try { await window.desktopAPI.rawfs.mkdir('E:/Temp/video-report-test/fap'); await window.desktopAPI.rawfs.writeFile('E:/Temp/video-report-test/fap/error.txt', { text: String((e && e.stack) || e) }); } catch (_) {}
});
