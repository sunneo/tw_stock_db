// 一鍵續訓＋預估時間＋訓練後指引（真桌面版）：語言模型引導訓練 6 步（範例資料）。
// 檢查：執行中狀態出現「預估還要約」；結束後出現訓練完成卡、怎麼用說明、一鍵續訓按鈕；按下後接著跑（狀態再次進入執行中並再結束）。
// 用法：node scripts/eval/studio_guided_flow.run.js 18777 <截圖資料夾>（FA_EVAL=studio_resume_flow）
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
    // ---- 一鍵續訓與預估時間 ----
    const RQ = {};
    const stText = () => (q('#gdStatus') ? q('#gdStatus').textContent : '');
    await open(1100, 'light');
    await until(() => q('[data-topic=lm]'), 15000);
    await click('[data-topic=lm]'); await click('#gdNext');
    await click('#gdNext');
    await click('[data-mode=sample]'); await click('#gdNext');
    const stepsBox = q('input[aria-label="訓練步數"]'); stepsBox.value = '40'; stepsBox.dispatchEvent(new Event('input', { bubbles: true }));
    await click('#gdStart');
    RQ.seenEta = false; RQ.seenRunning = false; RQ.etaSample = null;
    await until(() => { const t = stText(); if (/狀態：running/.test(t)) RQ.seenRunning = true; if (/預估還要約/.test(t)) { RQ.seenEta = true; if (!RQ.etaSample) RQ.etaSample = t.match(/預估還要約[^）]*）/)[0]; } return /狀態：(done|error)/.test(t) || /失敗|錯誤|請先|沒接/.test(q('#gdMsg').textContent); }, 900000);
    RQ.first = { status: stText(), msg: q('#gdMsg').textContent };
    await wait(600);
    RQ.after = { card: q('#gdAfter') ? q('#gdAfter').textContent.slice(0, 400) : null, hasResume: !!q('#gdResume'), resumeLabel: q('#gdResume') ? q('#gdResume').textContent : null };
    await shot('r01-finished');
    if (q('#gdResume')) {
      await click('#gdResume'); await wait(1500);
      RQ.resumeMsg = q('#gdMsg').textContent; RQ.resumeRunning = /狀態：running/.test(stText());
      await until(() => /狀態：(done|error)/.test(stText()), 900000);
      RQ.second = { status: stText(), msg: q('#gdMsg').textContent };
    }
    await shot('r02-resumed');
    curFrame.remove(); window.removeEventListener('message', onMsg);
    R.resume = RQ;
    R.ok = !!RQ.first && /狀態：done/.test(RQ.first.status) && RQ.seenEta;
    return R;
})();
