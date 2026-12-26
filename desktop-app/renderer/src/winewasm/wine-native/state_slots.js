'use strict';
/* 狀態存檔的產品端（web/worker_entry.js 用）：收頁面的 {type:'state'} 訊息，等到可存檔點才存讀，存在瀏覽器的私有檔案系統。
 * 約定：回覆 { type:'state', op, id, phase:'wait'|'busy'|'done'|'error', ms?, bytes?, reason?, note? }；可用時先送 { op:'ready', supported, dir }。
 * 平時完全不執行：只有收到要求才掛 cpu.stopPoint，做完就拿掉。機器狀態本身在 savestate.js。
 *
 * 檔案的規則（絕不把存檔當時的舊內容寫回使用者的檔案）：
 *   使用者看得到的資料夾（程式資料夾、掛載、保存的 C 槽、終端機檔案）
 *     沒開著的檔案：一律用現在的版本，不還原。
 *     開著唯讀的：大小與時間（或內容抽樣）要和存檔時相同，不同就拒絕讀檔。
 *     開著在寫的：還原存檔當時的內容，標成「已寫回」；程式之後真的再寫才會動到真正的檔案。現在的檔案已經不同時，附一句提示。
 *   其他（Wine 自己的暫存、登錄檔、沒保存的 C 槽）：跟著存檔。 */
const SS = require('./savestate.js');
const WAIT_NOTE_MS = 2000, GIVE_UP_MS = 15000;

const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
/** 一批位元組的指紋（SHA-256 前 16 個十六進位字）。parts：Uint8Array 或字串 */
async function fingerprint(parts, subtle = crypto.subtle) {
  const out = []; for (const p of parts) out.push(hex(await subtle.digest('SHA-256', Uint8Array.from(typeof p === 'string' ? new TextEncoder().encode(p) : p))));
  return (out.length === 1 ? out[0] : hex(await subtle.digest('SHA-256', new TextEncoder().encode(out.join())))).slice(0, 16);
}

// ---- 私有檔案系統：wine-states/<程式指紋>/<名稱>.wsave 與 .json ----
const safeName = (n) => { const s = String(n || ''); if (!s || s.length > 80 || s === '.' || s === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(s)) throw new Error('存檔名稱不能用'); return s; };
/* 用同步存取（只有工作執行緒有）：非同步的寫入與讀取每一小段都要等主迴圈讓出，忙碌的程式要拖上一分多鐘才寫完（WinQuake 實測 0.9 MB 花 14 秒）。
 * 每 PIECE 讓出一次，遊戲照跑。先寫到 .tmp 再改名換上：中途失敗或關掉視窗，原來的檔案不受影響；.json 最後才寫，看得到它就是完整的。 */
const PIECE = 8 << 20, turn = () => new Promise((ok) => setTimeout(ok, 0));
function opfsStore(getRoot = () => navigator.storage.getDirectory()) {
  const dir = async (fp, create) => (await (await getRoot()).getDirectoryHandle('wine-states', { create })).getDirectoryHandle(fp, { create });
  const put = async (d, name, chunks) => {
    const tmp = name + '.tmp', h = await d.getFileHandle(tmp, { create: true });
    try {
      const a = await h.createSyncAccessHandle();
      try {
        a.truncate(0); let at = 0;
        for (const c of chunks) for (let i = 0; i < c.byteLength; i += PIECE) { const x = c.subarray(i, i + PIECE); if (a.write(x, { at }) !== x.byteLength) throw new Error('空間不足，存檔沒有寫完'); at += x.byteLength; await turn(); }
        a.flush();
      } finally { a.close(); }
      await h.move(name);
    } catch (e) { await d.removeEntry(tmp).catch(() => {}); throw e; }
  };
  return {
    async write(fp, name, chunks, info) {
      const d = await dir(fp, true); await put(d, name + '.wsave', chunks);
      await put(d, name + '.json', [new TextEncoder().encode(JSON.stringify(info))]);
    },
    async read(fp, name) {
      let h; try { const d = await dir(fp, false); await d.getFileHandle(name + '.json'); h = await d.getFileHandle(name + '.wsave'); } catch (_) { return null; }
      const a = await h.createSyncAccessHandle(); try { const b = new Uint8Array(a.getSize()); for (let at = 0; at < b.length;) { const n = a.read(b.subarray(at, at + PIECE), { at }); if (!n) throw new Error('存檔檔案不完整'); at += n; await turn(); } return b; } finally { a.close(); }
    },
  };
}

