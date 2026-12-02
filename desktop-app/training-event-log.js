'use strict';
// 訓練事件日誌：每個工作一個目錄，內含 append-only 的 JSONL（events.jsonl），超過單檔上限就輪替（events.1.jsonl …）。
// 純 node、無相依。設計見 desktop-app/docs/DESIGN.training-service.md。
//
// 每行一個事件：{ seq, ts, job, kind, step?, total?, loss?, lr?, evalName?, score?, passed?, message?, logPath?, truncated? }
// kind ∈ start | step | loss | eval | done | error | anomaly（與 renderer/src/training-bridge/feedback_core.js 對齊，該檔不改）。
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  maxLineBytes: 2048,          // 單行上限（位元組）
  maxFileBytes: 1024 * 1024,   // 單檔輪替上限
  maxFiles: 4,                 // 含 active 的檔數（超過就刪最舊）
  maxEvents: 20000,            // 單一工作的事件總數上限（跨重啟累計）
  readMaxBytes: 32 * 1024,     // 單次讀取回傳的位元組上限
  onError: function () {},
  now: function () { return Date.now(); }
};

const FIELDS = ['step', 'total', 'loss', 'lr', 'evalName', 'score', 'passed', 'message', 'logPath'];
const KINDS = { start: 1, step: 1, loss: 1, eval: 1, done: 1, error: 1, anomaly: 1 };

// 去控制字元、壓空白、截短。所有進事件的字串都經過這裡。
function clampText(s, n) {
  const t = (s === null || s === undefined ? '' : String(s)).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, Math.max(0, n - 1)) + '…' : t;
}

// 遮罩：金鑰、token、密碼、信箱、家目錄。
function redact(s) {
  let t = s === null || s === undefined ? '' : String(s);
  t = t.replace(/sk-[A-Za-z0-9_\-]{8,}/g, '[遮罩:金鑰]');
  t = t.replace(/(bearer\s+)[A-Za-z0-9._\-]+/gi, '$1[遮罩]');
  t = t.replace(/((?:api[_-]?key|access[_-]?token|token|secret|passwd|password|authorization)\s*[=:]\s*)\S+/gi, '$1[遮罩]');
  t = t.replace(/[A-Za-z]:[\\\/]+Users[\\\/]+[^\\\/\s]+/gi, '[家目錄]');
  t = t.replace(/[\w.+\-]+@[\w\-]+\.[\w.\-]+/g, '[遮罩:信箱]');
  return t;
}

function firstLine(e) {
  return String(e && e.message ? e.message : e).split(/\r?\n/)[0];
}

