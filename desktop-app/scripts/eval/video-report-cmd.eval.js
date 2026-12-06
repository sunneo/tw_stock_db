// video-report-cmd.eval.js — 真機檢查 /media-transcribe-videos 的輸出位置（短影片）：
// 1) 斜線選單列出指令；2) 放到對話（文字關鍵字）；3) --out 放到存取點資料夾；
// 4) 沒說輸出位置 → 卡片跳出，選「放到對話」；5) 卡片選「放到資料夾」→ 預填選項；6) 卡片選「取消」→ 整個不執行。
// 臨時存取點：E:/Temp/video-report-test/cmd-roots/{in,out}（roots.addByPath，獨立 profile）。
// 結果：E:/Temp/video-report-test/cmd/result.json（每一步寫入）。
return (async function () {
  const fa = window.fa, raw = window.desktopAPI.rawfs;
  const OUT = 'E:/Temp/video-report-test/cmd';
  const BASE = 'E:/Temp/video-report-test/cmd-roots';
  const SRC = 'D:/Downloads/videos/蒙特梭利/StepIntoEnglish蒙式美語概論線上課程/4-2 My Sound Book no.1.mp4';
  const R = { steps: [] };
  const save = async () => { await raw.mkdir(OUT); await raw.writeFile(OUT + '/result.json', { text: JSON.stringify(R, null, 2) }); };
  const step = async (k, v) => { R.steps.push({ k: k, v: v }); await save(); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  await raw.remove(BASE, true).catch(() => {});
  await raw.mkdir(BASE + '/in'); await raw.mkdir(BASE + '/out');
  const b64 = (await raw.readFile(SRC, 'base64')).base64;
  await raw.writeFile(BASE + '/in/4-2 My Sound Book no.1.mp4', { base64: b64 });
  await window.desktopAPI.roots.addByPath(BASE + '/in', 'vr-cmd-in');
  await window.desktopAPI.roots.addByPath(BASE + '/out', 'vr-cmd-out');

  const lines = []; const origLog = fa._log.bind(fa);
  fa._log = (t) => { lines.push(String(t)); return origLog(t); };

  // 等新的一行（從 from 之後）出現完成或失敗
  async function waitDone(from, timeoutMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeoutMs || 25 * 60 * 1000)) {
      const hit = lines.slice(from).find((l) => l.indexOf('🎬 影片報告完成') === 0 || l.indexOf('🎬 影片報告失敗') === 0 || l.indexOf('⚠️ /media-transcribe-videos') === 0 || l.indexOf('已取消') === 0);
      if (hit) return hit;
      await sleep(3000);
    }
    return 'TIMEOUT';
  }
  // 等卡片的按鈕出現，點下去（找最後一個完全相符、可見的元素）
  async function clickChoice(label, prefix) {
    for (let i = 0; i < 40; i++) {
      const els = Array.from(document.querySelectorAll('button,[role="button"],a,div,span')).filter((e) => {
        if (!e.offsetParent) return false;
        const t = (e.textContent || '').trim();
        return prefix ? (t.indexOf(label) === 0 && e.children.length <= 2) : (t === label && e.children.length <= 2);
      });
      if (els.length) { const el = els[els.length - 1]; el.click(); return (el.textContent || '').trim(); }
      await sleep(500);
    }
    const visible = Array.from(document.querySelectorAll('button,[role="button"]')).filter((e) => e.offsetParent).map((e) => (e.textContent || '').trim()).slice(-20);
    throw new Error('找不到卡片選項：' + label + '；目前可見按鈕：' + JSON.stringify(visible));
  }
  async function waitCard(title) {
    for (let i = 0; i < 60; i++) {
      if (document.body.innerText.indexOf(title) >= 0) return true;
      await sleep(500);
    }
    return false;
  }
  async function listFiles(label, sub) {
    const out = [];
    try {
      const rec = (await fa.fileAccessPoints.getAll()).find((r) => r.label === label);
      let dir = rec.handle;
      if (sub) dir = await dir.getDirectoryHandle(sub);
      for await (const [name, h] of dir.entries()) if (h.kind === 'file') out.push({ name, size: (await h.getFile()).size });
    } catch (e) { out.push('列出失敗：' + String((e && e.message) || e)); }
    return out;
  }
  const chatFiles = (from) => fa.messages.slice(from).filter((m) => m._downloadFile).map((m) => ({ name: m._downloadFile.filename, size: m._downloadFile.sizeBytes }));

  // 1) 斜線選單
  const cmd = fa.slashCommands.get('/media-transcribe-videos');
  await step('registered', cmd ? { cmd: cmd.cmd, hint: cmd.hint, desc: String(cmd.desc).slice(0, 60) } : null);
  const inp = document.getElementById('ai-input-text');
  const menu = document.getElementById('ai-slash-menu');
  inp.value = '/media-transcribe-v';
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(400);
  await step('slash_menu_has_command', String((menu && (menu.innerText || menu.textContent)) || '').indexOf('/media-transcribe-videos') >= 0);
  inp.value = ''; inp.dispatchEvent(new Event('input', { bubbles: true }));

  // 2) 放到對話（文字關鍵字）
  let s0 = lines.length, m0 = fa.messages.length;
  await cmd.handler('fap:vr-cmd-in 只要 pdf 放到對話', fa);
  await step('case_chat_keyword', { done: await waitDone(s0), chatFiles: chatFiles(m0) });

  // 3) --out 放到存取點資料夾
  s0 = lines.length;
  await cmd.handler('fap:vr-cmd-in --out fap:vr-cmd-out 只要 pdf', fa);
  await step('case_out_flag', { done: await waitDone(s0), outFiles: await listFiles('vr-cmd-out') });

  // 4) 沒說輸出位置 → 卡片 → 放到對話
  s0 = lines.length; m0 = fa.messages.length;
  const p4 = cmd.handler('fap:vr-cmd-in 只要 pdf', fa);
  const card4 = await waitCard('影片報告要輸出到哪裡');
  const c4 = card4 ? await clickChoice('放到對話') : null;
  await p4;
  await step('case_card_chat', { cardShown: card4, clicked: c4, done: await waitDone(s0), chatFiles: chatFiles(m0) });

  // 5) 卡片 → 放到資料夾 → 預填選項
  s0 = lines.length;
  const p5 = cmd.handler('fap:vr-cmd-in 只要 pdf', fa);
  const card5 = await waitCard('影片報告要輸出到哪裡');
  const c5a = card5 ? await clickChoice('放到資料夾') : null;
  const card5b = await waitCard('影片報告要放到哪個資料夾');
  const c5b = card5b ? await clickChoice('輸入所在資料夾的「逐字稿投影片報告」', true) : null;
  await p5;
  await step('case_card_folder', { cardShown: card5, clickedFirst: c5a, folderCardShown: card5b, clickedFolder: c5b, done: await waitDone(s0), inFolderFiles: await listFiles('vr-cmd-in', '逐字稿投影片報告') });

  // 6) 卡片 → 取消：整個不執行
  s0 = lines.length;
  const p6 = cmd.handler('fap:vr-cmd-in 只要 pdf', fa);
  const card6 = await waitCard('影片報告要輸出到哪裡');
  const c6 = card6 ? await clickChoice('取消') : null;
  await p6;
  await sleep(8000);
  const started6 = lines.slice(s0).some((l) => l.indexOf('🎬 影片報告開始') === 0);
  await step('case_card_cancel', { cardShown: card6, clicked: c6, started: started6, logs: lines.slice(s0).slice(-3) });

  fa._log = origLog;
  R.done = true;
  await save();
})().catch(async (e) => {
  try { await window.desktopAPI.rawfs.mkdir('E:/Temp/video-report-test/cmd'); await window.desktopAPI.rawfs.writeFile('E:/Temp/video-report-test/cmd/error.txt', { text: String((e && e.stack) || e) }); } catch (_) {}
});
