'use strict';
// node capture.js <錄製檔> <輸出> '{"名":{"at":位址,"end":離開位址（省略＝返回處）,"pick":[第幾次呼叫…]}}'
// 擷取：直譯器逐道執行重播，記下指定函式每次呼叫的進入與離開狀態
const P=__dirname+'/../../..',[,,file,out,spec]=process.argv,fs=require('fs'),R=require(P+'/wine-native/call_rec.js'),X=require(P+'/x86_subset.js');
const rec=R.unpack(fs.readFileSync(file));rec.meta.countInstr=false;const T=JSON.parse(spec);// {name:{at,end|null,pick:[..]}}
const p=R.createReplay(X,rec,{verify:false,keepGoing:true,cpu:{}}),cpu=p.cpu,u8=new Uint8Array(cpu.buf),used=rec.meta.ranges;
const store=new Map(),pages=[],crypto=require('crypto');const image=()=>{const l=[];for(const[a,b]of used)for(let q=a>>>12;q<b>>>12;q++){const s=u8.subarray(q*4096,q*4096+4096);let z=true;const w=new Uint32Array(cpu.buf,q*4096,1024);for(let i=0;i<1024;i++)if(w[i]){z=false;break;}if(z)continue;const h=crypto.createHash('md5').update(s).digest('latin1');let i=store.get(h);if(i===undefined){i=pages.length;pages.push(Buffer.from(s));store.set(h,i);}l.push(q,i);}return l;};
const st=()=>{cpu.fpuMirrorOut&&cpu.S[67]!==1&&cpu.fpuMirrorOut();return Array.from(cpu.S.subarray(0,121));};
const cnt={},cases=[],orig=cpu.runSlice;let live=null,n=0;cpu.runSlice=function(eip,b){let left=b;for(;;){
 if(live){if(eip===live.end&&(live.fixed||(cpu.S[4]>>>0)===live.esp)){live.c.out={S:st(),mem:image(),steps:n-live.n0};cases.push(live.c);live=null;}}
 if(!live)for(const k in T){const t=T[k];if(eip===t.at){const i=cnt[k]=(cnt[k]||0)+1;if(t.pick.includes(i)){const esp=cpu.S[4]>>>0;const dv=new DataView(cpu.buf);live={n0:n,fixed:!!t.end,end:t.end||dv.getUint32(esp,true),esp:esp+4,c:{name:k,call:i,at:eip,end:t.end||dv.getUint32(esp,true),in:{S:st(),mem:image()}}};}}}
 const r=orig.call(this,eip,1);n++;if(r.reason!=='budget')return r;eip=r.eip>>>0;if(--left<=0)return r;}};
const r=p.run();console.log('events',r.events,'/',r.total,'steps',n,JSON.stringify(r.mismatch.slice(0,2)),'calls',JSON.stringify(cnt),'cases',cases.map(c=>c.name+'#'+c.call+':'+c.out.steps+' cw='+(c.in.S[c.in.S.length>0?0:0]>>>0).toString(16)).join(' '),'pages',pages.length);
const h=Buffer.from(JSON.stringify({cases,ranges:used,meta:{memBytes:rec.meta.memBytes,cacheEntries:rec.meta.cacheEntries,stackFloor:rec.meta.stackFloor,pageProt:rec.meta.pageProt},prot:Buffer.from(cpu.prot).toString('base64')}));const l=Buffer.alloc(8);l.writeUInt32LE(h.length,0);l.writeUInt32LE(pages.length,4);fs.writeFileSync(out,Buffer.concat([l,h,...pages]));
