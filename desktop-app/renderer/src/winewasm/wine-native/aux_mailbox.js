"use strict";
/* aux_mailbox.js — guest 音訊緒 aux worker syscall RPC mailbox（SAB + Atomics）。
 * aux 緒 int 0x2e/0x2f：寫請求（vec,num,esp,args）→ notify 主 worker →
 * Atomics.wait 等回覆 status/eip。主 worker 以該緒身分執行 onInt 後回填。
 * 阻塞等待語意：aux 真睡、主緒真跑；pipe 回存才同步，其餘非同步。 */
const SLOTS=64;
function createMailbox(sab){const i32=new Int32Array(sab||new SharedArrayBuffer(SLOTS*4));return{i32,sab:i32.buffer};}
function auxCall(mb,req,timeoutMs){const a=mb.i32;Atomics.store(a,1,req.vec|0);Atomics.store(a,2,req.num|0);Atomics.store(a,3,req.esp|0);
 for(let i=0;i<12;i++)Atomics.store(a,4+i,(req.args&&req.args[i])|0);
 Atomics.store(a,0,1);Atomics.notify(a,0);
 const r=Atomics.wait(a,0,1,timeoutMs||5000);if(r==='timed-out')return{timeout:true};
 return{status:Atomics.load(a,16)>>>0,eip:Atomics.load(a,17)>>>0,halt:!!Atomics.load(a,18)};}
function serveOnce(mb,handler){const a=mb.i32;if(Atomics.load(a,0)!==1)return false;
 const req={vec:Atomics.load(a,1),num:Atomics.load(a,2)>>>0,esp:Atomics.load(a,3)>>>0,args:Array.from({length:12},(_,i)=>Atomics.load(a,4+i)>>>0)};
 const r=handler(req)||{};Atomics.store(a,16,(r.status||0)|0);Atomics.store(a,17,(r.eip||0)|0);Atomics.store(a,18,r.halt?1:0);
 Atomics.store(a,0,2);Atomics.notify(a,0);return true;}
module.exports={createMailbox,auxCall,serveOnce};
