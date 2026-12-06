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
  // 等 handler 的結果，但最多等 3 秒：沒結束就回報 PENDING，絕不卡住評估檔
  async function settle(p) { return Promise.race([p.then((v) => 'SETTLED: ' + String(v)), sleep(3000).then(() => 'PENDING')]); }
  // 點選項：回傳點到的元素資訊（標籤、子元素數、父層標籤），方便判斷點到的是不是可點的按鈕
  async function clickChoice(label, timeoutMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeoutMs || 30000)) {
      const els = Array.from(document.querySelectorAll('button,[role="button"],a,div,span')).filter((e) => e.offsetParent && (e.textContent || '').trim() === label && e.children.length <= 2);
      if (els.length) {
        const el = els[els.length - 1];
        const info = { tag: el.tagName, cls: String(el.className || '').slice(0, 80), children: el.children.length, parentTag: el.parentElement && el.parentElement.tagName, count: els.length };
        el.click();
        return { ok: true, info: info };
      }
      await sleep(500);
    }
    return { ok: false, info: null };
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
  // A 已在上一輪通過，這一輪不重跑（RUN_A=false）；要重跑時改成 true
  const RUN_A = false;
  if (RUN_A) {
    const pA = cmd.handler(textA, fa).catch((e) => 'threw: ' + String((e && e.message) || e));
    const doneA = await waitDone(s0);
    await step('A_access_name_paren_path_output', { done: doneA, pendingHandler: await settle(pA), resultLines: lines.slice(s0).slice(-10), outFiles: await listDiskFiles(OUT + '/data/in-folder/逐字稿投影片報告') });
  } else {
    await step('A_skipped', { reason: '上一輪已通過，本輪只重跑 B、C、D' });
  }

  // B) 輸入路徑不在存取點底下 → 卡片 → 加入（只讀取）→ 執行；輸出也在它底下
  // 這一輪不跑 B：卡片流程前一輪已驗過（卡片出現、點擊後存取點建立、流程進到轉換）；B 的後段需要 Python，不在本輪驗證範圍
  const RUN_B = false;
  if (RUN_B) {
  s0 = lines.length;
  const OTHER = 'E:\\Temp\\video-report-test\\nl\\data\\other';
  const textB = '把 "' + OTHER + '" 裡的影片轉成逐字稿，要 pdf，輸出到 "' + OTHER + '\\out"';
  const pB = cmd.handler(textB, fa).catch((e) => 'threw: ' + String((e && e.message) || e));
  // 診斷：卡片有沒有出現、在哪一層（聊天面板可見與否、等待旗標）
  const diagB = []; const t0B = Date.now(); let cardB = false;
  const snapB = () => {
    const inner = document.body.innerText || '';
    const input = document.getElementById('ai-input-text');
    return {
      t: Math.round((Date.now() - t0B) / 1000),
      cardInInnerText: inner.indexOf('把這個資料夾加成存取點') >= 0,
      cardInTextContent: (document.body.textContent || '').indexOf('把這個資料夾加成存取點') >= 0,
      choiceVisible: Array.from(document.querySelectorAll('button,div,span')).some((e) => e.offsetParent && (e.textContent || '').trim() === '加入（只讀取，預設）'),
      chatBodyPresent: !!document.getElementById('ai-chat-body'),
      inputVisible: !!(input && input.offsetParent),
      ctxIsActive: typeof fa._chatIsVisible === 'function' ? fa._chatIsVisible() : 'no-fn',
      waitingForUser: !!(fa._ctx && fa._ctx.waitingForUser),
      lastLines: lines.slice(s0).slice(-3)
    };
  };
  while (Date.now() - t0B < 60 * 1000) {
    const snap = snapB(); diagB.push(snap);
    if (snap.cardInInnerText) { cardB = true; break; }
    await sleep(3000);
  }
  await step('B_diag_before_click', { cardShown: cardB, samples: diagB.slice(-8), finalDiag: snapB() });
  // 截圖取證的旗標：PowerShell 監看這個檔，出現就截整個螢幕
  await raw.mkdir('E:/Temp/vr-nl-shots'); await raw.writeFile('E:/Temp/vr-nl-shots/B-wait.flag', { text: 'B wait ' + new Date().toISOString() });
  const clk = cardB ? await clickChoice('加入（只讀取，預設）', 30000) : { ok: false, info: null };
  const clickedAt = Math.round((Date.now() - t0B) / 1000);
  // 點了之後每 5 秒記一次：卡片是否消失、是否有新的進度行
  // 若流程又跳出「輸出用」的卡片（同一資料夾的第二次詢問），也點掉並記錄；修正後應該不會出現
  const afterClick = []; let secondClicked = false;
  for (let i = 0; i < 6; i++) {
    await sleep(5000);
    const sec = Array.from(document.querySelectorAll('button,div,span')).filter((e) => e.offsetParent && (e.textContent || '').trim() === '加入（讀寫，輸出用）' && e.children.length <= 2);
    if (sec.length && !secondClicked) { sec[sec.length - 1].click(); secondClicked = true; }
    afterClick.push({ t: Math.round((Date.now() - t0B) / 1000), cardStillShown: (document.body.innerText || '').indexOf('把這個資料夾加成存取點') >= 0, secondCardSeen: sec.length > 0, secondClicked: secondClicked, waitingForUser: !!(fa._ctx && fa._ctx.waitingForUser), lastLines: lines.slice(s0).slice(-2) });
  }
  const doneB = await waitDone(s0, 5 * 60 * 1000);
  await step('B_unmapped_path_card_add_run', { cardShown: cardB, clicked: clk.ok, clickedElement: clk.info, clickedAt: clickedAt, afterClick: afterClick, done: doneB, handlerAfterWait: await settle(pB), outFiles: await listDiskFiles(OUT + '/data/other/out') });

  } // end RUN_B
  // C) 沒有輸入 → 只說缺什麼
  s0 = lines.length;
  const pC = cmd.handler('幫我轉成逐字稿', fa).catch((e) => 'threw: ' + String((e && e.message) || e));
  await sleep(1500);
  const errC = lines.slice(s0).find((l) => l.indexOf('找不到要轉的輸入') >= 0) || null;
  await step('C_no_input_message', { message: errC, startedAnything: lines.slice(s0).some((l) => l.indexOf('🎬 影片報告開始') === 0), handler: await settle(pC) });

  // D) 存取點裡沒有影片（影片只在子資料夾，且沒說遞迴）→ 明確的「沒有找到影片」，不是完成，也沒有檔案
  s0 = lines.length;
  await window.desktopAPI.roots.addByPath(OUT + '/data/empty', 'vr-nl-empty').catch(() => {});
  // 這一步有明確輸出位置：否則工具會先跳「輸出到哪裡？」的卡片（在掃描輸入之前），評估檔沒有去點它就會卡住
  const pD = cmd.handler('把 fap "vr-nl-empty" 的影片轉成逐字稿 pdf，輸出到 fap:vr-nl-empty/out', fa).catch((e) => 'threw: ' + String((e && e.message) || e));
  await sleep(2500);
  const seg = lines.slice(s0);
  await step('D_no_videos_warning', { warned: seg.some((l) => l.indexOf('沒有找到影片') >= 0), claimedComplete: seg.some((l) => l.indexOf('影片報告完成') >= 0), lines: seg.slice(-6), handler: await settle(pD) });

  fa._log = origLog;
  R.done = true;
  await save();
})().catch(async (e) => {
  try { await window.desktopAPI.rawfs.mkdir('E:/Temp/video-report-test/nl'); await window.desktopAPI.rawfs.writeFile('E:/Temp/video-report-test/nl/error.txt', { text: String((e && e.stack) || e) }); } catch (_) {}
});
