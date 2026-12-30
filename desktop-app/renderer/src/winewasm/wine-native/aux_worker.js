"use strict";
/* aux_worker.js — guest 輔助緒（音訊緒）搬到 aux worker 的骨架。
 *
 * 分工（切點 m0_run.js coop 緒 init 完成、th.S/eip/teb/srvThread/waitQ 都齊之後）：
 *   aux worker：只跑 x86 CPU（自己的 X86Cpu，topOffset 分離頂端區、sharedProt 共用權限表）
 *               ＋共享 guest memory。int 0x2e/0x2f 不在 aux 執行，經 mailbox 代理回主 worker。
 *   主 worker：以該緒身分執行 onInt（wsrv current／TLS／replyQ／TEB／cpu.S／fpu 全部切換，
 *               finally 還原主緒），所以 unix/wsrv 宿主狀態仍只有一份、只在主 worker 碰。
 *
 * 阻塞等待非阻塞：handler 丟 CoopYield（pipe/select 等待）時不讓主緒陪等——
 *   請求停進 pending＋喚醒表，mailbox 進 PENDING，aux 在 Atomics.wait 真睡；
 *   主緒立刻返回繼續跑主客體緒，之後 poll() 看 waitQ 有 wake 回覆／睡眠到期／
 *   重播期限到，才合成返回或重播 syscall 並回填 mailbox 喚醒 aux。
 *   反過來主緒阻塞在 pipe/select 等待迴圈時，coop hook 會呼叫 poll()，
 *   aux 的 syscall 不必等主客體緒醒來才被服務。
 *
 * 存檔 quiesce：requestQuiesce 後 aux 在切片邊界停駐（寫回 regs/eip 後睡），
 *   或正停在 pending syscall（trap 快照已在喚醒表）——兩者都是可存檔點；
 *   saveBlocked() 在停駐完成前回原因，state_slots 的重試迴圈會等它。
 *   讀檔後 aux 失效（記憶體已被換掉）：invalidateAfterLoad 把緒降回 coop runnable，
 *   由協作排程器接著跑，不假裝舊 aux 還能續跑。
 *
 * spawn 居中：主 worker 沒有自己的 blob URL 可開 sibling worker，由宿主頁面
 *   （floating-assistant.js）收到 {type:'aux_spawn'} 後用同一份 FA_WINE_CONSOLE_SRC
 *   開 aux worker 並送 {type:'aux_run'}（build_web_runtime 路由到 worker_entry.runAux）；
 *   m0_run 只接受 opts.auxSpawn 注入，沒有注入就維持 coop，行為與舊版相同。
 *   還沒接的：只一條 aux 緒、TerminateThread 對 aux 緒未接（主緒終止 aux 緒時
 *   伺服端狀態照舊，aux 仍跑到 halt/stop 為止）。見 createAuxManager 的 spawn 契約。
 */

// mailbox 佈局（Int32 格）：header 16 格 + regs 快照 128 格（STATE_BYTES/4）
const MB = { STATE: 0, SEQ: 1, TID: 2, VEC: 3, EIP: 4, HALT: 5, ERR: 6, CONTROL: 7, GEN: 8, HEART: 9, WAKE: 10, AHEAD: 11, STAMP: 12, TARGET: 13, THROTTLED: 14, REGS: 16, REGS_N: 128, SLOTS: 160 };
const MB_STATE = { IDLE: 0, REQ: 1, PENDING: 2, DONE: 3, ERROR: 4, QUIESCED: 5, EXITED: 6 };
const MB_CONTROL = { RUN: 0, QUIESCE: 1, STOP: 2 };
const CURRENT_THREAD = 127648; // wsrv.wasm current 全域位址（wsrv_host.js 同名常數；unix_host/m0_run 切緒也用它）

