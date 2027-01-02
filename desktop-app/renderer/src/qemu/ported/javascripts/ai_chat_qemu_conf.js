// AiChatQemuConf: configuration of the in-browser QEMU (/run-qemu-conf and the menu bar of its windows), and the places for the system's changes.
//   Settings (localStorage)   redmine_ai_chat_qemu_swap     "4G" | "off" | nothing: the default (ai_chat_terminal.js reads it)
//                             redmine_ai_chat_qemu_place    {terminal|desktop: {at:"mem"|"disk"|"fap", size:"1"|"2"|"4", fap, path}}
//                             redmine_ai_chat_qemu_mounts   [{fap, path:"/folder", at:"/mnt/x", mode:"ro"|"rw", guest:"all"|"terminal"|"desktop"}]
//   ai_chat_terminal.js calls connect, menuBar, stateItems, openDisk, track, guestSetup, full;  ai_chat.js calls open.
//
// The guest's data disk (the writable layer of its system) is a file in the emulator's memory file system, whatever is chosen: the
// machine has the same devices in all cases, which hibernate images depend on. All writes to that file run on the page's thread.
// track() notes which 64 KiB chunks they touch; two seconds later the changed chunks, copied at one moment, go to a worker that keeps
// them in a file of the browser's private storage. So the stored disk is always what a power cut at that moment would have left.
(function () {
  'use strict';
  const PLACE_KEY = 'redmine_ai_chat_qemu_place', MOUNT_KEY = 'redmine_ai_chat_qemu_mounts', SWAP_KEY = 'redmine_ai_chat_qemu_swap';
  const PREFIX = 'qemu-disk-', CHUNK = 65536, DISK = '/disk/data.img', DELAY = 2000, HIBERNATE_MAX = 1536 * 1048576;
  const zh = () => /^zh/i.test(document.documentElement.lang || ''), T = (z, e) => zh() ? z : e;
  const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  const mb = n => n >= 1073741824 ? (n / 1073741824).toFixed(1).replace(/\.0$/, '') + ' GB' : Math.round(n / 1048576) + ' MB';
  const readJson = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v && typeof v === 'object' ? v : d; } catch (e) { return d; } };
  const kind = key => key === 'desktop' ? 'desktop' : 'terminal', guestName = g => g === 'desktop' ? T('桌面', 'Desktop') : T('終端機', 'Terminal');
  const errText = e => String((e && e.message) || e);
  let api = {};   // what ai_chat_terminal.js gives: machine(), guests, exec, say, setSwap, transfer, stateMenu, points
  const machineNow = () => { const m = api.machine && api.machine(); return m && m.state !== 'stopped' && m.state !== 'hibernated' ? m : null; };

  function places() {
    const p = readJson(PLACE_KEY, {}), one = (v, g) => ({ at: v && /^(disk|fap)$/.test(v.at) ? v.at : 'mem', size: v && /^[124]$/.test(v.size) ? v.size : '1', fap: String((v && v.fap) || ''), path: String((v && v.path) || '/qemu/' + g + '.img') });
    return { terminal: one(p.terminal, 'terminal'), desktop: one(p.desktop, 'desktop') };
  }
  function mounts() {
    const l = readJson(MOUNT_KEY, []);
    return (Array.isArray(l) ? l : []).filter(m => m && m.fap && m.at).map(m => ({ fap: String(m.fap), path: String(m.path || '/'), at: String(m.at), mode: m.mode === 'rw' ? 'rw' : 'ro', guest: /^(terminal|desktop)$/.test(m.guest) ? m.guest : 'all' }));
  }

  // ---------------------------------------------------------------- the disk file, in a worker (synchronous access exists only there)
  // Two heads of 384 KiB, then chunks: 'AQVD' | u32 version | u32 generation | u32 chunks | u32 length of JSON | u32 sum | JSON | at 64 KiB: i32 slot[chunks] (-1: zeros)
  // A change goes to slots that neither head uses; then the older head is written anew. Whatever is cut off, one head with all its chunks remains.
  function workerMain() {
    const CH = 65536, HEAD = 393216, DATA = 2 * HEAD;
    let h = null, name = '', table = null, gen = 0, meta = null, free = [], end = 0, queue = Promise.resolve();
    const sum = b => { const u = new Uint32Array(b.buffer); let a = 0x811c9dc5; for (let i = 0; i < u.length; i++) { if (i !== 5) { a = Math.imul(a ^ u[i], 16777619); } } return a >>> 0; };
    const put = (b, at) => { const n = h.write(b, { at: at }); if (n !== b.length) { throw new Error('the browser storage took ' + n + ' of ' + b.length + ' bytes'); } };
    function readHead(slot) {
      const b = new Uint8Array(HEAD), d = new DataView(b.buffer);
      if (h.read(b, { at: slot * HEAD }) !== HEAD || d.getUint32(0, true) !== 0x44565141 || d.getUint32(4, true) !== 1 || d.getUint32(20, true) !== sum(b)) { return null; }
      return { gen: d.getUint32(8, true), table: new Int32Array(b.buffer, CH, d.getUint32(12, true)).slice(), meta: JSON.parse(new TextDecoder().decode(b.slice(24, 24 + d.getUint32(16, true)))) };
    }
    function writeHead(t, m) {
      const b = new Uint8Array(HEAD), d = new DataView(b.buffer), j = new TextEncoder().encode(JSON.stringify(m));
      if (j.length > CH - 24) { throw new Error('description too long'); }
      d.setUint32(0, 0x44565141, true); d.setUint32(4, 1, true); d.setUint32(8, gen + 1, true); d.setUint32(12, t.length, true); d.setUint32(16, j.length, true);
      b.set(j, 24); new Int32Array(b.buffer, CH, t.length).set(t); d.setUint32(20, sum(b), true);
      put(b, ((gen + 1) & 1) * HEAD); h.flush();
      gen++; table = t; meta = m;
    }
    const used = () => { let n = 0; if (table) { for (let i = 0; i < table.length; i++) { if (table[i] >= 0) { n++; } } } return n * CH; };
    async function open(n, create) {
      name = n;
      const dir = await navigator.storage.getDirectory();
      h = await (await dir.getFileHandle(name, { create: create })).createSyncAccessHandle();
      const a = readHead(0), b = readHead(1), best = a && b ? (((a.gen - b.gen) | 0) > 0 ? a : b) : a || b;
      if (best) {
        gen = best.gen; table = best.table; meta = best.meta; free = []; end = 0;
        const on = new Set(); table.forEach(s => { if (s >= 0) { on.add(s); end = Math.max(end, s + 1); } });
        for (let i = 0; i < end; i++) { if (!on.has(i)) { free.push(i); } }
      } else {
        // the first head goes to place 1: as long as place 0 is empty, no disk was ever complete here
        const b = new Uint8Array(4); h.read(b, { at: 0 });
        if (b.some(x => x)) { throw new Error('damaged'); }
        if (create) { h.truncate(0); }
      }
      return { meta: meta, size: table ? table.length * CH : 0, used: used() };
    }
    function commit(m) {
      const t = table && table.length === m.chunks ? table.slice() : new Int32Array(m.chunks).fill(-1), old = table && t.length !== table.length ? Array.from(table).filter(s => s >= 0) : [], f = free.slice();
      let e = end, at = 0;
      for (let k = 0; k < m.idx.length; k++) {
        const c = m.idx[k], zero = c < 0, i = zero ? -1 - c : c;
        if (t[i] >= 0) { old.push(t[i]); }
        if (zero) { t[i] = -1; continue; }
        const s = f.length ? f.pop() : e++;
        put(m.data.subarray(at, at + CH), DATA + s * CH); at += CH; t[i] = s;
      }
      h.flush(); writeHead(t, m.meta);
      free = f.concat(old); end = e;
      return { used: used() };
    }
    // the chunks in portions of 32 MB, in the order of the disk
    function load() {
      const all = []; table.forEach((s, i) => { if (s >= 0) { all.push(i); } });
      for (let k = 0; k < all.length; k += 512) {
        const idx = Int32Array.from(all.slice(k, k + 512)), data = new Uint8Array(idx.length * CH);
        idx.forEach((i, j) => { if (h.read(data.subarray(j * CH, (j + 1) * CH), { at: DATA + table[i] * CH }) !== CH) { throw new Error('the virtual disk is cut off'); } });
        postMessage({ part: { idx: idx, data: data } }, [data.buffer]);
      }
      return {};
    }
    onmessage = ev => { queue = queue.then(async () => {
      const m = ev.data; let r;
      try {
        if (m.op === 'open') { r = await open(m.name, m.create); } else if (m.op === 'load') { r = load(); } else if (m.op === 'commit') { r = commit(m); }
        else if (m.op === 'meta') { writeHead(table.slice(), m.meta); r = {}; } else if (m.op === 'close') { if (h) { h.close(); h = null; } r = {}; }
        postMessage({ done: r });
      } catch (e) { postMessage({ failed: /NoModificationAllowed/.test(e.name) ? 'in-use' : String((e && e.message) || e) }); }
    }); };
  }

  const canStore = () => !!(window.isSecureContext && navigator.storage && navigator.storage.getDirectory && window.Worker);
  async function diskFile(name, create) {
    if (!canStore()) { throw new Error(T('這個瀏覽器沒有私有檔案儲存空間', 'this browser has no private file storage')); }
    const url = URL.createObjectURL(new Blob(['(' + workerMain + ')()'], { type: 'text/javascript' })), w = new Worker(url), waits = [];
    w.onmessage = ev => { const m = ev.data; if (m.part) { waits[0].part(m.part); return; } const x = waits.shift(); if (m.failed) { x.no(new Error(m.failed)); } else { x.ok(m.done); } };
    w.onerror = e => { waits.splice(0).forEach(x => x.no(new Error(e.message || 'the disk worker ended'))); };
    const call = (msg, move, part) => new Promise((ok, no) => { waits.push({ ok: ok, no: no, part: part }); w.postMessage(msg, move || []); });
    const end = () => { w.terminate(); URL.revokeObjectURL(url); };
    try {
      const info = await call({ op: 'open', name: name, create: !!create });
      return { info: info, call: call, close: () => call({ op: 'close' }).catch(() => {}).then(end) };
    } catch (e) {
      end();
      if (e.message === 'in-use') { throw new Error(T('這個虛擬磁碟正在另一個分頁使用，請先關閉那一頁', 'this virtual disk is in use in another tab; close that page first')); }
      if (e.message === 'damaged') { throw new Error(T('虛擬磁碟「' + name + '」無法讀取。可在設定的「總覽」刪除它', 'the virtual disk "' + name + '" cannot be read; it can be deleted in Configure > Overview')); }
      throw e;
    }
  }

  // room for a disk: an ArrayBuffer of its own ends below 2 GB, a wasm memory (pages of 64 KiB) does not
  const room = n => new Uint8Array(new WebAssembly.Memory({ initial: n / CHUNK }).buffer);
  const zeroAt = (u32, c) => { for (let i = c * (CHUNK / 4), e = i + CHUNK / 4; i < e; i++) { if (u32[i]) { return false; } } return true; };
  const words = b => new Uint32Array(b.buffer, b.byteOffset, b.length >>> 2);

  // A disk that is kept. bytes(): its contents now (the emulator's file, or what was loaded for it).
  function makeDisk(name, file, meta, contents) {
    let node = null, flags = new Uint8Array(contents.length / CHUNK), list = [], timer = null, busy = null, ended = null, told = false;
    const bytes = () => node ? node.contents : contents;
    const later = ms => { if (!timer && !ended) { timer = setTimeout(() => { timer = null; flush().catch(() => {}); }, ms); } };
    const mark = c => { if (!flags[c]) { flags[c] = 1; list.push(c); } };
    const disk = {
      name: name, meta: meta, used: file.info.used, say: () => {},
      bytes: bytes,
      size: () => contents.length,
      setNode: n => { node = n; contents = n.contents; },
      touched: (pos, n) => { if (n > 0) { for (let c = Math.floor(pos / CHUNK), e = Math.floor((pos + n - 1) / CHUNK); c <= e; c++) { mark(c); } later(DELAY); } },
      markAll: () => { for (let c = 0; c < flags.length; c++) { mark(c); } },
      flush: flush, saveBack: saveBack, unsaved: () => list.length > 0 || !meta.saved || meta.saved.rev !== meta.rev,
      drop: () => { clearTimeout(timer); ended = Promise.resolve(); return file.close(); },   // without saving
      saveMeta: () => file.call({ op: 'meta', meta: meta }),
      close: () => {
        if (!ended) {
          if (timer) { clearTimeout(timer); timer = null; }
          ended = closing = (async () => {
            try { await flush(); if (meta.at === 'fap') { await saveBack(); } } catch (e) { disk.say(T('虛擬磁碟沒有完整存好：', 'the virtual disk was not saved completely: ') + errText(e), '31'); }
            await file.close();
          })();
        }
        return ended;
      }
    };
    // everything changed so far is in the browser's storage when this resolves
    async function flush() {
      while (busy) { await busy.catch(() => {}); }
      if (!list.length) { return; }
      const b = bytes(), u = words(b), now = list, idx = new Int32Array(now.length);
      let n = 0;
      list = []; now.forEach((c, k) => { flags[c] = 0; if (zeroAt(u, c)) { idx[k] = -1 - c; } else { idx[k] = c; n++; } });
      const data = new Uint8Array(n * CHUNK); let at = 0;
      idx.forEach(c => { if (c >= 0) { data.set(b.subarray(c * CHUNK, (c + 1) * CHUNK), at); at += CHUNK; } });
      meta.rev = (meta.rev || 0) + 1; meta.time = Date.now();
      busy = file.call({ op: 'commit', chunks: b.length / CHUNK, idx: idx, data: data, meta: meta }, [data.buffer]);
      try { disk.used = (await busy).used; told = false; } catch (e) {
        now.forEach(mark); later(10000);
        if (!told) { told = true; disk.say(T('虛擬磁碟存不進瀏覽器儲存空間（會繼續重試）：', 'the virtual disk could not be stored in the browser (trying again): ') + errText(e), '31'); }
        throw e;
      } finally { busy = null; }
    }
    // the image file on the PC: written whole, the browser offers nothing else. One changed by somebody else meanwhile is left alone.
    async function saveBack() {
      await flush();
      const rev = meta.rev, blob = imageBlob(bytes());
      let path = meta.path, f = await fapFile(meta.fap, path, false);
      const now = f ? await f.getFile() : null;
      if (now && !(meta.saved && meta.saved.size === now.size && meta.saved.mtime === now.lastModified)) { path = path.replace(/(\.img)?$/i, '-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.img'); }
      f = await fapFile(meta.fap, path, true);
      const w = await f.createWritable();
      try { await w.write(blob); await w.close(); } catch (e) { try { await w.abort(); } catch (x) { /* gone */ } throw e; }
      const done = await f.getFile();
      if (path !== meta.path) { disk.say(T('電腦上的映像檔已被別的程式改過，所以另存為 ', 'the image file was changed by something else; saved beside it as ') + path, '33'); return path; }
      meta.saved = { rev: rev, size: done.size, mtime: done.lastModified };
      await disk.saveMeta();
      return path;
    }
    return disk;
  }
  let closing = null;

  // the raw image; the runs of zeros share one piece
  const ZERO = () => new Blob([new Uint8Array(1048576)]);
  function imageBlob(b) {
    const u = words(b), total = b.length / CHUNK, out = [], z = ZERO();
    for (let c = 0; c < total;) {
      const zero = zeroAt(u, c), from = c;
      do { c++; } while (c < total && (c - from) * CHUNK < (zero ? 1048576 : 33554432) && zeroAt(u, c) === zero);
      out.push(zero ? z.slice(0, (c - from) * CHUNK) : new Blob([b.slice(from * CHUNK, c * CHUNK)]));
    }
    return new Blob(out, { type: 'application/octet-stream' });
  }

  // ---------------------------------------------------------------- folders of the PC
  const faps = () => window.AiChatFapStore ? window.AiChatFapStore.getAll().catch(() => []) : Promise.resolve([]);
  async function fapHandle(label, mode) {
    css();
    const rec = (await faps()).filter(r => r.label === label)[0];
    if (!rec) { throw new Error(T('找不到 FAP「' + label + '」', 'no File Access Point named "' + label + '"')); }
    if (!(window.AiChatApp ? await window.AiChatApp.checkFapPermission(rec, mode) : (await rec.handle.queryPermission({ mode: mode })) === 'granted')) { throw new Error(T('沒有取得資料夾「' + label + '」的授權', 'access to "' + label + '" was not authorized')); }
    return rec.handle;
  }
  async function fapFile(label, path, create) {
    let dir = await fapHandle(label, 'readwrite');
    const parts = path.split('/').filter(Boolean), file = parts.pop();
    try { for (const p of parts) { dir = await dir.getDirectoryHandle(p, { create: create }); } return await dir.getFileHandle(file, { create: create }); } catch (e) { if (!create && e.name === 'NotFoundError') { return null; } throw e; }
  }

  // ---------------------------------------------------------------- at the start of a machine
  const hash = s => { let a = 0x811c9dc5; for (const c of s) { a = Math.imul(a ^ c.codePointAt(0), 16777619); } return (a >>> 0).toString(16); };
  const diskName = (g, p) => PREFIX + g + (p.at === 'fap' ? '-fap-' + hash(p.fap + '\n' + p.path) : '');
  function fromBase(base, gigabytes) {
    const d = new DataView(base.buffer, base.byteOffset, base.byteLength), chunk = d.getUint32(4, true), size = d.getUint32(8, true), count = d.getUint32(12, true);
    // hibernate images hold the size in 32 bits: the largest disk is one chunk short of 4 GB
    const b = room(Math.max(size, Math.min(gigabytes * 1073741824, 4294967296 - CHUNK)));
    for (let i = 0; i < count; i++) { b.set(base.subarray(16 + count * 4 + i * chunk, 16 + count * 4 + (i + 1) * chunk), d.getUint32(16 + i * 4, true) * chunk); }
    return { bytes: b, grow: b.length > size };
  }
  async function fromFile(f) {
    if (f.size % CHUNK || f.size < 16 * 1048576 || f.size >= 4294967296) { throw new Error(T('映像檔大小不對（要小於 4 GB 的 raw 映像檔）：', 'not a raw image of less than 4 GB: ') + f.name); }
    const head = new Uint8Array(await f.slice(1080, 1082).arrayBuffer());
    if (head[0] !== 0x53 || head[1] !== 0xef) { throw new Error(T('這不是系統變更用的映像檔（沒有 ext4）：', 'not an image for the system\'s changes (no ext4): ') + f.name); }
    const b = room(f.size);
    for (let at = 0; at < f.size; at += 33554432) { b.set(new Uint8Array(await f.slice(at, at + 33554432).arrayBuffer()), at); }
    return b;
  }
  const when = t => t ? new Date(t).toLocaleString() : '?';

  // -> the kept disk of this guest, or null: in memory. Fails rather than start a machine whose changes would be lost without a word.
  async function openDisk(guestKey, base, say) {
    const g = kind(guestKey), p = places()[g], image = ((api.guests || {})[guestKey] || {}).imageTag;
    if (p.at === 'mem') { return null; }
    if (closing) { await closing; }
    const name = diskName(g, p);
    let handle = null, onPc = null;
    if (p.at === 'fap') { handle = await fapFile(p.fap, p.path, false); onPc = handle ? await handle.getFile() : null; }
    const file = await diskFile(name, true);
    try {
      let meta = file.info.meta, take = !meta;
      if (meta && onPc) {
        const same = meta.saved && meta.saved.size === onPc.size && meta.saved.mtime === onPc.lastModified, unsaved = !meta.saved || meta.saved.rev !== meta.rev;
        take = !same;
        if (unsaved) {
          const ask = window.AiChatDialog && window.AiChatDialog.choose ? await window.AiChatDialog.choose(T('上次有變更沒有存回映像檔。要用哪一份開機？', 'The last changes were not saved to the image file. Start with which one?'), [
            { value: 'here', label: T('瀏覽器內的副本（' + when(meta.time) + '）', 'the copy in the browser (' + when(meta.time) + ')') }, { value: 'file', label: T('電腦上的映像檔（' + when(onPc.lastModified) + '）', 'the image file on the PC (' + when(onPc.lastModified) + ')') }], 'here') : 'here';
          if (!ask) { throw new Error(T('已取消', 'cancelled')); }
          take = ask === 'file';
        }
      }
      let bytes, grow = !!(meta && meta.grow), fresh = false;
      if (take && onPc) { say(T('讀取映像檔 ', 'reading the image file ') + p.fap + p.path + ' ...'); bytes = await fromFile(onPc); grow = false; }
      else if (take) { const n = fromBase(base, +p.size); bytes = n.bytes; grow = n.grow; fresh = true; }
      else {
        bytes = room(file.info.size);
        await file.call({ op: 'load' }, null, x => x.idx.forEach((c, k) => bytes.set(x.data.subarray(k * CHUNK, (k + 1) * CHUNK), c * CHUNK)));
      }
      if (take) { meta = { guest: g, at: p.at, fap: p.fap, path: p.path, image: image, rev: 0, made: Date.now(), grow: grow, saved: null }; }
      const disk = makeDisk(name, file, meta, bytes);
      if (take) { disk.markAll(); await disk.flush(); if (onPc) { meta.saved = { rev: meta.rev, size: onPc.size, mtime: onPc.lastModified }; await disk.saveMeta(); } }
      else if (onPc && !(meta.saved && meta.saved.size === onPc.size && meta.saved.mtime === onPc.lastModified)) { meta.saved = { rev: -1, size: onPc.size, mtime: onPc.lastModified }; }   // the user chose the browser's copy: it may replace that file
      if (!take && image && meta.image !== image) { say(T('注意：這個虛擬磁碟是配合另一版系統建立的，可能有套件不相容', 'note: this virtual disk was made with another version of the system; some packages may not fit'), '33'); }
      say((fresh ? T('新的虛擬磁碟：', 'new virtual disk: ') : T('虛擬磁碟：', 'virtual disk: ')) + whereText(meta) + T('，已用 ', ', used ') + mb(disk.used));
      return disk;
    } catch (e) { await file.close(); throw e; }
  }
  const whereText = m => m.at === 'fap' ? 'FAP ' + m.fap + m.path : T('瀏覽器儲存空間', 'browser storage');

  // In preRun, after the disk file was made (or here, for a kept disk): from now on its writes are noted.
  function track(machine, FS) {
    if (machine.disk) {
      try { FS.mkdir('/disk'); } catch (e) { /* exists */ }
      FS.writeFile(DISK, new Uint8Array(0));
      const n = FS.lookupPath(DISK).node; n.contents = machine.disk.bytes(); n.usedBytes = n.contents.length;
      machine.disk.setNode(n); machine.disk.say = (t, c) => api.say(machine, '[' + t + ']', c || '33');
    }
    let node; try { node = FS.lookupPath(DISK).node; } catch (e) { return; }
    const ops = node.stream_ops, all = (pos, n) => { if (machine.disk) { machine.disk.touched(pos, n); } };
    machine.diskNode = node;
    node.stream_ops = Object.assign({}, ops, {
      write: function (stream, buffer, offset, length, position) { const n = ops.write.apply(ops, arguments); all(position, n); return n; }
    });
  }

  // at the first prompt: a new disk larger than the file system prepared for it
  async function guestSetup(machine) {
    const d = machine.disk;
    if (!d || !d.meta.grow) { return; }
    const r = await api.exec(machine, 'M=$(mktemp -d); mount /dev/vdb $M && resize2fs /dev/vdb >/dev/null 2>&1; R=$?; umount $M; rmdir $M; (exit $R)', 120000);
    if (r.ok) { d.meta.grow = false; await d.flush(); await d.saveMeta(); }
    api.say(machine, r.ok ? T('[虛擬磁碟已擴大到 ', '[the virtual disk has now ') + mb(d.size()) + ']' : T('[虛擬磁碟無法擴大，下次開機再試]', '[the virtual disk could not be enlarged; tried again at the next start]'), r.ok ? '90' : '31');
  }

  // what an image cannot hold: '' or why
  const full = machine => machine.disk && machine.disk.used > HIBERNATE_MAX ? T('虛擬磁碟已用 ', 'the virtual disk holds ') + mb(machine.disk.used) + T('，超過休眠影像的上限 ', ', more than an image can: ') + mb(HIBERNATE_MAX) : '';

  // The running machine, whose changes are in memory, goes on with a kept disk.
  async function carry(machine, p) {
    const g = kind(machine.guestKey), name = diskName(g, p);
    let onPc = null;
    if (p.at === 'fap') { const f = await fapFile(p.fap, p.path, false); onPc = f ? await f.getFile() : null; }
    // a machine restored from an image of before 2027-01-03 has no journal: without one a closed tab can damage the file system
    const journal = machine.diskNode.contents[1024 + 92] & 4;
    const add = 'M=$(mktemp -d); mount /dev/vdb $M && tune2fs -j /dev/vdb >/dev/null 2>&1; R=$?; umount $M; rmdir $M; sync; (exit $R)';
    try { const r = await api.exec(machine, journal ? 'sync' : add, 60000); if (!journal) { api.say(machine, r.ok ? T('[這台機器的磁碟沒有日誌，已加上；下次開機起才有斷電保護]', '[the disk of this machine had no journal; one was added and protects it from the next start on]') : T('[這台機器的磁碟沒有日誌，突然關閉分頁可能損壞檔案系統]', '[the disk of this machine has no journal: closing the tab suddenly can damage the file system]'), '33'); } } catch (e) { if (!journal) { throw e; } }
    if (closing) { await closing; }
    const file = await diskFile(name, true);
    const meta = { guest: g, at: p.at, fap: p.fap, path: p.path, image: ((api.guests || {})[machine.guestKey] || {}).imageTag, rev: (file.info.meta && file.info.meta.rev) || 0, made: Date.now(), grow: false, saved: onPc ? { rev: -1, size: onPc.size, mtime: onPc.lastModified } : null };
    const disk = makeDisk(name, file, meta, machine.diskNode.contents);
    disk.setNode(machine.diskNode); disk.say = (t, c) => api.say(machine, '[' + t + ']', c || '33');
    disk.markAll(); machine.disk = disk;
    try { await disk.flush(); } catch (e) { machine.disk = null; await disk.drop(); throw e; }
    if (p.at === 'fap') { await disk.saveBack(); }
  }

  const storeNow = () => { const m = machineNow(); if (m && m.disk) { m.disk.flush().catch(() => {}); } };
  window.addEventListener('pagehide', storeNow);
  document.addEventListener('visibilitychange', () => { if (document.hidden) { storeNow(); } });

  // ---------------------------------------------------------------- what is stored
  async function disks() {
    const out = [], m = machineNow();
    if (!canStore()) { return out; }
    const dir = await navigator.storage.getDirectory(), names = [];
    for await (const n of dir.keys()) { if (n.indexOf(PREFIX) === 0) { names.push(n); } }
    for (const n of names.sort()) {
      if (m && m.disk && m.disk.name === n) { out.push({ name: n, meta: m.disk.meta, size: m.disk.size(), used: m.disk.used, live: m.disk }); continue; }
      try { const f = await diskFile(n, false); await f.close(); out.push({ name: n, meta: f.info.meta || {}, size: f.info.size, used: f.info.used }); } catch (e) { out.push({ name: n, meta: {}, size: 0, used: 0, error: errText(e) }); }
    }
    return out;
  }
  async function exportDisk(d) {
    let blob;
    if (d.live) { await d.live.flush(); blob = imageBlob(d.live.bytes()); } else {
      const f = await diskFile(d.name, false);
      try {
        const out = [], z = ZERO(), gap = n => { for (; n > 0; n -= 16) { out.push(z.slice(0, Math.min(n, 16) * CHUNK)); } }; let at = 0;
        await f.call({ op: 'load' }, null, x => {
          for (let k = 0; k < x.idx.length;) { const a = k; gap(x.idx[k] - at); do { k++; } while (k < x.idx.length && x.idx[k] === x.idx[k - 1] + 1); out.push(new Blob([x.data.subarray(a * CHUNK, k * CHUNK)])); at = x.idx[k - 1] + 1; }
        });
        gap(f.info.size / CHUNK - at); blob = new Blob(out, { type: 'application/octet-stream' });
      } finally { await f.close(); }
    }
    const a = document.createElement('a'), url = URL.createObjectURL(blob);
    a.href = url; a.download = 'qemu-' + (d.meta.guest || 'disk') + '-' + new Date().toISOString().slice(0, 10) + '.img';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 600000);
  }
  const removeDisk = async name => (await navigator.storage.getDirectory()).removeEntry(name);
  function assetStore(mode, fn) {
    return new Promise((ok, no) => {
      const q = indexedDB.open('AiChatQemuAssets', 1);
      q.onupgradeneeded = () => q.result.createObjectStore('assets', { keyPath: 'name' });
      q.onerror = () => no(q.error);
      q.onsuccess = () => { const tx = q.result.transaction('assets', mode), r = fn(tx.objectStore('assets')); tx.oncomplete = () => { q.result.close(); ok(r.result); }; tx.onerror = () => no(tx.error); };
    });
  }

  // ---------------------------------------------------------------- the dialog
  const NAME = a => ({ mem: T('記憶體', 'Memory'), disk: T('瀏覽器內的虛擬磁碟', 'Virtual disk in the browser'), fap: T('FAP 內的映像檔', 'Image file in a FAP') })[a];
  const CSS = '#ai-chat-fap-permission-overlay{z-index:99999!important}' +   // it asks on behalf of this dialog and of floating windows
    '.ai-qconf-ov{position:fixed;inset:0;background:rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;z-index:400}' +
    '.ai-qconf{background:#fff;color:#222;border-radius:6px;width:min(1000px,95vw);height:min(720px,92vh);display:flex;flex-direction:column;box-shadow:0 4px 24px rgba(0,0,0,.3);overflow:hidden;font-size:14px;line-height:1.5;text-align:left}' +
    '.ai-qconf *{box-sizing:border-box;min-width:0}.ai-qconf>header{display:flex;align-items:center;padding:8px 16px;border-bottom:1px solid #d7dde4}.ai-qconf h2{font-size:16px;margin:0;padding:0;border:0;flex:1;color:#222}' +
    '.ai-qconf-x{border:0;background:none;font-size:20px;line-height:1;color:#666;padding:4px 8px;cursor:pointer}.ai-qconf-main{flex:1;display:flex;min-height:0}' +
    '.ai-qconf nav{width:180px;flex:none;background:#f6f7f9;border-right:1px solid #e0e4e9;padding:10px 8px;display:flex;flex-direction:column;gap:3px}.ai-qconf nav button{text-align:left;border:0;background:none;border-radius:4px;padding:8px 10px;cursor:pointer;color:inherit;font:inherit}' +
    '.ai-qconf nav button:hover{background:#e8edf3}.ai-qconf nav [aria-current=page]{background:#dbe7f4;font-weight:bold}.ai-qconf-pane{flex:1;overflow:auto;padding:16px 20px}.ai-qconf-pane h3{margin:0 0 4px;font-size:15px;color:#222}.ai-qconf-pane h3:not(:first-child){margin-top:24px}' +
    '.ai-qconf-pane p{margin:0 0 10px;color:#444;max-width:70ch}.ai-qconf-when{display:inline-block;font-size:12px;font-weight:normal;border-radius:10px;padding:1px 9px;white-space:nowrap;background:#fff0cc;color:#6d4700}.ai-qconf-when.now{background:#dcefdc;color:#1d5c1d}.ai-qconf-when.perm{background:#fbdede;color:#8c1c1c}' +
    '.ai-qconf-row{display:flex;flex-wrap:wrap;gap:8px 10px;align-items:center;margin:8px 0}.ai-qconf input[type=text],.ai-qconf select{border:1px solid #9aa7b5;border-radius:4px;padding:5px 7px;background:#fff;color:#222;font:inherit;height:auto;margin:0;width:auto;max-width:100%}' +
    '.ai-qconf-seg{display:inline-flex;border:1px solid #9fb2c6;border-radius:5px;overflow:hidden}.ai-qconf-seg button{border:0;background:#fff;padding:6px 12px;cursor:pointer;color:#222;font:inherit}.ai-qconf-seg [aria-pressed=true]{background:#3e6d9c;color:#fff}' +
    '.ai-qconf-opt{display:grid;grid-template-columns:20px 1fr;gap:2px 8px;border:1px solid #cdd5de;border-radius:5px;padding:10px 12px;margin:7px 0;cursor:pointer;float:none;width:auto;text-align:left;font-weight:normal}.ai-qconf-opt.on{border-color:#3e6d9c;background:#f2f7fc}' +
    '.ai-qconf-opt input[type=radio]{margin:4px 0 0}.ai-qconf-opt>span{grid-column:2;color:#555;font-size:13px}.ai-qconf-opt .sub{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;margin-top:6px;color:#222}' +
    '.ai-qconf-eff{border:1px solid #d9c58a;background:#fffaeb;border-radius:5px;padding:10px 14px;margin:12px 0}.ai-qconf-eff dl{display:grid;grid-template-columns:max-content 1fr;gap:5px 14px;margin:0}.ai-qconf-eff dt{font-weight:bold}.ai-qconf-eff dd{margin:0}' +
    '.ai-qconf-btn{border:1px solid #9aa7b5;background:#f5f7f9;border-radius:4px;padding:5px 12px;cursor:pointer;color:#222;font:inherit}.ai-qconf-btn:hover{background:#e6ecf2}.ai-qconf-btn.pri{background:#3e6d9c;border-color:#3e6d9c;color:#fff}.ai-qconf-btn.del{color:#9a1f1f}.ai-qconf-btn:disabled{opacity:.55;cursor:default}' +
    '.ai-qconf-tw{overflow-x:auto}.ai-qconf table{border-collapse:collapse;width:100%;font-size:13px}.ai-qconf th{text-align:left;border-bottom:2px solid #ccd3db;padding:5px 8px;white-space:nowrap}.ai-qconf td{text-align:left;border-bottom:1px solid #e3e7ec;padding:7px 8px;vertical-align:middle}.ai-qconf td input[type=text]{width:100%;min-width:110px}' +
    '.ai-qconf input.bad{border-color:#b32020;background:#fff1f1}.ai-qconf-err{color:#a01717;font-size:13px;min-height:20px}.ai-qconf>footer{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:10px 16px;border-top:1px solid #d7dde4;background:#fafbfc}.ai-qconf-pend{flex:1 1 200px;font-size:13px}' +
    '.ai-qconf-bar{display:flex;align-items:center;background:#f6f8fb;color:#222;border-bottom:1px solid #c5cfd9;padding:0 6px;flex:none;position:relative;z-index:21;font-size:13px}.ai-qconf-bar .ai-terminal-export-wrap>button{border:0;border-radius:0;background:none;color:#222;font-size:13px;padding:5px 12px;cursor:pointer}' +
    '.ai-qconf-bar .ai-terminal-export-wrap>button:hover,.ai-qconf-bar .ai-terminal-export-wrap>button[aria-expanded=true]{background:#d8e4f1}.ai-qconf-bar .ai-terminal-export-menu{left:0;right:auto;margin-top:0;max-height:60vh;overflow:auto}.ai-qconf-bar .ai-terminal-export-item:disabled{color:#767676;cursor:default}' +
    '.ai-qconf-state{margin-left:auto;color:#555;font-size:12px;padding:0 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}@media(max-width:700px){.ai-qconf-main{flex-direction:column}.ai-qconf nav{width:auto;flex-direction:row;flex-wrap:wrap}.ai-qconf-pane{padding:12px}.ai-qconf-state{display:none}}';
  function css() { if (!document.getElementById('ai-qconf-css')) { const s = document.createElement('style'); s.id = 'ai-qconf-css'; s.textContent = CSS; document.head.appendChild(s); } }

  const WHEN = { next: () => '<span class="ai-qconf-when">' + T('下次開機生效', 'at the next start') + '</span>', perm: () => '<span class="ai-qconf-when perm">' + T('立即執行，無法復原', 'at once, cannot be undone') + '</span>' };
  const sel = (k, label, v, o) => '<select data-k="' + k + '" aria-label="' + esc(label) + '">' + o.map(x => '<option value="' + esc(x[0]) + '"' + (x[0] === v ? ' selected' : '') + '>' + esc(x[1]) + '</option>').join('') + '</select>';
  const btn = (act, text, more) => '<button type="button" class="ai-qconf-btn ' + (/del/.test(more || '') ? 'del' : '') + '" data-a="' + act + '"' + (more || '').replace('del', '') + '>' + text + '</button>';
  const notes = l => '<div class="ai-qconf-eff"><dl>' + l.map(x => '<dt>' + x[0] + '</dt><dd>' + x[1] + '</dd>').join('') + '</dl>';
  const badPath = p => /(^|\/)\.\.?(\/|$)/.test(p);

  // what is wrong with the mounts: {text, row} or null
  function mountProblem(list) {
    const seen = [];
    for (let i = 0; i < list.length; i++) {
      const m = list[i], at = m.at.replace(/\/+$/, '');
      if (!/^\/(mnt|media|home|root|srv)\/[^\s'"\\$`;]+$/.test(at) || badPath(at) || /^\/mnt\/share(\/|$)/.test(at)) { return { row: i, text: T('機器內路徑要在 /mnt、/media、/home、/root 或 /srv 之下，不含空白，也不能是 /mnt/share。', 'The path in the guest must be below /mnt, /media, /home, /root or /srv, without spaces, and not /mnt/share.') }; }
      if (badPath(m.path)) { return { row: i, text: T('子資料夾不能含「..」。', 'The folder cannot contain "..".') }; }
      if (seen.some(s => s.at === at && (s.guest === m.guest || s.guest === 'all' || m.guest === 'all'))) { return { row: i, text: T('同一台機器有兩個掛載使用 ', 'Two mounts of one machine use ') + at + T('。', '.') }; }
      seen.push({ at: at, guest: m.guest });
    }
    return null;
  }

  let closeDialog = null;
  function open(page, session) {
    if (closeDialog) { closeDialog(); }
    css(); page = page || 'sum';
    const swapNow = () => { let t = ''; try { t = localStorage.getItem(SWAP_KEY) || ''; } catch (e) { /* none */ } return t || 'default'; };
    const load = () => ({ swap: swapNow(), place: places(), mounts: mounts() });
    let saved = load(), cur = load(), guest = 'terminal', note = '', carryOn = {}, list = [], perms = {}, stored = null, busy = false;
    const was = document.activeElement, ov = document.createElement('div');
    ov.className = 'ai-qconf-ov';
    ov.innerHTML = '<section class="ai-qconf" role="dialog" aria-modal="true" aria-label="QEMU"><header><h2>' + T('QEMU 設定', 'QEMU configuration') + '</h2><button type="button" class="ai-qconf-x" data-a="close" aria-label="' + T('關閉', 'Close') + '">×</button></header>' +
      '<div class="ai-qconf-main"><nav></nav><div class="ai-qconf-pane"></div></div><footer><span class="ai-qconf-pend" role="status"></span><button type="button" class="ai-qconf-btn" data-a="close">' + T('取消', 'Cancel') + '</button><button type="button" class="ai-qconf-btn pri" data-a="save">' + T('儲存', 'Save') + '</button></footer></section>';
    const $ = s => ov.querySelector(s), pane = $('.ai-qconf-pane');
    const PAGES = { sum: T('總覽', 'Overview'), swap: 'Swap', disk: T('系統變更存放', 'System changes'), mnt: T('開機掛載', 'Mounts at start') };
    const live = g => { const m = machineNow(); return m && kind(m.guestKey) === g ? m : null; };
    const canCarry = g => { const m = live(g); return !!(m && m.state === 'running' && !m.disk && m.diskNode && cur.place[g].at !== 'mem'); };
    const carrying = g => canCarry(g) && (carryOn[g] === undefined ? placeChanged(g) && !exists(g, cur.place[g]) : carryOn[g]);
    const placeChanged = g => JSON.stringify(cur.place[g]) !== JSON.stringify(saved.place[g]);
    const exists = (g, p) => (stored || []).filter(d => d.name === diskName(g, p))[0];

    const P = {
      sum: () => {
        const rows = ['terminal', 'desktop'].map(g => { const m = live(g), d = (m && m.disk) || exists(g, saved.place[g]); return '<tr><td>' + guestName(g) + '</td><td>' + (m ? T('執行中', 'running') : T('未執行', 'not running')) + '</td><td>' + esc(m ? (m.disk ? NAME(m.disk.meta.at) : NAME('mem')) : NAME(saved.place[g].at)) + '</td><td>' + (d ? mb(d.used) : '—') + '</td></tr>'; }).join('');
        const images = readJson('redmine_ai_chat_qemu_states', []), m = machineNow();
        let s = '';
        if (m && m.swap) { s += '<tr><td>' + guestName(kind(m.guestKey)) + T('的 swap', ': swap') + '</td><td>' + mb(m.swap.usedBytes()) + '</td><td>' + T('機器結束時自動刪除', 'removed when the machine ends') + '</td><td></td></tr>'; }
        (stored || []).forEach((d, i) => {
          const name = d.meta.guest ? guestName(d.meta.guest) + (d.meta.at === 'fap' ? T('：映像檔的工作副本', ': working copy of the image file') : T('的虛擬磁碟', ': virtual disk')) : esc(d.name);
          s += '<tr><td>' + name + '</td><td>' + (d.error ? '?' : mb(d.used)) + '</td><td>' + esc(d.error || (d.meta.at === 'fap' ? d.meta.fap + d.meta.path + (d.meta.saved && d.meta.saved.rev === d.meta.rev ? T('，已存回', ', saved') : T('，有未存回的變更', ', not saved yet')) : T('上限 ', 'up to ') + mb(d.size) + T('，只佔用實際寫入的量', ', takes only what is written'))) + '</td><td>' +
            btn('export', T('匯出 .img', 'Export .img'), ' data-i="' + i + '"' + (d.error ? ' disabled' : '')) + ' ' + btn('rmdisk', T('刪除…', 'Delete…'), 'del data-i="' + i + '"' + (d.live ? ' disabled' : '')) + '</td></tr>';
        });
        if (Array.isArray(images) && images.length) { s += '<tr><td>' + T('休眠影像', 'Hibernate images') + '</td><td>' + mb(images.reduce((a, x) => a + (+x.size || 0), 0)) + '</td><td>' + images.length + T(' 個', '') + '</td><td>' + (session && api.points ? btn('points', T('管理…', 'Manage…')) : T('在機器視窗的 State 選單管理', 'manage them in the State menu of a machine')) + '</td></tr>'; }
        s += '<tr><td>' + T('系統檔', 'System files') + '</td><td class="assets">…</td><td>' + T('刪除後下次開機會重新下載', 'downloaded again at the next start') + '</td><td>' + btn('rmassets', T('刪除…', 'Delete…'), 'del') + '</td></tr>';
        return '<h3>' + T('機器', 'Machines') + '</h3><div class="ai-qconf-tw"><table><tr><th>' + [T('機器', 'Machine'), T('狀態', 'State'), T('系統變更存放', 'System changes'), T('變更大小', 'Size')].join('</th><th>') + '</th></tr>' + rows + '</table></div>' +
          '<h3>' + T('佔用的瀏覽器儲存空間', 'Browser storage in use') + '</h3><div class="ai-qconf-tw"><table><tr><th>' + [T('項目', 'Item'), T('大小', 'Size'), T('說明', 'About'), ''].join('</th><th>') + '</th></tr>' + s + '</table></div>' +
          '<p style="margin-top:10px">' + T('刪除虛擬磁碟 ', 'Deleting a virtual disk ') + WHEN.perm() + T(' 安裝過的套件與檔案全部消失。機器執行中不能刪除。', ' All installed packages and files are gone. Not possible while its machine runs.') + '</p>';
      },
      swap: () => {
        const o = [['default', T('4 GB（預設）', '4 GB (default)')], ['off', T('關閉', 'Off')], ['1G', '1 GB'], ['2G', '2 GB'], ['8G', '8 GB'], ['16G', '16 GB']];
        if (!o.some(x => x[0] === cur.swap)) { o.push([cur.swap, cur.swap]); }
        return '<h3>' + T('大小 ', 'Size ') + WHEN.next() + '</h3><p>' + T('兩種機器共用這個設定。空間只在用到時才佔用，瀏覽器空間不足時會自動縮小。', 'For both machines. Space is taken only as it is used; with little room in the browser the swap is smaller.') + '</p><div class="ai-qconf-row">' + sel('swap', T('Swap 大小', 'Size of swap'), cur.swap, o) + '<span class="room"></span></div>' +
          '<h3>' + T('存放位置', 'Place') + '</h3><p>' + T('瀏覽器儲存空間，機器結束時刪除。', 'In the browser storage; removed when the machine ends.') + '</p>' +
          notes([[T('會失去', 'Lost'), T('沒有。執行中的機器維持原本的 swap。', 'Nothing. A running machine keeps its swap.')], [T('休眠', 'Hibernate'), T('還原的機器使用影像裡記錄的 swap 大小，不看這裡。已用 swap 超過 700 MB 時不能休眠。', 'A restored machine has the swap it was saved with. With more than 700 MB of swap in use a machine cannot hibernate.')]]) + '</div>';
      },
      disk: () => {
        const p = cur.place[guest], s = saved.place[guest], c = canCarry(guest), old = exists(guest, p), labels = list.map(r => [r.label, r.label]);
        if (p.fap && !labels.some(x => x[0] === p.fap)) { labels.push([p.fap, p.fap + T('（找不到）', ' (not found)')]); }
        const opt = (v, text, sub) => '<label class="ai-qconf-opt' + (p.at === v ? ' on' : '') + '"><input type="radio" name="ai-qconf-pl" value="' + v + '"' + (p.at === v ? ' checked' : '') + '><b>' + NAME(v) + (s.at === v ? T('（目前）', ' (now)') : '') + '</b><span>' + text + '</span>' + (p.at === v && sub ? '<span class="sub">' + sub + '</span>' : '') + '</label>';
        return '<div class="ai-qconf-row"><span>' + T('機器', 'Machine') + '</span><span class="ai-qconf-seg">' + ['terminal', 'desktop'].map(g => '<button type="button" data-g="' + g + '" aria-pressed="' + (g === guest) + '">' + guestName(g) + '</button>').join('') + '</span></div>' +
          '<h3>' + T('安裝的套件與修改的檔案放在哪裡 ', 'Where installed packages and changed files go ') + WHEN.next() + '</h3>' +
          opt('mem', T('關閉頁面或機器結束就消失，除非先休眠。', 'Gone when the page closes or the machine ends, unless it hibernates first.')) +
          opt('disk', T('下次開機接著用。清除網站資料時會一併刪除。', 'There again at the next start. Deleted when the site\'s data is cleared.'), old || carrying(guest) ? '' : T('新磁碟上限', 'Size of the new disk') + ' ' + sel('size', T('新磁碟上限', 'Size of the new disk'), p.size, [['1', '1 GB'], ['2', '2 GB'], ['4', '4 GB']]) + '<small>' + T('建立後不能改', 'cannot be changed later') + '</small>') +
          opt('fap', T('可以備份、搬到別台電腦。執行時先寫在瀏覽器，再存回檔案：按 State 選單的「立即存回映像檔」、休眠，或機器結束時。', 'Can be backed up or taken to another PC. Written in the browser first, then to the file: with State > Save the image file now, at hibernate, and when the machine ends.'),
            labels.length ? sel('fap', 'FAP', p.fap, labels) + '<input type="text" data-k="ppath" aria-label="' + T('檔名', 'File') + '" value="' + esc(p.path) + '">' : btn('addfap', T('授權新的資料夾…', 'Add a folder…'))) +
          notes(effect(guest, s, p, c)) + (c ? '<div class="ai-qconf-row"><label style="float:none;width:auto;font-weight:normal"><input type="checkbox" data-k="carry"' + (carrying(guest) ? ' checked' : '') + '> ' + T('把執行中機器的變更帶過去（儲存後立即改用新位置，機器會暫停一下）', 'Take the changes of the running machine along (it goes on with the new place at once, after a short pause)') + '</label></div>' + (carrying(guest) && old ? '<div class="ai-qconf-err">' + T('新位置已有內容，會被覆蓋。', 'The new place holds something, which will be overwritten.') + '</div>' : '') : '') + '</div><div class="ai-qconf-err"></div>' +
          '<h3>' + T('休眠與虛擬磁碟', 'Hibernate and the virtual disk') + '</h3><p>' + T('休眠影像自己帶一份當時的磁碟內容。還原後使用那一份，變更放在記憶體；虛擬磁碟或映像檔保持原狀，不會被舊影像蓋掉。舊影像照常可以還原。', 'An image holds the disk as it was. A restored machine uses that and keeps its changes in memory; the virtual disk or image file stays as it is. Old images restore as before.') + '</p>';
      },
      mnt: () => '<h3>' + T('開機時掛載的資料夾 ', 'Folders mounted at start ') + WHEN.next() + '</h3><p>' + T('來源是 FAP（你授權給瀏覽器的電腦資料夾）或其中的子資料夾。', 'From a FAP (a folder of your PC opened in the browser) or a folder in it.') + '</p><div class="ai-qconf-tw"><table><tr><th>FAP</th><th>' + [T('子資料夾', 'Folder'), T('機器內路徑', 'Path in the guest'), T('權限', 'Access'), T('用於', 'For'), ''].join('</th><th>') + '</th></tr>' +
        cur.mounts.map((m, i) => { const l = list.map(r => [r.label, r.label]); if (!l.some(x => x[0] === m.fap)) { l.push([m.fap, m.fap + T('（找不到）', ' (not found)')]); }
          return '<tr data-i="' + i + '"><td>' + sel('mfap', 'FAP', m.fap, l) + (perms[m.fap + m.mode] === false ? '<br>' + btn('auth', T('重新授權', 'Allow again')) : '') + '</td><td><input type="text" data-k="path" aria-label="' + T('子資料夾', 'Folder') + '" value="' + esc(m.path) + '"></td><td><input type="text" data-k="at" aria-label="' + T('機器內路徑', 'Path in the guest') + '" value="' + esc(m.at) + '"></td><td>' +
            sel('mode', T('權限', 'Access'), m.mode, [['ro', T('唯讀', 'read-only')], ['rw', T('可讀寫', 'read-write')]]) + '</td><td>' + sel('guest', T('用於', 'For'), m.guest, [['all', T('兩者', 'both')], ['terminal', guestName('terminal')], ['desktop', guestName('desktop')]]) + '</td><td>' + btn('rm', T('移除', 'Remove'), 'del') + '</td></tr>'; }).join('') + '</table></div>' +
        (cur.mounts.length ? '' : '<p style="margin-top:8px">' + (list.length ? T('還沒有掛載。', 'No mounts yet.') : T('先授權一個電腦上的資料夾。', 'Add a folder of your PC first.')) + '</p>') +
        '<div class="ai-qconf-err" role="alert"></div><div class="ai-qconf-row">' + btn('add', T('新增掛載', 'Add a mount'), list.length ? '' : ' disabled') + btn('addfap', T('授權新的資料夾…', 'Add a folder…')) + '<span class="ai-qconf-when now">' + T('授權立即生效', 'folders: at once') + '</span></div>' +
        notes([[T('會失去', 'Lost'), T('移除掛載不會刪除電腦上的檔案。', 'Removing a mount deletes nothing on the PC.')], [T('可讀寫', 'Read-write'), T('機器內的修改與刪除會直接作用在電腦的檔案，無法復原。預設為唯讀。', 'What the guest changes or deletes is changed or deleted on the PC and cannot be undone.')], [T('授權', 'Permission'), T('重新開啟頁面後，瀏覽器可能要求再次授權。未授權的資料夾會略過，機器照常開機。', 'After the page is opened again the browser may ask again. A folder without permission is left out; the machine starts all the same.')]]) + '</div>'
    };
    function effect(g, s, p, c) {
      const lost = T('會失去', 'Lost'), kept = T('保留', 'Kept');
      if (s.at === p.at && !(p.at === 'fap' && (s.fap !== p.fap || s.path !== p.path)) && !c) {
        return [[lost, p.at === 'mem' ? T('關閉頁面時，沒有休眠保存的變更全部消失。', 'When the page closes, all changes that were not saved by hibernating.') : p.at === 'disk' ? T('分頁突然關閉時，最後幾秒的寫入可能遺失，和斷電相同。', 'If the tab closes suddenly, perhaps the writes of the last seconds, as in a power cut.') : T('分頁突然關閉時，檔案停在上次存回的內容；瀏覽器內的工作副本仍在，下次開機會詢問要用哪一份。', 'If the tab closes suddenly, the file is as it was last saved; the working copy in the browser is still there, and the next start asks which one to use.')]];
      }
      const k = s.at === 'mem' ? T('執行中機器的變更在它結束前都還在。', 'The changes of a running machine stay until it ends.') : s.at === 'disk' ? T('原本的虛擬磁碟保留在瀏覽器，改回來就能再用；可在「總覽」刪除。', 'The virtual disk stays in the browser and can be used again; delete it in Overview.') : T('原本的映像檔留在電腦上，改回來就能再用。', 'The image file stays on the PC and can be used again.');
      const l = carrying(g) ? T('沒有，變更會帶到新位置。', 'Nothing, the changes go along.') : s.at === 'mem' ? T('目前的變更不會帶過去。新位置是空的時，從乾淨的系統開始。', 'The changes made so far do not go along. An empty new place starts with a clean system.') : p.at === 'mem' ? T('下次開機是乾淨的系統，看不到先前安裝的套件與檔案。', 'The next start is a clean system, without the packages and files of before.') : T('內容不會自動搬過去。需要時先在「總覽」匯出 .img，放進 FAP 後選它當映像檔。', 'The contents do not go along. If needed, export the .img in Overview, put it into a FAP and choose it as the image file.');
      return [[kept, k], [lost, l]];
    }
    function problem() {
      ov.querySelectorAll('input.bad').forEach(e => e.classList.remove('bad'));
      let text = '', on = '';
      const m = mountProblem(cur.mounts);
      if (m) { text = m.text; on = 'mnt'; const e = pane.querySelector('tr[data-i="' + m.row + '"] [data-k=' + (badPath(cur.mounts[m.row].path) ? 'path' : 'at') + ']'); if (e) { e.classList.add('bad'); } }
      ['terminal', 'desktop'].forEach(g => { const p = cur.place[g]; if (p.at !== 'fap' || text) { return; } if (!p.fap) { text = T('請選一個 FAP。', 'Choose a FAP.'); on = 'disk'; } else if (!/[^/]\.img$/i.test(p.path) || badPath(p.path)) { text = T('映像檔的檔名要以 .img 結尾。', 'The image file must end in .img.'); on = 'disk'; } });
      const a = cur.place.terminal, b = cur.place.desktop;
      if (!text && a.at === 'fap' && b.at === 'fap' && a.fap === b.fap && a.path.replace(/^\/*/, '') === b.path.replace(/^\/*/, '')) { text = T('終端機和桌面不能用同一個映像檔。', 'Terminal and desktop cannot use the same image file.'); on = 'disk'; }
      const e = on === page && [...pane.querySelectorAll('.ai-qconf-err')].pop(); if (page === 'mnt' || page === 'disk') { const all = [...pane.querySelectorAll('.ai-qconf-err')].pop(); if (all) { all.textContent = ''; } }
      if (e) { e.textContent = text; }
      return text && PAGES[on] + T('：', ': ') + text;
    }
    function changes() {
      const c = [];
      if (cur.swap !== saved.swap) { c.push(T('swap 大小', 'size of swap')); }
      ['terminal', 'desktop'].forEach(g => { if (placeChanged(g) || carrying(g)) { c.push(guestName(g) + T('的變更存放', ': system changes')); } });
      if (JSON.stringify(cur.mounts) !== JSON.stringify(saved.mounts)) { c.push(T('掛載', 'mounts')); }
      return c;
    }
    function foot() {
      const c = changes(), bad = problem();
      $('[data-a=save]').disabled = busy || !c.length || !!bad;
      $('.ai-qconf-pend').textContent = busy || bad || (c.length ? T('未儲存：', 'Not saved: ') + c.join(T('、', ', ')) : note || T('沒有未儲存的變更。', 'Nothing to save.'));
    }
    function draw() {
      const a = document.activeElement, row = a && a.closest && a.closest('tr[data-i]'), had = a && ov.contains(a) && ['p', 'g', 'a', 'k'].filter(k => a.dataset[k]).map(k => (row ? 'tr[data-i="' + row.dataset.i + '"] ' : '') + '[data-' + k + '="' + a.dataset[k] + '"]')[0];
      $('nav').innerHTML = Object.keys(PAGES).map(k => '<button type="button" data-p="' + k + '"' + (k === page ? ' aria-current="page"' : '') + '>' + PAGES[k] + '</button>').join('');
      pane.innerHTML = P[page](); foot();
      if (had && !ov.contains(document.activeElement)) { ($(had) || $('nav [aria-current]')).focus(); }
      if (page === 'swap' && navigator.storage && navigator.storage.estimate) { navigator.storage.estimate().then(e => { const r = pane.querySelector('.room'); if (r && e.quota) { r.textContent = T('瀏覽器目前可再用約 ', 'The browser has room for about ') + mb(e.quota - (e.usage || 0)); } }); }
      if (page === 'sum') { assetStore('readonly', s => s.getAllKeys()).then(async k => {
        let n = 0; try { const f = (await (await fetch(((window.AiChatTerminalAssetUrls || {}).qemuBase || '') + 'qemu-assets.json')).json()).files; k.forEach(x => { n += (f[x] && f[x].gzSize) || 0; }); } catch (e) { /* unknown */ }
        const r = pane.querySelector('.assets'); if (r) { r.textContent = k.length ? (n ? mb(n) : k.length + T(' 個檔案', ' files')) : '0 MB'; } const b = pane.querySelector('[data-a=rmassets]'); if (b) { b.disabled = !k.length || !!machineNow(); }
      }).catch(() => {}); }
    }
    async function refresh() {
      list = (await faps()).filter(r => r && r.handle);
      for (const r of list) { for (const m of ['ro', 'rw']) { try { perms[r.label + m] = (await r.handle.queryPermission({ mode: m === 'rw' ? 'readwrite' : 'read' })) === 'granted'; } catch (e) { perms[r.label + m] = false; } } }
      try { stored = await disks(); } catch (e) { stored = []; }
      if (ov.isConnected && !(pane.contains(document.activeElement) && /text/.test(document.activeElement.type))) { draw(); }
    }
    const sure = t => window.AiChatDialog ? window.AiChatDialog.confirm(t) : Promise.resolve(false);
    async function work(text, fn) { busy = text; foot(); try { note = (await fn()) || ''; } catch (e) { note = T('失敗：', 'Failed: ') + errText(e); } busy = false; await refresh(); foot(); }
    function save() {
      const jobs = ['terminal', 'desktop'].filter(carrying), c = changes();
      return work(T('儲存中…', 'Saving …'), async () => {
        if (jobs.some(g => exists(g, cur.place[g])) && !(await sure(T('新位置已有的內容會被覆蓋。要繼續嗎？', 'What the new place holds will be overwritten. Go on?')))) { return T('沒有儲存。', 'Not saved.'); }
        for (const g of jobs) {
          const p = cur.place[g];
          if (p.at === 'fap' && !exists(g, p) && await fapFile(p.fap, p.path, false) && !(await sure(T('映像檔 ', 'The image file ') + p.fap + p.path + T(' 已存在，會被覆蓋。要繼續嗎？', ' exists and will be overwritten. Go on?')))) { return T('沒有儲存。', 'Not saved.'); }
          busy = T('正在把變更存到新位置…', 'Storing the changes in the new place …'); foot();
          await carry(live(g), p);
        }
        if (cur.swap !== saved.swap) { const bad = api.setSwap ? api.setSwap(cur.swap) : ''; if (bad) { throw new Error(bad); } }
        cur.mounts.forEach(m => { m.path = '/' + m.path.split('/').filter(Boolean).join('/'); m.at = m.at.replace(/\/+$/, ''); });
        ['terminal', 'desktop'].forEach(g => { const p = cur.place[g]; p.path = '/' + p.path.split('/').filter(Boolean).join('/'); });
        localStorage.setItem(PLACE_KEY, JSON.stringify(cur.place)); localStorage.setItem(MOUNT_KEY, JSON.stringify(cur.mounts));
        if (cur.place.terminal.at !== 'mem' || cur.place.desktop.at !== 'mem') { navigator.storage.persist().catch(() => {}); }   // Firefox asks the user: do not wait
        saved = load(); cur = load();
        return T('已儲存。', 'Saved. ') + (jobs.length ? jobs.map(guestName).join(T('、', ', ')) + T('已改用新位置。', ' uses the new place now. ') : '') + (c.length > jobs.length ? T('其他設定下次開機生效。', 'The rest at the next start.') : '');
      });
    }
    const ACT = {
      close: () => closeDialog(), save: save,
      points: () => { closeDialog(); api.points(session); },
      add: () => { let n = 1; const base = '/mnt/' + (list[0].label.replace(/[^\w.-]+/g, '_') || 'folder'); let at = base; while (cur.mounts.some(m => m.at === at) || at === '/mnt/share') { at = base + (++n); } cur.mounts.push({ fap: list[0].label, path: '/', at: at, mode: 'ro', guest: 'all' }); draw(); },
      rm: b => { cur.mounts.splice(+b.closest('tr').dataset.i, 1); draw(); },
      auth: async b => { const m = cur.mounts[+b.closest('tr').dataset.i], r = list.filter(x => x.label === m.fap)[0]; if (r) { try { await r.handle.requestPermission({ mode: m.mode === 'rw' ? 'readwrite' : 'read' }); } catch (e) { note = errText(e); } await refresh(); } },
      addfap: async () => {
        if (!window.showDirectoryPicker) { note = T('這個瀏覽器不能開啟電腦的資料夾（只有 Chrome、Edge 可以）。', 'This browser cannot open folders of the PC (Chrome and Edge can).'); foot(); return; }
        try {
          const h = await window.showDirectoryPicker({ mode: 'readwrite' }), all = await window.AiChatFapStore.getAll();
          const label = all.some(r => r.label === h.name) ? h.name + '-' + Date.now().toString(36).slice(-4) : h.name;
          await window.AiChatFapStore.add(label, h, '');
          if (page === 'disk') { cur.place[guest].fap = label; }
          if (window.AiChatApp && window.AiChatApp.loadFapList) { window.AiChatApp.loadFapList(); }
        } catch (e) { if (e.name !== 'AbortError') { note = errText(e); } }
        await refresh();
      },
      export: b => work(T('準備匯出…', 'Preparing the export …'), () => exportDisk(stored[+b.dataset.i])),
      rmdisk: async b => { const d = stored[+b.dataset.i]; if (await sure(T('刪除這個虛擬磁碟？安裝過的套件與檔案全部消失，無法復原。', 'Delete this virtual disk? All installed packages and files are gone; this cannot be undone.'))) { await work(T('刪除中…', 'Deleting …'), async () => { await removeDisk(d.name); return T('已刪除。', 'Deleted.'); }); } },
      rmassets: async () => { if (await sure(T('刪除系統檔？下次開機會重新下載。', 'Delete the system files? The next start downloads them again.'))) { await work(T('刪除中…', 'Deleting …'), async () => { await assetStore('readwrite', s => s.clear()); return T('已刪除。', 'Deleted.'); }); } }
    };
    ov.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b || !ov.contains(b)) { return; }
      e.stopPropagation(); if (busy && b.dataset.a !== 'close') { return; }
      if (b.dataset.p) { page = b.dataset.p; draw(); } else if (b.dataset.g) { guest = b.dataset.g; draw(); } else if (ACT[b.dataset.a]) { ACT[b.dataset.a](b); }
    });
    const edit = (e, typing) => {
      const t = e.target, k = t.dataset.k, tr = t.closest('tr'), p = cur.place[guest]; if (busy || (typing && t.type !== 'text')) { return; } note = '';
      if (t.name === 'ai-qconf-pl') { p.at = t.value; if (p.at === 'fap' && !p.fap && list[0]) { p.fap = list[0].label; } draw(); const r = pane.querySelector('input[value=' + t.value + ']'); if (r) { r.focus(); } return; }
      if (k === 'swap') { cur.swap = t.value; } else if (k === 'size') { p.size = t.value; } else if (k === 'fap') { p.fap = t.value; draw(); } else if (k === 'ppath') { p.path = t.value; } else if (k === 'carry') { carryOn[guest] = t.checked; draw(); }
      else if (tr && k) { cur.mounts[+tr.dataset.i][k === 'mfap' ? 'fap' : k] = t.value; if (k === 'mfap' || k === 'mode') { draw(); } }
      foot();
    };
    ov.addEventListener('change', e => edit(e, false)); ov.addEventListener('input', e => edit(e, true));
    const key = e => {
      if (e.defaultPrevented || document.querySelector('.ai-dlg-back')) { return; }   // a question is open above
      if (e.key === 'Escape' && !busy) { e.stopPropagation(); closeDialog(); }
      if (e.key === 'Tab') { const f = [...ov.querySelectorAll('button:not(:disabled),input:not(:disabled),select')], i = f.indexOf(document.activeElement), n = e.shiftKey ? i - 1 : i + 1; if (n < 0 || n >= f.length) { e.preventDefault(); f[n < 0 ? f.length - 1 : 0].focus(); } }
    };
    document.addEventListener('keydown', key);
    closeDialog = () => { document.removeEventListener('keydown', key); ov.remove(); closeDialog = null; if (was && was.isConnected && was.focus) { was.focus(); } };
    // above the floating windows, below the dialogs that ask something
    ov.style.zIndex = String(Math.max(400, window.AiChatWindow ? window.AiChatWindow.zTop() + 1 : 0));
    document.body.appendChild(ov); draw(); $('nav [aria-current]').focus(); refresh();
  }

  // ---------------------------------------------------------------- the menu bar of a window
  function menuBar(session) {
    css();
    const bar = document.createElement('div'); bar.className = 'ai-qconf-bar';
    const wrap = document.createElement('span'), b = document.createElement('button'), menu = document.createElement('div');
    wrap.className = 'ai-terminal-export-wrap'; b.type = 'button'; b.textContent = 'Tools'; menu.className = 'ai-terminal-export-menu'; menu.style.display = 'none'; menu.style.minWidth = '220px';
    const item = (t, f) => { const i = document.createElement('button'); i.type = 'button'; i.className = 'ai-terminal-export-item'; i.textContent = t; i.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); menu.style.display = 'none'; f(); }); menu.appendChild(i); };
    item('Configure…', () => open('sum', session)); item(T('檔案傳輸…', 'Transfer files…'), () => api.transfer(session));
    b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); const was = menu.style.display !== 'none'; document.querySelectorAll('.ai-terminal-export-menu').forEach(m => { m.style.display = 'none'; }); if (!was) { menu.style.display = 'block'; } });
    document.addEventListener('click', () => { menu.style.display = 'none'; });
    wrap.append(b, menu);
    const state = api.stateMenu(session); state.firstChild.textContent = 'State';
    [b, state.firstChild].forEach(x => x.setAttribute('aria-haspopup', 'true'));
    bar.addEventListener('keydown', e => { if (e.key === 'Escape') { bar.querySelectorAll('.ai-terminal-export-menu').forEach(m => { m.style.display = 'none'; }); } });
    const info = document.createElement('span'); info.className = 'ai-qconf-state';
    bar.append(wrap, state, info);
    let seen = false;
    const tell = () => {
      if (bar.isConnected) { seen = true; } else if (seen) { clearInterval(iv); return; }
      const m = session.qemuMachine, on = m && (m.state === 'running' || m.state === 'hibernating');
      info.textContent = on ? T('變更存放：', 'Changes: ') + NAME(m.disk ? m.disk.meta.at : 'mem') + (m.disk ? T('（已用 ', ' (used ') + mb(m.disk.used) + (m.disk.meta.at === 'fap' && m.disk.unsaved() ? T('，未存回', ', not saved') : '') + T('）', ')') : '') + (m.swap ? T('，', ', ') + 'swap ' + mb(m.swap.size) + T('（已用 ', ' (used ') + mb(m.swap.usedBytes()) + T('）', ')') : '') : '';
      info.title = info.textContent;
    };
    const iv = setInterval(tell, 3000); tell();
    return bar;
  }
  // more entries of the State menu
  function stateItems(machine, item) {
    const on = machine && machine.state === 'running' && machine.disk && machine.disk.meta.at === 'fap';
    item(T('立即存回映像檔', 'Save the image file now'), async () => {
      const d = machine.disk;
      try { try { await api.exec(machine, 'sync', 30000); } catch (e) { /* busy */ } d.say(T('正在存回映像檔…', 'saving the image file ...')); const p = await d.saveBack(); d.say(T('已存回 ', 'saved: ') + d.meta.fap + p); } catch (e) { d.say(T('存回失敗：', 'could not save: ') + errText(e), '31'); }
    }, !on);
  }

  window.AiChatQemuConf = { connect: a => { api = a; }, open: open, menuBar: menuBar, stateItems: stateItems, openDisk: openDisk, track: track, guestSetup: guestSetup, full: full, mountProblem: mountProblem, places: places, mounts: mounts, disks: disks };
})();
