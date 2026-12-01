// 訓練日誌虛擬列表（真桌面版）：直接用頁內的 LogView（window.FaLogView）餵入 100000 行假日誌，
// 量：灌入時間；捲動與持續追加時每幀間隔（rAF）；畫面上的日誌列數（DOM 節點上限）；往上捲暫停與「回到最新」；匯出行數。
// 另外跑一次 40 步的語言模型引導訓練，確認摘要列（步數、損失、剩餘時間）與日誌行數。
// 用法：node scripts/eval/studio_guided_flow.run.js 18777 <截圖資料夾>（FA_EVAL=studio_logview_flow）
return (async () => {
    const R = { flows: {} };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch (_) { /* */ } await wait(120); } return null; };
    const fa = window.fa; fa.advancedSettings.offlineMode = false;
    R.loaded = { hasGd: /gd-cards/.test(FA_STUDIO_VIEWER_HTML), guided: /planGuided/.test(FA_STUDIO_GUIDED_SRC) };
    const srv = await fa._studioServer();
    const route = async (m, p, b) => { const x = await srv.core.route(m, new URL('http://mock.local' + p), b); return Object.assign({ _s: x.s || 200 }, x.j); };
    let curFrame = null;
    const onMsg = (ev) => { const m = ev.data; if (!m || m.__fa_mock !== 1 || !curFrame || ev.source !== curFrame.contentWindow) return; const src = ev.source; srv.handle(m, (r, tr) => { try { src.postMessage(Object.assign({ __fa_mock_r: 1 }, r), '*', tr || []); } catch (_) { /* */ } }); };
    window.addEventListener('message', onMsg);
    const shot = async (name) => { console.log('[shot] ' + name); await wait(5000); };
    const mtp = fa._studioModelTypesPayload(); R.mtp = { missing: !!mtp.missing, count: (mtp.list || []).length, hasModule: !!(FaStudio && FaStudio.FaStudioModelTypes) };
    const open = async (width, theme) => {
        if (curFrame) curFrame.remove();
        const f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals');
        f.style.cssText = 'position:fixed;left:0;top:0;width:' + (width || 1100) + 'px;max-width:100vw;height:100vh;z-index:99999;background:#fff;border:0';
        const cfg = { hosts: ['mock.local'], prefixes: null, block: true, allow_hosts: [], deny: fa._sandboxDenyHosts(), backend: 'iframe' };
        const shim = '<script>(' + __faMockShim.toString() + ')(' + JSON.stringify(cfg).replace(/</g, '\\u003c') + ')</' + 'script>';
        const esc = (s) => s.replace(/<\/script/gi, '<\\/script');
        f.srcdoc = FA_STUDIO_VIEWER_HTML.replace('__CFG__', () => JSON.stringify({ title: '離線訓練工作室', theme: theme || 'light', modelTypes: mtp.list, guards: mtp.guards, showHalf: mtp.showHalf, modelTypesMissing: !!mtp.missing }).replace(/</g, '\\u003c')).replace('__SHIM__', () => shim).replace('__LAYOUT__', () => esc(FA_STUDIO_LAYOUT_SRC)).replace('__LORA_MANAGE__', () => esc(FA_STUDIO_LORA_MANAGE_SRC)).replace('__PIPELINE_VIEW__', () => esc(FA_STUDIO_PIPELINE_VIEW_SRC)).replace('__GUIDED__', () => esc(FA_STUDIO_GUIDED_SRC));
        document.body.appendChild(f); curFrame = f;
        await until(() => f.contentDocument && f.contentDocument.querySelector('.gd-cards'), 30000);
        await wait(400); return f;
    };
    const D = () => curFrame.contentDocument;
    const q = (s) => D().querySelector(s);
    const click = async (s) => { const e = q(s); if (!e) throw new Error('找不到 ' + s); e.click(); await wait(350); };
    const cur = () => { const e = q('.gd-st[aria-current=step]'); return e ? e.textContent : null; };
    const txt = () => q('.gd').innerText.slice(0, 1500);
    // ---- 訓練日誌虛擬列表 ----
    const LQ = {};
    const openGuided40 = async () => {
      await open(1100, 'light'); await until(() => q('[data-topic=lm]'), 15000);
      await click('[data-topic=lm]'); await click('#gdNext'); await click('#gdNext'); await click('[data-mode=sample]'); await click('#gdNext');
      const sb = q('input[aria-label="訓練步數"]'); sb.value = '40'; sb.dispatchEvent(new Event('input', { bubbles: true }));
      await click('#gdStart');
      const seen = { eta: false, running: false };
      await until(() => { const t = q('#gdStatus').textContent; if (/狀態：running/.test(t)) seen.running = true; if (/預估還要約/.test(t)) seen.eta = true; return /狀態：(done|error)/.test(t); }, 900000);
      await wait(400);
      const spacer = q('[role=log]') && q('[role=log]').firstChild;
      LQ.guided = { status: q('#gdStatus').textContent.slice(0, 220), logLines: spacer ? Math.round(parseInt(spacer.style.height, 10) / 18) : null, eta: seen.eta, running: seen.running, nodesInDoc: D().querySelectorAll('*').length, curveCircles: D().querySelectorAll('.gd-svg circle').length, exportBtn: !!Array.from(D().querySelectorAll('button')).find((b) => /匯出日誌/.test(b.textContent)) };
    };
    await open(1100, 'light');
    await until(() => window && curFrame.contentWindow && curFrame.contentWindow.FaLogView, 15000);
    const iw = curFrame.contentWindow, LV = iw.FaLogView;
    LQ.hasLogView = typeof LV === 'function';
    const lv = LV(220);
    const host = D().createElement('div'); D().body.appendChild(host); host.appendChild(lv.element);
    const view = lv.element.querySelector('[role=log]');
    // 量每幀時間（iframe 的 rAF）
    let probing = false, lastT = 0, deltas = [], maxRows = 0;
    const probe = (ts) => { if (!probing) return; if (lastT) deltas.push(ts - lastT); lastT = ts; maxRows = Math.max(maxRows, lv.rowNodes()); iw.requestAnimationFrame(probe); };
    const stats = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return { n: a.length, mean: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2), p95: +s[Math.floor(s.length * 0.95)].toFixed(2), max: +s[s.length - 1].toFixed(2) }; };
    // 1) 灌入 100000 行（每次 1000 行，中間讓出執行緒）
    const N = 100000; const t0 = Date.now();
    for (let c = 0; c < N; c += 1000) { const chunk = []; for (let i = c; i < c + 1000; i++) chunk.push('第 ' + (i + 1) + ' 步：損失 ' + (5 - i * 0.00004).toFixed(4) + '，' + (120 + (i % 7)).toFixed(1) + ' 毫秒'); lv.append(chunk); await new Promise((r) => setTimeout(r, 0)); }
    await until(() => lv.count() === N, 120000);
    LQ.ingest = { lines: lv.count(), ms: Date.now() - t0, rowNodesAfter: lv.rowNodes(), following: lv.following() };
    await wait(300);
    LQ.followBottom = { atBottom: Math.abs(view.scrollTop + view.clientHeight - view.scrollHeight) < 40, rowNodes: lv.rowNodes() };
    // 2) 捲動（從底往頂，每幀 200px）＋持續追加（每 16ms 50 行）→ 每幀時間與 DOM 節點上限
    probing = true; lastT = 0; deltas = []; maxRows = 0; iw.requestAnimationFrame(probe);
    let extra = 0; const timer = setInterval(() => { const chunk = []; for (let i = 0; i < 50; i++) chunk.push('追加 ' + (extra++)); lv.append(chunk); }, 16);
    const scrollTimer = setInterval(() => { view.scrollTop = Math.max(0, view.scrollTop - 200); }, 16);
    await wait(4000);
    clearInterval(timer); clearInterval(scrollTimer);
    LQ.scrollAndAppend = { frames: stats(deltas), maxRowNodes: maxRows, appended: extra, following: lv.following(), jumpText: lv.element.querySelector('button') ? lv.element.querySelector('button').textContent : null, jumpShown: lv.element.querySelector('button') ? lv.element.querySelector('button').style.display !== 'none' : null };
    await wait(300);
    // 3) 往上捲後暫停：新行進來不自動捲（scrollTop 不變），按「回到最新」才跟上
    const beforeTop = view.scrollTop; lv.append(['停在上面時的新行 1', '新行 2']); await wait(200);
    LQ.pausedWhileUp = { scrollTopSame: view.scrollTop === beforeTop, following: lv.following(), jumpText: lv.element.querySelector('button').textContent };
    lv.element.querySelector('button').click(); await wait(200);
    LQ.jumpBack = { following: lv.following(), atBottom: Math.abs(view.scrollTop + view.clientHeight - view.scrollHeight) < 40 };
    // 4) 匯出（整頁只在匯出時用）
    LQ.exportLines = lv.exportText().split('\n').length; LQ.count = lv.count();
    probing = false;
    host.remove();
    // 5) 真的訓練（40 步）：摘要列與日誌行數
    await openGuided40();
    curFrame.remove(); window.removeEventListener('message', onMsg);
    R.logview = LQ;
    R.ok = LQ.hasLogView && LQ.ingest.lines === N && LQ.scrollAndAppend.maxRowNodes < 80;
    return R;
})();
