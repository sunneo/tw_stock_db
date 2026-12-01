// 引導入口「畫圖」（真 Electron）：選畫圖 → 後端與步數 → 資料 → 開始 → 看到訓練損失與取樣圖。
// 流程一：js-port（JS 移植版，移植自 diffusers v0.35.2）＋內建小範例；流程二：cpu-py（Python 呼叫 diffusers）＋圖片資料夾（評估檔用畫布做出 6 張圖，經檔案選擇欄送進去）。
// 用法：FA_EVAL=studio_draw_flow node scripts/eval/studio_guided_flow.run.js [埠] [截圖資料夾]
// 選擇器：主題卡 button[data-topic=draw]；後端 input[data-backend=js-port|cpu-py|cudaweb]；引擎說明 #gdEngine；步數 #gdDSteps；張數 #gdDK；資料來源 button[data-mode=sample|folder]；
//   圖片檔 #gdFiles；已準備幾張 #gdCount；下一步 #gdNext；摘要 #gdSummary；開始 #gdStart；訊息 #gdMsg；狀態 #gdStatus；取樣區 #gdSamples（畫布 .gd-sample）。
// 引導入口四步驟（真 Electron）：語言模型（先想再答＋會用工具、範例資料）走到開始並讀到每步損失；看圖說話再走一次；另截窄版與深色。
// 用法：node scripts/eval/studio_guided_flow.run.js [埠] [截圖資料夾]（包了量測鎖、換埠、5 分鐘上限、截圖與殘留行程檢查）
// 選擇器（viewer/studio-viewer.template.html guidedEntryPanel）：
//   進度＝.gd-st（目前步驟有 aria-current=step）；主題卡＝button[data-topic=lm|vlm|draw]；能力＝input[data-ability=think|tool]；
//   進階＝details.gd-adv（專家混合 #gdMoe；訓練方式 input[data-method]）；資料來源＝button[data-mode=sample|paste|form]；
//   已準備幾筆＝#gdCount；下一步＝#gdNext；摘要＝#gdSummary；開始＝#gdStart；訊息＝#gdMsg；狀態＝#gdStatus。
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

    // ---- 流程一：js-port＋內建小範例 ----
    const A = R.jsPort = {};
    await open(1100, 'light');
    await until(() => q('[data-topic=draw]') && !q('[data-topic=draw]').classList.contains('off'), 15000);
    A.drawCardOff = q('[data-topic=draw]').classList.contains('off'); A.drawCardText = q('[data-topic=draw]').textContent;
    await shot('d01-step1-topic');
    await click('[data-topic=draw]'); await click('#gdNext');
    A.step2 = { cur: cur(), backends: Array.from(D().querySelectorAll('[data-backend]')).map((r) => r.getAttribute('data-backend') + (r.disabled ? ':off' : '') + (r.checked ? ':checked' : '')), notes: Array.from(D().querySelectorAll('.gd-note')).map((e) => e.textContent).slice(0, 2) };
    const setNum = (sel, v) => { const e = q(sel); e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); };
    A.engine = q('#gdEngine') ? q('#gdEngine').textContent : null; const cw = q('[data-backend=cudaweb]'); A.cudawebOff = cw ? cw.disabled : null;
    setNum('#gdDSteps', 80); setNum('#gdDK', 4); await shot('d02-step2-backend');
    await click('#gdNext');
    A.step3 = { cur: cur(), count: q('#gdCount').textContent, thumbs: D().querySelectorAll('.gd-sample').length }; await shot('d03-step3-sample-data');
    await click('#gdNext');
    A.step4 = { cur: cur(), summary: q('#gdSummary').textContent }; await shot('d04-step4-before');
    await click('#gdStart'); const t0 = Date.now();
    await until(() => /狀態：(done|error)/.test(q('#gdStatus').textContent) || /失敗|不能用|不可用|錯誤/.test(q('#gdMsg').textContent), 150000);
    A.step4.msg = q('#gdMsg').textContent; A.step4.status = q('#gdStatus').textContent; A.step4.wallMs = Date.now() - t0;
    const canv = Array.from(D().querySelectorAll('#gdSamples .gd-sample'));
    A.samples = { count: canv.length, note: q('#gdSampleNote') ? q('#gdSampleNote').textContent : null, hasSvg: !!q('.gd-svg') };
    // 取樣圖不是空白：每張畫布的像素有變化（最大與最小不同）
    A.samples.nonFlat = canv.slice(-4).map((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let mn = 255, mx = 0; for (let i = 0; i < d.length; i += 4) { mn = Math.min(mn, d[i]); mx = Math.max(mx, d[i]); } return mx - mn; });
    A.ok = /狀態：done/.test(A.step4.status) && A.samples.count >= 4 + 1 && A.samples.nonFlat.length === 4;
    await shot('d05-step4-done-samples');

    // ---- 流程二：cpu-py＋圖片資料夾（Python 呼叫 diffusers）----
    const B = R.cpupy = {};
    await open(1100, 'light');
    await until(() => q('[data-topic=draw]') && !q('[data-topic=draw]').classList.contains('off'), 15000);
    await click('[data-topic=draw]'); await click('#gdNext');
    const cp = q('[data-backend=cpu-py]'); B.cpuRadioDisabled = cp ? cp.disabled : null; B.engine = q('#gdEngine') ? q('#gdEngine').textContent : null;
    if (cp && !cp.disabled) { cp.click(); await wait(300); }
    setNum('#gdDSteps', 40); setNum('#gdDK', 3);
    await click('#gdNext');
    await click('[data-mode=folder]');
    // 用畫布產生 6 張圖（漸層與方塊），做成檔案放進檔案選擇欄
    const mkFile = async (i) => { const c = document.createElement('canvas'); c.width = 32; c.height = 32; const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, 32, 32); g.addColorStop(0, 'rgb(' + (40 * i) + ',' + (255 - 30 * i) + ',80)'); g.addColorStop(1, 'rgb(255,' + (30 * i) + ',' + (200 - 20 * i) + ')'); x.fillStyle = g; x.fillRect(0, 0, 32, 32); x.fillStyle = 'rgb(' + (255 - 40 * i) + ',20,20)'; x.fillRect(4 + i, 4 + 2 * i, 12, 12); const blob = await new Promise((r) => c.toBlob(r, 'image/png')); return new File([blob], 'img' + i + '.png', { type: 'image/png' }); };
    const files = []; for (let i = 0; i < 6; i++) files.push(await mkFile(i));
    files.push(new File(['not an image'], 'note.txt', { type: 'text/plain' }));
    const dt = new DataTransfer(); files.forEach((f) => dt.items.add(f));
    const inp = q('#gdFiles'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => /已讀入 6 張/.test((q('#gdCount') || { textContent: '' }).textContent), 15000);
    B.step3 = { count: q('#gdCount').textContent, thumbs: D().querySelectorAll('.gd-sample').length, nextEnabled: !q('#gdNext').disabled }; await shot('d06-step3-folder');
    await click('#gdNext');
    B.step4 = { summary: q('#gdSummary').textContent };
    await click('#gdStart'); const t1 = Date.now();
    await until(() => /狀態：(done|error)/.test(q('#gdStatus').textContent) || /失敗|不能用|不可用|錯誤/.test(q('#gdMsg').textContent), 150000);
    B.step4.msg = q('#gdMsg').textContent; B.step4.status = q('#gdStatus').textContent; B.step4.wallMs = Date.now() - t1;
    const cb = Array.from(D().querySelectorAll('#gdSamples .gd-sample'));
    B.samples = { count: cb.length, note: q('#gdSampleNote') ? q('#gdSampleNote').textContent : null };
    B.ok = /狀態：done/.test(B.step4.status) && cb.length >= 3 + 1;
    await shot('d07-cpupy-folder-done');
    // ---- 流程三：js-gpu（WebGPU 移植版，實驗、預設關）＋內建小範例，3 步：能跑就看到「顯示卡」裝置；失敗就看到永久退回 CPU 的說明（兩者都誠實標示）----
    const Cg = R.jsGpu = {};
    await open(1100, 'light');
    await until(() => q('[data-topic=draw]') && !q('[data-topic=draw]').classList.contains('off'), 15000);
    await click('[data-topic=draw]'); await click('#gdNext');
    const gr = q('[data-backend=js-gpu]'); Cg.radioPresent = !!gr; Cg.radioDisabled = gr ? gr.disabled : null;
    Cg.defaultBackend = (Array.from(D().querySelectorAll('[data-backend]')).find((r) => r.checked) || { getAttribute: () => null }).getAttribute('data-backend');   // 預設不得是 js-gpu
    if (gr && !gr.disabled) { gr.click(); await wait(300); }
    Cg.engine = q('#gdEngine') ? q('#gdEngine').textContent : null;
    setNum('#gdDSteps', 80); setNum('#gdDK', 2);
    await click('#gdNext'); await click('#gdNext');
    await click('#gdStart'); const t2 = Date.now();
    await until(() => /狀態：(done|error)/.test(q('#gdStatus').textContent) || /失敗|不能用|不可用|錯誤/.test(q('#gdMsg').textContent), 240000);
    Cg.msg = q('#gdMsg').textContent; Cg.status = q('#gdStatus').textContent; Cg.wallMs = Date.now() - t2;
    Cg.ok = /狀態：done/.test(Cg.status) && Cg.defaultBackend !== 'js-gpu' && /顯示卡|永久退回/.test(Cg.status + Cg.msg);
    await shot('d08-jsgpu-done');
    curFrame.remove(); window.removeEventListener('message', onMsg);
    R.ok = !!A.ok; R.okBoth = !!(A.ok && B.ok); R.okGpuFlow = !!Cg.ok;
    return R;
})();
