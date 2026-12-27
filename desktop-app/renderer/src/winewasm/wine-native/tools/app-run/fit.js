// cd 有空格的資料夾（引號、反斜線），以及 Wine 視窗放大、縮小後畫面要整張看得到、不出現捲軸、點的位置要對
module.exports = async ({ base, w, ev, shot, click, sleep, log }) => {
  await ev(`const fa=window.fa; fa.advancedSettings.terminal=Object.assign({},fa.advancedSettings.terminal,{wineAssetsBase:'${base}'}); if(fa.open) try{fa.open()}catch(_){}
    const t=await fa._createTerminalForAI({name:'f'}); const s=window.__s=fa._getMountedTerminalSessions().find(x=>x.id===t.id); window.__o=''; const w0=s.term.write.bind(s.term); s.term.write=(x,c)=>{window.__o+=typeof x==='string'?x:new TextDecoder().decode(x); return w0(x,c)}`);
  const run = (c) => ev(`window.__o=''; await window.fa._runTerminalCommand(window.__s,${JSON.stringify(c)}); return [window.__s.cwd, window.__o.slice(-200)]`);
  const E = '/mnt/Elemental Arts_t'; let bad = 0;
  for (const [c, want] of [['cd /mnt', '/mnt'], ['cd "Elemental Arts_t/"', E], ['cd "My Data"', E + '/My Data'], ['cd ..', E], ['cd /mnt', '/mnt'], ['cd Elemental\\ Arts_t', E], ['cd /mnt', '/mnt'], ["cd 'Elemental Arts_t' && ls", E], ['cd "沒有"', E], ['cd /work/examples/wine', '/work/examples/wine']]) {
    const r = await run(c); if (r[0] !== want) bad++; log(r[0] === want ? 'ok' : '★錯', c, r); }
  await ev(`window.fa._runTerminalCommand(window.__s,'wine cube_d3d8.exe')`);
  const m = () => ev(`const v=[...document.querySelectorAll('.gui-window')].pop(); if(!v) return null; const c=v.querySelector('canvas'),b=v.querySelector('.gui-body')||c.parentElement,r=c.getBoundingClientRect(),q=v.getBoundingClientRect(); return {win:[q.width|0,q.height|0],canvas:[r.left|0,r.top|0,r.width|0,r.height|0],px:[c.width,c.height],scroll:[b.scrollWidth-b.clientWidth,b.scrollHeight-b.clientHeight],page:[innerWidth,innerHeight]}`);
  for (let i = 0; i < 100 && !(await m()); i++) await sleep(200); await sleep(4000);
  const chk = async (n) => { const x = await m(); const ok = x && x.scroll[0] <= 0 && x.scroll[1] <= 0 && x.canvas[1] + x.canvas[3] <= x.page[1]; if (!ok) bad++; log(ok ? 'ok' : '★錯', n, x); await shot('fit-' + n); };
  // winecfg：指令開關、設定視窗、標題列的每秒張數
  const fps = () => ev(`const e=document.querySelector('.fa-wine-fps'); return e&&e.textContent`), say = (ok, n, x) => { if (!ok) bad++; log(ok ? 'ok' : '★錯', n, x); };
  say(await fps() === null, '預設不顯示', await fps());
  say(/開/.test((await run('winecfg fps on'))[1]), 'winecfg fps on', ''); await sleep(2300); const f1 = await fps(); await shot('fps'); say(/^[1-9]\d* FPS$/.test(f1), '標題列', f1);
  await run('wine winecfg'); await sleep(200); const d = await ev(`const b=document.querySelector('.fa-winecfg'); if(!b) return null; const r=b.getBoundingClientRect(),c=b.querySelectorAll('input'),q=c[0].getBoundingClientRect(); return {box:[r.left|0,r.top|0,r.width|0,r.height|0],on:[...c].map(x=>x.checked),at:[q.left+8|0,q.top+8|0],top:document.elementFromPoint(q.left+8,q.top+8)===c[0]}`);
  say(d && d.top && d.on[0] === true, '設定視窗', d); await shot('winecfg'); if (d) await click(...d.at); await sleep(1500); say(await fps() === null, '取消勾選後不顯示', await fps());
  say((await run('winecfg list'))[1].includes('fps  off'), 'winecfg list', ''); say(/看不懂/.test((await run('winecfg xx'))[1]), '錯的參數', ''); await ev(`document.querySelector('.fa-winecfg button').click()`); say(!(await ev(`return !!document.querySelector('.fa-winecfg')`)), '關掉設定視窗', '');
  const max = () => ev(`[...document.querySelectorAll('.gui-window .gui-titlebar button')].find(b=>b.textContent==='☐'||b.textContent==='❐').click()`);
  await chk('normal'); await max(); await sleep(600); await chk('max'); await max(); await sleep(600); await chk('restore');
  await ev(`const v=[...document.querySelectorAll('.gui-window')].pop(); v.style.height='260px'`); await sleep(400); await chk('short');
  const r = await ev(`const b=[...document.querySelectorAll('.gui-window .gui-close')].pop().getBoundingClientRect(); return [b.left+b.width/2|0,b.top+b.height/2|0]`); await click(...r); await sleep(1500); log('關閉', !(await m())); log(bad ? '★有 ' + bad + ' 項不對' : '全部通過');
};