function createMailbox(sab) {
  const i32 = new Int32Array(sab || new SharedArrayBuffer(MB.SLOTS * 4));
  if (i32.length < MB.SLOTS) throw new Error('aux mailbox 太小：' + i32.length + ' 格');
  return { i32, sab: i32.buffer };
}
const mbState = (mb) => Atomics.load(mb.i32, MB.STATE);
function mbSetState(mb, s) { Atomics.store(mb.i32, MB.STATE, s); Atomics.notify(mb.i32, MB.STATE); }
function writeRegs(mb, S) { for (let i = 0; i < MB.REGS_N; i++) Atomics.store(mb.i32, MB.REGS + i, (S && S[i]) | 0); }
function readRegs(mb) { const S = new Int32Array(MB.REGS_N); for (let i = 0; i < MB.REGS_N; i++) S[i] = Atomics.load(mb.i32, MB.REGS + i); return S; }

/* aux 端：送一筆 syscall 請求並真睡等回覆。timeoutMs>0 時逾時回 {timeout:true}，
 * 但請求仍佔著 mailbox——呼叫端不可重用 mailbox 送下一筆（舊 aux_mailbox 的競態），
 * 只能等主端回填或由主端 stop 完成它。預設無限等（分段睡，STOP 控制可由主端回填 halt 喚醒）。 */
function auxCall(mb, req, timeoutMs) {
  const a = mb.i32, st = mbState(mb);
  if (st !== MB_STATE.IDLE && st !== MB_STATE.DONE) throw new Error('aux mailbox 忙碌（state=' + st + '），不可重入送請求');
  writeRegs(mb, req.S);
  Atomics.store(a, MB.TID, req.tid | 0);
  Atomics.store(a, MB.VEC, req.vec | 0);
  Atomics.store(a, MB.EIP, req.eip | 0);
  Atomics.store(a, MB.HALT, 0); Atomics.store(a, MB.ERR, 0);
  const seq = Atomics.add(a, MB.SEQ, 1) + 1;
  mbSetState(mb, MB_STATE.REQ);
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : Infinity;
  for (;;) {
    const cur = mbState(mb);
    if (cur === MB_STATE.DONE || cur === MB_STATE.ERROR) break;
    const left = deadline - Date.now();
    if (left <= 0) return { timeout: true, seq };
    Atomics.wait(a, MB.STATE, cur, Math.min(left, 1000));
  }
  const out = { seq, eip: Atomics.load(a, MB.EIP) >>> 0, halt: !!Atomics.load(a, MB.HALT), S: readRegs(mb), error: mbState(mb) === MB_STATE.ERROR, err: Atomics.load(a, MB.ERR) };
  mbSetState(mb, MB_STATE.IDLE);
  return out;
}

/* 主端回填一筆已完成請求並喚醒 aux。 */
function completeMailbox(mb, r) {
  writeRegs(mb, r.S);
  Atomics.store(mb.i32, MB.EIP, (r.eip || 0) | 0);
  Atomics.store(mb.i32, MB.HALT, r.halt ? 1 : 0);
  Atomics.store(mb.i32, MB.ERR, r.err | 0);
  mbSetState(mb, r.error ? MB_STATE.ERROR : MB_STATE.DONE);
}

/* pending＋喚醒表：一條緒同時只會有一筆未完 syscall（aux 真睡在 mailbox 上）。
 * entry：{ tid, seq, vec, eip(trap), S(trap 快照), name, waitQ, sleepUntil, deadline, timed, woken }
 * waitQ 是 unix_host 的 wake_up_reply 落點佇列物件（{buf:[]}）；存檔時靠物件圖保留身分。 */
