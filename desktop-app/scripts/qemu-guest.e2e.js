// 在 Electron 裡真的開一台：qemu-guest.js 的 IPC → 獨立視窗 → 客體的 shell。不是單元測試，要幾十秒到幾分鐘，也要有系統檔（FA_QEMU_ASSETS 或隔壁的 WebServices）。
// 用法（沒有螢幕時前面加 xvfb-run -a）：electron --no-sandbox scripts/qemu-guest.e2e.js [--guest=desktop] [--clt=<OpenCL 測試程式>] [--py=<test_cuda.py>] [--gpu=swiftshader] [--profile=<資料夾>] [--shot=<png>] [--hib] [--mount] [--disk] [--net] [--smi] [--cudac=<程式>,<程式>] [--force=js|webgpu]
//   --cudac：nvcc 編出來的程式（外掛 tools/qemu/gpu/cuda）。--force：指定計算方式。
//   --clt：外掛 tools/qemu/gpu/test.c 編出來的執行檔（建法見 HANDOFF.qemu.md）。--hib：休眠後還原再跑一個指令。--mount：掛一個資料夾讀寫。--disk：系統變更放虛擬磁碟，關窗重開還在。最後一行 OK 或哪裡不對。
"use strict";
const E = require("electron"), fs = require("fs"), os = require("os"), path = require("path");
const A = Object.fromEntries(process.argv.filter((a) => a.startsWith("--")).map((a) => { const m = /^--([^=]+)=?([^]*)$/.exec(a); return [m[1], m[2] || "1"]; }));
const tmp = A.profile || fs.mkdtempSync(path.join(os.tmpdir(), "fa-qemu-e2e-")); fs.mkdirSync(tmp, { recursive: true }); E.app.setPath("userData", tmp);
if (A.gpu === "swiftshader") for (const [k, v] of [["enable-unsafe-webgpu"], ["enable-unsafe-swiftshader"], ["use-angle", "swiftshader"], ["use-webgpu-adapter", "swiftshader"]]) E.app.commandLine.appendSwitch(k, v || ""); // 不要加 enable-features=Vulkan：Electron 44 在沒有顯示卡的機器會卡在 requestAdapter
const handlers = {}, bad = [], ipc = { handle: (n, f) => { handlers[n] = f; } }, call = (n, a) => handlers["fa:qemu:" + n]({}, a), sleep = (t) => new Promise((r) => setTimeout(r, t)), note = (ok, name, more) => { if (!ok) bad.push(name); console.log((ok ? "ok  " : "BAD ") + name.padEnd(30) + String(more === undefined ? "" : more).replace(/\n/g, " | ").slice(0, ok ? 300 : 1200)); };
const HELP = `window.T=(()=>{const sleep=t=>new Promise(r=>setTimeout(r,t)),m=()=>window.__aiChatQemu&&window.__aiChatQemu(),plain=s=>String(s||'').replace(/\\x1b\\][^\\x07]*\\x07/g,'').replace(/\\x1b\\[[0-9;?]*[ -\\/]*[@-~]/g,'').replace(/\\r/g,''),
 prompt=()=>/[#$] ?$/.test(plain(m().recent)),until=async(f,s,w)=>{const e=Date.now()+s*1e3;while(!await f()){if(Date.now()>e)throw Error('timeout: '+w+' ... '+plain((m()||{}).tail).slice(-500));await sleep(50)}},type=t=>m().pty.master.ldisc.writeFromLower(t);
 return {ready:s=>until(()=>m()&&m().state==='running'&&m().pty&&prompt()&&!m().execBusy&&m().shareMounted===false&&(!m().mounts||m().mounts.started),s,'prompt and network'),
 run:async(c,s)=>{await until(()=>!m().execBusy&&prompt(),60,'free prompt');const x=m();x.tail='';const b=performance.now();type(c+'; echo __R$?__\\n');await until(()=>/__R\\d+__/.test(x.tail),s||60,c);const o=plain(x.tail),i=o.indexOf('__R$?__');return {ms:Math.round(performance.now()-b),code:+/__R(\\d+)__/.exec(o)[1],out:o.slice(o.indexOf('\\n',i)+1).replace(/__R\\d+__[^]*/,'').trim()}},
 put:(n,b)=>{m().module.FS.writeFile('/share/'+n,Uint8Array.from(atob(b),c=>c.charCodeAt(0)));return 1}}})();1`;
