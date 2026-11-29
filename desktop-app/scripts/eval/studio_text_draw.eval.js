// 引導入口「畫圖」文字條件（真 Electron）：畫圖 → 內建圖文範例訓練 → 輸入不同的文字取樣 → 量取樣圖的平均顏色是否對應描述。
// 一次跑一個後端：環境變數 FA_BACKEND＝cudaweb 或 cpu-py（預設 cudaweb）；FA_STEPS＝訓練步數（預設 1200）。
// 用法：FA_EVAL=studio_text_draw FA_BACKEND=cpu-py node scripts/eval/studio_guided_flow.run.js [埠] [截圖資料夾]
// 選擇器：主題 button[data-topic=draw]；後端 input[data-backend]；步數 #gdDSteps；資料 button[data-mode=sample]；開始 #gdStart；
//   取樣後：文字 #gdPrompt、引導係數 #gdGuide（滑桿）、畫圖 #gdDraw、結果 #gdPromptOut（畫布 .gd-sample）、說明 #gdPromptNote。
// 量測：每張畫布 8×8 像素，直接取平均 R、G、B（0 到 255）；判定「主色」是否為描述的顏色（目標通道最高，且領先第二高 ≥ 40）。
return (async () => {
    const R = { backend: null, steps: null };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch (_) { /* */ } await wait(150); } return null; };
    const BK = (typeof FA_EVAL_BACKEND === 'string' && FA_EVAL_BACKEND) || 'cudaweb', STEPS = 1200;
    R.backend = BK; R.steps = STEPS;
    const fa = window.fa; fa.advancedSettings.offlineMode = false;
    const srv = await fa._studioServer();
    let curFrame = null;
    const onMsg = (ev) => { const m = ev.data; if (!m || m.__fa_mock !== 1 || !curFrame || ev.source !== curFrame.contentWindow) return; const src = ev.source; srv.handle(m, (r, tr) => { try { src.postMessage(Object.assign({ __fa_mock_r: 1 }, r), '*', tr || []); } catch (_) { /* */ } }); };
    window.addEventListener('message', onMsg);
    const shot = async (name) => { console.log('[shot] ' + name); await wait(5000); };
    const mtp = fa._studioModelTypesPayload();
    const f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals');
    f.style.cssText = 'position:fixed;left:0;top:0;width:1100px;max-width:100vw;height:100vh;z-index:99999;background:#fff;border:0';
    const cfg = { hosts: ['mock.local'], prefixes: null, block: true, allow_hosts: [], deny: fa._sandboxDenyHosts(), backend: 'iframe' };
    const shim = '<script>(' + __faMockShim.toString() + ')(' + JSON.stringify(cfg).replace(/</g, '\\u003c') + ')</' + 'script>';
    const esc = (s) => s.replace(/<\/script/gi, '<\\/script');
    f.srcdoc = FA_STUDIO_VIEWER_HTML.replace('__CFG__', () => JSON.stringify({ title: '離線訓練工作室', theme: 'light', modelTypes: mtp.list, guards: mtp.guards, showHalf: mtp.showHalf, modelTypesMissing: !!mtp.missing }).replace(/</g, '\\u003c')).replace('__SHIM__', () => shim).replace('__LAYOUT__', () => esc(FA_STUDIO_LAYOUT_SRC)).replace('__LORA_MANAGE__', () => esc(FA_STUDIO_LORA_MANAGE_SRC)).replace('__PIPELINE_VIEW__', () => esc(FA_STUDIO_PIPELINE_VIEW_SRC)).replace('__GUIDED__', () => esc(FA_STUDIO_GUIDED_SRC));
    document.body.appendChild(f); curFrame = f;
    await until(() => f.contentDocument && f.contentDocument.querySelector('.gd-cards'), 30000);
    await wait(400);
    const D = () => curFrame.contentDocument, q = (s) => D().querySelector(s);
    const click = async (s) => { const e = q(s); if (!e) throw new Error('找不到 ' + s); e.click(); await wait(350); };
    const setNum = (sel, v) => { const e = q(sel); e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); };
    const setVal = (sel, v) => { const e = q(sel); e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); };

    await until(() => q('[data-topic=draw]') && !q('[data-topic=draw]').classList.contains('off'), 15000);
    R.drawCardText = q('[data-topic=draw]').textContent;
    await shot('t01-topic');
    await click('[data-topic=draw]'); await click('#gdNext');
    const rb = q('[data-backend=' + BK + ']'); R.backendDisabled = rb ? rb.disabled : null;
    if (rb && !rb.disabled) { rb.click(); await wait(300); }
    setNum('#gdDSteps', STEPS); setNum('#gdDK', 4);
    R.step2Notes = Array.from(D().querySelectorAll('.gd-note')).map((e) => e.textContent).slice(0, 2);
    await shot('t02-step2');
    await click('#gdNext');
    R.step3 = { count: q('#gdCount').textContent, thumbs: D().querySelectorAll('.gd-sample').length, captions: Array.from(D().querySelectorAll('figcaption')).map((e) => e.textContent) };
    await shot('t03-step3-sample');
    await click('#gdNext');
    R.step4 = { summary: q('#gdSummary').textContent, warn: Array.from(D().querySelectorAll('.warn')).map((e) => e.textContent) };
    await shot('t04-step4-before');
    await click('#gdStart'); const t0 = Date.now();
    await until(() => /狀態：(done|error)/.test(q('#gdStatus').textContent) || /失敗|不能用|不可用|錯誤/.test(q('#gdMsg').textContent), 220000);
    R.step4.msg = q('#gdMsg').textContent; R.step4.status = q('#gdStatus').textContent; R.step4.wallMs = Date.now() - t0;
    await until(() => q('#gdPrompt'), 30000);
    R.promptBoxShown = !!q('#gdPrompt');
    await shot('t05-trained');

    const meanOf = (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let r = 0, g = 0, b = 0, n = c.width * c.height; for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; } return [r / n, g / n, b / n]; };
    const CH = { '紅色': 0, '綠色': 1, '藍色': 2 };
    const draw = async (text, guide) => {
        setVal('#gdPrompt', text); setVal('#gdGuide', guide);
        const before = q('#gdPromptNote').textContent;
        await click('#gdDraw');
        const ok = await until(() => { const n = q('#gdPromptNote').textContent; return n && n !== before && !/畫圖中/.test(n) && q('#gdPromptOut .gd-sample'); }, 120000);
        const cv = Array.from(D().querySelectorAll('#gdPromptOut .gd-sample'));
        const means = cv.map(meanOf);
        const avg = [0, 1, 2].map((k) => means.reduce((s, m) => s + m[k], 0) / (means.length || 1));
        return { text, guide, ok: !!ok, note: q('#gdPromptNote').textContent, n: cv.length, perImage: means.map((m) => m.map((v) => Math.round(v))), avg: avg.map((v) => Math.round(v * 10) / 10) };
    };
    R.draws = [];
    for (const t of ['紅色', '藍色', '綠色', '黃色']) {
        const r = await draw(t, 3); R.draws.push(r);
        if (t === '紅色' || t === '藍色') await shot('t06-draw-' + t);
    }
    R.draws.push(await draw('', 3)); R.draws.push(await draw('紅色', 0));
    R.draws.push(await draw('藍色', 8));
    await shot('t07-after-draws');
    const by = (t, g) => R.draws.find((d) => d.text === t && d.guide === g);
    const dom = (a, k) => { const o = [0, 1, 2].filter((i) => i !== k); return a[k] - Math.max(a[o[0]], a[o[1]]); };
    const red = by('紅色', 3), blue = by('藍色', 3), green = by('綠色', 3), yellow = by('黃色', 3);
    R.judge = {
        紅色: red && { avg: red.avg, redLead: Math.round(dom(red.avg, 0)), ok: dom(red.avg, 0) >= 40 },
        藍色: blue && { avg: blue.avg, blueLead: Math.round(dom(blue.avg, 2)), ok: dom(blue.avg, 2) >= 40 },
        綠色: green && { avg: green.avg, greenLead: Math.round(dom(green.avg, 1)), ok: dom(green.avg, 1) >= 40 },
        黃色: yellow && { avg: yellow.avg, rgLowerThanBlue: Math.round(Math.min(yellow.avg[0], yellow.avg[1]) - yellow.avg[2]), ok: yellow.avg[0] > yellow.avg[2] + 40 && yellow.avg[1] > yellow.avg[2] + 40 },
    };
    R.judge.紅藍差 = red && blue ? Math.round((red.avg[0] - blue.avg[0]) + (blue.avg[2] - red.avg[2])) : null;
    R.ok = !!(R.judge.紅色 && R.judge.紅色.ok && R.judge.藍色 && R.judge.藍色.ok);
    R.allFour = !!(R.ok && R.judge.綠色 && R.judge.綠色.ok && R.judge.黃色 && R.judge.黃色.ok);
    curFrame.remove(); window.removeEventListener('message', onMsg);
    return R;
})();
