'use strict';
// 只給 wsnap（開發工具）：build_web_runtime.js 設 WSNAP_DEV=1 才打包進來，產品執行器沒有這個檔。
// 頁面送 {type:'dev_rec', traps, ms} → 下一個可存檔點開始錄呼叫（call_rec.js），錄滿就回 {type:'dev_rec', phase:'done', buffer, stats}
// 瀏覽器端的 Buffer 替身只有產品用到的方法，錄製模組另外要這些
const need = { copy(d, at = 0, a = 0, b = this.length) { const x = Uint8Array.prototype.subarray.call(this, a, b); d.set(x, at); return x.length; }, writeDoubleLE(v, o) { this._dv().setFloat64(o, v, true); return o + 8; }, readDoubleLE(o) { return this._dv().getFloat64(o, true); }, writeUInt8(v, o) { this[o] = v; return o + 1; }, readUInt8(o) { return this[o]; } };
for (const k of Object.keys(need)) if (!Buffer.prototype[k]) Buffer.prototype[k] = need[k];
const CR = require('../call_rec.js');
self.addEventListener('message', (e) => {
  const m = e.data; if (!m || m.type !== 'dev_rec') return;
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
