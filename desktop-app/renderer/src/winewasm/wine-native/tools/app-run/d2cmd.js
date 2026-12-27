// 真桌面版跑一個程式，照指令檔操作（和 page-run 的 CMDS 相同寫法：click x y、key 鍵、shot 名、end）；座標是程式畫面的像素。給 page-run/d2_quit.py 用（要設 RAW=1）
// T_CMD=終端機指令（可用 @@ 分隔多條）、T_CMDS=指令檔；截圖只截程式畫面，存成 shot-<名>.png
const fs = require('fs');
module.exports = async ({ base, w, ev, click, sleep, log }) => {
  await ev(`const fa=window.fa; fa.advancedSettings.terminal=Object.assign({},fa.advancedSettings.terminal,{wineAssetsBase:'${base}',wineShowFps:true}); if(fa.open) try{fa.open()}catch(_){}
    const t=await fa._createTerminalForAI({name:'d'}); const s=window.__s=fa._getMountedTerminalSessions().find(x=>x.id===t.id); window.__o=''; const w0=s.term.write.bind(s.term); s.term.write=(x,c)=>{window.__o+=typeof x==='string'?x:new TextDecoder().decode(x); return w0(x,c)}`);
  const list = process.env.T_CMD.split('@@'); for (const c of list.slice(0, -1)) await ev(`await window.fa._runTerminalCommand(window.__s,${JSON.stringify(c)})`);
  await ev(`window.__done=0; window.fa._runTerminalCommand(window.__s,${JSON.stringify(list[list.length - 1])}).then(()=>{window.__done=Date.now()},e=>{window.__done=Date.now();window.__o+='ERR '+e})`);
  const F = process.env.T_CMDS, OUT = process.env.T_OUT, rect = () => ev(`const c=[...document.querySelectorAll('.gui-window canvas')].pop(); if(!c) return null; const r=c.getBoundingClientRect(),k=Math.min(r.width/c.width,r.height/c.height); return {x:r.left+(r.width-c.width*k)/2,y:r.top+(r.height-c.height*k)/2,w:c.width*k,h:c.height*k,k}`);
  let off = 0, ended = 0, last = ''; for (;;) {
    const fps = await ev(`const e=document.querySelector('.fa-wine-fps'); return e?e.textContent:''`); if (fps !== last) { last = fps; log(Date.now() % 1e6, fps); }
    if (!ended && await ev(`return window.__done`)) { ended = 1; log('程式結束', (await ev(`return window.__o`)).slice(-900)); }
    let t = ''; try { t = fs.readFileSync(F, 'utf8'); } catch (_) { /* 還沒有 */ }
    const ls = t.split('\n'); for (; off < ls.length - 1; off++) {
      const [c, ...a] = ls[off].trim().split(' '), r = c === 'end' ? null : await rect();
      if (c === 'end') return log('結束', (await ev(`return window.__o`)).slice(-600));
      if (c === 'shot') { if (!r) fs.writeFileSync(OUT + '/gone', ''); else fs.writeFileSync(OUT + '/shot-' + a[0] + '.png', (await w.webContents.capturePage({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.w), height: Math.round(r.h) })).toPNG()); }
      else if (c === 'click' && r) { log(Date.now() % 1e6, '點', a); await click(Math.round(r.x + a[0] * r.k), Math.round(r.y + a[1] * r.k)); }
      else if (c === 'key') { log(Date.now() % 1e6, '鍵', a[0]); for (const x of ['keyDown', 'keyUp']) { w.webContents.sendInputEvent({ type: x, keyCode: a[0] }); await sleep(120); } }
    }
    await sleep(200);
  }
};
