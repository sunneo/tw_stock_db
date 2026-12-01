// 版面不被擠開＋損失圖 canvas（真桌面版）：小視窗（800）與大視窗（1400）各跑一次。
// 斷言：灌入 100000 行日誌＋100000 點損失之前後，外層容器與相鄰區塊的 getBoundingClientRect 完全不變；
// 即使摘要列與訊息被塞進超長文字，高度仍固定。量：每次單點更新的繪圖時間、連續更新時的每幀時間、整張重畫時間、
// 懸停讀值、canvas 像素尺寸與機器資訊。截圖留證。
// 用法：node scripts/eval/studio_guided_flow.run.js 18777 <截圖資料夾>（FA_EVAL=studio_layout_plot_flow）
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
    // ---- 版面與損失圖 ----
    const LP = { widths: {} };
    const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((x) => Math.round(x * 10) / 10); };
    const frameWait = () => new Promise((res) => curFrame.contentWindow.requestAnimationFrame(() => res()));
    const runAt = async (width, label) => {
      const W = {};
      await open(width, 'light');
      await until(() => q('[data-topic=lm]'), 15000);
      await click('[data-topic=lm]'); await click('#gdNext'); await click('#gdNext'); await click('[data-mode=sample]'); await click('#gdNext');
      await until(() => curFrame.contentWindow.FaLastTrainView, 15000);
      const fr = curFrame.contentWindow.FaLastTrainView;
      await wait(400);
      const snap = () => ({ out: rect(fr.out), msg: rect(fr.msg), stat: rect(fr.stat), curve: rect(fr.curve), logv: rect(fr.logv.element), plot: rect(fr.plot.element), prev: rect(fr.out.previousElementSibling), wrap: rect(fr.out.parentElement) });
      W.viewport = { innerWidth: curFrame.contentWindow.innerWidth, innerHeight: curFrame.contentWindow.innerHeight, dpr: curFrame.contentWindow.devicePixelRatio };
      W.before = snap();
      // 把摘要列與訊息塞進超長文字（容器應該截斷，不改變高度）
      fr.stat.textContent = '狀態：running；已記錄 100000 步；' + '很長的摘要文字 '.repeat(60);
      fr.msg.textContent = '很長的訊息 '.repeat(120);
      // 100000 行日誌與 100000 點損失（分批、中間讓出執行緒）
      const N = 100000; const t0 = performance.now();
      for (let c = 0; c < N; c += 1000) {
        const chunk = []; const ys = [];
        for (let i = c; i < c + 1000; i++) { const y = 5 - i * 0.00004 + Math.sin(i / 500) * 0.2; ys.push(y); chunk.push('第 ' + (i + 1) + ' 步：損失 ' + y.toFixed(4) + '，' + (120 + (i % 7)).toFixed(1) + ' 毫秒'); }
        fr.logv.append(chunk);
        for (let i = 0; i < 1000; i++) fr.plot.push(c + i + 1, ys[i]);
        await new Promise((r) => setTimeout(r, 0));
      }
      await until(() => fr.logv.count() === N && fr.plot.count() === N, 180000);
      await wait(500);
      W.ingestMs = Math.round(performance.now() - t0);
      W.after = snap();
      W.sameAll = Object.keys(W.before).every((k) => JSON.stringify(W.before[k]) === JSON.stringify(W.after[k]));
      W.diffKeys = Object.keys(W.before).filter((k) => JSON.stringify(W.before[k]) !== JSON.stringify(W.after[k]));
      W.rowNodes = fr.logv.rowNodes(); W.plotStats = fr.plot.stats();
      await shot('lp-' + label + '-after-100k');
      // 單點更新的繪圖時間（每次追加一點，等一幀）
      const per = []; for (let k = 0; k < 500; k++) { fr.plot.push(N + k + 1, 4.9 - k * 0.0001); await frameWait(); per.push(fr.plot.stats().lastDrawMs); }
      const ps = per.slice().sort((a, b) => a - b);
      W.incremental = { n: per.length, meanMs: +(per.reduce((a, b) => a + b, 0) / per.length).toFixed(3), p95Ms: +ps[Math.floor(ps.length * 0.95)].toFixed(3), maxMs: +ps[ps.length - 1].toFixed(3) };
      // 整張重畫（y 範圍改變：新的極大值）
      fr.plot.push(N + 1000, 50); await frameWait(); await frameWait();
      W.fullRedrawMs = fr.plot.stats().lastDrawMs;
      // 連續更新時的每幀間隔（每幀追加 1 點，共 3 秒）
      const frames = []; let last = null, stop = false, pushed = 0; const t1 = performance.now();
      const loop = (ts) => { if (stop) return; if (last !== null) frames.push(ts - last); last = ts; fr.plot.push(N + 2000 + pushed, 4.8 - (pushed % 100) * 0.00005); pushed++; curFrame.contentWindow.requestAnimationFrame(loop); };
      curFrame.contentWindow.requestAnimationFrame(loop);
      await wait(3000); stop = true;
      const fs = frames.slice().sort((a, b) => a - b);
      W.frames = { n: frames.length, meanMs: +(frames.reduce((a, b) => a + b, 0) / frames.length).toFixed(2), p95Ms: +fs[Math.floor(fs.length * 0.95)].toFixed(2), maxMs: +fs[fs.length - 1].toFixed(2), pointsPushed: pushed, windowMs: Math.round(performance.now() - t1) };
      // 懸停讀值（用像素欄反查）
      const cvs = fr.plot.element.querySelector('canvas'); const cr = cvs.getBoundingClientRect();
      cvs.dispatchEvent(new MouseEvent('mousemove', { clientX: cr.left + cr.width * 0.5, clientY: cr.top + cr.height * 0.5, bubbles: true }));
      await wait(100);
      W.hover = fr.plot.element.querySelector('div') ? fr.plot.element.querySelector('div').textContent : null;
      W.hoverShown = fr.plot.element.querySelector('div') ? fr.plot.element.querySelector('div').style.display : null;
      W.canvas = { cssW: fr.plot.stats().cssW, cssH: fr.plot.stats().cssH, px: fr.plot.stats().canvasPx, K: fr.plot.stats().K, cols: fr.plot.stats().cols };
      W.machine = { hardwareConcurrency: navigator.hardwareConcurrency, screen: screen.width + 'x' + screen.height };
      // 匯出日誌（下載）：按鈕是否找到、下載目錄（沙盒是否允許下載由檔案是否出現判斷，見評估紀錄）
      { const btn = Array.from(D().querySelectorAll('button')).find((b) => /匯出日誌/.test(b.textContent)); if (btn) btn.click(); await wait(2500);
        W.exportClick = { found: !!btn, dir: await window.desktopAPI.downloads.defaultDir().catch((e) => 'ERR ' + ((e && e.message) || e)), lines: fr.logv.count() }; }
      await shot('lp-' + label + '-plot-hover');
      return W;
    };
    LP.widths.small = await runAt(800, 'small');
    LP.widths.large = await runAt(1400, 'large');
    curFrame.remove(); window.removeEventListener('message', onMsg);
    R.layoutPlot = LP;
    R.ok = LP.widths.small.sameAll && LP.widths.large.sameAll;
    return R;
})();