E.app.on("window-all-closed", () => {});
E.app.whenReady().then(async () => {
  const limit = setTimeout(() => { console.log("TIMEOUT"); E.app.exit(2); }, (+A.timeout || 420) * 1000);
  const Q = require("../qemu-guest.js").register(ipc, { userDataDir: tmp, electron: E }); let js;
  const run = async (name, c, re, s) => { const r = await js(`T.run(${JSON.stringify(c)},${s || 60})`); note(r.code === 0 && (!re || re.test(r.out)), name, r.ms + " ms  " + r.out); return r; };
  const hook = () => { const w = Q.window().webContents; js = (c) => w.executeJavaScript(c); w.on("console-message", (...a) => { const t = String((a[0] && a[0].message) || a[2] || ""); if (A.log || /abort|RuntimeError|TypeError|pageerror|Uncaught/i.test(t)) console.log("[console] " + t.slice(0, 600)); }); };
  try {
    const none = await call("mount", { what: "mount", text: "" }); note(!none.ok && /先用/.test(none.error), "還沒開就掛載");
    let t = Date.now(); const o = await call("open", { guest: A.guest, args: "swap=1G" }); note(o.ok, "開視窗", o.error); hook(); note(await js("crossOriginIsolated && typeof SharedArrayBuffer === 'function'"), "跨來源隔離");
    await js(HELP); if (A.force) await js(`AiChatQemuGpu.force=${JSON.stringify(A.force)}`); await js("T.ready(300)"); note(true, "開機到可用", Date.now() - t + " ms");
    await run("真的 Linux", "uname -srm; . /etc/os-release; echo $PRETTY_NAME", /x86_64[^]*Debian/); await run("swap", "cat /proc/swaps", /\/dev\/vd/);
    await run("磁碟寫讀", "dd if=/dev/urandom of=/root/a bs=1M count=8 2>/dev/null; sync; cp /root/a /root/b; cmp /root/a /root/b && echo same", /same/);
    const cert = await js("crossOriginIsolated && fetch('/relay',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({url:'http://127.0.0.1/'})}).then(r=>r.status)"); note(cert === 403, "代抓不連本機", cert);
    if (A.clt) { await js(`T.put('clt','${fs.readFileSync(A.clt).toString("base64")}')`); await run("測試程式進客體", "mount -t 9p -o trans=virtio,version=9p2000.L,msize=262144 share0 /mnt/share; cp /mnt/share/clt /tmp/clt && chmod 755 /tmp/clt; umount /mnt/share"); await run("OpenCL", "/tmp/clt", /OK, \d+ checks/, 200); }
    if (A.py) { await js(`T.put('t.py','${fs.readFileSync(A.py).toString("base64")}')`); await run("測試程式進客體", "mount -t 9p -o trans=virtio,version=9p2000.L,msize=262144 share0 /mnt/share; cp /mnt/share/t.py /tmp; umount /mnt/share"); await run("CUDA（Python）", "python3 /tmp/t.py", /OK, \d+ checks/, 200); }
    if (A.net) await run("網路（apt）", "apt-get update 2>&1 | tail -3", /Reading package lists/, 150);
    const l = await call("mount", { what: "mount", text: "" }); note(l.ok && /沒有掛載/.test(l.text), "/run-qemu-mount 列出", l.text || l.error);
    if (A.guest === "desktop") { await js("new Promise((ok,no)=>{const e=Date.now()+180000,i=setInterval(()=>{const c=document.querySelector('.ai-qemu-desktop canvas');if(c&&c.width>=800){const x=document.createElement('canvas');x.width=64;x.height=40;const g=x.getContext('2d');g.drawImage(c,0,0,64,40);const d=new Set(new Uint32Array(g.getImageData(0,0,64,40).data.buffer));if(d.size>12){clearInterval(i);ok(d.size)}}if(Date.now()>e){clearInterval(i);no(Error('no desktop'))}},500)})").then((x) => note(true, "桌面畫面", x + " 種顏色"), (e) => note(false, "桌面畫面", e.message)); await sleep(6000); }
    for (const [i, f] of (A.cudac || "").split(",").filter(Boolean).entries()) { const n = "cu" + i, r = () => `cp /mnt/share/${n} /tmp/ && chmod 755 /tmp/${n}`; await js(`T.put('${n}','${fs.readFileSync(f).toString("base64")}')`); await run("程式進客體", "mount -t 9p -o trans=virtio,version=9p2000.L,msize=262144 share0 /mnt/share; " + r() + "; umount /mnt/share"); const x = await run("編譯好的 CUDA：" + path.basename(f), "/tmp/" + n, /OK, \d+ checks/, 200); console.log("    " + x.out.split("\n").slice(-1)[0]); }
    if (A.smi) console.log((await run("nvidia-smi", "nvidia-smi", /CUDA/i, 60)).out);
    if (A.mount) {
      await js("(async()=>{const r=await navigator.storage.getDirectory(),d=await r.getDirectoryHandle('e2e',{create:true}),w=await (await d.getFileHandle('hello.txt',{create:true})).createWritable();await w.write('from outside');await w.close();await AiChatFapStore.add('測試 資料夾',d,'')})()");
      const r = await call("mount", { what: "mount", text: '"fap:測試 資料夾" at=/mnt/t mode=rw' }); note(r.ok, "/run-qemu-mount", r.text || r.error); await run("讀外面的檔、寫回去", "cat /mnt/t/hello.txt; echo inside > /mnt/t/new.txt; sync", /from outside/);
      const back = await js("(async()=>{const d=await (await navigator.storage.getDirectory()).getDirectoryHandle('e2e');for(let i=0;i<100;i++){try{const t=await (await (await d.getFileHandle('new.txt')).getFile()).text();if(t)return t}catch(e){}await new Promise(r=>setTimeout(r,100))}return ''})()"); note(back === "inside\n", "寫進真實檔案", back); const un = await call("mount", { what: "umount", text: "all" }); note(un.ok, "/run-qemu-umount", un.text || un.error);
    }
    if (A.disk) {
      await js("localStorage.setItem('redmine_ai_chat_qemu_place',JSON.stringify({terminal:{at:'disk',size:'1'}}));1"); Q.window().destroy(); await sleep(800);
      await call("open", { guest: A.guest }); hook(); await js(HELP); await js("T.ready(200)"); await run("寫到虛擬磁碟", "echo kept > /root/kept"); note((await js("FaQemuHost.closing()")).kept, "有虛擬磁碟"); t = Date.now(); const w = Q.window(); w.close(); while (!w.isDestroyed() && Date.now() - t < 40000) await sleep(100); note(w.isDestroyed(), "關窗前存好", Date.now() - t + " ms");
      await call("open", { guest: A.guest }); hook(); await js(HELP); await js("T.ready(200)"); await run("重開還在", "cat /root/kept", /kept/); await js("localStorage.removeItem('redmine_ai_chat_qemu_place')");
    }
    const c = await call("conf"); note(c.ok && await js("!!document.querySelector('.ai-qconf')"), "/run-qemu-conf"); if (A.shot) fs.writeFileSync(A.shot.replace(/\.png$/, "-conf.png"), (await Q.window().capturePage()).toPNG()); await js("document.querySelector('.ai-qconf-x').click()"); await sleep(300);
    if (A.shot) fs.writeFileSync(A.shot, (await Q.window().capturePage()).toPNG());
    if (A.hib) {
      await run("記號", "echo mark > /root/mark"); t = Date.now(); await js("new Promise((ok,no)=>{[...document.querySelectorAll('button')].find(b=>/Hibernate|State/.test(b.textContent)).click();setTimeout(()=>{[...document.querySelectorAll('button')].find(b=>/Hibernate to browser/.test(b.textContent)).click();const e=Date.now()+240000,i=setInterval(()=>{const s=__aiChatQemu().state;if(s==='hibernated'&&JSON.parse(localStorage.getItem('redmine_ai_chat_qemu_states')||'[]').length){clearInterval(i);ok(1)}if(Date.now()>e){clearInterval(i);no(Error('hibernate: '+s))}},300)},500)})"); note(true, "休眠", Date.now() - t + " ms");
      const w = Q.window(); w.destroy(); await sleep(1000); t = Date.now(); note((await call("open", { guest: A.guest, restore: true })).ok, "重開視窗還原"); hook(); await js(HELP); await js("new Promise((ok,no)=>{const e=Date.now()+200000,i=setInterval(()=>{const m=__aiChatQemu();if(m&&m.state==='running'&&m.restored!==undefined||m&&m.state==='running'&&m.recent){clearInterval(i);ok(1)}if(Date.now()>e){clearInterval(i);no(Error('restore'))}},200)})"); await js("__aiChatQemu().pty.master.ldisc.writeFromLower('\\n')"); await js("T.ready(120)"); await run("還原後", "cat /root/mark", /mark/); console.log("    還原 " + (Date.now() - t) + " ms");
    }
    const a = await js("FaQemuHost.closing()"); note(a.running === true && a.kept === !!A.disk, "關窗前知道會丟東西");
  } catch (e) { bad.push(e.message); console.log("ERROR " + ((e && e.stack) || e)); if (A.shot && Q.window() && !Q.window().isDestroyed()) fs.writeFileSync(A.shot, (await Q.window().capturePage()).toPNG()); }
  clearTimeout(limit); console.log(bad.length ? "FAILED: " + bad.join("; ") : "OK"); if (!A.profile) fs.rmSync(tmp, { recursive: true, force: true }); E.app.exit(bad.length ? 1 : 0);
});
