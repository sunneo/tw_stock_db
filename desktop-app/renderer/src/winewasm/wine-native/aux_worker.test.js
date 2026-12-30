"use strict";
/* aux_worker.test.js — pending/喚醒表、wsrv current 切換、quiesce、真 aux worker（worker_threads） */
const assert = require("assert");
const { Worker, workerData, isMainThread, parentPort } = require("worker_threads");
const A = require("./aux_worker.js");
const X = require("../x86_subset.js");

if (!isMainThread && workerData && workerData.auxTest) {
  const r = A.runAuxCpu({
    X, memory: { buffer: workerData.sab }, memBytes: workerData.memBytes,
    mailbox: A.createMailbox(workerData.mailboxSab),
    thread: workerData.thread, topOffset: workerData.topOffset, sliceInstr: 200000,
    jit: !!workerData.jit, jitFactory: workerData.jit ? require("../x86_jit.js").makeFactory() : null, jitEnable: workerData.jitEnable || "", threshold: 5,
  });
  parentPort.postMessage(r);
} else {
  (async () => {
    // ---- pending＋喚醒表判定 ----
    {
      const t = A.createPendingTable();
      const e = t.park({ tid: 7, seq: 1, vec: 0x2e, eip: 0x330000, S: new Int32Array(128), name: "NtWaitForSingleObject", waitQ: { buf: [] }, deadline: 1000 });
      assert.throws(() => t.park({ tid: 7 }), /重複停駐/);
      assert.strictEqual(A.decideWake(e, 500), null, "未到期不喚醒（主緒不陪等）");
      e.waitQ.buf.push(...new Array(16).fill(0)); e.waitQ.buf[8] = 3; // signaled=3
      const d = A.decideWake(e, 500);
      assert.strictEqual(d.action, "complete"); assert.strictEqual(d.S[0], 3); assert.strictEqual(d.eip, 0x330002);
      assert.strictEqual(e.waitQ.buf.length, 0, "wake 回覆被消耗");
      const sl = { tid: 8, eip: 0x330000, S: new Int32Array(128), sleepUntil: 900, deadline: 900 };
      assert.strictEqual(A.decideWake(sl, 899), null);
      assert.strictEqual(A.decideWake(sl, 900).S[0], 0, "睡眠到期合成 SUCCESS");
      const dl = { tid: 9, eip: 0x330000, S: new Int32Array(128), deadline: 100 };
      assert.strictEqual(A.decideWake(dl, 100).action, "replay", "期限到重播");
      const nc = { tid: 10, eip: 0x330000, S: new Int32Array(128), name: "NtContinue", waitQ: { buf: new Array(16).fill(0) } };
      assert.strictEqual(A.decideWake(nc, 0).action, "replay", "NtContinue 不合成返回");
      const snap = t.snapshot(); const t2 = A.createPendingTable(); t2.restore(snap);
      assert.strictEqual(t2.get(7).waitQ, e.waitQ, "snapshot 保留 waitQ 身分（存檔物件圖）");
    }
    // ---- wsrv current 分離：切換＋例外還原＋重入拒絕 ----
    {
      const srvMem = new ArrayBuffer(1 << 20);
      const unix = { ctx: { tls: new Map([["a", 1]]), tebValue: 0x1111 }, replyQ: { buf: [1] }, srv: { dv: () => new DataView(srvMem) } };
      unix.srv.dv().setUint32(A.CURRENT_THREAD, 0xAAAA, true);
      const cpu = { S: new Int32Array(128), fpu: { main: 1 }, _mirrorSnap: 1 };
      cpu.S[0] = 0x1111;
      const th = { tid: 7, teb: 0x2222, srvThread: 0xBBBB, S: new Int32Array(128), tls: new Map([["b", 2]]), replyQ: { buf: [2] }, fpu: { aux: 1 } };
      th.S[0] = 0x2222;
      assert.throws(() => A.withAuxContext({ cpu, unix, thread: { ...th, srvThread: 0 } }, () => {}), /srvThread/);
      const boom = new Error("CoopYield"); boom.name = "CoopYield";
      assert.throws(() => A.withAuxContext({ cpu, unix, thread: th }, () => {
        assert.strictEqual(unix.srv.dv().getUint32(A.CURRENT_THREAD, true), 0xBBBB, "current 切到 aux");
        assert.strictEqual(cpu.S[0], 0x2222); assert.strictEqual(unix.ctx.tebValue, 0x2222);
        assert.strictEqual(unix.replyQ, th.replyQ); assert.strictEqual(cpu.fpu.aux, 1);
        assert.throws(() => A.withAuxContext({ cpu, unix, thread: th }, () => {}), /重入/);
        cpu.S[0] = 0x3333; throw boom;
      }), /CoopYield/);
      assert.strictEqual(unix.srv.dv().getUint32(A.CURRENT_THREAD, true), 0xAAAA, "例外後 current 還原主緒");
      assert.strictEqual(cpu.S[0], 0x1111, "主緒 S 還原"); assert.strictEqual(th.S[0], 0x3333, "aux S 收回緒上");
      assert.strictEqual(unix.ctx.tebValue, 0x1111); assert.strictEqual(cpu.fpu.main, 1);
      assert.strictEqual(globalThis.__wineAuxServing, false);
    }
    // ---- manager：阻塞 syscall 停駐、主緒非阻塞、wake 完成、quiesce 可存 ----
    {
      const srvMem = new ArrayBuffer(1 << 20);
      const unix = { ctx: { tls: new Map(), tebValue: 0x1111 }, replyQ: { buf: [] }, srv: { dv: () => new DataView(srvMem) } };
      const cpu = { S: new Int32Array(128), fpu: null, stopPoint: null };
      let calls = 0;
      const mgr = A.createAuxManager({
        cpu, unix, haltEip: 0xdead, trapEip: 0x330000, now: () => 1000,
        onInt: () => { calls++; if (calls === 1) { globalThis.__coopTrap.name = "NtWaitForSingleObject"; const e = new Error("y"); e.name = "CoopYield"; throw e; } return 0x330002; },
        spawn: () => ({ terminate() {} }),
      });
      const th = { tid: 7, teb: 0x2222, srvThread: 0xBBBB, waitQ: { buf: [] }, S: new Int32Array(128), eip: 0x330000, state: "runnable", tls: new Map(), replyQ: { buf: [] } };
      assert.strictEqual(mgr.maybeHandoff({ tid: 8 }, null, 0), false, "條件不齊不交接");
      assert.strictEqual(mgr.maybeHandoff(th, null, 0), true); assert.strictEqual(th.state, "aux");
      const mb = mgr.aux.mailbox;
      A.writeRegs(mb, th.S); mb.i32[A.MB.VEC] = 0x2e; mb.i32[A.MB.EIP] = 0x330002; mb.i32[A.MB.STATE] = A.MB_STATE.REQ;
      assert.strictEqual(mgr.poll(), true, "第一輪停駐");
      assert.strictEqual(A.mbState(mb), A.MB_STATE.PENDING);
      assert.strictEqual(mgr.poll(), false, "pending 期間 poll 立刻返回（非阻塞）");
      assert.strictEqual(mgr.saveBlocked(), null, "pending 停駐即是可存檔點");
      assert.strictEqual(th.pendingYield, true);
      mgr.resume();
      th.waitQ.buf.push(...new Array(16).fill(0)); th.waitQ.buf[8] = 5;
      assert.strictEqual(mgr.poll(), true, "wake 到達完成請求");
      assert.strictEqual(A.mbState(mb), A.MB_STATE.DONE);
      assert.strictEqual(A.readRegs(mb)[0], 5, "eax=signaled");
      assert.strictEqual(mb.i32[A.MB.EIP] >>> 0, 0x330002);
      assert.strictEqual(calls, 1, "wake 合成返回不重播 syscall");
      // 讀檔降級：aux 緒回 coop、pending 快照保留
      const snap = mgr.snapshot(); assert.strictEqual(snap.tid, 7);
      mgr.restore({ tid: 7, pending: [{ tid: 7, seq: 2, vec: 0x2e, eip: 0x330000, S: new Int32Array(128), name: "NtWaitForSingleObject", waitQ: th.waitQ }] }, [th]);
      assert.strictEqual(th.state, "runnable"); assert.strictEqual(th.pendingYield, true); assert.strictEqual(mgr.aux, null);
    }
    // ---- topOffset 重疊防護（x86_subset）----
    {
      const mem = new WebAssembly.Memory({ initial: 64, maximum: 64, shared: true });
      const main = new X.X86Cpu({ memory: mem, memBytes: 64 * 65536 });
      assert.throws(() => new X.X86Cpu({ memory: mem, memBytes: 64 * 65536, sharedProt: true, topOffset: 512 }), /topOffset/);
      const aux = new X.X86Cpu({ memory: mem, memBytes: 64 * 65536, sharedProt: true, topOffset: A.auxTopOffset(main.cacheEntries, X.STATE_BYTES) });
      assert.ok(aux.stateBase + X.STATE_BYTES <= main.cacheBase, "aux state 整段在主 cache 之下");
      assert.ok(aux.cacheBase < aux.stateBase);
      main.S[0] = 0x1234; aux.S[0] = 0x5678;
      assert.strictEqual(main.S[0], 0x1234, "雙 CPU S 互不覆寫");
    }
    // ---- 真 aux worker：共享 RAM 跑 guest、syscall 代理、pending 睡眠、quiesce 停駐 ----
    {
      const memBytes = 64 * 65536;
      const memory = new WebAssembly.Memory({ initial: 64, maximum: 64, shared: true });
      const main = new X.X86Cpu({ memory, memBytes });
      const u8 = new Uint8Array(memory.buffer), dv = new DataView(memory.buffer);
      // 0x1000: inc dword [0x2000]; int 0x2e; jmp 0x1000
      u8.set([0xff, 0x05, 0x00, 0x20, 0x00, 0x00, 0xcd, 0x2e, 0xe9, 0xf3, 0xff, 0xff, 0xff], 0x1000);
      const srvMem = new ArrayBuffer(1 << 20);
      const unix = { ctx: { tls: new Map(), tebValue: 0x1111 }, replyQ: { buf: [] }, srv: { dv: () => new DataView(srvMem) } };
      let calls = 0, worker = null;
      const mgr = A.createAuxManager({
        cpu: main, unix, haltEip: X.HALT, trapEip: 0x1006,
        onInt: () => {
          calls++;
          if (calls === 1) { const e = new Error("y"); e.name = "CoopYield"; e.sleepMs = 60; throw e; }
          if (calls >= 3) return X.HALT;
          return 0x1008;
        },
        spawn: (spec) => {
          worker = new Worker(__filename, { workerData: { auxTest: true, sab: memory.buffer, memBytes, mailboxSab: spec.mailboxSab, thread: spec.thread, topOffset: spec.topOffset } });
          return { terminate: () => worker.terminate() };
        },
      });
      const S = new Int32Array(128); S[4] = 0x8000; S[20] = 0x9000;
      const th = { tid: 42, teb: 0x9000, srvThread: 0xBBBB, waitQ: { buf: [] }, S, eip: 0x1000, state: "runnable", tls: new Map(), replyQ: { buf: [] } };
      assert.strictEqual(mgr.maybeHandoff(th, memory, memBytes), true);
      const done = new Promise((res, rej) => { worker.on("message", res); worker.on("error", rej); });
      const t0 = Date.now();
      while (Date.now() - t0 < 8000) { mgr.poll(); if (!mgr.aux) break; await new Promise((r) => setTimeout(r, 2)); }
      const r = await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error("aux worker 逾時")), 3000))]);
      assert.strictEqual(dv.getUint32(0x2000, true), 3, "aux guest 在共享 RAM 跑了 3 圈");
      assert.strictEqual(calls, 3); assert.strictEqual(mgr.stats.parked, 1, "第一次 syscall 停駐 pending");
      assert.strictEqual(mgr.stats.wakes, 1, "睡眠到期喚醒");
      assert.strictEqual(th.state, "done");
      await worker.terminate();
    }
    {
      // quiesce：無 syscall 的 guest 迴圈在切片邊界停駐、計數凍結、resume 後續跑
      const memBytes = 64 * 65536;
      const memory = new WebAssembly.Memory({ initial: 64, maximum: 64, shared: true });
      const main = new X.X86Cpu({ memory, memBytes });
      const u8 = new Uint8Array(memory.buffer), dv = new DataView(memory.buffer);
      u8.set([0xff, 0x05, 0x00, 0x20, 0x00, 0x00, 0xeb, 0xf8], 0x1000); // inc [0x2000]; jmp 0x1000
      const srvMem = new ArrayBuffer(1 << 20);
      const unix = { ctx: { tls: new Map(), tebValue: 0x1111 }, replyQ: { buf: [] }, srv: { dv: () => new DataView(srvMem) } };
      let worker = null;
      const mgr = A.createAuxManager({
        cpu: main, unix, haltEip: X.HALT, trapEip: 0x330000, onInt: () => X.HALT,
        spawn: (spec) => { worker = new Worker(__filename, { workerData: { auxTest: true, sab: memory.buffer, memBytes, mailboxSab: spec.mailboxSab, thread: spec.thread, topOffset: spec.topOffset } }); return { terminate: () => worker.terminate() }; },
      });
      const S = new Int32Array(128); S[4] = 0x8000; S[20] = 0x9000;
      const th = { tid: 43, teb: 0x9000, srvThread: 0xBBBB, waitQ: { buf: [] }, S, eip: 0x1000, state: "runnable", tls: new Map(), replyQ: { buf: [] } };
      assert.strictEqual(mgr.maybeHandoff(th, memory, memBytes), true);
      while (dv.getUint32(0x2000, true) < 1000) await new Promise((r) => setTimeout(r, 1));
      let blocked = "x";
      for (let i = 0; i < 200 && blocked; i++) { blocked = mgr.saveBlocked(); if (blocked) await new Promise((r) => setTimeout(r, 2)); }
      assert.strictEqual(blocked, null, "quiesce 停駐完成可存檔");
      const frozen = dv.getUint32(0x2000, true);
      await new Promise((r) => setTimeout(r, 60));
      assert.strictEqual(dv.getUint32(0x2000, true), frozen, "停駐期間 guest 計數凍結");
      assert.strictEqual(th.eip, 0x1000, "停駐 eip 同步回緒上");
      mgr.resume();
      const t0 = Date.now();
      while (dv.getUint32(0x2000, true) <= frozen && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 1));
      assert.ok(dv.getUint32(0x2000, true) > frozen, "resume 後續跑");
      mgr.stop();
      await worker.terminate();
    }
    // ---- spawn 宿主失敗降回 coop／aux 死亡標 error ----
    {
      const srvMem = new ArrayBuffer(1 << 20);
      const unix = { ctx: { tls: new Map(), tebValue: 0x1111 }, replyQ: { buf: [] }, srv: { dv: () => new DataView(srvMem) } };
      const cpu = { S: new Int32Array(128), fpu: null, stopPoint: null };
      const mgr = A.createAuxManager({ cpu, unix, haltEip: 0xdead, trapEip: 0x330000, onInt: () => 0x330002, spawn: () => ({ terminate() {} }) });
      const th = { tid: 51, teb: 0x2222, srvThread: 0xBBBB, waitQ: { buf: [] }, S: new Int32Array(128), eip: 0x330000, state: "runnable", tls: new Map(), replyQ: { buf: [] } };
      assert.strictEqual(mgr.maybeHandoff(th, null, 0), true); assert.strictEqual(th.state, "aux");
      assert.strictEqual(mgr.failHandoff(999, "x"), false, "tid 不符不動");
      assert.strictEqual(mgr.failHandoff(51, "Worker 建不起來"), true);
      assert.strictEqual(th.state, "runnable", "spawn 失敗降回 coop 不擱淺"); assert.strictEqual(mgr.aux, null);
      assert.strictEqual(mgr.maybeHandoff(th, null, 0), false, "失敗過的緒不再重試 spawn");
      const th2 = { tid: 52, teb: 0x2222, srvThread: 0xBBBB, waitQ: { buf: [] }, S: new Int32Array(128), eip: 0x330000, state: "runnable", tls: new Map(), replyQ: { buf: [] } };
      assert.strictEqual(mgr.maybeHandoff(th2, null, 0), true);
      assert.strictEqual(mgr.auxDied(52, "boom"), true);
      assert.strictEqual(th2.state, "error", "aux 跑起來後死亡標 error，不假裝降回 coop"); assert.strictEqual(mgr.aux, null);
    }
    // ---- aux JIT：真 worker 帶 jitFactory 跑熱迴圈 ----
    {
      const memBytes = 64 * 65536;
      const memory = new WebAssembly.Memory({ initial: 64, maximum: 64, shared: true });
      const main = new X.X86Cpu({ memory, memBytes });
      const u8 = new Uint8Array(memory.buffer), dv = new DataView(memory.buffer);
      u8.set([0xff, 0x05, 0x00, 0x20, 0x00, 0x00, 0xeb, 0xf8], 0x1000); // inc [0x2000]; jmp 0x1000
      const srvMem = new ArrayBuffer(1 << 20);
      const unix = { ctx: { tls: new Map(), tebValue: 0x1111 }, replyQ: { buf: [] }, srv: { dv: () => new DataView(srvMem) } };
      let worker = null;
      const mgr = A.createAuxManager({
        cpu: main, unix, haltEip: X.HALT, trapEip: 0x330000, onInt: () => X.HALT,
        spawn: (spec) => { worker = new Worker(__filename, { workerData: { auxTest: true, jit: true, jitEnable: "tiered,regpromo,lazyflags", sab: memory.buffer, memBytes, mailboxSab: spec.mailboxSab, thread: spec.thread, topOffset: spec.topOffset } }); return { terminate: () => worker.terminate() }; },
      });
      const S = new Int32Array(128); S[4] = 0x8000; S[20] = 0x9000;
      const th = { tid: 53, teb: 0x9000, srvThread: 0xBBBB, waitQ: { buf: [] }, S, eip: 0x1000, state: "runnable", tls: new Map(), replyQ: { buf: [] } };
      assert.strictEqual(mgr.maybeHandoff(th, memory, memBytes), true);
      const t0 = Date.now();
      while (dv.getUint32(0x2000, true) < 100000 && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 2));
      assert.ok(dv.getUint32(0x2000, true) >= 100000, "aux JIT 熱迴圈有前進 count=" + dv.getUint32(0x2000, true));
      mgr.stop(); await worker.terminate();
    }
    console.log("aux_worker.test.js OK");
  })().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; });
}

{
  const { publishAudio, audioExcessMs, createMailbox } = require('./aux_worker.js');
  const mb = createMailbox();
  assert.strictEqual(audioExcessMs(mb), 0);                       // 沒寫過：不調節
  publishAudio(mb, 500, 80); const t = Date.now();
  assert.ok(audioExcessMs(mb, t) > 350 && audioExcessMs(mb, t) <= 420);
  assert.strictEqual(audioExcessMs(mb, t + 1000), 0);             // 播掉之後恢復全速
  console.log('audio governor OK');
}
