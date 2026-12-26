module.exports = async ({ base, w, ev, shot, click, sleep, log }) => {
  await ev(`const fa=window.fa; fa.advancedSettings.terminal=Object.assign({},fa.advancedSettings.terminal,{wineAssetsBase:'${base}'}); if(fa.open) try{fa.open()}catch(_){}
    window.__mk=async(n)=>{const t=await fa._createTerminalForAI({name:n}); const s=fa._getMountedTerminalSessions().find(x=>x.id===t.id); await fa._runTerminalCommand(s,'cd /work/examples/wine'); return s};
    window.__go=(s,c)=>{const r={done:false}; window.__r=r; fa._runTerminalCommand(s,c).then(()=>{r.done=true},e=>{r.done=true;r.err=String(e)})}; window.__s=await window.__mk('t')`);
  const q = (sel = '.gui-close') => ev(`const vs=[...document.querySelectorAll('.gui-window')],v=vs[vs.length-1]; const c=v&&v.querySelector(${JSON.stringify(sel)}); const r=c&&c.getBoundingClientRect(); const x=r&&Math.round(r.left+r.width/2),y=r&&Math.round(r.top+r.height/2); const e=r&&document.elementFromPoint(x,y); return {n:vs.length,done:window.__r&&window.__r.done,x,y,top:e&&(e.tagName+'.'+e.className)}`);
  const up = async () => { for (let i = 0; i < 80; i++) { const s = await q(); if (s.n) return; await sleep(200); } };
  const at = async (sel) => { const s = await q(sel); if (s.x != null) await click(s.x, s.y); else log('沒有', sel); };
  const btn = async (t) => { const s = await ev(`const b=[...document.querySelectorAll('.fa-wst-items button,.fa-wst-menu button,.fa-wst-dlg button')].filter(b=>b.textContent===${JSON.stringify(t)}&&b.getBoundingClientRect().width>1&&!b.disabled).pop(); if(!b) return null; const r=b.getBoundingClientRect(); return [Math.round(r.left+r.width/2),Math.round(r.top+r.height/2)]`); if (s) await click(...s); else log('沒有按鈕', t); await sleep(900); };
  const V = {
    plain: async () => {}, canvas: async () => at('canvas'),
    drag: async () => { const s = await q('.gui-titlebar'); const m = (t, x, y) => { w.webContents.sendInputEvent({ type: t, x, y, button: 'left', clickCount: 1 }); }; m('mouseMove', s.x, s.y); m('mouseDown', s.x, s.y); await sleep(80); for (let i = 1; i < 9; i++) { m('mouseMove', s.x - i * 20, s.y - i * 10); await sleep(20); } m('mouseUp', s.x - 160, s.y - 80); },
    max: async () => { await ev(`[...document.querySelectorAll('.gui-window .gui-titlebar button')].find(b=>b.textContent==='☐').click()`); },
    save: async () => { await at('.fa-wst-main'); await sleep(900); await btn('存檔'); await sleep(3500); },
    load: async () => { await at('.fa-wst-main'); await sleep(900); await btn('讀檔'); await btn('讀取'); await btn('讀取'); await sleep(3000); },
    mouse: async () => { const s = await q('canvas'); await click(s.x, s.y); for (let i = 0; i < 500; i++) { w.webContents.sendInputEvent({ type: 'mouseMove', x: s.x - 100 + (i * 7) % 200, y: s.y - 80 + (i * 5) % 160 }); await sleep(4); } },
    keys: async () => { await at('canvas'); for (const k of ['A', 'Left', 'Space', 'Up']) for (const t of ['keyDown', 'keyUp']) { w.webContents.sendInputEvent({ type: t, keyCode: k }); await sleep(40); } },
    byname: async () => {}, mnt: async () => {}, two: async () => { await ev(`window.__s2=await window.__mk('t2'); window.__first=window.__r; window.__go(window.__s2,'wine cube_d3d8.exe')`); await sleep(6000); const s = await q(); log('兩個視窗', s.n); },
    early: 1, long: async () => sleep(12000), esc: 2,
  };
  for (const n of (process.env.T_VARS || 'plain,canvas,drag,mouse,keys,save,load').split(',')) {
    await ev(`window.__go(window.__s, ${JSON.stringify(n === 'byname' ? 'cube_d3d8.exe' : n === 'mnt' ? 'wine /mnt/cubes/cube_d3d8.exe' : 'wine cube_d3d8.exe')})`); await up(); if (!(await q()).n) { log(n, "沒有開出視窗"); continue; } if (V[n] !== 1) await sleep(3500); if (typeof V[n] === 'function') await V[n](); await sleep(300);
    const b = await q(); if (process.env.T_SHOT) await shot(n); if (n === 'esc') { await at('canvas'); w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' }); } else await click(b.x, b.y);
    let s, t = Date.now(); for (;;) { s = await q(); if (((n === 'two' ? s.n === 1 : !s.n) && s.done) || Date.now() - t > 6000) break; await sleep(100); }
    log(n, ((n === 'two' ? s.n === 1 : !s.n) && s.done) ? '關掉了 ' + (Date.now() - t) + 'ms' : '★關不掉', b, s); if (s.n || !s.done) { await shot('stuck-' + n); await ev(`window.fa._terminalInterrupt&&window.fa._terminalInterrupt(window.__s)`); await sleep(2000); }
  }
};