function createPendingTable() {
  const byTid = new Map();
  return {
    park(entry) {
      if (byTid.has(entry.tid)) throw new Error('aux pending 重複停駐 tid=' + entry.tid);
      byTid.set(entry.tid, entry); return entry;
    },
    get: (tid) => byTid.get(tid) || null,
    remove: (tid) => byTid.delete(tid),
    wake(tid, reason) { const e = byTid.get(tid); if (!e) return false; e.woken = reason || 'wake'; return true; },
    size: () => byTid.size,
    entries: () => [...byTid.values()],
    clear: () => byTid.clear(),
    snapshot: () => [...byTid.values()].map((e) => ({ tid: e.tid, seq: e.seq, vec: e.vec, eip: e.eip, S: e.S, name: e.name || null, waitQ: e.waitQ || null, sleepUntil: e.sleepUntil || 0, deadline: e.deadline || 0, timed: !!e.timed })),
    restore(list) { byTid.clear(); for (const e of list || []) byTid.set(e.tid, Object.assign({}, e)); },
  };
}

/* 喚醒判定（與 coop 排程器同一套語意，m0_run.js pendingYield 處理）：
 *  - waitQ 已有 16B wake_up_reply：事件已被消耗，合成返回 eax=signaled、eip=trap+2；
 *    NtContinue 例外（不返回，重播才對）。
 *  - 純睡眠到期：合成 STATUS_SUCCESS 返回，不重播。
 *  - 重播期限到／被明確 wake：重播 syscall（伺服端逾時回覆應已在路上）。
 *  - 都還沒：null（繼續停駐，主緒不陪等）。 */
function decideWake(entry, now) {
  if (entry.waitQ && entry.waitQ.buf && entry.waitQ.buf.length >= 16) {
    const wb = entry.waitQ.buf.splice(0, 16);
    const signaled = (wb[8] | (wb[9] << 8) | (wb[10] << 16) | (wb[11] << 24)) | 0;
    if (entry.name === 'NtContinue') return { action: 'replay', why: 'wake-continue' };
    const S = Int32Array.from(entry.S); S[0] = signaled;
    return { action: 'complete', why: 'wake', S, eip: (entry.eip + 2) >>> 0, halt: false };
  }
  if (entry.sleepUntil && now >= entry.sleepUntil) {
    const S = Int32Array.from(entry.S); S[0] = 0;
    return { action: 'complete', why: 'sleep', S, eip: (entry.eip + 2) >>> 0, halt: false };
  }
  if (entry.woken) return { action: 'replay', why: entry.woken };
  if (entry.deadline && now >= entry.deadline) return { action: 'replay', why: 'deadline' };
  return null;
}

/* wsrv current 分離＋緒 context 切換：主端以 aux 緒身分執行 fn，
 * 切換 cpu.S／fpu／unix TLS／replyQ／TEB／wsrv current／coop 全域旗標，
 * 無論 fn 丟什麼都還原主緒（handler 丟 CoopYield/CoopExit 是正常路徑）。
 * thread 必須已有 srvThread（wsrv thread struct 指標），沒有就拒絕——
 * 在主緒 current 下替 aux 跑 syscall 會把等待記在主緒名下、喚醒全錯位。 */
function withAuxContext(ctx, fn) {
  const { cpu, unix, thread } = ctx;
  const currentAddr = ctx.currentAddr === undefined ? CURRENT_THREAD : ctx.currentAddr;
  if (!thread.srvThread) throw new Error('aux 緒缺 srvThread，拒絕在主緒 wsrv current 下代跑 syscall');
  if (globalThis.__wineAuxServing) throw new Error('aux syscall 代跑重入（handler 內又進了 aux 服務）');
  const g = globalThis;
  const saved = {
    S: Int32Array.from(cpu.S), fpu: cpu.fpu || null,
    tls: unix.ctx.tls, replyQ: unix.replyQ, teb: unix.ctx.tebValue,
    current: unix.srv.dv().getUint32(currentAddr, true),
    coopRunning: g.__wineCoopRunning, coopTrap: g.__coopTrap, sliceStart: g.__wineCoopSliceStart,
  };
  g.__wineAuxServing = true;
  try {
    cpu.S.set(thread.S); cpu.fpu = thread.fpu || null; cpu._mirrorSnap = null;
    unix.ctx.tls = new Map(thread.tls || []); unix.replyQ = thread.replyQ || saved.replyQ; unix.ctx.tebValue = thread.teb;
    unix.srv.dv().setUint32(currentAddr, thread.srvThread, true);
    g.__wineCoopRunning = true; g.__wineCoopSliceStart = Date.now(); g.__coopTrap = null;
    return fn();
  } finally {
    thread.S = Int32Array.from(cpu.S); thread.fpu = cpu.fpu || null;
    thread.coopTrap = g.__coopTrap;   // CoopYield 的 trap 快照要在還原全域前收下，serveRequest 的 catch 才拿得到
    thread.tls = new Map(unix.ctx.tls); thread.replyQ = unix.replyQ;
    cpu.S.set(saved.S); cpu.fpu = saved.fpu; cpu._mirrorSnap = null;
    unix.ctx.tls = saved.tls; unix.replyQ = saved.replyQ; unix.ctx.tebValue = saved.teb;
    unix.srv.dv().setUint32(currentAddr, saved.current, true);
    g.__wineCoopRunning = saved.coopRunning; g.__coopTrap = saved.coopTrap; g.__wineCoopSliceStart = saved.sliceStart;
    g.__wineAuxServing = false;
  }
}

