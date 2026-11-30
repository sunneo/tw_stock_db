// AI 助理的 AI 路徑（真桌面版）：(a) 離線：用桌面裝置上已快取的文字模型（評估用的使用者資料目錄會複製 CacheStorage）；
// (b) 線上：把第一列模型設成本機假伺服器（scripts/eval/fake-openai-local.js，埠 18901）並勾同意，確認真的打到它；
// (c) 線上失敗（指向沒有服務的埠）→ 應退回離線。注意：(b)(c) 的設定只在這次評估的記憶體內，不寫入使用者設定。
// 用法：node scripts/eval/studio_guided_flow.run.js（需 FA_EVAL=studio_assistant_ai、埠 18777；先啟動 fake-openai-local.js）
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
    // ---- AI 路徑 ----
    const AQ = { flows: {} };
    const logText = () => { const e = q('#gdAILog'); return e ? e.innerText : ''; };
    const jl = (name, rows) => new File([rows.map((r) => JSON.stringify(r)).join('\n') + '\n'], name, { type: 'application/jsonl' });
    const setFiles = async (files) => { const dt = new DataTransfer(); files.forEach((f) => dt.items.add(f)); const inp = q('#gdAIFiles'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true })); await until(() => /已讀取 \d+ 個檔案/.test(logText()), 15000); await wait(200); };
    const openAI = async () => { await open(1100, 'light'); await until(() => q('#gdAIToggle'), 15000); if (q('#gdAIBody').style.display === 'none') await click('#gdAIToggle'); };
    const sendAndWait = async (t, ms) => { q('#gdAIText').value = t; q('#gdAIText').dispatchEvent(new Event('input', { bubbles: true })); const t0 = Date.now(); await click('#gdAISend'); await until(() => !q('#gdAISend').disabled, ms); return Date.now() - t0; };
    const snap = (extra) => { const ok = !!q('#gdAIOk') && q('#gdAIOk').style.display !== 'none'; const o = Object.assign({ log: logText(), cur: cur(), offerShown: ok }, extra || {}); return o; };
    const qaRows = [
        { question: '台北的人口大約多少？', answer: '約兩百多萬人（以官方統計為準）。' }, { question: '水在標準大氣壓下幾度沸騰？', answer: '100 攝氏度。' },
        { question: '如何重設密碼？', answer: '到登入頁按「忘記密碼」，依信件指示操作。' }, { question: '營業時間是幾點到幾點？', answer: '週一至週五 09:00 到 18:00。' },
        { question: '退貨期限是多久？', answer: '收到商品後七天內可申請退貨。' }, { question: '光速約是多少？', answer: '每秒約三十萬公里。' }];
    const rows = fa._getModelRows(); const row0 = rows[0];
    const saved = { apiUrl: row0.apiUrl, apiKey: row0.apiKey, apiModel: row0.apiModel };
    AQ.row0 = { modelName: row0.modelName, hadKey: !!row0.apiKey, apiUrl: row0.apiUrl || null };

    // (a) 離線：真的文字模型
    await openAI(); await setFiles([jl('qa_off.jsonl', qaRows)]);
    AQ.flows.offline = { took: await sendAndWait('我有這份資料想拿來訓練', 300000) };
    Object.assign(AQ.flows.offline, snap());
    await shot('b01-offline');
    if (AQ.flows.offline.offerShown) { await click('#gdAIOk'); await wait(400); AQ.flows.offline.afterOk = snap({ gd: { cur: cur() } }); }

    // (b) 線上：本機假伺服器（真的有打到它）
    const fakeBefore = await fetch('http://127.0.0.1:18901/log').then((r) => r.json()).catch((e) => 'ERR ' + e.message);
    row0.apiUrl = 'http://127.0.0.1:18901/v1'; row0.apiKey = 'local-test-key-not-real'; row0.apiModel = 'fake-local';
    await openAI(); await click('#gdAIOn'); await setFiles([jl('qa_on.jsonl', qaRows)]); await click('#gdAIConsent');
    AQ.flows.onlineFake = { took: await sendAndWait('我有這份資料想拿來訓練', 120000) };
    Object.assign(AQ.flows.onlineFake, snap());
    const fakeAfter = await fetch('http://127.0.0.1:18901/log').then((r) => r.json()).catch((e) => 'ERR ' + e.message);
    AQ.flows.onlineFake.serverHits = Array.isArray(fakeAfter) && Array.isArray(fakeBefore) ? fakeAfter.length - fakeBefore.length : String(fakeAfter).slice(0, 80);
    AQ.flows.onlineFake.serverLast = Array.isArray(fakeAfter) && fakeAfter.length ? fakeAfter[fakeAfter.length - 1] : null;
    // 逐字預覽：假伺服器收到的 user 內容（整段）必須逐字出現在對話框的預覽裡；且請求只有 user 訊息（沒有 system）
    const lastReq = AQ.flows.onlineFake.serverLast;
    const pvText = q('#gdAIPreview') ? q('#gdAIPreview').textContent : '';
    AQ.flows.onlineFake.verbatim = lastReq ? { roles: lastReq.roles, contentLen: lastReq.content.length, contentInPreview: pvText.indexOf(lastReq.content) >= 0, previewLen: pvText.length } : null;
    await shot('b02-online-fake');
    if (AQ.flows.onlineFake.offerShown) { await click('#gdAIOk'); await wait(400); AQ.flows.onlineFake.afterOk = snap({ gd: { cur: cur() } }); }

    // (c) 線上失敗（沒有服務的埠）→ 退回離線（真的模型）
    row0.apiUrl = 'http://127.0.0.1:18999/v1';
    await openAI(); await click('#gdAIOn'); await setFiles([jl('qa_fail.jsonl', qaRows)]); await click('#gdAIConsent');
    AQ.flows.onlineFail = { took: await sendAndWait('我有這份資料想拿來訓練', 300000) };
    Object.assign(AQ.flows.onlineFail, snap());

    // 還原第一列模型設定（只在記憶體中改過）
    row0.apiUrl = saved.apiUrl; row0.apiKey = saved.apiKey; row0.apiModel = saved.apiModel;
    curFrame.remove(); window.removeEventListener('message', onMsg);
    R.ai = AQ;
    R.ok = !!AQ.flows.onlineFake.serverHits;
    return R;
})();
