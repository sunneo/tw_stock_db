// video-report-nl.eval.js — 真機檢查自然語言的斜線指令（短影片）：
// A) 存取點名稱（引號）＋括號內的完整路徑＋輸出的完整路徑（在存取點底下）→ 直接執行，輸出到存取點的相對資料夾；
// B) 輸入路徑不在任何存取點底下 → 跳卡片 → 選「加入（只讀取，預設）」→ 加入後執行，輸出路徑也在它底下；
// C) 什麼輸入都沒有 → 只回報缺什麼（不跑）。
// 每一步都有逾時，結果每步寫入 E:/Temp/video-report-test/nl/result.json。
return (async function () {
  const fa = window.fa, raw = window.desktopAPI.rawfs;
  const OUT = 'E:/Temp/video-report-test/nl';
  const SRC = 'D:/Downloads/videos/蒙特梭利/StepIntoEnglish蒙式美語概論線上課程/4-2 My Sound Book no.1.mp4';
  const R = { steps: [] };
  const save = async () => { await raw.mkdir(OUT); await raw.writeFile(OUT + '/result.json', { text: JSON.stringify(R, null, 2) }); };
  const step = async (k, v) => { R.steps.push({ k: k, v: v }); await save(); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  await raw.remove(OUT + '/data', true).catch(() => {});
  await raw.mkdir(OUT + '/data/in-folder'); await raw.mkdir(OUT + '/data/other');
  const b64 = (await raw.readFile(SRC, 'base64')).base64;
  await raw.writeFile(OUT + '/data/in-folder/4-2 My Sound Book no.1.mp4', { base64: b64 });
  await raw.writeFile(OUT + '/data/other/4-2 My Sound Book no.1.mp4', { base64: b64 });
  await raw.mkdir(OUT + '/data/empty/sub');
  await raw.writeFile(OUT + '/data/empty/sub/4-2 My Sound Book no.1.mp4', { base64: b64 }); // 影片只在子資料夾（第一層沒有）
  const IN_DIR = 'E:\\Temp\\video-report-test\\nl\\data\\in-folder';
  await window.desktopAPI.roots.addByPath(OUT + '/data/in-folder', 'vr-nl-in');

  const lines = []; const origLog = fa._log.bind(fa);
  fa._log = (t) => { lines.push(String(t)); return origLog(t); };
  const cmd = fa.slashCommands.get('/media-transcribe-videos');

  async function waitDone(from, timeoutMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeoutMs || 20 * 60 * 1000)) {
      const hit = lines.slice(from).find((l) => /影片報告(完成|部分完成|失敗)|沒有找到影片|全部已完成跳過/.test(l) || l.indexOf('⚠️ /media-transcribe-videos') === 0 || l.indexOf('已取消 /media-transcribe-videos') === 0);
      if (hit) return hit;
      await sleep(3000);
    }
    return 'TIMEOUT';
  }
  async function waitText(text, timeoutMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeoutMs || 30000)) { if (document.body.innerText.indexOf(text) >= 0) return true; await sleep(500); }
    return false;
  }
  async function clickChoice(label, timeoutMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeoutMs || 30000)) {
      const els = Array.from(document.querySelectorAll('button,[role="button"],a,div,span')).filter((e) => e.offsetParent && (e.textContent || '').trim() === label && e.children.length <= 2);
      if (els.length) { els[els.length - 1].click(); return true; }
      await sleep(500);
    }
    return false;
  }
  async function listFiles(label, sub) {
    const out = [];
    try {
      const rec = (await fa.fileAccessPoints.getAll()).find((r) => r.label === label);
      let dir = rec.handle; if (sub) dir = await dir.getDirectoryHandle(sub);
      for await (const [name, h] of dir.entries()) if (h.kind === 'file') out.push(name);
    } catch (e) { out.push('列出失敗：' + String((e && e.message) || e)); }
    return out;
  }
  async function listDiskFiles(dir) { try { const l = await raw.readdir(dir); return (l || []).map((x) => x.name || x); } catch (e) { return ['讀取失敗：' + String((e && e.message) || e)]; } }

  // A) 存取點名稱＋括號路徑＋輸出完整路徑（在存取點底下）
  let s0 = lines.length;
  const textA = '幫我把fap "vr-nl-in" (' + IN_DIR + '\\) 的mp4轉換出逐字稿的投影片，要輸出pptx, docx, pdf\n全部一起輸出到' + IN_DIR + '\\逐字稿投影片報告';
  const pA = cmd.handler(textA, fa);
  const doneA = await waitDone(s0);
  await pA.catch(() => {});
  await step('A_access_name_paren_path_output', { done: doneA, resultLines: lines.slice(s0).slice(-10), outFiles: await listDiskFiles(OUT + '/data/in-folder/逐字稿投影片報告') });

  // B) 輸入路徑不在存取點底下 → 卡片 → 加入（只讀取）→ 執行；輸出也在它底下
  s0 = lines.length;
  const OTHER = 'E:\\Temp\\video-report-test\\nl\\data\\other';
  const textB = '把 "' + OTHER + '" 裡的影片轉成逐字稿，要 pdf，輸出到 "' + OTHER + '\\out"';
  const pB = cmd.handler(textB, fa);
  const cardB = await waitText('把這個資料夾加成存取點');
  const clickedB = cardB ? await clickChoice('加入（只讀取，預設）') : false;
  const doneB = await waitDone(s0);
  await pB.catch(() => {});
  await step('B_unmapped_path_card_add_run', { cardShown: cardB, clicked: clickedB, done: doneB, outFiles: await listDiskFiles(OUT + '/data/other/out') });

  // C) 沒有輸入 → 只說缺什麼
  s0 = lines.length;
  await cmd.handler('幫我轉成逐字稿', fa).catch(() => {});
  await sleep(1500);
  const errC = lines.slice(s0).find((l) => l.indexOf('找不到要轉的輸入') >= 0) || null;
  await step('C_no_input_message', { message: errC, startedAnything: lines.slice(s0).some((l) => l.indexOf('🎬 影片報告開始') === 0) });

  // D) 存取點裡沒有影片（影片只在子資料夾，且沒說遞迴）→ 明確的「沒有找到影片」，不是完成，也沒有檔案
  s0 = lines.length;
  await window.desktopAPI.roots.addByPath(OUT + '/data/empty', 'vr-nl-empty').catch(() => {});
  await cmd.handler('把 fap "vr-nl-empty" 的影片轉成逐字稿 pdf', fa).catch(() => {});
  await sleep(2500);
  const seg = lines.slice(s0);
  await step('D_no_videos_warning', { warned: seg.some((l) => l.indexOf('沒有找到影片') >= 0), claimedComplete: seg.some((l) => l.indexOf('影片報告完成') >= 0), lines: seg.slice(-6) });

  fa._log = origLog;
  R.done = true;
  await save();
})().catch(async (e) => {
  try { await window.desktopAPI.rawfs.mkdir('E:/Temp/video-report-test/nl'); await window.desktopAPI.rawfs.writeFile('E:/Temp/video-report-test/nl/error.txt', { text: String((e && e.stack) || e) }); } catch (_) {}
});