/* aux CPU 頂端區偏移：主 CPU 頂端是 [cache][state][prot]，aux 的 [cache][state]
 * 必須整段落在主 cache 之下，topOffset 至少 STATE_BYTES + cacheEntries*8。 */
function auxTopOffset(cacheEntries, stateBytes) {
  return (stateBytes || 512) + (cacheEntries || 2048) * 8;
}

/* 下游聲音存量超過目標幾毫秒。主端寫 AHEAD（寫入當時的存量）與 STAMP（寫入時刻），這裡扣掉經過時間；沒寫過＝0。 */
function publishAudio(mb, aheadMs, targetMs) {
  Atomics.store(mb.i32, MB.TARGET, targetMs | 0); Atomics.store(mb.i32, MB.STAMP, Date.now() | 0); Atomics.store(mb.i32, MB.AHEAD, Math.max(0, aheadMs) | 0);
}
function audioExcessMs(mb, now) {
  const target = Atomics.load(mb.i32, MB.TARGET); if (!target) return 0;
  const left = Atomics.load(mb.i32, MB.AHEAD) - ((((now === undefined ? Date.now() : now) | 0) - Atomics.load(mb.i32, MB.STAMP)) | 0);
  return Math.max(0, left - target);
}

/* aux worker 本體：只跑 x86 CPU＋共享 guest memory，syscall 經 mailbox 代理。
 * opts：{ X, memory, memBytes, mailbox, thread:{tid,teb,eip,S}, topOffset,
 *         jit, jitFactory, jitEnable, sliceInstr, onEvent }
 * 回 { reason:'halt'|'exit'|'error'|'stopped', eip, error? }。quiesce 在切片邊界停駐。 */
