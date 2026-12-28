'use strict';
// 只給 wsnap（開發工具）：build_web_runtime.js 設 WSNAP_DEV=1 才打包進來，產品執行器沒有這個檔。
// 頁面送 {type:'dev_rec', traps, ms} → 下一個可存檔點開始錄呼叫（call_rec.js），錄滿就回 {type:'dev_rec', phase:'done', buffer, stats}
// 頁面送 {type:'dev_raster_rec', ms} → 立刻開始錄繪圖（raster-replay/recorder.js 記憶體 sink），
//   分塊回 {type:'dev_raster_rec', phase:'chunk', buffer}，錄滿回 {phase:'done', stats}；頁面把 chunk 依序 append 成 draws.bin
// 瀏覽器端的 Buffer 替身只有產品用到的方法，錄製模組另外要這些
const need = { copy(d, at = 0, a = 0, b = this.length) { const x = Uint8Array.prototype.subarray.call(this, a, b); d.set(x, at); return x.length; }, writeDoubleLE(v, o) { this._dv().setFloat64(o, v, true); return o + 8; }, readDoubleLE(o) { return this._dv().getFloat64(o, true); }, writeUInt8(v, o) { this[o] = v; return o + 1; }, readUInt8(o) { return this[o]; },
  equals(o) { if (this.length !== o.length) return false; for (let i = 0; i < this.length; i++) if (this[i] !== o[i]) return false; return true; },
  compare(o, a = 0, b = o.length, c = 0, d = this.length) { const n = Math.min(b - a, d - c); for (let i = 0; i < n; i++) if (this[c + i] !== o[a + i]) return this[c + i] < o[a + i] ? -1 : 1; return (d - c) === (b - a) ? 0 : (d - c) < (b - a) ? -1 : 1; } };
for (const k of Object.keys(need)) if (!Buffer.prototype[k]) Buffer.prototype[k] = need[k];
const CR = require('../call_rec.js');
const RR = require('./raster-replay/recorder.js');
self.addEventListener('message', (e) => {
  const m = e.data; if (!m) return;
  if (m.type === 'dev_raster_rec') {
    const say = (phase, x, list) => self.postMessage(Object.assign({ type: 'dev_raster_rec', id: m.id, phase }, x), list || []);
    if (globalThis.__faRasterRec) return say('error', { reason: '繪圖錄製已在進行' });
    const t0 = performance.now(), ms = m.ms || 5000;
    let rec = null;
    try {
      rec = RR.createMemoryRecorder({ RASTER_REC_EVERY: '100000', RASTER_REC_LEN: '100000', RASTER_REC_MAX_MB: String(m.maxMb || 1024) },
        (u) => say('chunk', { buffer: u.buffer }, [u.buffer]));
    } catch (x) { return say('error', { reason: String((x && x.message) || x) }); }
    const done = () => {
      if (!rec) return;
      const stats = rec.stats(); rec.close(); rec = null;
      if (globalThis.__faRasterRec === wrapped) globalThis.__faRasterRec = undefined;
      say('done', { stats });
    };
    // 錄滿時間（或超上限，gate 會停錄）在下一次繪圖後收尾；沒有繪圖就等頁面結束時整段丟棄
    const wrapped = {
      before: (op, b, base, ptr) => rec && rec.before(op, b, base, ptr),
      after: (n) => { if (!rec) return; rec.after(n); if (performance.now() - t0 >= ms) done(); },
      beforeCommand: (op, b, base, ptr) => rec && rec.beforeCommand(op, b, base, ptr),
      afterCommand: (r) => { if (!rec) return; rec.afterCommand(r); if (performance.now() - t0 >= ms) done(); },
    };
    globalThis.__faRasterRec = wrapped;
    say('busy');
    return;
  }
  if (m.type !== 'dev_rec') return;
  const cpu = globalThis.__wineCpu, say = (phase, x, list) => self.postMessage(Object.assign({ type: 'dev_rec', id: m.id, phase }, x), list || []);
  if (!cpu || !cpu.saveReady || cpu.stopPoint) return say('error', { reason: '現在不能開始錄製' });
  cpu.stopPoint = (eip) => {
    if (cpu.saveReady()) return eip;
    cpu.stopPoint = null; const t0 = performance.now(); let rec = null;
    try {
      rec = CR.start(cpu, { maxTraps: m.traps || 20000, names: (n) => cpu.sysName(n), tick() {
        if (!rec || (!rec.stats.full && performance.now() - t0 < (m.ms || 5000))) return;
        const b = rec.stop(), stats = CR.unpack(b).meta.stats, out = Uint8Array.from(b); rec = null; say('done', { buffer: out.buffer, stats }, [out.buffer]);
      } }); say('busy');
    } catch (x) { say('error', { reason: String((x && x.message) || x) }); }
    return eip;
  };
});
