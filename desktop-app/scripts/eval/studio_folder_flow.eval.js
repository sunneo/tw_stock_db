// 引導入口「畫圖」圖片資料夾流程（真 Electron）：資料夾選 6 張圖＋描述（同名文字檔／jsonl／csv 三擇一），確認讀入的圖數、有文字與沒有文字的張數、縮圖下的描述，再開始訓練到完成。
// 這裡驗的是「流程通不通、描述對不對配上圖」，不是畫得好不好；步數取 60 步，只為了跑完流程。
// 環境變數：FA_BACKEND（cudaweb 或 cpu-py）、FA_EVAL_VARS（JSON：{"cap":"txt"|"jsonl"|"csv"}）。
// 用法：FA_EVAL=studio_folder_flow FA_BACKEND=cudaweb FA_EVAL_VARS="{\"cap\":\"txt\"}" node scripts/eval/studio_guided_flow.run.js [埠] [截圖資料夾]
return (async () => {
    const CAP = (typeof FA_EVAL_VAR_cap === 'string' && FA_EVAL_VAR_cap) || 'txt';
    const BK = (typeof FA_EVAL_BACKEND === 'string' && FA_EVAL_BACKEND) || 'cudaweb';
    const R = { cap: CAP, backend: BK, steps: 60 };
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
    const click = async (s) => { const e = q(s); if (!e) throw new Error('找不到 ' + s); e.click(); await wait(350); };
    const setNum = (sel, v) => { const e = q(sel); e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); };

    await until(() => q('[data-topic=draw]') && !q('[data-topic=draw]').classList.contains('off'), 15000);
    await click('[data-topic=draw]'); await click('#gdNext');
    const rb = q('[data-backend=' + BK + ']'); R.backendDisabled = rb ? rb.disabled : null;
    if (rb && !rb.disabled) { rb.click(); await wait(300); }
    setNum('#gdDSteps', 60); setNum('#gdDK', 2);
    await click('#gdNext');
    await click('[data-mode=folder]');

    // 6 張圖（各色、32×32）：r1 紅、b1 藍、g1 綠、y1 黃、w1 白、k1 黑
    const COL = { r1: [230, 30, 30], b1: [30, 30, 230], g1: [30, 200, 30], y1: [230, 220, 30], w1: [245, 245, 245], k1: [20, 20, 20] };
    const mkPng = async (name) => { const c = document.createElement('canvas'); c.width = 32; c.height = 32; const x = c.getContext('2d'); const k = COL[name.replace('.png', '')]; x.fillStyle = 'rgb(' + k.join(',') + ')'; x.fillRect(0, 0, 32, 32); const blob = await new Promise((r) => c.toBlob(r, 'image/png')); return new File([blob], name, { type: 'image/png' }); };
    const names = ['r1.png', 'b1.png', 'g1.png', 'y1.png', 'w1.png', 'k1.png'];
    const files = []; for (const n of names) files.push(await mkPng(n));
    // 描述：txt＝同名文字檔（只給前三張）；jsonl＝一個檔（只給前三張）；csv＝一個檔（有欄名列，只給前三張）
    const txt = (s) => new File([s], 'x.txt', { type: 'text/plain' });
    if (CAP === 'txt') { files.push(new File(['紅色'], 'r1.txt', { type: 'text/plain' })); files.push(new File(['藍色'], 'b1.txt', { type: 'text/plain' })); files.push(new File(['綠色'], 'g1.txt', { type: 'text/plain' })); }
    else if (CAP === 'jsonl') files.push(new File(['{"file":"r1.png","text":"紅色"}\n{"file":"b1.png","text":"藍色"}\n{"file":"g1.png","text":"綠色"}\n'], 'captions.jsonl', { type: 'application/jsonl' }));
    else if (CAP === 'csv') files.push(new File(['file,text\nr1.png,紅色\nb1.png,藍色\ng1.png,綠色\n'], 'captions.csv', { type: 'text/csv' }));
    void txt;
    const dt = new DataTransfer(); files.forEach((x) => dt.items.add(x));
    const inp = q('#gdFiles'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => /已讀入 6 張/.test((q('#gdCount') || { textContent: '' }).textContent), 20000);
    R.step3 = { count: q('#gdCount').textContent, captions: Array.from(D().querySelectorAll('figcaption')).map((e) => e.textContent), warn: Array.from(D().querySelectorAll('.warn')).map((e) => e.textContent), err: Array.from(D().querySelectorAll('.gd-err')).map((e) => e.textContent), thumbs: D().querySelectorAll('.gd-sample').length };
    await shot('f1-' + CAP + '-' + BK + '-data');
    await click('#gdNext');
    R.step4 = { summary: q('#gdSummary').textContent };
    await click('#gdStart'); const t0 = Date.now();
    await until(() => /狀態：(done|error)/.test(q('#gdStatus').textContent) || /失敗|不能用|不可用|錯誤/.test(q('#gdMsg').textContent), 240000);
    R.step4.msg = q('#gdMsg').textContent; R.step4.status = q('#gdStatus').textContent; R.step4.wallMs = Date.now() - t0;
    R.ok = /狀態：done/.test(R.step4.status);
    await shot('f2-' + CAP + '-' + BK + '-done');
    curFrame.remove(); window.removeEventListener('message', onMsg);
    return R;
})();