function runAuxCpu(opts) {
  const mb = opts.mailbox, th = opts.thread;
  const cpu = new opts.X.X86Cpu({
    memory: opts.memory, memBytes: opts.memBytes, sharedProt: true,
    topOffset: opts.topOffset || auxTopOffset(opts.cacheEntries, opts.X.STATE_BYTES),
    cacheEntries: opts.cacheEntries, jit: !!opts.jit, jitFactory: opts.jitFactory || null,
    jitEnable: opts.jitEnable || '', threshold: opts.threshold || 50,
    onInt: (vec, c) => {
      if (c.fpuMirrorOut) c.fpuMirrorOut(); // fpu 物件狀態先鏡回 S 快照，主端才看得到完整暫存器
      const r = auxCall(mb, { tid: th.tid, vec, eip: c.trapEip >>> 0, S: c.S });
      if (r.timeout) throw new Error('aux syscall mailbox 逾時 seq=' + r.seq);
      c.S.set(r.S); c.fpu = null; c._mirrorSnap = null;
      if (r.error) { const e = new Error('aux syscall 代跑失敗 err=' + r.err); e.name = 'AuxSyscallError'; throw e; }
      return r.halt ? opts.X.HALT : r.eip;
    },
  });
  cpu.S.set(th.S); cpu.S[20] = th.teb;
  let eip = th.eip >>> 0;
  const sliceInstr = opts.sliceInstr || 300000;
  for (;;) {
    const control = Atomics.load(mb.i32, MB.CONTROL);
    if (control === MB_CONTROL.STOP) { mbSetState(mb, MB_STATE.EXITED); return { reason: 'stopped', eip }; }
    if (control === MB_CONTROL.QUIESCE) {
      if (cpu.fpuMirrorOut) cpu.fpuMirrorOut();
      writeRegs(mb, cpu.S);
      Atomics.store(mb.i32, MB.EIP, eip | 0);
      Atomics.store(mb.i32, MB.TID, th.tid | 0);
      const gen = Atomics.load(mb.i32, MB.GEN);
      mbSetState(mb, MB_STATE.QUIESCED);
      while (Atomics.load(mb.i32, MB.CONTROL) === MB_CONTROL.QUIESCE && Atomics.load(mb.i32, MB.GEN) === gen)
        Atomics.wait(mb.i32, MB.GEN, gen, 1000);
      if (Atomics.load(mb.i32, MB.CONTROL) === MB_CONTROL.STOP) { mbSetState(mb, MB_STATE.EXITED); return { reason: 'stopped', eip }; }
      // resume：主端可能已改 regs/eip（讀檔降級不走這裡；一般 resume 不改）
      cpu.S.set(readRegs(mb)); cpu.fpu = null; cpu._mirrorSnap = null;
      eip = Atomics.load(mb.i32, MB.EIP) >>> 0;
      mbSetState(mb, MB_STATE.IDLE);
      continue;
    }
    // 延遲緩衝調節：下游存量超過目標就睡，不足才跑——輪詢播放位置的音訊緒不再全速空轉，產出也有上限
    const over = audioExcessMs(mb);
    if (over > 0) { Atomics.add(mb.i32, MB.THROTTLED, 1); Atomics.wait(mb.i32, MB.GEN, Atomics.load(mb.i32, MB.GEN), Math.min(20, over)); continue; }
    Atomics.add(mb.i32, MB.HEART, 1);
    let r;
    try { r = cpu.runSlice(eip, sliceInstr); }
    catch (e) {
      mbSetState(mb, MB_STATE.EXITED);
      return { reason: e && e.name === 'AuxSyscallError' ? 'exit' : 'error', eip: (e && e.guestEip !== undefined ? e.guestEip : eip) >>> 0, error: String((e && e.message) || e) };
    }
    eip = r.eip >>> 0;
    if (r.reason === 'halt') { mbSetState(mb, MB_STATE.EXITED); return { reason: 'halt', eip }; }
    if (r.reason === 'stopped') { mbSetState(mb, MB_STATE.EXITED); return { reason: 'stopped', eip }; }
  }
}

/* 主端管理器：一條 aux 緒（第一條交接成功的 guest 緒；其餘維持 coop）。
 * opts：{ cpu, unix, onInt, haltEip, spawn, now, log, onExit, retryMs, timedRetryMs }
 * spawn 契約：spawn({ memory, mailboxSab, memBytes, topOffset, thread:{tid,teb,eip,S} })
 *   → { terminate?() }；spawn 丟錯或回 falsy＝交接失敗，緒維持 coop（不擱淺）。
 * onExit(thread)：aux 緒結束（halt/CoopExit/錯誤）時由 m0 做 reap／合成喚醒。 */
