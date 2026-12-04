// 引導入口其他步驟量測（真 Electron，iframe 內的工作室）：寬 900／1280；主題 lm／vlm／draw 各走四步，進階與資料三種來源各量一次。
// 用法：FA_EVAL=studio_guided_other FA_CAP_S=900 FA_EVAL_VARS='{"TAG":"after2"}' node scripts/eval/studio_guided_flow.run.js 17953 E:\Temp\guided-layout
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

    // ---- 引導入口其他步驟（主題→方向（含進階）→資料（三種來源）→開始）量測：寬 900／1280；每個主題各走一遍 ----
    const TAG = (typeof FA_EVAL_VAR_TAG !== 'undefined') ? FA_EVAL_VAR_TAG : 'x';
    const WIDTHS = [900, 1280];
    const TOPICS = ['lm', 'vlm', 'draw'];
    const desc = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).join('.') : '') + ' "' + (e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 14) + '"';
    const measureGd = (doc) => {
        const roots = Array.from(doc.querySelectorAll('#home > .gd:not(.gd-ai)'));
        const vw = doc.documentElement.clientWidth;
        const out = { p: roots.length, ov: 0, of: 0, vp: 0, wb: 0 };
        const ex = [];
        const add = (k, v) => { if (ex.length < 2) ex.push(k + ':' + String(v).slice(0, 60)); };
        const rows = []; const fields = []; const fonts = {};
        roots.forEach((root) => {
            const rb = root.getBoundingClientRect();
            const all = Array.from(root.querySelectorAll('*')).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
            all.forEach((e) => {
                const r = e.getBoundingClientRect();
                if (r.right > rb.right + 1 || r.left < rb.left - 1) { out.of++; add('溢出', desc(e)); }
                if (r.right > vw + 1) { out.vp++; add('出視窗', desc(e)); }
                if (e.tagName === 'BUTTON') { const cs = getComputedStyle(e); const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3; if (r.height > lh * 1.6) { out.wb++; add('按鈕換行', desc(e)); } }
                if (e.matches('.gd-line')) rows.push(Math.round(r.height));
                if (e.matches('textarea,input[type=text],input[type=file]') && fields.length < 4) fields.push(e.tagName.toLowerCase() + ':' + Math.round(r.width) + '/' + Math.round(rb.width));
                if (Array.from(e.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim())) { const k = getComputedStyle(e).fontSize.replace('px', ''); fonts[k] = (fonts[k] || 0) + 1; }
                const kids = Array.from(e.children).filter((k) => { const kr = k.getBoundingClientRect(); return kr.width > 0 && kr.height > 0; });
                for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
                    const a = kids[i].getBoundingClientRect(), b = kids[j].getBoundingClientRect();
                    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                    if (w > 2 && h > 2 && w * h > 4) { out.ov++; add('重疊', desc(e) + ' [' + desc(kids[i]) + ' / ' + desc(kids[j]) + ']'); }
                }
            });
        });
        out.rows = Array.from(new Set(rows)).join('/');
        out.fields = fields.join(' ');
        out.fonts = Object.keys(fonts).sort().map((k) => k + '×' + fonts[k]).join(' ');
        if (ex.length) out.ex = ex;
        return out;
    };
    const stepName = () => { const e = q('.gd-st[aria-current=step]'); return e ? e.textContent.trim().slice(0, 6) : '?'; };
    const next = async () => { const nx = q('#gdNext'); if (nx && !nx.disabled) nx.click(); await wait(400); };
    const doState = async (w, topic, label, res) => {
        await wait(300);
        const m = measureGd(D()); m.step = stepName();
        res[label] = m;
        await shot(TAG + '-other-w' + w + '-' + topic + '-' + label);
    };
    R.other = {};
    for (const w of WIDTHS) {
        for (const topic of TOPICS) {
            const res = {}; R.other[w + '-' + topic] = res;
            await open(w, 'light');
            await doState(w, topic, 's1', res);
            await click('[data-topic=' + topic + ']');
            await next();
            await doState(w, topic, 's2', res);
            const adv = q('details.gd-adv');
            if (adv) { adv.open = true; await wait(300); await doState(w, topic, 's2adv', res); }
            await next();
            for (const mode of ['sample', 'paste', 'form']) {
                const b = q('button[data-mode=' + mode + ']');
                if (b) { b.click(); await wait(350); await doState(w, topic, 's3-' + mode, res); } else res['s3-' + mode] = 'no-button';
            }
            await next();
            await doState(w, topic, 's4', res);
        }
    }
    return R;
})();
