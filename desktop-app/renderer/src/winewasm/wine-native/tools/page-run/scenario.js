'use strict';
/* 照腳本操作狀態存檔的真介面（page-run 的 SCN=檔案，要同時設 HOST=real）：真的執行器、真的視窗主機、真的滑鼠點標題列按鈕，
 * 另一個終端機下 winestate 指令。每行一步，依序執行：
 *   wait 秒 ｜ shot 名 ｜ key 鍵[*秒] ｜ click x y（遊戲畫面座標）｜ pill（點「狀態存檔」）｜ ui 文字（點按鈕、選單或對話框裡的項目，只看最後一個）
 *   ready（等到可以存檔）｜ idle（等存讀檔做完，記下結果文字）｜ ws 參數…（在終端機2 下指令，@N 換成目前程式的編號）｜ wsbg 參數…（不等它做完，之後用 join）｜ join
 *   sig 名（記下畫面指紋：縮成 32x24 的亮度）｜ quit [鍵]（點視窗的 ×，等程式結束；程式會問要不要離開時按這個鍵）｜ frames 張數（等這麼多張新畫面）｜ start（在終端機1 再啟動一次）｜ end */
module.exports = async function scenario(C) {   // C：{ text, o, session, term2, ev, at, launch, ended, mouse, shot, queue, finish }
  const { ev } = C, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = ev.scn = [];
  const until = async (f, ms, what) => { const t = Date.now(); for (;;) { const x = f(); if (x) return x; if (Date.now() - t > ms) throw new Error('等不到：' + what); await sleep(30); } };
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1; };
  const tap = async (e) => { const r = e.getBoundingClientRect(); C.mouse(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)); await sleep(850); };
  const pill = () => document.querySelector('.fa-wst-main'), proc = () => [...(C.o._wineProcs || new Map()).values()].pop();
  const sig = () => { const cv = document.querySelector('.gui-window canvas'); if (!cv) return null; const c = new OffscreenCanvas(32, 24), x = c.getContext('2d'); x.drawImage(cv, 0, 0, 32, 24); const d = x.getImageData(0, 0, 32, 24).data, out = []; for (let i = 0; i < d.length; i += 4) out.push(Math.round((d[i] * 3 + d[i + 1] * 6 + d[i + 2]) / 10)); return out; };
  // 讀檔的時間線：按下、開始、完成、遮罩拿掉（新畫面已畫）
  let hooked = null; const hook = () => { const p = proc(); if (!p || p === hooked) return; hooked = p; p.jobs.on((e, r) => { const j = p.jobs.job(); if (e === 'end') log.push([C.at(), 'job-end', r.op, r.ok, r.ms, r.bytes, r.why || r.note || '']); if (e === 'drawn') log.push([C.at(), 'drawn'], [C.at(), 'sig', '新畫面', sig()]); if (e === 'job' && j && j.heard && hooked.__h !== j.at) { hooked.__h = j.at; log.push([C.at(), 'job-busy', j.op], [C.at(), 'sig', j.op === 'save' ? '存檔時' : '讀檔前', sig()]); } }); };
  let bg = null; const ws = async (a) => { const s = C.term2; s.out = ''; const code = await C.o._terminalWineState(s, a.map((x) => (x === '@N' ? String(proc().id) : x))); log.push([C.at(), 'ws ' + a.join(' '), code, s.out]); return code; };
  try {
    for (const raw of C.text.split(/\r?\n/)) {
      const line = raw.trim(); if (!line || line[0] === '#') continue; const [op, ...a] = line.split(/\s+/); hook();
      if (op === 'wait') { for (let t = Date.now() + a[0] * 1000; Date.now() < t; await sleep(Math.min(50, Math.max(1, t - Date.now())))) hook(); }
      else if (op === 'shot') { await C.shot(a[0]); log.push([C.at(), 'shot', a[0], ev.presents]); }
      else if (op === 'key') { const [k, h] = a[0].split('*'); C.queue.push(JSON.stringify({ event: 'key', value: { key: k, down: true } })); await sleep((+h || 0.2) * 1000); C.queue.push(JSON.stringify({ event: 'key', value: { key: k, down: false } })); }
      else if (op === 'click') { const m = (kind) => C.queue.push(JSON.stringify({ event: 'mouse', value: { kind, x: +a[0], y: +a[1], button: 0 } })); m('move'); await sleep(300); m('down'); await sleep(250); m('up'); }
      else if (op === 'ready') { await until(() => { hook(); return proc() && proc().jobs.ready() && document.querySelector('.gui-window') && pill() && seen(pill()); }, 120000, '可以存檔'); log.push([C.at(), 'ready']); }
      else if (op === 'pill') await tap(await until(() => pill() && !pill().disabled && pill(), 20000, '狀態存檔按鈕'));
      else if (op === 'ui') { const t = a.join(' '); await tap(await until(() => [...document.querySelectorAll('.fa-wst-items button,.fa-wst-menu button,.fa-wst-dlg button')].filter((b) => b.textContent === t && seen(b) && !b.disabled).pop(), 10000, '按鈕「' + t + '」')); }
      else if (op === 'idle') { await until(() => pill() && /^已|失敗/.test(pill().textContent) && !pill().disabled, 60000, '存讀檔做完'); log.push([C.at(), 'idle', pill().textContent, (document.querySelector('.fa-wst-tip') || {}).textContent || '']); }
      else if (op === 'ws') await ws(a);
      else if (op === 'wsbg') bg = ws(a);
      else if (op === 'join') await Promise.race([bg, sleep(60000).then(() => { throw new Error('指令沒有結束'); })]);
      else if (op === 'sig') log.push([C.at(), 'sig', a[0], sig()]);
      else if (op === 'quit') { const ids = () => [...document.querySelectorAll('.gui-window')].map((x) => x.dataset.window), was = ids(), asked = () => ids().some((x) => !was.includes(x)), w = document.querySelector('.gui-window'), x = [...w.querySelectorAll('.gui-titlebar>button')].pop(); await tap(x); if (a[0]) {   // 等詢問的對話框出現才按，太早按會先送進遊戲
          await until(() => !C.o._wineProcs.size || asked(), 60000, '要不要離開的對話框');
          for (let i = 0; i < 10 && C.o._wineProcs.size && asked(); i++) { await sleep(800); C.queue.push(JSON.stringify({ event: 'key', value: { key: a[0], down: true } })); await sleep(200); C.queue.push(JSON.stringify({ event: 'key', value: { key: a[0], down: false } })); await sleep(3000); }
        } await until(() => !C.o._wineProcs.size, 40000, '程式結束'); log.push([C.at(), 'quit', C.ended()]); }
      else if (op === 'start') { C.launch(); await sleep(300); hook(); }
      else if (op === 'frames') { const n = ev.presents + +a[0]; await until(() => ev.presents >= n, 60000, a[0] + ' 張新畫面'); log.push([C.at(), 'frames', +a[0]]); }
      else if (op === 'mark') await until(() => ev.marks[a[0]], 400000, '標記 ' + a[0]);
      else if (op === 'seed') {   // 開發用書籤放進這個程式的存檔資料夾，再請執行器讀（准許執行包不同）；之後的存讀都走真介面
        const dir = proc().jobs.ready().dir.replace(/^wine-states\//, ''), d = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('wine-states', { create: true })).getDirectoryHandle(dir, { create: true });
        for (const x of ['.wsave', '.json']) { const w = await (await d.getFileHandle('seed' + x, { create: true })).createWritable(); await w.write(require('fs').readFileSync(a[0].replace(/\.wsave$/, x))); await w.close(); }
        const got = new Promise((ok) => { const f = window.__stMsg; window.__stMsg = (e) => { f(e); const m = e.data; if (m && m.type === 'state' && m.id === 'seed' && /done|error/.test(m.phase)) { window.__stMsg = f; ok(m); } }; });
        window.__w.postMessage({ type: 'state', op: 'load', id: 'seed', name: 'seed', dev: true }); const m = await Promise.race([got, sleep(90000).then(() => ({ phase: '逾時' }))]); if (m.phase !== 'done') throw new Error('書籤讀不進來：' + (m.reason || m.phase));
        for (const x of ['.wsave', '.json']) await d.removeEntry('seed' + x); log.push([C.at(), 'seed', m.note || '']);
      }
      else if (op === 'end') break; else throw new Error('不認得的步驟 ' + op);
    }
    log.push([C.at(), 'OK']);
  } catch (e) { log.push([C.at(), 'FAIL', String((e && e.stack) || e)]); try { await C.shot('fail'); } catch (_) { /* 截不到 */ } }
  C.finish();
};
