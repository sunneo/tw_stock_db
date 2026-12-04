// AI 引導區塊版面量測（真 Electron，iframe 內的工作室）：寬 900／1100／1280；收合、展開、線上模式各量一次並截圖。
// 用法：FA_EVAL=studio_guided_layout FA_EVAL_VARS='{"TAG":"before"}' node scripts/eval/studio_guided_flow.run.js 17953 E:\Temp\guided-layout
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

    // ---- AI 引導區塊（#gdAI）版面量測：溢出、重疊、按鈕換行、字級、對齊、行內樣式、線上模式預覽 ----
    const TAG = (typeof FA_EVAL_VAR_TAG !== 'undefined') ? FA_EVAL_VAR_TAG : 'x';
    const WIDTHS = [900, 1100, 1280];
    R.win = { innerWidth: window.innerWidth };
    const desc = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).join('.') : '') + ' "' + (e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 20) + '"';
    const measure = (doc) => {
        const box = doc.getElementById('gdAI');
        const bb = box.getBoundingClientRect();
        const vw = doc.documentElement.clientWidth;
        const all = Array.from(box.querySelectorAll('*')).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
        const m = {};
        m.box = { left: Math.round(bb.left), width: Math.round(bb.width), height: Math.round(bb.height) };
        m.viewportW = vw;
        // 1 超出 gd-ai 左右界
        m.overflowBox = all.filter((e) => { const r = e.getBoundingClientRect(); return r.right > bb.right + 1 || r.left < bb.left - 1; }).slice(0, 8).map((e) => ({ el: desc(e), px: Math.round(Math.max(e.getBoundingClientRect().right - bb.right, bb.left - e.getBoundingClientRect().left)) }));
        // 2 超出視窗（水平捲動）
        m.overflowViewport = all.filter((e) => e.getBoundingClientRect().right > vw + 1).slice(0, 8).map((e) => ({ el: desc(e), right: Math.round(e.getBoundingClientRect().right) }));
        // 3 兄弟元素重疊（同一父層的直接子元素，面積 > 4px²）
        const ov = [];
        all.forEach((p) => {
            const kids = Array.from(p.children).filter((k) => { const r = k.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(k).position !== 'fixed'; });
            for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
                const a = kids[i].getBoundingClientRect(), b = kids[j].getBoundingClientRect();
                const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                if (w > 2 && h > 2 && w * h > 4) ov.push({ parent: desc(p), a: desc(kids[i]), b: desc(kids[j]), px: Math.round(w) + 'x' + Math.round(h) });
            }
        });
        m.overlaps = ov.slice(0, 8);
        m.overlapCount = ov.length;
        // 4 按鈕換行（高度超過一行的兩倍）
        m.wrappedButtons = Array.from(box.querySelectorAll('button')).filter((b) => { const r = b.getBoundingClientRect(); const lh = parseFloat(getComputedStyle(b).lineHeight) || parseFloat(getComputedStyle(b).fontSize) * 1.3; return r.height > lh * 1.6; }).map((b) => ({ el: desc(b), h: Math.round(b.getBoundingClientRect().height) }));
        // 5 字級種類（有直接文字的元素）：框內 vs 同頁其他 .gd 區塊
        const sizes = (root) => { const s = {}; Array.from(root.querySelectorAll('*')).forEach((e) => { const t = Array.from(e.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim()); if (t) { const k = getComputedStyle(e).fontSize; s[k] = (s[k] || 0) + 1; } }); return s; };
        m.fontSizesBox = sizes(box);
        const others = Array.from(doc.querySelectorAll('#home .gd:not(.gd-ai)'));
        m.fontSizesOtherGd = {}; others.forEach((o) => { const s = sizes(o); Object.keys(s).forEach((k) => { m.fontSizesOtherGd[k] = (m.fontSizesOtherGd[k] || 0) + s[k]; }); });
        m.otherGdWidth = others.map((o) => Math.round(o.getBoundingClientRect().width) + '@' + Math.round(o.getBoundingClientRect().left));
        // 6 間距：框內各元素的上下外距（不重複種類）
        const mg = {}; Array.from(box.querySelectorAll('*')).forEach((e) => { const c = getComputedStyle(e); const k = 'mt' + c.marginTop + '/mb' + c.marginBottom; mg[k] = (mg[k] || 0) + 1; });
        m.marginKinds = mg;
        // 7 左緣對齊：框內直接子元素的 left 種類
        const lefts = {}; Array.from(doc.getElementById('gdAIBody').children).concat([doc.getElementById('gdAIToggle')]).forEach((e) => { if (!e) return; const l = Math.round(e.getBoundingClientRect().left); lefts[l] = (lefts[l] || 0) + 1; });
        m.bodyChildLefts = lefts;
        // 8 .gd-line 列：標籤是否變成 block（會把一列拆斷）、列內元素數與列高
        m.gdLines = Array.from(box.querySelectorAll('.gd-line')).map((r) => ({ h: Math.round(r.getBoundingClientRect().height), n: r.children.length, labelDisplay: Array.from(r.querySelectorAll('label')).map((l) => getComputedStyle(l).display).join(',') }));
        // 9 行內樣式（應改成既有類別）
        m.inlineStyles = Array.from(box.querySelectorAll('[style]')).slice(0, 12).map((e) => desc(e) + ' style="' + e.getAttribute('style').slice(0, 60) + '"');
        m.inlineStyleCount = box.querySelectorAll('[style]').length;
        // 10 輸入框寬度與框內寬度比
        m.inputs = Array.from(box.querySelectorAll('input[type=text], textarea, pre')).map((e) => ({ el: desc(e), w: Math.round(e.getBoundingClientRect().width), boxW: Math.round(bb.width) }));
        return m;
    };
    R.w = {};
    for (const w of WIDTHS) {
        const f = await open(w, 'light');
        const d = D();
        const res = {};
        const gd = d.getElementById('gdAI');
        res.exists = !!gd;
        // 收合狀態
        d.getElementById('gdAI').scrollIntoView(); await wait(200);
        res.collapsed = measure(d);
        // 展開（與使用者按的一樣）
        q('#gdAIToggle').click(); await wait(400);
        res.open = measure(d);
        d.getElementById('gdAI').scrollIntoView(); await wait(300);
        await shot(TAG + '-w' + w);
        // 線上模式（會出現「將送出的內容」預覽與同意勾選）
        q('#gdAIOn').click(); await wait(900);
        res.online = measure(d);
        d.getElementById('gdAI').scrollIntoView(); await wait(300);
        await shot(TAG + '-w' + w + '-online');
        q('#gdAIOff').click(); await wait(300);
        R.w[w] = res;
        // 把 body 變數綁到目前框（measure 內需要）
    }
    return R;
})();
