// The swap disk of the QEMU machines, kept in the browser's storage (OPFS), not in memory.
//   AiChatQemuSwap.open(bytes, blob|null) -> Promise<swap>      swap.attach(buffer, address)   from Module.onSwap (block/wasm-swap.c)
//   swap.save(maxBytes) -> Promise<blob|null>  swap.resume()  swap.usedBytes()  swap.close()
// Synchronous access to OPFS exists only in a worker, so a worker owns the file and serves QEMU's requests out of shared memory.
// The file holds only what the guest has written: 256 KiB pieces in the order of their first use; pieces the guest gives back
// (discard) are used again. It is removed when the machine ends; files of pages that were closed are removed by sweep().
//   blob: u32 count | u32 piece number[count] | the pieces
(function () {
  'use strict';
  var PREFIX = 'qemu-swap-', PIECE = 262144;

  function workerMain() {
    var PIECE = 262144, file = null, dir = null, name = '', table = null, free = [], end = 0, used = null, tmp = new Uint8Array(PIECE), zero = new Uint8Array(PIECE), U8 = null, W = null;
    function exact(n, want) { if (n !== want) { throw new Error('the browser storage took ' + n + ' of ' + want + ' bytes'); } }
    function read(p, n, at) {
      var got = file.read(tmp.subarray(0, n), { at: at });  // not into the shared memory itself: not every browser takes that
      if (got < n) { tmp.fill(0, got, n); }
      U8.set(tmp.subarray(0, n), p);
    }
    function write(p, n, at) { tmp.set(U8.subarray(p, p + n)); exact(file.write(tmp.subarray(0, n), { at: at }), n); }
    function take(i, whole) {
      var again = free.length > 0, at = again ? free[free.length - 1] : end;
      if (again && !whole) { exact(file.write(zero, { at: at * PIECE }), PIECE); }
      if (again) { free.pop(); } else { end++; }
      table[i] = at; Atomics.add(used, 0, 1);
    }
    function run(op, p, n, off) {
      while (n > 0) {
        var i = Math.floor(off / PIECE), o = off - i * PIECE, k = Math.min(n, PIECE - o);
        if (op === 1) { if (table[i] < 0) { U8.fill(0, p, p + k); } else { read(p, k, table[i] * PIECE + o); } }
        else if (op === 2) { if (table[i] < 0) { take(i, k === PIECE); } write(p, k, table[i] * PIECE + o); }
        else if (op === 3 && k === PIECE && table[i] >= 0) { free.push(table[i]); table[i] = -1; Atomics.sub(used, 0, 1); }
        p += k; off += k; n -= k;
      }
    }
    function serve() {
      var told = false;
      for (;;) {
        var s = Atomics.load(W, 0);
        if (s === 0) { Atomics.wait(W, 0, 0); continue; }
        if (s === 2) { postMessage({ away: true }); return; }
        var r = 0;
        try { run(W[1], W[2] >>> 0, W[3], W[5] * 4294967296 + (W[4] >>> 0)); } catch (e) {
          r = /quota/i.test(e.name + e.message) ? -51 : -29; // ENOSPC, EIO
          if (!told) { told = true; postMessage({ trouble: String(e.message || e) }); }
        }
        W[6] = r; Atomics.store(W, 0, 0); Atomics.notify(W, 0);
      }
    }
    onmessage = async function (ev) {
      var m = ev.data;
      try {
        if (m.open) {
          name = m.open; used = m.used; table = new Int32Array(Math.ceil(m.size / PIECE)).fill(-1);
          dir = await navigator.storage.getDirectory();
          file = await (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle();
          file.truncate(0);
          if (m.blob) {
            var dv = new DataView(m.blob.buffer, m.blob.byteOffset, m.blob.byteLength), c = dv.getUint32(0, true);
            for (var k = 0; k < c; k++) {
              exact(file.write(m.blob.subarray(4 + c * 4 + k * PIECE, 4 + c * 4 + (k + 1) * PIECE), { at: k * PIECE }), PIECE);
              table[dv.getUint32(4 + k * 4, true)] = k;
            }
            end = c; Atomics.store(used, 0, c);
          }
          postMessage({ opened: true });
        } else if (m.serve) {
          W = new Int32Array(m.serve, m.address, 8); U8 = new Uint8Array(m.serve);
          serve();
        } else if (m.again) { serve(); } else if (m.save) {
          var list = []; for (var i = 0; i < table.length; i++) { if (table[i] >= 0) { list.push(i); } }
          if (list.length * PIECE > m.save) { postMessage({ saved: null }); return; }
          var out = new Uint8Array(4 + list.length * 4 + list.length * PIECE), d = new DataView(out.buffer);
          d.setUint32(0, list.length, true);
          list.forEach(function (n, j) { d.setUint32(4 + j * 4, n, true); file.read(out.subarray(4 + list.length * 4 + j * PIECE, 4 + list.length * 4 + (j + 1) * PIECE), { at: table[n] * PIECE }); });
          postMessage({ saved: out }, [out.buffer]);
        } else if (m.close) {
          try { file.close(); await dir.removeEntry(name); } catch (e) { /* sweep() takes it later */ }
          postMessage({ closed: true });
        }
      } catch (e) { postMessage({ failed: String((e && e.message) || e) }); }
    };
  }

  function supported() {
    return typeof SharedArrayBuffer !== 'undefined' && !!(window.isSecureContext && navigator.storage && navigator.storage.getDirectory && window.Worker);
  }

  // Files of pages that are gone. One that is in use is locked and stays.
  function sweep() {
    if (!supported()) { return Promise.resolve(); }
    return navigator.storage.getDirectory().then(async function (dir) {
      var old = [];
      for await (var n of dir.keys()) { if (n.indexOf(PREFIX) === 0) { old.push(n); } }
      for (var i = 0; i < old.length; i++) { try { await dir.removeEntry(old[i]); } catch (e) { /* in use */ } }
    }).catch(function () { /* no storage */ });
  }

  function open(size, blob, onTrouble) {
    if (!supported()) { return Promise.reject(new Error('this browser has no private file storage')); }
    var url = URL.createObjectURL(new Blob(['(' + workerMain + ')()'], { type: 'text/javascript' }));
    var w = new Worker(url), used = new Int32Array(new SharedArrayBuffer(4)), W = null, waits = [], ended = false;
    function call(msg, key) { return new Promise(function (resolve, reject) { waits.push({ key: key, resolve: resolve, reject: reject }); if (msg) { w.postMessage(msg); } }); }
    function dead() { if (W) { Atomics.store(W, 7, 1); Atomics.notify(W, 0); } }
    w.onmessage = function (ev) {
      var m = ev.data;
      if (m.trouble) { if (onTrouble) { onTrouble(m.trouble); } return; }
      var x = waits.shift();
      if (x) { if (m.failed) { x.reject(new Error(m.failed)); } else { x.resolve(m[x.key]); } }
    };
    w.onerror = function (e) { dead(); waits.splice(0).forEach(function (x) { x.reject(new Error(e.message || 'the swap worker ended')); }); };
    // out of the serving loop, between two requests
    function away() {
      if (!W) { return Promise.resolve(); }
      var p = call(null, 'away');
      (function ask() {
        if (Atomics.compareExchange(W, 0, 0, 2) === 1) { setTimeout(ask, 5); } else { Atomics.notify(W, 0); }
      })();
      return p;
    }
    var swap = {
      size: size,
      attach: function (buffer, address) { W = new Int32Array(buffer, address, 8); w.postMessage({ serve: buffer, address: address }); },
      usedBytes: function () { return Atomics.load(used, 0) * PIECE; },
      save: function (max) { return away().then(function () { return call({ save: max }, 'saved'); }); },
      resume: function () { Atomics.store(W, 0, 0); Atomics.notify(W, 0); w.postMessage({ again: true }); },
      close: function () {
        if (ended) { return Promise.resolve(); }
        ended = true;
        var held = W && Atomics.load(W, 0) === 2;
        return (held ? Promise.resolve() : away()).then(function () { dead(); return call({ close: true }, 'closed'); }).catch(function () {}).then(function () { w.terminate(); URL.revokeObjectURL(url); });
      }
    };
    return call({ open: PREFIX + Date.now() + '-' + Math.random().toString(36).slice(2, 8), size: size, blob: blob || null, used: used }, 'opened')
      .then(function () { return swap; }, function (e) { w.terminate(); throw e; });
  }

  // "4G", "512M", "off", "" -> bytes, 0, null; NaN: not understood
  function parseSize(text) {
    var t = String(text == null ? '' : text).trim();
    if (!t) { return null; }
    if (/^(off|no|none|0)$/i.test(t)) { return 0; }
    var m = /^(\d+(?:\.\d+)?)\s*([mg])i?b?$/i.exec(t);
    var n = m ? Math.round(parseFloat(m[1]) * (/g/i.test(m[2]) ? 1024 : 1)) * 1048576 : NaN;
    return n >= 64 * 1048576 && n <= 64 * 1073741824 ? n : NaN;
  }

  // What the browser has room for: at most `want`, 0 when there is hardly any. Space is taken only as the guest uses it.
  function fit(want) {
    return (navigator.storage && navigator.storage.estimate ? navigator.storage.estimate() : Promise.resolve({})).then(function (e) {
      var room = e.quota ? Math.floor((e.quota - (e.usage || 0)) * 0.8 / 1048576) * 1048576 : want;
      var n = Math.min(want, room);
      return n >= 64 * 1048576 ? n : 0;
    }, function () { return want; });
  }

  window.AiChatQemuSwap = { open: open, sweep: sweep, parseSize: parseSize, fit: fit, supported: supported };
  setTimeout(sweep, 4000);
})();
