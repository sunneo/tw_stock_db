// 讀檔後的關閉與輸入：存 → 讀 → 等 T_WAIT 毫秒 → 移動滑鼠 → 按 ×；印出每一步的狀態
module.exports = async ({ base, w, ev, shot, click, sleep, log }) => {
  await ev(`const fa=window.fa; fa.advancedSettings.terminal=Object.assign({},fa.advancedSettings.terminal,{wineAssetsBase:'${base}'}); if(fa.open) try{fa.open()}catch(_){}
    const t=await fa._createTerminalForAI({name:'l'}); const s=window.__s=fa._getMountedTerminalSessions().find(x=>x.id===t.id); s.__o=''; const w0=s.term.write.bind(s.term); s.term.write=(x,c)=>{s.__o+=typeof x==='string'?x:new TextDecoder().decode(x); return w0(x,c)}; await fa._runTerminalCommand(s,'cd /work/examples/wine');
    window.__go=(c)=>{s.__o='';const r=window.__r={done:false}; fa._runTerminalCommand(s,c).then(()=>{r.done=true},e=>{r.done=true;r.err=String(e)})}`);
  const st = () => ev(`const v=[...document.querySelectorAll('.gui-window')].pop(),q=v&&v.querySelector('.gui-close'),r=q&&q.getBoundingClientRect(),p=[...(window.fa._wineProcs||new Map()).values()][0]; return {n:document.querySelectorAll('.gui-window').length,done:window.__r.done,x:r&&Math.round(r.left+r.width/2),y:r&&Math.round(r.top+r.height/2),busy:p&&!!p.jobs.job(),tail:window.__s.__o.replace(/\\x1b\\[[0-9;]*m/g,'').trim().split('\\n').slice(-1)[0].slice(0,160)}`);
  const job = (op) => ev(`const p=[...window.fa._wineProcs.values()][0]; try { return await Promise.race([p.jobs.run("${op}","t1"), new Promise((ok)=>setTimeout(()=>ok('逾時'),30000))]); } catch (e) { return String(e); }`);
  for (let i = 0; i < +(process.env.T_N || 3); i++) {
    await ev(`window.__go('wine cube_d3d8.exe')`); for (let k = 0; k < 100 && !(await st()).n; k++) await sleep(200); await sleep(3500);
    if (!i) log('存', await job('save')); log('讀', await job('load')); await sleep(+(process.env.T_WAIT || 500));
    log('讀完', await st()); let s = await st(); w.webContents.sendInputEvent({ type: 'mouseMove', x: s.x - 200, y: s.y + 200 }); await click(s.x, s.y); const t = Date.now(); for (;;) { s = await st(); if ((!s.n && s.done) || Date.now() - t > 8000) break; await sleep(100); }
    log(!s.n && s.done ? '通過 關掉了 ' + (Date.now() - t) : '★關不掉', s); if (s.n || !s.done) { await sleep(1500); log('再看', await st()); await click(s.x, s.y); await sleep(3000); log('再按一次', await st()); await ev(`window.fa._terminalInterrupt(window.__s)`); await sleep(1500); }
  }
};
