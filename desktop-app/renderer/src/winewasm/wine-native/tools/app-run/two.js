module.exports = async ({ base, ev, shot, click, sleep, log }) => {
  await ev(`const fa=window.fa; fa.advancedSettings.terminal=Object.assign({},fa.advancedSettings.terminal,{wineAssetsBase:'${base}'}); if(fa.open) try{fa.open()}catch(_){}
    window.__mk=async(n)=>{const t=await fa._createTerminalForAI({name:n}); const s=fa._getMountedTerminalSessions().find(x=>x.id===t.id); s.__o=''; const w0=s.term.write.bind(s.term); s.term.write=(x,c)=>{s.__o+=typeof x==='string'?x:new TextDecoder().decode(x); return w0(x,c)}; await fa._runTerminalCommand(s,'cd /work/examples/wine'); return s};
    window.__go=(s,c)=>{const r=s.__r={done:false}; fa._runTerminalCommand(s,c).then(()=>{r.done=true},e=>{r.done=true;r.err=String(e)})}; window.__a=await window.__mk('a'); window.__b=await window.__mk('b')`);
  const n = () => ev(`return document.querySelectorAll('.gui-window').length`), t0 = Date.now(), T = () => ((Date.now() - t0) / 1000).toFixed(1);
  const wait = async (k, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await n() === k) return true; await sleep(100); } return false; };
  const closeTop = async () => { const p = await ev(`const z=e=>+e.style.zIndex||0; const v=[...document.querySelectorAll('.gui-window')].sort((a,b)=>z(b)-z(a))[0]; const r=v.querySelector('.gui-close').getBoundingClientRect(); return [Math.round(r.left+r.width/2),Math.round(r.top+r.height/2)]`); await click(...p); };
  await ev(`window.__go(window.__a,'wine /mnt/cubes/cube_d3d8.exe')`); log('/mnt 開窗', await wait(1, 30000), T()); const t1 = T();
  await ev(`window.__go(window.__b,'wine cube_d3d9.exe')`); log('第二個開窗', await wait(2, 25000), T(), '起點', t1); await sleep(2500); await shot('two');
  await closeTop(); log('關第一次', await wait(1, 8000), T()); if (await n()) { await sleep(500); await closeTop(); log('關第二次', await wait(0, 8000), T()); } await sleep(500);
  log(await ev(`return [window.__a.__r,window.__b.__r,window.__a.__o.slice(-250),window.__b.__o.slice(-400)]`));
};
