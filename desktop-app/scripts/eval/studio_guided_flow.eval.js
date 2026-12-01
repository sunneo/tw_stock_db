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

    // ---- 流程甲：語言模型，兩個能力都勾，範例資料，開始 ----
    const A = R.flows.lm = {};
    let f = await open(1100, 'light');
    // ---- 版面：預設單欄的引導入口；更多工具；主題；窄版 ----
    const V = R.view = {};
    const vis = (sel) => { const e = q(sel); return !!e && getComputedStyle(e).display !== 'none'; };
    V.homeVisible = vis('#home'); V.mainHidden = !vis('#main'); V.tabsVisible = D().querySelectorAll('#main .tab').length > 0 && vis('#main');
    V.moreBtn = !!q('#bMore'); V.homeBtnHidden = !vis('#bHome'); V.warnBanner = !!q('.warn'); V.hint = q('#gdHint') ? q('#gdHint').textContent : null;
    V.oldWizard = /簡單模式（一步一步）/.test(q('#home').innerText);
    await shot('v01-home-light');
    const theme = async (t) => { curFrame.contentWindow.postMessage({ __fa_theme: t }, '*'); await wait(500); return { attr: D().documentElement.getAttribute('data-theme'), bg: getComputedStyle(D().body).backgroundColor, fg: getComputedStyle(D().body).color }; };
    V.light = await theme('light'); V.dark = await theme('dark'); await shot('v02-home-dark'); await theme('light');
    curFrame.style.width = '420px'; await wait(400); V.narrowOverflow = D().documentElement.scrollWidth > D().documentElement.clientWidth + 2; await shot('v03-home-narrow'); curFrame.style.width = '1100px'; await wait(300);
    V.tools = {};
    const useTool = async (name, shotName, narrow) => {
        await click('#bMore'); await wait(200); if (shotName === 'v04-tool-datasets') await shot('v04a-more-menu');
        await click('[data-tool=' + name + ']'); await wait(1800);
        const act = q('#main .pane:not(.hid) .tab.act'); V.tools[name] = { view: vis('#main') && !vis('#home'), tab: act ? act.textContent : null, bodyLen: (q('#main .pane:not(.hid) .body') || { innerText: '' }).innerText.length, homeBtn: vis('#bHome'), twoPanes: D().querySelectorAll('#main .pane:not(.hid)').length };
        await shot(shotName);
        if (narrow) { curFrame.style.width = '420px'; await wait(500); await shot(narrow); curFrame.style.width = '1100px'; await wait(300); }
        await click('#bHome'); await wait(300);
    };
    await useTool('datasets', 'v04-tool-datasets', 'v05-tool-narrow');
    await useTool('assets', 'v06-tool-assets');
    await useTool('eval', 'v07-tool-eval');
    await useTool('train-adv', 'v08-tool-train-adv');
    V.tools['train-adv'].text = (q('#main').innerText || '').slice(0, 200);
    V.backHome = vis('#home') && !vis('#main'); V.stepPreserved = cur();
    A.step1 = { cur: cur(), cards: Array.from(D().querySelectorAll('.gd-card')).map((c) => c.textContent.trim().slice(0, 80)) }; await shot('flow01-step1-topic');
    await click('[data-topic=lm]'); A.nextEnabled1 = !q('#gdNext').disabled; await click('#gdNext');
    A.step2 = { cur: cur() }; await click('[data-ability=think]'); await click('[data-ability=tool]');
    A.step2.flow = Array.from(D().querySelectorAll('.gd-note')).map((e) => e.textContent).find((t) => /資料的樣子/.test(t));
    A.step2.underlined = Array.from(D().querySelectorAll('.gd-cnt')).map((e) => e.textContent.slice(0, 60));
    await shot('flow02-step2-direction-both');
    q('.gd-adv').open = true; await click('#gdMoe'); A.step2.moeNote = Array.from(q('.gd-adv').querySelectorAll('.gd-note')).map((e) => e.textContent).join('｜'); await shot('flow03-step2-advanced-moe');
    await click('#gdMoe'); // 取消專家混合：這次只驗基礎訓練
    await click('#gdNext');
    A.step3 = { cur: cur(), count: q('#gdCount').textContent }; await shot('flow04-step3-data-sample');
    await click('[data-mode=paste]'); const ta = q('textarea'); ta.value = ta.value + '\n{壞掉的一行'; ta.dispatchEvent(new Event('input', { bubbles: true })); await wait(300);
    A.step3.errorText = q('.gd-err') && q('.gd-err').textContent; A.step3.nextDisabledOnError = q('#gdNext').disabled; await shot('flow05-step3-data-error');
    await click('[data-mode=sample]'); A.step3.countAfter = q('#gdCount').textContent;
    await click('#gdNext');
    A.step4 = { cur: cur(), summary: q('#gdSummary').textContent, startDisabled: q('#gdStart').disabled }; await shot('flow06-step4-before');
    await click('#gdStart');
    const t0 = Date.now();
    await until(() => /狀態：(done|error)/.test(q('#gdStatus').textContent) || /失敗|錯誤|請先|沒接/.test(q('#gdMsg').textContent), 120000);
    A.step4.msg = q('#gdMsg').textContent; A.step4.status = q('#gdStatus').textContent; A.step4.wallMs = Date.now() - t0; A.step4.hasSvg = !!q('.gd-svg'); A.step4.full = txt();
    // 日誌改虛擬列表（摘要不再列每一步）：行數從捲動容器的高度（每行 18px）算，步數在摘要列的「步數 N / M」
    const logCountNow = () => { const v = q('[role=log]'); const sp = v && v.firstChild; return sp ? Math.round(parseInt(sp.style.height, 10) / 18) : 0; };
    A.step4.logLines = logCountNow();
    A.ok = /狀態：done/.test(A.step4.status) && A.step4.logLines >= 2 && /步數 \d+ \/ \d+/.test(A.step4.status);
    await shot('flow07-step4-done-curve');
    // 深色與窄版（同一個畫面）

    // ---- 流程乙：看圖說話 ----
    const B = R.flows.vlm = {};
    f = await open(1100, 'light');
    await click('[data-topic=vlm]'); await click('#gdNext');
    B.afterTopic = { cur: cur(), skippedMarked: !!q('.gd-st.skip') };
    B.step3 = { count: q('#gdCount').textContent, text: txt().slice(0, 500) }; await shot('flow10-vlm-step3');
    await click('#gdNext'); B.step4 = { summary: q('#gdSummary').textContent };
    await click('#gdStart'); const t1 = Date.now();
    await until(() => /狀態：(done|error)/.test(q('#gdStatus').textContent) || /失敗|錯誤|請先|沒接/.test(q('#gdMsg').textContent), 120000);
    B.step4.msg = q('#gdMsg').textContent; B.step4.status = q('#gdStatus').textContent; B.step4.wallMs = Date.now() - t1;
    B.step4.logLines = logCountNow();
    B.ok = /狀態：done/.test(B.step4.status) && B.step4.logLines >= 2 && /步數 \d+ \/ \d+/.test(B.step4.status);
    await shot('flow11-vlm-done');
    curFrame.remove(); window.removeEventListener('message', onMsg);
    R.ok = !!(A.ok && B.ok);
    return R;
})();
