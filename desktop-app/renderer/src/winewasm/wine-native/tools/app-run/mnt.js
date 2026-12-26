module.exports = async ({ base, ev, shot, sleep, log }) => {
  await ev(`const fa=window.fa; fa.advancedSettings.terminal=Object.assign({},fa.advancedSettings.terminal,{wineAssetsBase:'${base}'}); if(fa.open) try{fa.open()}catch(_){}
    const t=await fa._createTerminalForAI({name:'m'}); const s=window.__s=fa._getMountedTerminalSessions().find(x=>x.id===t.id); window.__o=''; const w0=s.term.write.bind(s.term); s.term.write=(x,c)=>{window.__o+=typeof x==='string'?x:new TextDecoder().decode(x); return w0(x,c)}`);
  const run = async (c, ms) => { const r = await ev(`window.__o=''; const p=window.fa._runTerminalCommand(window.__s,${JSON.stringify(c)}).then(()=>'done',e=>'ERR '+e); const r=await Promise.race([p,new Promise(r=>setTimeout(()=>r('還在跑'),${ms || 8000}))]); return [r, window.__o.slice(-900), document.querySelectorAll('.gui-window').length]`); log('$ ' + c, r); };
  for (const c of (process.env.T_CMD || 'ls /mnt@@ls /mnt/cubes').split('@@')) await run(c, /wine/.test(c) ? 25000 : 8000); await shot('end');
  log(await ev(`const s=window.__s; return {labels:s.fapLabels,pending:s._fapPending,stage:s._stage,state:window.fa._fapState&&{r:window.fa._fapState.ready,e:window.fa._fapState.error,p:window.fa._fapState.points}}`));
};
