// 工作室「訓練」分頁引導入口走 VLM（真 Electron）：選 VLM、填問題／答案／影像種子、步數 2、按開始訓練，輪詢「看狀態」讀每步損失與 done。
// 用法：node scripts/eval/studio_vlm_gui.run.js [埠]（包了量測鎖、換埠、5 分鐘上限與殘留行程檢查）
// 選擇器（viewer/studio-viewer.template.html guidedEntryPanel，沒有 id，以佔位字與按鈕文字找）：
//   入口選擇＝引導區第一個 select（選項 value=vlm）；影像種子＝input[placeholder^=影像種子]（只在選 vlm 時顯示）；
//   問題＝textarea[placeholder^=問題]；答案＝input[placeholder^=答案]；步數＝input[type=number][min=1]；
//   開始＝按鈕「開始訓練」；狀態＝按鈕「看狀態」，結果寫在引導區最後一個 div（msg）。
return (async () => {
    const R = { steps: [] };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch (_) { /* */ } await wait(150); } return null; };
    const fa = window.fa; fa.advancedSettings.offlineMode = false;
    R.loaded = { viewerHasImgSeed: /影像種子/.test(FA_STUDIO_VIEWER_HTML), visionCore: !!(FaStudio && FaStudio.FaVisionCore), vlmRun: !!(FaStudio && FaStudio.FaVlmRun), hostFiles: Object.keys(FA_STUDIO_HOST_FILES).filter((k) => /vlm|full_param/.test(k)) };
    const srv = await fa._studioServer();
    const route = async (m, p, b) => { const x = await srv.core.route(m, new URL('http://mock.local' + p), b); return Object.assign({ _s: x.s || 200 }, x.j); };
    const d = FaStudio.FaStudioLayout.defaults();
    let curFrame = null;
    const onMsg = (ev) => { const m = ev.data; if (!m || m.__fa_mock !== 1 || !curFrame || ev.source !== curFrame.contentWindow) return; const src = ev.source; srv.handle(m, (r, tr) => { try { src.postMessage(Object.assign({ __fa_mock_r: 1 }, r), '*', tr || []); } catch (_) { /* */ } }); };
    window.addEventListener('message', onMsg);
    await route('POST', '/api/prefs', { layout: { panes: { left: ['train'], right: ['assets'] }, split: 0.5 } });
    const f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals');
    f.style.cssText = 'position:fixed;left:0;top:0;width:1280px;height:1000px;z-index:99999;background:#fff';
    const cfg = { hosts: ['mock.local'], prefixes: null, block: true, allow_hosts: [], deny: fa._sandboxDenyHosts(), backend: 'iframe' };
    const shim = '<script>(' + __faMockShim.toString() + ')(' + JSON.stringify(cfg).replace(/</g, '\\u003c') + ')</' + 'script>';
    f.srcdoc = FA_STUDIO_VIEWER_HTML.replace('__CFG__', () => JSON.stringify({ title: 'VLM 畫面' }).replace(/</g, '\\u003c')).replace('__SHIM__', () => shim).replace('__LAYOUT__', () => FA_STUDIO_LAYOUT_SRC.replace(/<\/script/gi, '<\\/script')).replace('__LORA_MANAGE__', () => FA_STUDIO_LORA_MANAGE_SRC.replace(/<\/script/gi, '<\\/script')).replace('__PIPELINE_VIEW__', () => FA_STUDIO_PIPELINE_VIEW_SRC.replace(/<\/script/gi, '<\\/script')).replace('__GUIDED__', () => FA_STUDIO_GUIDED_SRC.replace(/<\/script/gi, '<\\/script'));
    document.body.appendChild(f); curFrame = f;
    const doc = () => f.contentDocument;
    // 找「有 vlm 選項的 select」，往上爬到同時含「開始訓練」按鈕的容器
    const box = await until(() => { const sl0 = Array.from(doc().querySelectorAll('select')).find((x) => Array.from(x.options).some((o) => o.value === 'vlm')); if (!sl0) return null; let e = sl0.parentElement; while (e && !Array.from(e.querySelectorAll('button')).some((bb) => /開始訓練/.test(bb.textContent)) ) e = e.parentElement; return e; }, 30000);
    if (!box) { R.fail = '找不到引導入口區塊'; R.selects = Array.from(doc().querySelectorAll('select')).map((x) => Array.from(x.options).map((o) => o.value)); R.hasGrp = Array.from(doc().querySelectorAll('.grp')).map((x) => x.textContent); return R; }
    const q = (s) => box.querySelector(s);
    const sl = Array.from(box.querySelectorAll('select')).find((x) => Array.from(x.options).some((o) => o.value === 'vlm'));
    R.options = Array.from(sl.options).map((o) => o.value + ':' + o.textContent);
    sl.value = 'vlm'; sl.dispatchEvent(new Event('change'));
    const img = q('input[placeholder^="影像種子"]');
    R.imgVisible = !!img && img.style.display !== 'none';
    const setv = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    setv(q('input[placeholder^="模型名稱"]'), 'vlm_gui');
    setv(q('input[type=number][min="1"]'), '2');
    setv(q('textarea[placeholder^="問題"]'), '這張圖是什麼顏色？');
    setv(q('input[placeholder^="答案"]'), '紅色方塊。');
    if (img) setv(img, '3');
    const btn = (re) => Array.from(box.querySelectorAll('button')).find((b) => re.test(b.textContent.trim()));
    const msgEl = box.lastElementChild;
    btn(/檢查這條路/).click(); await wait(500); R.check = msgEl.textContent;
    msgEl.textContent = '';
    btn(/開始訓練/).click();
    await until(() => msgEl.textContent.length > 0, 60000); R.startMsg = msgEl.textContent;
    if (!/已開始/.test(R.startMsg)) { R.fail = '開始沒成功'; f.remove(); return R; }
    const t0 = Date.now();
    for (let i = 0; i < 400; i++) {
        btn(/看狀態/).click(); await wait(600);
        const t = msgEl.textContent; R.statusMsg = t;
        if (/狀態：(done|error|failed)/.test(t)) break;
    }
    R.wallMs = Date.now() - t0;
    R.ok = /狀態：done/.test(R.statusMsg) && /第 1 步損失/.test(R.statusMsg) && /第 2 步損失/.test(R.statusMsg);
    f.remove(); window.removeEventListener('message', onMsg);
    return R;
})();