// ---- 開著的檔案 ----
const sample = (b) => { let h = 0x811c9dc5 ^ b.length; const n = b.length, one = (i) => { h = Math.imul(h ^ b[i], 16777619); }; if (n <= 131072) for (let i = 0; i < n; i++) one(i); else { for (let i = 0; i < 65536; i++) one(i); for (let i = n - 65536; i < n; i++) one(i); for (let i = 65536, d = Math.ceil(n / 65536); i < n; i += d) one(i); } return h >>> 0; };
/* 覆蓋層裡某個檔案現在的身分：直接掛載的看真正的檔案（大小＋時間），記憶體裡的看大小＋內容抽樣 */
function identity(ov, rel) {
  const p = ov.provider, st = ov.stat(rel); if (!st || st.isDirectory) return null;
  if (p.store && !(p.extra && p.extra[rel])) { try { const s = p.store.be.stat((p.base === '/' ? '' : p.base) + '/' + rel); return s ? s.size + ':' + s.mtime : null; } catch (_) { return null; } }
  return p.tree || p.extra ? st.size + ':#' + sample(ov.read(rel, 0, st.size)) : String(st.size);
}

/** o：{ fs, overlays, syncers, roots:[終端機頂層資料夾], root:'/tmp', statics:[不存的路徑], seeded?:{路徑:指紋}, hashOf? } */
function createFileRules(o) {
  const { fs, overlays } = o, root = o.root || '/tmp';
  const areas = () => {   // 使用者看得到的範圍；ov＝底下的來源，sync＝寫回器
    const a = []; for (const ov of overlays) if (ov.writable) { const pre = root + ov.mount + '/', sync = (o.syncers || []).find((s) => s.pre === pre); a.push({ pre, ov, sync }); }
    for (const r of o.roots || []) if (!a.some((x) => (root + '/' + r + '/').startsWith(x.pre))) a.push({ pre: root + '/' + r + '/', ov: null, sync: null }); return a;
  };
  const areaOf = (list, p) => { let best = null; for (const a of list) if ((p + '/').startsWith(a.pre) && (!best || a.pre.length > best.pre.length)) best = a; return best; };
  const isStatic = (p) => (o.statics || []).includes(p);
  const diskOf = (a, rel) => (a && a.ov ? identity(a.ov, rel) : null);
  return {
    /** 存檔前：先把還沒寫回的都寫回去，磁碟上的才等於程式看到的 */
    settle() { for (const s of o.syncers || []) { try { s.poll(true); } catch (_) { /* 寫不回去的照舊之後再試 */ } } },
    /** 存檔：拿掉每次啟動都會重新放進去的檔案 */
    pack(st) { return Object.assign({}, st, { files: new Map([...st.files].filter(([p]) => !isStatic(p))) }); },
    /** 存檔時開著的檔案：[{ p, w, id }]；w＝在寫的 */
    opened(wsrvs) {
      const list = areas(), out = [], st = fs.__state.get(), at = new Map([...st.files].map(([p, f]) => [f, p])), seen = new Set();
      for (const w of wsrvs) for (const h of w.fds.values()) {
        if (h.t === 'ovl') { const k = h.ov.mount + '/' + h.rel; if (seen.has(k)) continue; seen.add(k); out.push({ m: h.ov.mount, rel: h.rel, w: false, id: identity(h.ov, h.rel) }); }
      }
      for (const h of st.fds.values()) { const p = at.get(h.f), a = p && areaOf(list, p); if (a && !seen.has(p)) { seen.add(p); out.push({ p, w: true, id: diskOf(a, p.slice(a.pre.length)) }); } }
      return out;
    },
    /** 讀檔前的核對：回拒絕的原因或 null（這時還沒改動任何東西） */
    check(list) {
      for (const x of o.syncers || []) if (x.provider && x.provider.kinds) x.provider.kinds.clear();
      for (const ov of overlays) if (ov.provider.store && ov.provider.store.newEpoch) ov.provider.store.newEpoch();
      for (const x of list || []) if (!x.w) {
        const ov = overlays.find((v) => v.mount === x.m); if (!ov) return '存檔時用到的資料夾這次沒有掛上：' + x.m;
        const id = identity(ov, x.rel); if (id !== x.id) return '遊戲檔案「' + x.rel + '」' + (id === null ? '已經不在' : '和存檔時不同') + '，不能讀取這份存檔';
      }
      return null;
    },
    /** 開著在寫、但真正的檔案在存檔後改過的檔名（提示用） */
    changed(list) { const a = areas(); return (list || []).filter((x) => x.w && x.id !== null && diskOf(areaOf(a, x.p), x.p.slice(areaOf(a, x.p).pre.length)) !== x.id).map((x) => x.p.slice(x.p.lastIndexOf('/') + 1)); },
    /** 讀檔：存檔的檔案系統＋現在的檔案系統 → 讀回後要用的（規則見檔頭） */
    merge(saved) {
      const cur = fs.__state.get(), list = areas(), open = new Set([...saved.fds.values()].map((h) => h.f)), files = new Map(), dirs = new Set(), restored = [], kept = [];
      for (const [p, f] of saved.files) {
        const a = areaOf(list, p);
        if (a && !open.has(f)) {   // 沒開著：現在有就用現在的；現在哪裡都沒有、又沒有寫回器（只存在於那次執行的記憶體裡）才拿存檔的
          if (cur.files.has(p) || a.sync || (a.ov && a.ov.stat(p.slice(a.pre.length)))) continue;
        } else if (a) restored.push([p, f, a]);
        files.set(p, f);
      }
      let ino = Math.max(saved.nextIno, cur.nextIno);
      for (const [p, f] of cur.files) { const a = areaOf(list, p); if (files.has(p) || !(a || isStatic(p))) continue; kept.push([p, f, a, f.ino + ':' + (f.ver || 0)]); f.ino = ino++; files.set(p, f); }   // 編號可能和存檔裡開著的檔案撞號，重新編
      for (const d of saved.dirs) if (!areaOf(list, d)) dirs.add(d); for (const d of cur.dirs) if (areaOf(list, d)) dirs.add(d);
      for (const p of files.keys()) for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/', i - 1)) dirs.add(p.slice(0, i));
      this.after = () => {   // 檔案系統換上之後：寫回器的紀錄要對得上，時鐘往回調也不能讓它停工
        for (const s of o.syncers || []) { s.last = 0; s.retryAt = 0; s.wait.clear(); }
        for (const [p, f, a, was] of kept) if (a && a.sync) { const rel = p.slice(a.pre.length); if (a.sync.done.get(rel) === was) a.sync.done.set(rel, f.ino + ':' + (f.ver || 0)); const b = a.sync.blocked.get(rel); if (b && b.ver === was) b.ver = f.ino + ':' + (f.ver || 0); }
        for (const [p, f, a] of restored) { const rel = p.slice(a.pre.length); if (a.ov) a.ov.whiteouts.delete(rel); if (a.sync) { a.sync.done.set(rel, f.ino + ':' + (f.ver || 0)); a.sync.blocked.delete(rel); } if (o.seeded) o.seeded[p] = o.hashOf(f.data.subarray(0, f.size)); }
      };
      return { files, dirs, fds: saved.fds, dirIno: saved.dirIno, nextFd: Math.max(saved.nextFd, cur.nextFd), nextIno: ino };
    },
  };
}

