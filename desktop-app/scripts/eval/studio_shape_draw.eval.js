// 引導入口「畫圖」形狀組（真 Electron，處理器端 cpu-py）：內建形狀範例訓練 8000 步 → 對「見過的組合」與「最終留出組」各輸入描述取樣 → 用 core/guided_entry.js 的 judgeShapeImage 量測。
// 形狀組只支援 cpu-py（顯示卡端還沒實作每區塊加條件，伺服器會拒絕）。環境變數：FA_BACKEND 不用，固定 cpu-py。
// 用法：FA_EVAL=studio_shape_draw FA_CAP_S=900 node scripts/eval/studio_guided_flow.run.js [埠] [截圖資料夾]
// 量測：每張取樣圖 16×16，前景判定與形狀、位置、顏色判定都在 judgeShapeImage（與測試用的同一份）。見過組取 6 個描述、留出組取 6 個（final）。每個描述取樣 4 張。
return (async () => {
    const R = { backend: 'cpu-py', steps: 8000 };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await fn(); if (v) return v; } catch (_) { /* */ } await wait(150); } return null; };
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
    const GE = curFrame.contentWindow.FaGuidedEntry;
    if (!GE || !GE.judgeShapeImage) return { error: '引導入口沒有 judgeShapeImage（嵌入的版本不對）' };
    const click = async (s) => { const e = q(s); if (!e) throw new Error('找不到 ' + s); e.click(); await wait(350); };
    const setNum = (sel, v) => { const e = q(sel); e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); };
    const setVal = (sel, v) => { const e = q(sel); e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); };

    await until(() => q('[data-topic=draw]') && !q('[data-topic=draw]').classList.contains('off'), 15000);
    await click('[data-topic=draw]'); await click('#gdNext');
    const rb = q('[data-backend=cpu-py]'); R.backendDisabled = rb ? rb.disabled : null;
    if (rb && !rb.disabled) { rb.click(); await wait(300); }
    setNum('#gdDSteps', 8000); setNum('#gdDK', 4);
    await click('#gdNext');
    await click('[data-mode=shape]');
    R.step3 = { count: q('#gdCount').textContent, limit: q('#gdLimit') ? q('#gdLimit').textContent : null, thumbs: D().querySelectorAll('.gd-sample').length };
    await shot('s01-shape-data');
    await click('#gdNext');
    R.step4 = { summary: q('#gdSummary').textContent };
    await shot('s02-before');
    await click('#gdStart'); const t0 = Date.now();
    await until(() => /狀態：(done|error)/.test(q('#gdStatus').textContent) || /失敗|不能用|不可用|錯誤/.test(q('#gdMsg').textContent), 800000);
    R.step4.msg = q('#gdMsg').textContent; R.step4.status = q('#gdStatus').textContent; R.step4.wallMs = Date.now() - t0;
    await until(() => q('#gdPrompt'), 30000);
    await shot('s03-trained');

    const seenTexts = GE.drawShapePairs().slice(0, 36).filter((_, i) => i % 6 === 0).slice(0, 6);
    const finals = GE.drawShapeHoldout('final');
    const draw = async (p) => {
        setVal('#gdPrompt', p.text); setVal('#gdGuide', 3);
        const before = q('#gdPromptNote').textContent;
        await click('#gdDraw');
        await until(() => { const n = q('#gdPromptNote').textContent; return n && n !== before && !/畫圖中/.test(n) && q('#gdPromptOut .gd-sample'); }, 180000);
        const cv = Array.from(D().querySelectorAll('#gdPromptOut .gd-sample'));
        const rows = cv.map((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, img = []; for (let i = 0; i < c.width * c.height; i++) for (let k = 0; k < 3; k++) img.push(d[4 * i + k] / 255 - 0.5); return GE.judgeShapeImage(img, p.color, p.kind, p.pos, c.width); });
        return { text: p.text, n: rows.length, color: rows.filter((j) => j.color).length, shape: rows.filter((j) => j.shape).length, pos: rows.filter((j) => j.pos).length, all: rows.filter((j) => j.all).length, fill: rows.map((j) => j.m.fill.toFixed(2)) };
    };
    R.seen = []; R.final = [];
    for (const p of seenTexts) R.seen.push(await draw(p));
    await shot('s04-seen-drawn');
    for (const p of finals) R.final.push(await draw(p));
    await shot('s05-final-drawn');
    const sum = (rows) => { const n = rows.reduce((s, r) => s + r.n, 0), k = (x) => rows.reduce((s, r) => s + r[x], 0); return { n: n, color: +(k('color') / n).toFixed(2), shape: +(k('shape') / n).toFixed(2), pos: +(k('pos') / n).toFixed(2), all: +(k('all') / n).toFixed(2) }; };
    R.seenSummary = sum(R.seen); R.finalSummary = sum(R.final);
    curFrame.remove(); window.removeEventListener('message', onMsg);
    return R;
})();
