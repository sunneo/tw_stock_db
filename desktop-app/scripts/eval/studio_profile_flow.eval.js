// 資料側寫與引導（真桌面版）：用 tests/fixtures/profile 的真實小檔（經 FA_EVAL_DATA 注入）＋一個 3 MB 的大檔（頁內產生）。
// 檢查：混合資料夾、壞檔（行號）、空檔、不平衡、圖加說明的配對率、分類檔的提議與確認、大檔抽樣標示。
// 用法：FA_EVAL_DATA_FILE=<scratch>/profile_data.json FA_EVAL=studio_profile_flow node scripts/eval/studio_guided_flow.run.js 18777 <截圖資料夾>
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
    // ---- 側寫與引導 ----
    const PQ = { flows: {} };
    const DATA = FA_EVAL_DATA;
    const logText = () => { const e = q('#gdAILog'); return e ? e.innerText : ''; };
    const repText = () => { const e = q('#gdAIReport'); return e && e.style.display !== 'none' ? e.textContent : ''; };
    const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const openAI = async () => { await open(1100, 'light'); await until(() => q('#gdAIToggle'), 15000); if (q('#gdAIBody').style.display === 'none') await click('#gdAIToggle'); };
    const setFileObjs = async (fileObjs) => { const dt = new DataTransfer(); fileObjs.forEach((f) => dt.items.add(f)); const inp = q('#gdAIFiles'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true })); await until(() => /已讀取/.test(logText()), 60000); await wait(400); };
    const pickNamed = async (names) => { const objs = DATA.filter((x) => names.some((n) => x.name === n || x.name.indexOf(n + '/') === 0)).map((x) => new File([b64(x.b64)], x.name)); await setFileObjs(objs); return objs.length; };
    const sendText = async (t, ms) => { q('#gdAIText').value = t; q('#gdAIText').dispatchEvent(new Event('input', { bubbles: true })); await click('#gdAISend'); await until(() => !q('#gdAISend').disabled, ms || 60000); await wait(300); };
    const snapP = (extra) => Object.assign({ log: logText(), report: repText(), cur: cur(), offerShown: !!q('#gdAIOk') && q('#gdAIOk').style.display !== 'none' }, extra || {});

    // P1：混合資料夾（全部 fixtures）
    await openAI(); PQ.flows.mixed = { n: await pickNamed(DATA.map((x) => x.name)) }; Object.assign(PQ.flows.mixed, snapP()); await shot('p01-mixed');
    // P2：壞檔（行號）
    await openAI(); PQ.flows.badFile = { n: await pickNamed(['qa_bad.jsonl']) }; Object.assign(PQ.flows.badFile, snapP()); await shot('p02-badfile');
    // P3：空檔
    await openAI(); PQ.flows.emptyFile = { n: await pickNamed(['empty.jsonl']) }; Object.assign(PQ.flows.emptyFile, snapP());
    // P4：不平衡
    await openAI(); PQ.flows.imbalanced = { n: await pickNamed(['cls_imbalanced.jsonl']) }; Object.assign(PQ.flows.imbalanced, snapP());
    // P5：圖片資料夾加 captions
    await openAI(); PQ.flows.captions = { n: await pickNamed(['captions']) }; Object.assign(PQ.flows.captions, snapP()); await shot('p05-captions');
    // P6：分類檔 → 提議 → 確認（只填表單）
    await openAI(); PQ.flows.classify = { n: await pickNamed(['cls_balanced.jsonl']) };
    await sendText('我有這份資料想拿來訓練'); Object.assign(PQ.flows.classify, snapP());
    if (PQ.flows.classify.offerShown) { await click('#gdAIOk'); await wait(400); PQ.flows.classify.afterOk = snapP({ cur: cur() }); }
    await shot('p06-classify');
    // P7：超大檔（3 MB，頁內產生）→ 抽樣標示
    const rows = []; let total = 0; for (let i = 0; total < 3 * 1048576; i++) { const r = JSON.stringify({ text: '這是第' + i + '則很長的測試文字，用來撐大檔案大小。', label: i % 2 ? 'a' : 'b' }) + '\n'; rows.push(r); total += r.length; }
    await openAI(); PQ.flows.huge = { bytes: total }; await setFileObjs([new File([rows.join('')], 'huge_cls.jsonl')]); Object.assign(PQ.flows.huge, snapP());
    curFrame.remove(); window.removeEventListener('message', onMsg);
    R.profile = PQ;
    R.ok = !!PQ.flows.mixed.report && !!PQ.flows.badFile.report;
    return R;
})();
