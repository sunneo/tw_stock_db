// 錄影按鈕：左半開始／停止、右半選存到哪裡。真的錄、真的存，再讀回檔案看長度、畫面與聲音。GAME＝/mnt 下的程式（預設 cube_d3d8.exe；有聲音的例：T_ROOTS="d2=…" GAME="d2/Game.exe -w"）
const fs = require('fs');
module.exports = async ({ base, w, ev, shot, click, sleep, log }) => {
  let bad = 0; const say = (ok, n, x) => { if (!ok) bad++; log(ok ? 'ok' : '★錯', n, x === undefined ? '' : x); }, secs = +process.env.T_REC || 6, game = process.env.GAME || 'cubes/cube_d3d8.exe', dir = process.env.T_OUT + '/dl', root = (process.env.T_ROOTS || '').split(';').map((x) => x.split('=')).find((x) => x[0] === 'rec');
  fs.mkdirSync(dir, { recursive: true }); w.webContents.session.removeAllListeners('will-download'); w.webContents.session.on('will-download', (_e, it) => { it.setSavePath(require('path').resolve(dir + '/' + it.getFilename())); it.once('done', (_e2, s) => log('下載', s, it.getFilename(), it.getReceivedBytes())); });
  await ev(`const fa=window.fa; fa.advancedSettings.terminal=Object.assign({},fa.advancedSettings.terminal,{wineAssetsBase:'${base}'}); if(fa.open) try{fa.open()}catch(_){}
    const t=await fa._createTerminalForAI({name:'r'}); window.__s=fa._getMountedTerminalSessions().find(x=>x.id===t.id); fa._runTerminalCommand(window.__s,'cd /mnt/${game.split('/')[0]} && wine ${game.split('/')[1]}')`);
  const at = (sel) => ev(`const e=[...document.querySelectorAll('${sel}')].pop(); if(!e) return null; const r=e.getBoundingClientRect(); return [r.left+r.width/2|0,r.top+r.height/2|0,r.width|0,e.textContent]`);
  const press = async (sel) => { const p = await at(sel); if (!p) { say(false, '找不到', sel); return; } await click(p[0], p[1]); await sleep(300); return p; };
  for (let i = 0; i < 150 && !(await at('.fa-wrec')); i++) await sleep(200); await sleep(+process.env.T_WARM || 4000);
  say(!!(await at('.fa-wrec')), '按鈕', await at('.fa-wrec')); await shot('rec-idle');
  const menu = async (n) => { await press('.fa-wrec button:nth-of-type(2)'); await sleep(400); const l = await ev(`return [...document.querySelectorAll('.fa-wrec-pop button')].map(b=>[b.textContent,b.getAttribute('aria-checked')])`); const i = l.findIndex((x) => n.test(x[0])); return { l, i }; };
  const probe = (b64) => ev(`const b=Uint8Array.from(atob(${JSON.stringify(b64)}),c=>c.charCodeAt(0)), v=document.createElement('video'); v.muted=true; v.src=URL.createObjectURL(new Blob([b],{type:'video/webm'})); await new Promise((r,j)=>{v.onloadeddata=r;v.onerror=()=>j(new Error('播不出來'))}); const d=v.duration, c=document.createElement('canvas'); c.width=80;c.height=60; const x=c.getContext('2d'); const pic=async(t)=>{v.currentTime=t; await new Promise(r=>v.onseeked=r); x.drawImage(v,0,0,80,60); return [...x.getImageData(0,0,80,60).data]}; const a=await pic(d*.3), e=await pic(d*.8); let diff=0, lit=0; for(let i=0;i<a.length;i+=4){ if(Math.abs(a[i]-e[i])+Math.abs(a[i+1]-e[i+1])>24) diff++; if(a[i]+a[i+1]+a[i+2]>40) lit++; }
    let snd=null; try{ const ab=await new OfflineAudioContext(2,1,44100).decodeAudioData(b.buffer.slice(0)); let p=0; const d0=ab.getChannelData(0); for(const s of d0) if(Math.abs(s)>p) p=Math.abs(s); snd=[+ab.duration.toFixed(2),+p.toFixed(3)]; }catch(e){ snd=String(e.message||e) } return {sec:+d.toFixed(2), size:[v.videoWidth,v.videoHeight], lit, diff, snd}`);
  const go = async (n, find) => {   // 選位置 → 錄 secs 秒 → 停 → 檢查成品
    const m = await menu(n); say(m.i >= 0, '選單有 ' + n, m.l); if (m.i < 0) return; await shot('rec-menu'); await press('.fa-wrec-pop button:nth-of-type(' + (m.i + 1) + ')');
    await press('.fa-wrec button:nth-of-type(1)'); await sleep(secs * 1000); const lab = (await at('.fa-wrec'))[3]; say(/\d:\d\d 停止/.test(lab), '錄影中的字', lab); await shot('rec-on');
    if (find.during) await find.during(); await press('.fa-wrec button:nth-of-type(1)'); await sleep(1800); const tip = await ev(`const e=document.querySelector('.fa-wrec-pop.tip'); return e&&e.textContent`); log('提示', tip); await shot('rec-done');
    const buf = await find.get(); if (!buf) { say(false, '沒有檔案'); return; } const r = await probe(buf.toString('base64')); say(Number.isFinite(r.sec) && Math.abs(r.sec - secs) < 2.5 && r.lit > 20 && r.diff > 5, '成品 ' + buf.length + ' 位元組', r); };
  const newest = (d) => { const l = fs.existsSync(d) ? fs.readdirSync(d).filter((n) => /\.(webm|mp4)$/.test(n)).sort() : []; return l.length ? fs.readFileSync(d + '/' + l.pop()) : null; };
  await go(/下載/, { get: async () => newest(dir) });
  if (root) await go(/資料夾「rec」/, { get: async () => newest(root[1] + '/wine-recordings') });
  await go(/對話/, { get: async () => { for (let i = 0; i < 40; i++) { const r = await ev(`const a=(window.fa._pendingAttachments||[]).filter(x=>x.status==='done').pop(); if(!a) return null; const f=await window.fa.fileCache.get(a.id); const u=new Uint8Array(await f.blob.arrayBuffer()); let s=''; for(let i=0;i<u.length;i+=32768) s+=String.fromCharCode.apply(null,u.subarray(i,i+32768)); return btoa(s)`); if (r) return Buffer.from(r, 'base64'); await sleep(200); } return null; } });
  // 執行紀錄：選「執行紀錄」→ 錄 secs 秒 → 檔案要有各段，而且遊戲照樣在動
  const k = await menu(/執行紀錄/); say(k.i >= 0, '選單有執行紀錄', ''); await shot('rec-menu2'); await press('.fa-wrec-pop button[data-kind=log]'); await menu(/下載/); await press('.fa-wrec-pop button:nth-of-type(3)');
  const lab0 = (await at('.fa-wrec'))[3]; say(/錄製紀錄/.test(lab0), '按鈕字', lab0); await press('.fa-wrec button:nth-of-type(1)'); await sleep(secs * 1000); say(/停止/.test((await at('.fa-wrec'))[3]), '記錄中', ''); await press('.fa-wrec button:nth-of-type(1)');
  let file = null; for (let i = 0; i < 40 && !file; i++) { await sleep(250); file = fs.readdirSync(dir).find((n) => /\.log\.txt$/.test(n)); } await sleep(500); const t = file ? fs.readFileSync(dir + '/' + file, 'utf8') : ''; const has = ['## 時間花在哪裡', '## 每秒', '## 呼叫排行', '最熱的位置', '## 逐次呼叫'].filter((x) => !t.includes(x));
  say(file && !has.length && t.length > 5000, '執行紀錄 ' + t.length + ' 字', has); log(t.slice(0, 900)); await shot('rec-log');
  log(bad ? '★有 ' + bad + ' 項錯' : '全部通過');
};
