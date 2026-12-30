"use strict";
const assert=require("assert");
const {createMailbox,auxCall,serveOnce}=require("./aux_mailbox.js");
const mb=createMailbox();
// 同緒模擬：先 serve 不行（無請求），用手動填請求驗 serveOnce，再驗 timeout
assert.strictEqual(serveOnce(mb,()=>({})),false);
mb.i32[1]=0x2e;mb.i32[2]=0x123;mb.i32[3]=0x27f000;mb.i32[4]=0xffffffff;mb.i32[0]=1;
assert.strictEqual(serveOnce(mb,(req)=>{assert.strictEqual(req.num,0x123);assert.strictEqual(req.args[0],0xffffffff);return{status:0,eip:0x330002};}),true);
assert.strictEqual(mb.i32[0],2);assert.strictEqual(mb.i32[17],0x330002);
console.log("aux_mailbox.test.js OK");