class EventLog {
  constructor(dir, opts) {
    this.dir = dir;
    this.o = Object.assign({}, DEFAULTS, opts || {});
    this.degraded = false;
    this.degradeNoted = false;
    this.dropped = 0;
    this.lastSeq = 0;
    this.count = 0;
    this.bytes = 0;
    this.budgetNoted = false;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      // 掃既有檔案，接續序號與事件數（重啟後序號不回頭）。
      for (const f of this._files()) {
        const text = fs.readFileSync(f, 'utf8');
        for (const line of text.split('\n')) {
          if (!line) continue;
          const rec = safeParse(line);
          if (rec && Number.isInteger(rec.seq) && rec.seq > this.lastSeq) this.lastSeq = rec.seq;
          if (rec && Number.isInteger(rec.seq)) this.count++;
        }
      }
      this.bytes = fileSize(this._path(0));
    } catch (e) {
      this._degrade(e);
    }
  }

  _path(i) {
    return path.join(this.dir, i === 0 ? 'events.jsonl' : 'events.' + i + '.jsonl');
  }

  // 由舊到新的既有檔案清單。
  _files() {
    const out = [];
    for (let i = this.o.maxFiles - 1; i >= 0; i--) {
      if (fs.existsSync(this._path(i))) out.push(this._path(i));
    }
    return out;
  }

  _degrade(e) {
    this.degraded = true;
    if (!this.degradeNoted) {
      this.degradeNoted = true;
      try { this.o.onError('[訓練事件日誌] 寫入失敗，已降級（之後不再寫檔，事件只計數）：' + clampText(redact(firstLine(e)), 120)); } catch (_) { /* 連回報都失敗就算了 */ }
    }
  }

  _rotate() {
    const n = this.o.maxFiles;
    if (n <= 1) { fs.writeFileSync(this._path(0), ''); this.bytes = 0; return; }
    const oldest = this._path(n - 1);
    if (fs.existsSync(oldest)) fs.unlinkSync(oldest);
    for (let i = n - 2; i >= 1; i--) {
      if (fs.existsSync(this._path(i))) fs.renameSync(this._path(i), this._path(i + 1));
    }
    fs.renameSync(this._path(0), this._path(1));
    this.bytes = 0;
  }

  _build(ev, seq) {
    const rec = { seq: seq, ts: new Date(this.o.now()).toISOString(), job: ev.job || '', kind: ev.kind };
    for (const k of FIELDS) {
      if (ev[k] === undefined || ev[k] === null) continue;
      if (k === 'evalName' || k === 'message' || k === 'logPath') rec[k] = clampText(redact(ev[k]), k === 'logPath' ? 200 : 200);
      else if (k === 'passed') rec[k] = ev[k] === true;
      else if (typeof ev[k] === 'number' && Number.isFinite(ev[k])) rec[k] = ev[k];
    }
    return rec;
  }

  // 寫一筆事件。永不丟出例外；回傳 { ok, seq } 或 { ok:false, code }。
  append(ev) {
    try {
      if (!ev || !KINDS[ev.kind]) return { ok: false, code: 'BAD_KIND' };
      if (this.degraded) { this.dropped++; return { ok: false, code: 'LOG_DEGRADED' }; }
      if (this.count >= this.o.maxEvents) {
        this.dropped++;
        if (!this.budgetNoted) {
          this.budgetNoted = true;
          this._write({ seq: this.lastSeq + 1, ts: new Date(this.o.now()).toISOString(), job: ev.job || '', kind: 'anomaly', message: '事件數已達上限，後續事件丟棄' });
        }
        return { ok: false, code: 'EVENT_BUDGET' };
      }
      const seq = this.lastSeq + 1;
      const rec = this._build(ev, seq);
      return this._write(rec);
    } catch (e) {
      this._degrade(e);
      return { ok: false, code: 'LOG_DEGRADED' };
    }
  }

  _write(rec) {
    try {
      if (this.degraded) { this.dropped++; return { ok: false, code: 'LOG_DEGRADED' }; }
      let line = JSON.stringify(rec);
      if (Buffer.byteLength(line, 'utf8') > this.o.maxLineBytes) {
        line = JSON.stringify({ seq: rec.seq, ts: rec.ts, job: rec.job, kind: rec.kind, message: '（事件過長，已截斷）', truncated: true });
      }
      line += '\n';
      const size = Buffer.byteLength(line, 'utf8');
      if (this.bytes > 0 && this.bytes + size > this.o.maxFileBytes) this._rotate();
      fs.appendFileSync(this._path(0), line, 'utf8');
      this.bytes += size;
      this.lastSeq = rec.seq;
      this.count++;
      return { ok: true, seq: rec.seq, rec: rec };
    } catch (e) {
      this._degrade(e);
      return { ok: false, code: 'LOG_DEGRADED' };
    }
  }

  // 讀取：序號 ≥ fromSeq 的事件，最多 limit 筆、總位元組不超過 readMaxBytes。
  // 若 fromSeq 早於仍保留的最舊事件（已輪替掉），回傳 truncatedFrom＝最舊保留序號。
  read(fromSeq, limit, maxBytes) {
    const from = Number.isInteger(fromSeq) && fromSeq >= 0 ? fromSeq : 0;
    const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 500) : 50;
    const byteCap = maxBytes || this.o.readMaxBytes;
    const all = [];
    try {
      for (const f of this._files()) {
        const text = fs.readFileSync(f, 'utf8');
        for (const line of text.split('\n')) {
          if (!line) continue;
          const rec = safeParse(line);
          if (rec && Number.isInteger(rec.seq)) all.push(rec);
        }
      }
    } catch (e) {
      return { ok: false, code: 'READ_FAILED', message: clampText(redact(firstLine(e)), 160) };
    }
    const firstSeq = all.length ? all[0].seq : null;
    // fromSeq=0 代表「從最舊的開始」，不算截斷；只有明確要求的起點早於保留的最舊事件才回報。
    const truncatedFrom = firstSeq !== null && from >= 1 && from < firstSeq ? firstSeq : null;
    const out = [];
    let bytes = 0;
    let nextSeq = Math.max(from, firstSeq === null ? 0 : firstSeq);
    for (const rec of all) {
      if (rec.seq < nextSeq) continue;
      if (out.length >= max) break;
      const len = Buffer.byteLength(JSON.stringify(rec), 'utf8');
      if (out.length > 0 && bytes + len > byteCap) break;
      out.push(rec);
      bytes += len;
      nextSeq = rec.seq + 1;
    }
    return {
      ok: true,
      events: out,
      nextSeq: nextSeq,
      firstSeq: firstSeq,
      lastSeq: this.lastSeq,
      truncatedFrom: truncatedFrom,
      more: nextSeq <= this.lastSeq,
      degraded: this.degraded,
      path: this.dir
    };
  }
}

function safeParse(line) {
  try {
    const v = JSON.parse(line);
    return v && typeof v === 'object' ? v : null;
  } catch (_) { return null; }
}

function fileSize(p) {
  try { return fs.statSync(p).size; } catch (_) { return 0; }
}

module.exports = { EventLog, clampText, redact, firstLine, DEFAULTS };
