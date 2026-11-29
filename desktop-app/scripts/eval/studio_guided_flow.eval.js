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
    await route('POST', '/api/prefs', { layout: { panes: { left: ['train'], right: ['assets'] }, split: 0.5 } });
    const shot = async (name) => { console.log('[shot] ' + name); await wait(1800); };
    const open = async (width, theme) => {
        if (curFrame) curFrame.remove();
        const f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals');
        f.style.cssText = 'position:fixed;left:0;top:0;width:' + (width || 1100) + 'px;max-width:100vw;height:100vh;z-index:99999;background:#fff;border:0';
        const cfg = { hosts: ['mock.local'], prefixes: null, block: true, allow_hosts: [], deny: fa._sandboxDenyHosts(), backend: 'iframe' };
        const shim = '<script>(' + __faMockShim.toString() + ')(' + JSON.stringify(cfg).replace(/</g, '\\u003c') + ')</' + 'script>';
        const esc = (s) => s.replace(/<\/script/gi, '<\\/script');
        f.srcdoc = FA_STUDIO_VIEWER_HTML.replace('__CFG__', () => JSON.stringify({ title: '引導入口', theme: theme || 'light' }).replace(/</g, '\\u003c')).replace('__SHIM__', () => shim).replace('__LAYOUT__', () => esc(FA_STUDIO_LAYOUT_SRC)).replace('__LORA_MANAGE__', () => esc(FA_STUDIO_LORA_MANAGE_SRC)).replace('__PIPELINE_VIEW__', () => esc(FA_STUDIO_PIPELINE_VIEW_SRC)).replace('__GUIDED__', () => esc(FA_STUDIO_GUIDED_SRC));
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
    A.step1 = { cur: cur(), cards: Array.from(D().querySelectorAll('.gd-card')).map((c) => c.textContent.trim().slice(0, 80)) }; await shot('01-step1-topic');
    await click('[data-topic=lm]'); A.nextEnabled1 = !q('#gdNext').disabled; await click('#gdNext');
    A.step2 = { cur: cur() }; await click('[data-ability=think]'); await click('[data-ability=tool]');
    A.step2.flow = Array.from(D().querySelectorAll('.gd-note')).map((e) => e.textContent).find((t) => /資料的樣子/.test(t));
    A.step2.underlined = Array.from(D().querySelectorAll('.gd-cnt')).map((e) => e.textContent.slice(0, 60));
    await shot('02-step2-direction-both');
    q('.gd-adv').open = true; await click('#gdMoe'); A.step2.moeNote = Array.from(q('.gd-adv').querySelectorAll('.gd-note')).map((e) => e.textContent).join('｜'); await shot('03-step2-advanced-moe');
    await click('#gdMoe'); // 取消專家混合：這次只驗基礎訓練
    await click('#gdNext');
    A.step3 = { cur: cur(), count: q('#gdCount').textContent }; await shot('04-step3-data-sample');
    await click('[data-mode=paste]'); const ta = q('textarea'); ta.value = ta.value + '\n{壞掉的一行'; ta.dispatchEvent(new Event('input', { bubbles: true })); await wait(300);
    A.step3.errorText = q('.gd-err') && q('.gd-err').textContent; A.step3.nextDisabledOnError = q('#gdNext').disabled; await shot('05-step3-data-error');
    await click('[data-mode=sample]'); A.step3.countAfter = q('#gdCount').textContent;
    await click('#gdNext');
    A.step4 = { cur: cur(), summary: q('#gdSummary').textContent, startDisabled: q('#gdStart').disabled }; await shot('06-step4-before');
    await click('#gdStart');
    const t0 = Date.now();
    await until(() => /狀態：(done|error)/.test(q('#gdStatus').textContent) || /失敗|錯誤|請先|沒接/.test(q('#gdMsg').textContent), 120000);
    A.step4.msg = q('#gdMsg').textContent; A.step4.status = q('#gdStatus').textContent; A.step4.wallMs = Date.now() - t0; A.step4.hasSvg = !!q('.gd-svg'); A.step4.full = txt();
    A.ok = /狀態：done/.test(A.step4.status) && /第 1 步損失/.test(A.step4.status) && /第 2 步損失/.test(A.step4.status);
    await shot('07-step4-done-curve');
    // 深色與窄版（同一個畫面）
    D().documentElement.setAttribute('data-theme', 'dark'); await shot('08-step4-dark');
    curFrame.style.width = '420px'; D().documentElement.setAttribute('data-theme', 'light'); await wait(300); await shot('09-step4-narrow');

    // ---- 流程乙：看圖說話 ----
    const B = R.flows.vlm = {};
    f = await open(1100, 'light');
    await click('[data-topic=vlm]'); await click('#gdNext');
    B.afterTopic = { cur: cur(), skippedMarked: !!q('.gd-st.skip') };
    B.step3 = { count: q('#gdCount').textContent, text: txt().slice(0, 500) }; await shot('10-vlm-step3');
    await click('#gdNext'); B.step4 = { summary: q('#gdSummary').textContent };
    await click('#gdStart'); const t1 = Date.now();
    await until(() => /狀態：(done|error)/.test(q('#gdStatus').textContent) || /失敗|錯誤|請先|沒接/.test(q('#gdMsg').textContent), 120000);
    B.step4.msg = q('#gdMsg').textContent; B.step4.status = q('#gdStatus').textContent; B.step4.wallMs = Date.now() - t1;
    B.ok = /狀態：done/.test(B.step4.status) && /第 1 步損失/.test(B.step4.status) && /第 2 步損失/.test(B.step4.status);
    await shot('11-vlm-done');
    curFrame.remove(); window.removeEventListener('message', onMsg);
    R.ok = !!(A.ok && B.ok);
    return R;
})();
