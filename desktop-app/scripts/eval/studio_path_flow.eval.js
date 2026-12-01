// 貼資料夾路徑＋人話錯誤訊息（真桌面版）：未授權→說明怎麼授權；授權後貼子資料夾→讀到檔案與側寫；不存在→說明；授權範圍外→說明；
// 離線模型沒下載→說明下一步。注意：本評估在暫存的使用者資料目錄裡，用 desktopAPI.roots.addByPath 把 studio-lib 資料夾授權（相當於使用者在「授權資料夾」加入它；只在這次暫存目錄生效）。
// 用法：FA_EVAL_VARS='{"lib":"<studio-lib 的絕對路徑>"}' FA_EVAL=studio_path_flow node scripts/eval/studio_guided_flow.run.js 18777 <截圖資料夾>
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
    // ---- 貼路徑 ----
    const PQ = { flows: {} };
    const LIB = FA_EVAL_VAR_lib;
    const logText = () => { const e = q('#gdAILog'); return e ? e.innerText : ''; };
    const repText = () => { const e = q('#gdAIReport'); return e && e.style.display !== 'none' ? e.textContent : ''; };
    const openAI = async () => { await open(1100, 'light'); await until(() => q('#gdAIToggle'), 15000); if (q('#gdAIBody').style.display === 'none') await click('#gdAIToggle'); };
    const pasteAndGo = async (p) => { const before = logText(); q('#gdAIPath').value = p; await click('#gdAIPathGo'); await until(() => { const t = logText(); return t !== before && t.slice(-60).indexOf('正在讀取') < 0; }, 60000); await wait(300); return logText(); };
    const sendAndWait = async (t, ms) => { q('#gdAIText').value = t; q('#gdAIText').dispatchEvent(new Event('input', { bubbles: true })); await click('#gdAISend'); await until(() => !q('#gdAISend').disabled, ms); await wait(300); };
    const PROF = LIB + '\\tests\\fixtures\\profile';

    // A：還沒授權
    await openAI(); PQ.flows.notAuthorized = { newLog: await pasteAndGo(PROF) };
    // 授權（評估用的暫存資料目錄；相當於使用者在「授權資料夾」加入）
    PQ.auth = await window.desktopAPI.roots.addByPath(LIB, '評估用的工作室資料');

    // B：授權後貼子資料夾 → 讀到檔案、側寫
    await openAI(); PQ.flows.pastedFolder = { newLog: await pasteAndGo(PROF) }; PQ.flows.pastedFolder.report = repText(); await shot('q01-pasted');
    { const srvP = await fa._studioServer(); const probe = async (p) => { const x = await srvP.core.route('POST', new URL('http://mock.local/api/guided/scan'), { path: p }); return x && x.j ? (x.j.ok ? 'ok' : String(x.j.error).slice(0, 40)) : 'no j'; }; PQ.probeMissing = { inside: await probe(LIB + '\\no_such_folder_zz'), outside: await probe('C:\\Windows'), profile: await probe(PROF) }; }
    // C：路徑不存在（在授權範圍內）
    await openAI(); PQ.flows.missing = { newLog: await pasteAndGo(LIB + '\\no_such_folder_zz') };
    // D：授權範圍外
    await openAI(); PQ.flows.outside = { newLog: await pasteAndGo('C:\\Windows') };
    // E：讀到檔案後送出，離線模型還沒下載 → 人話說明
    await openAI(); await pasteAndGo(PROF); PQ.flows.offlineNoModel = { took: await sendAndWait('我有這份資料想拿來訓練', 120000) }; PQ.flows.offlineNoModel.log = logText();
    await shot('q05-offline-msg');
    curFrame.remove(); window.removeEventListener('message', onMsg);
    R.path = PQ;
    R.ok = /已讀取/.test(PQ.flows.pastedFolder.newLog);
    return R;
})();