/** o：{ post, cpu:()=>cpu, store, fp, pack, program:{name,args}, rules, beforeSave?()→額外資料, afterLoad?(額外資料), now? } */
/* 哪些不同就不能讀（回原因或 null）。純 JavaScript 的更新不影響；內建 DLL 不同可以讀，但遊戲裡仍是存檔當時那份。
 * host＝Unix 端與伺服端 wasm 的指紋，abi＝轉接 DLL 與宿主的協定版本。早期存檔沒有這兩欄：執行包完全相同才算相同，協定視為 1 */
function refuse(p, o) {
  if ((p.host || (p.pack === o.pack ? o.host : null)) !== o.host) return 'Wine 核心更新過，這份舊存檔不能讀';
  if ((p.abi || 1) !== SS.SHIM_ABI) return 'Wine 的顯示或影音元件換了做法，這份舊存檔不能讀';
  return null;
}
function createStateSlots(o) {
  const now = o.now || (() => performance.now()), jobs = []; let running = false, pack = o.pack;   // pack＝遊戲裡現在那份 DLL 的指紋：讀了舊元件的存檔之後就是舊的，再存出去要照實記
  const say = (j, phase, x) => o.post(Object.assign({ type: 'state', op: j.op, id: j.id, phase }, x));
  const words = (e) => String((e && e.message) || e).replace(/^Error: /, '');
  /* 等到可存檔點後同步執行 fn(eip)→接著跑的 eip。等太久或模組說不能存就回絕 */
  const atStop = (j, fn) => new Promise((ok, no) => {
    const cpu = o.cpu(), t0 = now(); let told = false, why = null;
    const end = (f, v) => { clearInterval(timer); if (cpu.stopPoint === hook) cpu.stopPoint = null; f(v); };
    const hook = (eip) => {
      why = cpu.saveReady(); if (why) return eip;
      const no1 = j.op === 'save' ? SS.blocked(cpu) : null; if (no1) { end(no, new Error(no1 + '，現在不能存檔')); return eip; }
      let r = eip; try { r = fn(eip, cpu); } catch (e) { end(no, e); return eip; } end(ok); return r;
    };
    const timer = setInterval(() => { const t = now() - t0; if (t >= WAIT_NOTE_MS && !told) { told = true; say(j, 'wait'); } if (t >= GIVE_UP_MS) end(no, new Error('程式一直停不下來' + (why ? '（' + why + '）' : '') + '，請稍後再試')); }, 250);
    if (cpu.stopPoint) { end(no, new Error('正在做別的存讀')); return; } cpu.stopPoint = hook;
  });
  const save = async (j) => {
    const name = safeName(j.name), t0 = now(); let snap, took = 0;
    await atStop(j, (eip, cpu) => {
      say(j, 'busy'); const t = now(), unix = cpu.wineHost(); o.rules.settle();
      const extra = o.beforeSave ? o.beforeSave(cpu) : null, opened = o.rules.opened([unix.srv, unix.ctx]);
      // normalize: false＝翻譯好的程式碼留著，存完接著跑不變慢；讀檔那端一定會清
      snap = SS.save(cpu, eip, { fs: o.rules.pack, normalize: false }); snap.meta.product = { fp: o.fp, pack, host: o.host, abi: SS.SHIM_ABI, program: o.program, opened, extra };
      took = now() - t; return eip;
    });
    const chunks = SS.toChunks(snap), bytes = chunks.reduce((n, c) => n + c.byteLength, 0); snap = null;
    await o.store.write(o.fp, name, chunks, { name, time: new Date(performance.timeOrigin + o.realNow()).toISOString(), program: o.program.name, args: o.program.args, version: SS.VERSION, pack, host: o.host, abi: SS.SHIM_ABI, fp: o.fp, bytes });
    say(j, 'done', { ms: Math.round(took), totalMs: Math.round(now() - t0), bytes });
  };
  const load = async (j) => {
    const name = safeName(j.name), t0 = now(), b = await o.store.read(o.fp, name); if (!b) throw new Error('找不到這份存檔');
    const m = SS.peek(b), p = m.product || {};
    if (m.version !== SS.VERSION) throw new Error('這份存檔是別的版本做的，這一版不能讀');
    if (p.fp !== o.fp) throw new Error('這份存檔屬於另一個程式');
    const no = refuse(p, o), warn = []; if (no) { if (!j.dev) throw new Error(no); warn.push('警告：' + no + '。結果不可信'); }   // 開發工具（wsnap）帶 dev:true，允許並警告
    if (p.pack !== o.pack) warn.push('沿用存檔當時的元件，新修正要重開遊戲才生效');
    let snap = SS.fromBytes(b), took = 0; const opt = { fs: (s) => o.rules.merge(s), keepOverlays: true, dev: j.dev, notes: warn };
    await atStop(j, (eip, cpu) => {
      const bad = o.rules.check(p.opened); if (bad) throw new Error(bad);
      say(j, 'busy'); const t = now(), changed = o.rules.changed(p.opened).filter((f) => !/(\.log|log\.txt)$/i.test(f)); if (changed.length) warn.push('存檔之後改過的檔案：' + changed.join('、') + '。遊戲再寫入時會以存檔當時的內容為準');
      const real = o.realNow(), next = SS.load(cpu, snap, opt); pack = p.pack;
      if (o.rules.after) { o.rules.after(); o.rules.after = null; } if (o.afterLoad) o.afterLoad(p.extra, cpu);
      took = o.realNow() - real; return next;
    });
    snap = null; say(j, 'done', Object.assign({ ms: Math.round(took), bytes: b.length }, warn.length ? { note: warn.join('。') + '。' } : null));
  };
  const pump = async () => {
    if (running) return; running = true;
    while (jobs.length) { const j = jobs.shift(); try { if (j.op === 'save') await save(j); else if (j.op === 'load') await load(j); else throw new Error('不認得的要求'); } catch (e) { say(j, 'error', { reason: words(e) }); } }
    running = false;
  };
  return { request(m) { jobs.push({ op: m.op, id: m.id, name: m.name, dev: m.dev === true }); pump(); }, busy: () => running };
}

module.exports = { createStateSlots, createFileRules, opfsStore, fingerprint, safeName };
