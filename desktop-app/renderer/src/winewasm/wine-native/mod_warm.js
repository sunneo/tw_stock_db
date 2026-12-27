'use strict';
/* 背景暖機：瀏覽器引擎把 wasm 函式延後到第一次被呼叫才編譯，約每 100 KB 11 毫秒，大區塊一次幾十毫秒，主執行緒就頓一下。
 * 這裡開一條背景執行緒，對同一份 WebAssembly.Module 先呼叫一次；編好的機器碼由引擎在執行緒之間共用，主執行緒之後的第一次呼叫就不必編。
 * 不會碰到客體：背景只給 1 頁記憶體，函式一進去讀狀態區（在約 2 GB 的位址）就越界停住；引擎編的是整個函式，和走到哪裡無關。
 * 編好之前主執行緒照舊用直譯或小模組（x86_jit.js 的 warm 段）。建不起執行緒、傳不過去、出錯：dead＝true，呼叫端當作都已暖好，行為回到原樣。 */
function workerMain() {
  const mem = new WebAssembly.Memory({ initial: 1 }), zero = () => 0; let tbl = new WebAssembly.Table({ element: 'anyfunc', initial: 1024 }), n = 0;
  self.onmessage = (ev) => {
    const { mod, ctl } = ev.data; let err = null;
    for (let k = 0; k < 12; k++) {
      const env = {}; for (const i of WebAssembly.Module.imports(mod)) env[i.name] = i.kind === 'memory' ? mem : i.kind === 'table' ? tbl : zero;
      let inst; try { inst = new WebAssembly.Instance(mod, { env }); } catch (e) { err = String(e && e.message || e); if (/table/.test(err)) { tbl.grow(tbl.length); continue; } break; }
      err = null; for (const f of Object.values(inst.exports)) if (typeof f === 'function') { try { f(); } catch (e) { /* 預期：一進去就越界 */ } } break;
    }
    n++; if (ctl) Atomics.store(ctl, 0, n); self.postMessage({ n, err });
  };
}
const SOURCE = '(' + workerMain + ')();';

/* o：{ Worker?, min＝小於這個位元組數的不暖（直接用），maxWait＝最多等幾毫秒，maxQueue＝背景最多排幾個 } */
function createModWarm(o = {}) {
  const W = o.Worker || (typeof Worker !== 'undefined' ? Worker : null); if (!W || typeof WebAssembly === 'undefined') return null;
  const ctl = typeof SharedArrayBuffer !== 'undefined' ? new Int32Array(new SharedArrayBuffer(4)) : null, seen = new WeakSet(); let sent = 0, acked = 0, w, url = null;
  const stats = { sent: 0, bytes: 0, full: 0, waits: 0, timeouts: 0, waitMs: 0, maxWaitMs: 0, errors: 0, lastError: null };
  const me = { min: o.min || 16384, maxWait: o.maxWait || 250, dead: false, stats, seen: (mod) => me.dead || seen.has(mod),
    /** 送一份模組去暖；回傳票號，0＝佇列滿了，晚點再試 */
    start(mod, bytes) {
      if (me.dead) return -1; if (sent - (ctl ? Atomics.load(ctl, 0) : acked) >= (o.maxQueue || 16)) { stats.full++; return 0; }
      try { w.postMessage({ mod, ctl }); } catch (e) { fail(e); return -1; }
      seen.add(mod); stats.sent++; stats.bytes += bytes; return ++sent;
    },
    ready: (ticket) => me.dead || (ticket !== 0 && (ticket < 0 || (ctl ? Atomics.load(ctl, 0) : acked) >= ticket)),
    pending: () => me.dead ? 0 : Math.max(0, sent - (ctl ? Atomics.load(ctl, 0) : acked)),   // 標題列忙碌狀態：背景暖機還排幾個
    done(ms, late) { stats.waits++; stats.waitMs += ms; if (ms > stats.maxWaitMs) stats.maxWaitMs = ms; if (late) stats.timeouts++; },
    close() { me.dead = true; try { w.terminate(); } catch (_) { } if (url) URL.revokeObjectURL(url); },
  };
  const fail = (e) => { me.dead = true; stats.errors++; stats.lastError = String(e && e.message || e); };
  try {
    if (o.url) w = new W(o.url); else { url = URL.createObjectURL(new Blob([SOURCE], { type: 'text/javascript' })); w = new W(url); }
    w.onmessage = (ev) => { acked = ev.data.n; if (ev.data.err) { stats.errors++; stats.lastError = ev.data.err; } }; w.onerror = (e) => fail(e);
  } catch (e) { return null; }
  return me;
}
module.exports = { createModWarm, SOURCE };