function createAuxManager(opts) {
  const now = opts.now || (() => Date.now());
  const log = opts.log || (() => {});
  const table = createPendingTable();
  let aux = null; // { thread, mailbox, handle, quiesceForSave }
  const failedTids = new Set(); // spawn 失敗的緒不再每輪重試（維持 coop）
  const stats = { handoffs: 0, served: 0, parked: 0, wakes: 0, replays: 0, errors: 0 };

  function serveRequest(req) {
    const th = aux.thread;
    th.S = Int32Array.from(req.S);
    try {
      const eip = withAuxContext({ cpu: opts.cpu, unix: opts.unix, thread: th }, () => {
        globalThis.__coopTrap = { S: Int32Array.from(req.S), eip: req.vec === 0x2f ? (opts.ucallEip !== undefined ? opts.ucallEip : req.eip) : (opts.trapEip !== undefined ? opts.trapEip : req.eip) };
        return opts.onInt(req.vec, opts.cpu) >>> 0;
      });
      stats.served++;
      if (opts.audioAheadMs) publishAudio(aux.mailbox, opts.audioAheadMs(), opts.audioTargetMs);
      return { eip, halt: eip === opts.haltEip, S: th.S };
    } catch (e) {
      if (e && e.name === 'CoopYield') {
        const trap = th.coopTrap || { S: req.S, eip: req.vec === 0x2f ? (opts.ucallEip !== undefined ? opts.ucallEip : req.eip) : (opts.trapEip !== undefined ? opts.trapEip : req.eip) };
        const entry = {
          tid: th.tid, seq: req.seq, vec: req.vec, eip: trap.eip >>> 0,
          S: Int32Array.from(trap.S), name: trap.name || null, waitQ: th.waitQ || null,
          sleepUntil: e.sleepMs !== undefined ? now() + e.sleepMs : 0,
          timed: !!e.timed,
          deadline: e.sleepMs !== undefined ? now() + e.sleepMs
            : now() + (e.timed ? (opts.timedRetryMs || 5000) : (opts.retryMs || 500)),
        };
        table.park(entry); stats.parked++;
        return { pending: entry };
      }
      if (e && e.name === 'CoopExit') { stats.served++; return { eip: opts.haltEip, halt: true, S: th.S, exit: true }; }
      stats.errors++;
      log('AUX syscall 代跑錯誤 tid=' + th.tid + ' vec=0x' + req.vec.toString(16) + '：' + String((e && e.message) || e));
      return { eip: opts.haltEip, halt: true, S: th.S, error: true, err: 1 };
    }
  }

  function finishThread(r) {
    const th = aux.thread;
    th.state = r && r.error ? 'error' : 'done';
    th.eip = opts.haltEip;
    const done = aux; aux = null; table.clear();
    if (opts.onExit) opts.onExit(th, r || {});
    return done;
  }

  const manager = {
    table, stats,
    get aux() { return aux; },
    /* 緒 init 完成（或 coop 切片邊界）交接：條件不齊或 spawn 失敗回 false，緒照舊 coop。 */
    maybeHandoff(thread, memory, memBytes) {
      if (aux || !opts.spawn || failedTids.has(thread && thread.tid)) return false;
      if (!thread || thread.tid === undefined || !thread.teb || !thread.srvThread || !thread.waitQ || !thread.S) return false;
      const mailbox = createMailbox();
      const topOffset = auxTopOffset(opts.cacheEntries, opts.stateBytes);
      let handle;
      try {
        handle = opts.spawn({
          memory, mailboxSab: mailbox.sab, memBytes, topOffset, cacheEntries: opts.cacheEntries,
          thread: { tid: thread.tid, teb: thread.teb, eip: thread.eip >>> 0, S: Array.from(thread.S) },
        });
      } catch (e) { failedTids.add(thread.tid); log('AUX spawn 失敗，維持 coop：' + String((e && e.message) || e)); return false; }
      if (!handle) { failedTids.add(thread.tid); return false; }
      thread.state = 'aux'; thread.pendingYield = false;
      aux = { thread, mailbox, handle, quiesceForSave: false };
      stats.handoffs++;
      log('AUX 緒交接 tid=' + thread.tid + ' eip=0x' + (thread.eip >>> 0).toString(16));
      return true;
    },
    /* 宿主 spawn 在 aux 開始跑之前失敗（Worker 建不起來／訊息送不出去）：
     * 緒還沒被 aux 碰過，安全降回 coop runnable 並記住不再重試，不擱淺。 */
    failHandoff(tid, error) {
      if (!aux || aux.thread.tid !== tid) return false;
      const th = aux.thread;
      failedTids.add(tid); table.clear(); aux = null;
      th.state = 'runnable'; th.pendingYield = false; stats.errors++;
      log('AUX spawn 宿主失敗，緒退回 coop tid=' + tid + '：' + String(error || ''));
      return true;
    },
    /* aux worker 已開始跑之後死掉（載入後錯誤／被終止）：guest 狀態已前進，
     * 不能假裝降回 coop 重播；緒標 error 收尾並記錄，主緒等待靠伺服端逾時/結束路徑。 */
    auxDied(tid, error) {
      if (!aux || aux.thread.tid !== tid) return false;
      stats.errors++;
      log('AUX worker 死亡 tid=' + tid + '：' + String(error || ''));
      finishThread({ error: true });
      return true;
    },
    /* 非阻塞服務一輪：pending 喚醒判定＋新請求代跑。主緒等待迴圈與切片間隙都呼叫。
     * 回 true 表示本輪有進展（完成/停駐/喚醒任一）。絕不睡等 aux。 */
    poll() {
      if (!aux || globalThis.__wineAuxServing) return false; // 代跑 handler 內巢狀進來（wsrv 等待迴圈）不重入
      if (aux.quiesceForSave && !(opts.cpu && opts.cpu.stopPoint)) manager.resume();
      let progressed = false;
      const entry = table.get(aux.thread.tid);
      if (entry) {
        const d = decideWake(entry, now());
        if (d) {
          table.remove(entry.tid); progressed = true;
          if (d.action === 'complete') {
            stats.wakes++;
            aux.thread.S = d.S; aux.thread.eip = d.eip;
            completeMailbox(aux.mailbox, d);
          } else {
            stats.replays++;
            const r = serveRequest({ seq: entry.seq, vec: entry.vec, eip: entry.eip, S: entry.S });
            if (r.pending) mbSetState(aux.mailbox, MB_STATE.PENDING);
            else { completeMailbox(aux.mailbox, r); if (r.halt) finishThread(r); }
          }
          return progressed;
        }
        return false; // 還停在 pending：aux 真睡，主緒不陪等
      }
      const st = mbState(aux.mailbox);
      if (st === MB_STATE.REQ) {
        const a = aux.mailbox.i32;
        const req = { seq: Atomics.load(a, MB.SEQ), vec: Atomics.load(a, MB.VEC), eip: Atomics.load(a, MB.EIP) >>> 0, S: readRegs(aux.mailbox) };
        const r = serveRequest(req);
        progressed = true;
        if (r.pending) mbSetState(aux.mailbox, MB_STATE.PENDING);
        else { completeMailbox(aux.mailbox, r); if (r.halt) finishThread(r); }
      } else if (st === MB_STATE.EXITED) {
        finishThread({}); progressed = true;
      }
      return progressed;
    },
    /* 存檔停駐：要求 aux 在切片邊界停下；已停在 pending 也算停駐（trap 快照在表裡）。 */
    requestQuiesce() {
      if (!aux) return;
      aux.quiesceForSave = true;
      Atomics.store(aux.mailbox.i32, MB.CONTROL, MB_CONTROL.QUIESCE);
      Atomics.notify(aux.mailbox.i32, MB.GEN);
    },
    /* null＝可存檔（aux 已停駐且 th.S/eip 已同步）；否則回原因並觸發停駐，呼叫端重試。 */
    saveBlocked() {
      if (!aux) return null;
      const entry = table.get(aux.thread.tid);
      if (entry) { // 停在 pending syscall：快照就是 trap 狀態
        aux.thread.S = Int32Array.from(entry.S); aux.thread.eip = entry.eip;
        aux.thread.pendingYield = true;
        manager.requestQuiesce();
        return null;
      }
      const st = mbState(aux.mailbox);
      if (st === MB_STATE.QUIESCED) {
        aux.thread.S = readRegs(aux.mailbox);
        aux.thread.eip = Atomics.load(aux.mailbox.i32, MB.EIP) >>> 0;
        aux.thread.pendingYield = false;
        return null;
      }
      if (st === MB_STATE.EXITED) return null;
      manager.requestQuiesce();
      if (st === MB_STATE.REQ) manager.poll(); // 先把在途請求服務/停駐掉，下一輪就停得下來
      return 'aux worker 停駐中';
    },
    resume() {
      if (!aux) return;
      aux.quiesceForSave = false;
      Atomics.store(aux.mailbox.i32, MB.CONTROL, MB_CONTROL.RUN);
      Atomics.add(aux.mailbox.i32, MB.GEN, 1);
      Atomics.notify(aux.mailbox.i32, MB.GEN);
    },
    stop() {
      if (!aux) return;
      Atomics.store(aux.mailbox.i32, MB.CONTROL, MB_CONTROL.STOP);
      Atomics.add(aux.mailbox.i32, MB.GEN, 1);
      Atomics.notify(aux.mailbox.i32, MB.GEN);
      const st = mbState(aux.mailbox);
      if (st === MB_STATE.REQ || st === MB_STATE.PENDING) // aux 睡在 mailbox：回填 halt 喚醒它離開
        completeMailbox(aux.mailbox, { eip: opts.haltEip, halt: true, S: aux.thread.S });
      if (aux.handle && aux.handle.terminate) { try { aux.handle.terminate(); } catch (_) {} }
      aux = null; table.clear();
    },
    /* 讀檔後：guest memory 已整份換掉，舊 aux 的 CPU 狀態作廢。
     * 終止 aux、把緒降回 coop runnable（pending trap 快照保留，coop 會重播/合成喚醒）。 */
    invalidateAfterLoad(threads) {
      const entry = (aux ? table.get(aux.thread.tid) : null) || table.entries()[0] || null;
      if (aux && aux.handle && aux.handle.terminate) { try { aux.handle.terminate(); } catch (_) {} }
      aux = null; table.clear();
      for (const th of threads || []) {
        if (th.state !== 'aux') continue;
        th.state = 'runnable';
        th.pendingYield = !!(entry && entry.tid === th.tid);
        if (th.pendingYield) { th.S = Int32Array.from(entry.S); th.eip = entry.eip; th.trapName = entry.name; }
      }
    },
    /* 距離 aux 下次該被 poll 喚醒還有幾毫秒（主緒等待睡上限用）；無待醒者 Infinity。 */
    nextWakeMs() {
      if (!aux) return Infinity;
      if (mbState(aux.mailbox) === MB_STATE.REQ) return 0;
      const e = table.get(aux.thread.tid);
      if (!e) return Infinity;
      if (e.waitQ && e.waitQ.buf && e.waitQ.buf.length >= 16) return 0;
      const at = e.sleepUntil || e.deadline || 0;
      return at ? Math.max(0, at - now()) : Infinity;
    },
    snapshot() {
      if (!aux) return null;
      return { tid: aux.thread.tid, pending: table.snapshot() };
    },
    restore(snap, threads) {
      // 存檔裡的 aux 緒讀回後一律先降回 coop（見 invalidateAfterLoad）；pending 快照併回緒上
      if (snap && snap.pending && snap.pending.length) table.restore(snap.pending);
      manager.invalidateAfterLoad(threads);
    },
  };
  return manager;
}

module.exports = { publishAudio, audioExcessMs,
  MB, MB_STATE, MB_CONTROL, CURRENT_THREAD,
  createMailbox, auxCall, completeMailbox, mbState, readRegs, writeRegs,
  createPendingTable, decideWake, withAuxContext, auxTopOffset,
  runAuxCpu, createAuxManager,
};
