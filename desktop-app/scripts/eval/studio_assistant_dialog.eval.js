// AI 助理對話框（真 Electron）：引導入口下方的「AI 助理」收合區 → 選檔案（真實資料）→ 送出說明 → 助理提議 → 確認只填表單（不開始訓練）。
// 四組資料：文字分類 jsonl、問答 jsonl、圖像描述 jsonl（＋小 PNG）、無資料只說目的；另測線上未勾同意（不呼叫 AI、先看預覽）。
// 用法：FA_EVAL=studio_assistant_dialog node scripts/eval/studio_guided_flow.run.js [埠] [截圖資料夾]（僅用於 studio_guided_flow.run.js 的包裝；需先 embed＋build）
// 選擇器：收合鈕 #gdAIToggle；檔案 #gdAIFiles；送出方式 #gdAIOff／#gdAIOn；預覽 #gdAIPreview；同意 #gdAIConsent；輸入 #gdAIText；送出 #gdAISend；確認 #gdAIOk；換一個 #gdAINo；紀錄 #gdAILog。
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
    // ---- 助理對話框 ----
    const AIQ = { flows: {} };
    const logText = () => { const e = q('#gdAILog'); return e ? e.innerText : ''; };
    const jl = (name, rows) => new File([rows.map((r) => JSON.stringify(r)).join('\n') + '\n'], name, { type: 'application/jsonl' });
    const setFiles = async (files) => { const dt = new DataTransfer(); files.forEach((f) => dt.items.add(f)); const inp = q('#gdAIFiles'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true })); await until(() => /已讀取 \d+ 個檔案/.test(logText()), 15000); await wait(200); };
    const openAI = async () => { await open(1100, 'light'); await until(() => q('#gdAIToggle'), 15000); if (q('#gdAIBody').style.display === 'none') await click('#gdAIToggle'); };
    const sendText = async (t) => { q('#gdAIText').value = t; q('#gdAIText').dispatchEvent(new Event('input', { bubbles: true })); await click('#gdAISend'); await until(() => !q('#gdAISend').disabled, 20000); await wait(300); };
    const snap = () => ({ log: logText(), cur: cur(), status: q('#gdStatus') ? q('#gdStatus').textContent : null, preview: q('#gdAIPreview') ? q('#gdAIPreview').style.display + ' ' + q('#gdAIPreview').textContent.slice(0, 200) : null, ok: !!q('#gdAIOk') && q('#gdAIOk').style.display !== 'none' });
    const txtRows = [
        { text: '球隊今晚以三比一擊敗對手，取得連勝', label: 'sports' }, { text: '央行宣布升息半碼，房貸利率隨之調高', label: 'finance' },
        { text: '新款手機搭載更大電池與更快的晶片', label: 'tech' }, { text: '主角在決賽最後一分鐘投進關鍵三分球', label: 'sports' },
        { text: '股市週一收跌，電子股拖累大盤', label: 'finance' }, { text: '新版作業系統加入離線語音辨識功能', label: 'tech' },
        { text: '選手打破大會紀錄，奪下金牌', label: 'sports' }, { text: '外資連續三日買超，法人看好下半年', label: 'finance' }];
    const qaRows = [
        { question: '台北的人口大約多少？', answer: '約兩百多萬人（以官方統計為準）。' }, { question: '水在標準大氣壓下幾度沸騰？', answer: '100 攝氏度。' },
        { question: '如何重設密碼？', answer: '到登入頁按「忘記密碼」，依信件指示操作。' }, { question: '營業時間是幾點到幾點？', answer: '週一至週五 09:00 到 18:00。' },
        { question: '退貨期限是多久？', answer: '收到商品後七天內可申請退貨。' }, { question: '光速約是多少？', answer: '每秒約三十萬公里。' }];
    const mkPng = async (i) => { const c = document.createElement('canvas'); c.width = 16 + i * 8; c.height = 12 + i * 4; const x = c.getContext('2d'); x.fillStyle = 'rgb(' + (60 * i) + ',120,200)'; x.fillRect(0, 0, c.width, c.height); const b = await new Promise((r) => c.toBlob(r, 'image/png')); return new File([b], 'img' + i + '.png', { type: 'image/png' }); };
    const capRows = [{ image: 'img0.png', caption: '一隻橘色的貓坐在窗台上' }, { image: 'img1.png', caption: '藍色的天空下有一棟白色的房子' }, { image: 'img2.png', caption: '桌上擺著一杯咖啡與一本書' }, { image: 'img3.png', caption: '海邊的沙灘上有幾個人在散步' }];

    // 1) 文字分類
    await openAI(); await setFiles([jl('news_cls.jsonl', txtRows)]);
    AIQ.flows.textCls = { afterFile: snap() };
    await sendText('我有這份資料想拿來訓練'); AIQ.flows.textCls.afterSend = snap();
    await shot('a01-textcls-proposal');
    if (q('#gdAIOk') && q('#gdAIOk').style.display !== 'none') { await click('#gdAIOk'); await wait(400); }
    AIQ.flows.textCls.afterOk = snap(); AIQ.flows.textCls.gd = { cur: cur(), topicSel: Array.from(D().querySelectorAll('[aria-pressed=true],.sel,.on')).map((e) => e.getAttribute('data-topic') || e.className).slice(0, 4) };
    await shot('a02-textcls-filled');

    // 2) 問答
    await openAI(); await setFiles([jl('qa.jsonl', qaRows)]);
    await sendText('我想把這份問答資料拿來訓練'); AIQ.flows.qa = snap();
    await shot('a03-qa-proposal');
    if (q('#gdAIOk') && q('#gdAIOk').style.display !== 'none') { await click('#gdAIOk'); await wait(400); }
    AIQ.flows.qa.afterOk = snap(); AIQ.flows.qa.gd = { cur: cur() };

    // 3) 圖像描述（jsonl＋小 PNG）
    await openAI(); const pngs = []; for (let i = 0; i < 4; i++) pngs.push(await mkPng(i));
    await setFiles([jl('captions.jsonl', capRows)].concat(pngs));
    await sendText('幫我用這些圖片與描述來訓練一個會描述圖片的模型'); AIQ.flows.caption = snap();
    await shot('a04-caption-proposal');
    if (q('#gdAIOk') && q('#gdAIOk').style.display !== 'none') { await click('#gdAIOk'); await wait(400); }
    AIQ.flows.caption.afterOk = snap(); AIQ.flows.caption.gd = { cur: cur() };

    // 4) 線上但未勾同意：預覽要出現，不呼叫 AI（沒有勾就只說明用規則）
    await openAI(); await click('#gdAIOn'); await setFiles([jl('qa2.jsonl', qaRows)]);
    AIQ.flows.onlineNoConsent = { beforeSend: snap(), consentRowShown: q('#gdAIConsentRow').style.display !== 'none' };
    await sendText('我有這份資料想拿來訓練'); AIQ.flows.onlineNoConsent.afterSend = snap();
    await shot('a05-online-preview');

    // 5) 無資料：只說目的
    await openAI(); await sendText('我想訓練一個會算數學的模型'); AIQ.flows.noData = snap();

    // 6) 完全空白送出
    await openAI(); await sendText(''); AIQ.flows.empty = snap();

    // 7) 線上＋勾同意：送給 FA 主行程（線上失敗就離線；都不可用就規則），記錄回應與來源
    await openAI(); await click('#gdAIOn'); await setFiles([jl('qa3.jsonl', qaRows)]);
    await click('#gdAIConsent'); await sendText('我有這份資料想拿來訓練'); AIQ.flows.onlineConsent = snap();
    await shot('a06-online-consent');

    curFrame.remove(); window.removeEventListener('message', onMsg);
    R.ai = AIQ;
    R.ok = !!AIQ.flows.textCls.afterOk && !!AIQ.flows.textCls.gd;
    return R;
})();
