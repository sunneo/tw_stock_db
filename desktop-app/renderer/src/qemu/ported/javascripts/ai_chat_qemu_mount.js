// File Access Points mounted in the QEMU guests, like sshfs: files are read when they are used, writes go to the real files.
//   guest kernel (FUSE) <-> fapmount, a small program in the guest <-> the guest's network card <-> ai_chat_qemu_mount_worker.js <-> the folder
// No part of the emulator takes part, and nothing of it is a device: hibernate does not mind a mounted folder.
//   AiChatQemuMount.prepare(guest)          on the command that starts a machine: asks for permissions while the click or key counts
//     .attach(machine, {exec, say, shareCmd, initrd, guest, wsUrl})   the network is there, QEMU is not started yet
//     .ready(machine)                       the guest has its address: mounts what the configuration says
//     .pause(machine) .resume(machine) .stop(machine)                 around hibernate; the machine ended
//     .command(machine, 'mount'|'umount', text) -> Promise<text>      /run-qemu-mount, /run-qemu-umount
// Configuration (written by the settings dialog): localStorage redmine_ai_chat_qemu_mounts = [{fap, path, at, mode: "ro"|"rw", guest: "all"|"terminal"|"desktop"}]
(function () {
  'use strict';
  var KEY = 'redmine_ai_chat_qemu_mounts', IP = '192.168.127.9', PORT = 5640, DIR = '/share/.fapmount', workerUrl = null;
  try { var src = document.currentScript && document.currentScript.src; if (src) { workerUrl = src.replace(/ai_chat_qemu_mount\.js.*$/, 'ai_chat_qemu_mount_worker.js') + (window.AiChatAssetVersion ? '?v=' + encodeURIComponent(window.AiChatAssetVersion) : ''); } } catch (e) { /* not in a page */ }
  function L(zh, en) { return /^zh/i.test(document.documentElement.lang || '') ? zh : en; }

  // ---- what is to be mounted
  function cleanPath(p) { return '/' + String(p || '').split('/').filter(function (x) { return x && x !== '.'; }).join('/'); }
  function wrongAt(at) {
    return /^\/(mnt|media|srv|home|opt|root|work)\/[^\n]+$/.test(at) && !/(^|\/)\.\.(\/|$)/.test(at) && !/^\/mnt\/(share|wasm0)(\/|$)/.test(at) ? null
      : L('掛載位置必須在 /mnt、/media、/srv、/home、/opt、/root 或 /work 底下，且不能是 /mnt/share：', 'the mount point must be under /mnt, /media, /srv, /home, /opt, /root or /work, and not /mnt/share: ') + at;
  }
  function spec(m) {
    var s = { fap: String(m.fap || ''), path: cleanPath(m.path), at: cleanPath(m.at), mode: m.mode === 'rw' ? 'rw' : 'ro' };
    if (!s.fap) { throw new Error(L('沒有指定 FAP 名稱', 'no File Access Point is named')); }
    if (/(^|\/)\.\.(\/|$)/.test(s.path)) { throw new Error(L('FAP 內的路徑不能含有 ..：', 'the path in the File Access Point may not contain ..: ') + s.path); }
    var w = wrongAt(s.at); if (w) { throw new Error(w); }
    return s;
  }
  function configured(guest, onWrong) {
    var list = [], kind = guest === 'desktop' ? 'desktop' : 'terminal';
    try { list = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { /* not readable: none */ }
    return (Array.isArray(list) ? list : []).filter(function (m) { return m && (!m.guest || m.guest === 'all' || m.guest === kind); }).map(function (m) {
      try { return spec(m); } catch (e) { if (onWrong) { onWrong(e.message); } return null; }
    }).filter(Boolean);
  }

  // ---- folders and permissions
  function record(name) {
    return window.AiChatFapStore ? window.AiChatFapStore.getAll().then(function (all) {
      return all.filter(function (r) { return r.label === name || r.id === name; })[0] || all.filter(function (r) { return String(r.label).toLowerCase() === name.toLowerCase(); })[0] || null;
    }) : Promise.resolve(null);
  }
  function has(rec, mode) { return rec.handle.queryPermission ? rec.handle.queryPermission({ mode: mode }).then(function (s) { return s === 'granted'; }) : Promise.resolve(true); }
  var asking = {};
  function allow(rec, mode, quiet) {          // -> may it be used so? Asks when it is not granted; a browser takes the question only after a click or key
    return has(rec, mode).then(function (ok) {
      if (ok || !rec.handle.requestPermission) { return ok; }
      var k = rec.id + mode;
      if (asking[k]) { return asking[k]; }
      function request() { return rec.handle.requestPermission({ mode: mode }).then(function (s) { return s === 'granted'; }); }
      var p = request().catch(function () {
        if (quiet || !window.AiChatDialog) { return false; }
        return window.AiChatDialog.confirm(L('QEMU 要' + (mode === 'readwrite' ? '讀寫' : '讀取') + '資料夾「' + rec.label + '」，瀏覽器需要您再次授權。', 'QEMU wants to ' + (mode === 'readwrite' ? 'read and write' : 'read') + ' the folder "' + rec.label + '"; the browser needs your permission again.'),
          { ok: L('授權', 'Allow'), cancel: L('不要', 'No') }).then(function (yes) { return yes ? request().catch(function () { return false; }) : false; });
      });
      asking[k] = p; p.then(function () { delete asking[k]; }, function () { delete asking[k]; });
      return p;
    });
  }
  function prepare(guest) {
    return configured(guest).reduce(function (p, s) { return p.then(function () { return record(s.fap).then(function (r) { return r && allow(r, s.mode === 'rw' ? 'readwrite' : 'read', true); }); }); }, Promise.resolve()).catch(function () { /* asked again when it is mounted */ });
  }

  // ---- the guest's network card: a stream of frames, each after its length (4 bytes, big endian). Those for our address go to the worker
  function splitter(onFrame) {
    var rest = null;
    return function (b) {
      if (rest) { var j = new Uint8Array(rest.length + b.length); j.set(rest); j.set(b, rest.length); b = j; rest = null; }
      var at = 0;
      while (b.length - at >= 4) { var n = (b[at] << 24 | b[at + 1] << 16 | b[at + 2] << 8 | b[at + 3]) >>> 0; if (b.length - at - 4 < n) { break; } onFrame(b.subarray(at, at + 4 + n)); at += 4 + n; }
      if (at < b.length) { rest = b.slice(at); }
    };
  }
  function ours(f) {                          // f: with its length in front
    var t = f[16] << 8 | f[17], a = t === 0x800 ? 34 : t === 0x806 ? 42 : 0;
    return !!a && f[a] === 192 && f[a + 1] === 168 && f[a + 2] === 127 && f[a + 3] === 9;
  }
  // One message is one recv() of QEMU, and a packet may be in parts. Larger pieces are faster (2 KB: half the speed when reading).
  var PART = 16384;
  function tap(st, wsUrl) {
    var WS = window.WebSocket;
    function Tapped(url, protocols) {
      var s = protocols === undefined ? new WS(url) : new WS(url, protocols);
      if (String(url) !== wsUrl) { return s; }
      var send = s.send, fire = s._fire, out = splitter(function (f) { if (ours(f)) { var c = f.slice(4); st.worker.postMessage({ frames: [c] }, [c.buffer]); } else { send.call(s, f); } });
      // what comes from the other stack is cut into whole frames, so that ours fit between them
      var into = splitter(function (f) { parts(f); });
      function parts(b) { for (var i = 0; i < b.length; i += PART) { fire.call(s, 'message', { data: b.slice(i, i + PART).buffer }); } }
      s.send = function (d) { out(d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice()); };
      s._fire = function (type, ev) { if (type === 'message') { into(new Uint8Array(ev.data)); } else { fire.call(s, type, ev); } };
      st.deliver = function (buffer) { parts(new Uint8Array(buffer)); };
      return s;
    }
    ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k, i) { Tapped[k] = i; }); Tapped.prototype = WS.prototype;
    window.WebSocket = Tapped;
  }

  function attach(machine, o) {
    if (!workerUrl || !window.AiChatQemuMountBin) { return; }
    var st = machine.mounts = { o: o, worker: new Worker(workerUrl), calls: {}, n: 0, waits: {}, mounted: {}, deliver: null, declined: {} };
    st.worker.onmessage = function (ev) {
      var m = ev.data;
      if (m.frames) { if (st.deliver) { st.deliver(m.frames); } return; }
      if (m.re) { var c = st.calls[m.re]; delete st.calls[m.re]; if (c) { c(m.r); } return; }
      if (m.gpu) { if (window.AiChatQemuGpu) { window.AiChatQemuGpu.start(machine, st.worker, o.say); } return; }
      if (m.cuda) { if (window.AiChatQemuGpu) { window.AiChatQemuGpu.cuda(machine, st.worker, m, o.say); } return; }
      if (m.need) { serve(machine, m.need); } else if (m.tell) { told(machine, m); }
    };
    st.worker.onerror = function (e) { o.say('[' + L('掛載資料夾的程式發生錯誤：', 'the program for mounted folders failed: ') + (e.message || 'error') + ']', '31'); };
    tap(st, o.wsUrl);
  }
  function call(st, msg) { return new Promise(function (ok) { msg.n = ++st.n; st.calls[msg.n] = ok; st.worker.postMessage(msg); }).then(function (r) { if (r.error) { var e = new Error(r.error); e.name = r.name || 'Error'; throw e; } return r; }); }

  function shown(s) { return 'fap:' + s.fap + (s.path === '/' ? '' : s.path); }
  // the guest has mounted something (or came back with it from a hibernate image) and waits for the folder
  function serve(machine, key) {
    var st = machine.mounts, s = JSON.parse(key);
    return record(s.fap).then(function (r) {
      if (!r) { throw new Error(L('這個瀏覽器沒有名為「' + s.fap + '」的 FAP', 'this browser has no File Access Point named "' + s.fap + '"')); }
      var mode = s.mode === 'rw' ? 'readwrite' : 'read';
      return has(r, mode).then(function (ok) { if (!ok) { st.o.say('[' + s.at + L(' 正在等您在瀏覽器中允許使用「' + s.fap + '」；在那之前，使用它的程式會停住', ' waits until you allow the use of "' + s.fap + '" in the browser; programs that use it stand still until then') + ']', '33'); } return allow(r, mode); }).then(function (ok) { return ok || (s.mode === 'rw' && has(r, 'read')); }).then(function (ok) {
        if (!ok) { throw new Error(L('沒有讀取「' + s.fap + '」的權限', 'no permission to read "' + s.fap + '"')); }
        return call(st, { op: 'attach', key: key, handle: r.handle });
      });
    }).then(function () {
      st.mounted[key] = s;
      st.o.say('[' + L('已掛載 ', 'mounted: ') + shown(s) + L(' 於 ', ' on ') + s.at + (s.mode === 'rw' ? L('，可讀寫', ', read and write') : L('，唯讀', ', read-only')) + ']', '90');
      return s;
    }).catch(function (e) {
      var why = e.name === 'NotFoundError' ? L('找不到資料夾 ', 'there is no folder ') + shown(s) : e.message;
      st.o.say('[' + s.at + L(' 無法使用：', ' cannot be used: ') + why + L('。排除後再執行一次 /run-qemu-mount ', '. Put that right, then run again: /run-qemu-mount ') + quote(shown(s)) + ' at=' + quote(s.at) + ' mode=' + s.mode + ']', '31');
      return call(st, { op: 'refuse', key: key }).then(function () { throw new Error(why); });
    }).then(function (v) { settle(st, key, null, v); return v; }, function (e) { settle(st, key, e); });
  }
  function settle(st, key, err, v) { var w = st.waits[key]; delete st.waits[key]; if (w) { if (err) { w.no(err); } else { w.ok(v); } } }
  function told(machine, m) {
    var st = machine.mounts, s = JSON.parse(m.key), say = st.o.say;
    if (m.tell === 'unmounted') {
      delete st.mounted[m.key]; say('[' + L('已卸載 ', 'unmounted: ') + s.at + (m.bad.length ? L('；下列檔案沒有寫回：', '; not written: ') + m.bad.join(', ') : '') + ']', m.bad.length ? '31' : '90'); settle(st, 'u' + m.key, null, m.bad);
    } else if (m.tell === 'busy') { settle(st, 'u' + m.key, new Error(m.errno === 16 ? L(s.at + ' 使用中：請先關閉使用它的程式，並離開該目錄', s.at + ' is in use: end the programs that use it and leave the directory') : 'errno ' + m.errno)); }
    else if (m.tell === 'unsaved') { say('[' + L('無法寫入 ', 'could not write ') + s.at + m.path + ': ' + m.why + L('；稍後會再試', '; it will be tried again') + ']', '31'); }
    else if (m.tell === 'permission') {
      say('[' + L('瀏覽器不再允許' + (m.why === 'write' ? '寫入' : '讀取') + '「' + s.fap + '」（' + s.at + '）', 'the browser does not allow ' + (m.why === 'write' ? 'writing to' : 'reading') + ' "' + s.fap + '" any more (' + s.at + ')') + ']', '31');
      if (!st.declined[m.key]) { record(s.fap).then(function (r) { return r && allow(r, s.mode === 'rw' ? 'readwrite' : 'read').then(function (ok) { if (ok) { return call(st, { op: 'attach', key: m.key, handle: r.handle }).then(function () { say('[' + s.at + L(' 可以繼續使用', ' can be used again') + ']', '90'); }); } st.declined[m.key] = true; }); }).catch(function () { /* told above */ }); }
    }
  }

  // ---- in the guest
  // big packets to our side only
  var ROUTE = 'IF=$(ls /sys/class/net | grep -v "^lo$" | head -1); ip link set dev $IF mtu 65521; ip route replace 192.168.127.0/24 dev $IF src 192.168.127.3 mtu 1500; ip route replace ' + IP + '/32 dev $IF src 192.168.127.3 mtu 65521';
  function quote(t) { return /^[\w@%+=:,.\/-]+$/.test(t) ? t : "'" + t.replace(/'/g, "'\\''") + "'"; }
  function gunzip(b) { return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer().then(function (x) { return new Uint8Array(x); }); }
  // fuse.ko of the guest's own kernel, out of its initramfs (a cpio archive): the guest no longer has it when it runs
  function fuseModule(initrd) {
    return gunzip(initrd).then(function (a) {
      var dec = new TextDecoder(), at = 0;
      function hex(i) { return parseInt(dec.decode(a.subarray(at + 6 + i * 8, at + 14 + i * 8)), 16); }
      while (at + 110 < a.length && dec.decode(a.subarray(at, at + 5)) === '07070') {
        var size = hex(6), nl = hex(11), name = dec.decode(a.subarray(at + 110, at + 109 + nl)), data = (at + 110 + nl + 3) & ~3, m = /lib\/modules\/([^\/]+)\/.*\/fuse\.ko(\.gz)?$/.exec(name);
        if (m) { var d = a.slice(data, data + size); return (m[2] ? gunzip(d) : Promise.resolve(d)).then(function (k) { return { kernel: m[1], bytes: k }; }); }
        at = (data + size + 3) & ~3;
      }
      return null;
    });
  }
  function provide(machine) {
    var st = machine.mounts, FS = machine.module.FS;
    return st.provided || (st.provided = Promise.all([gunzip(Uint8Array.from(atob(window.AiChatQemuMountBin), function (c) { return c.charCodeAt(0); })), fuseModule(FS.readFile(st.o.initrd)).catch(function () { return null; })]).then(function (r) {
      try { FS.mkdir(DIR); } catch (e) { /* there */ }
      FS.writeFile(DIR + '/fapmount', r[0]); if (r[1]) { FS.writeFile(DIR + '/fuse.ko', r[1].bytes); }
      return { kernel: r[1] ? r[1].kernel : '-' };
    }));
  }
  function mount(machine, specs) {            // -> what went wrong, per mount (null: mounted)
    var st = machine.mounts, FS = machine.module.FS, waits = [];
    return provide(machine).then(function (p) {
      var G = '/mnt/share/.fapmount', sh = ['R=' + G + '/result; : > $R; B=/run/fapmount-' + window.AiChatQemuMountBin.length, '[ -x $B ] || { cp ' + G + '/fapmount $B && chmod 755 $B; }',
        ROUTE,
        'K=' + G + '/fuse.ko; [ -e /dev/fuse ] || [ "$(uname -r)" = ' + quote(p.kernel) + ' ] || K=/none'];
      specs.forEach(function (s, i) {
        var key = JSON.stringify(s), at = quote(s.at);
        var w = {}; w.p = new Promise(function (ok, no) { w.ok = ok; w.no = no; }); w.p.catch(function () {}); st.waits[key] = w; waits.push(w);
        sh.push('if grep -qF " "' + quote(s.at.replace(/\\/g, '\\134').replace(/ /g, '\\040')) + '" " /proc/mounts && ! stat ' + at + ' >/dev/null 2>&1; then umount -l ' + at + '; fi',
          'if mountpoint -q ' + at + '; then echo "' + i + ' there" >> $R; else mkdir -p ' + at + '; E=$($B ' + IP + ' ' + PORT + ' ' + quote(key) + ' ' + at + ' ' + s.mode + ' ' + quote(shown(s)) + ' $K 2>&1) && echo "' + i + ' ok" >> $R || echo "' + i + ' $E" >> $R',
          'D=$(timeout 20 mountpoint -d ' + at + ') && echo 4096 > /sys/class/bdi/$D/read_ahead_kb; fi 2>/dev/null');
      });
      FS.writeFile(DIR + '/run', sh.join('\n') + '\n');
      return st.o.exec(st.o.shareCmd + ' && sh ' + G + '/run' + (machine.shareMounted ? '' : '; umount /mnt/share || { cd /; umount /mnt/share; }'), 60000);
    }).then(function () {
      var res = {}; FS.readFile(DIR + '/result', { encoding: 'utf8' }).split('\n').forEach(function (l) { var m = /^(\d+) (.*)$/.exec(l); if (m) { res[m[1]] = m[2]; } });
      return Promise.all(specs.map(function (s, i) {
        if (res[i] === 'ok') { return waits[i].p.then(function () { return null; }, function (e) { return e.message; }); }
        settle(st, JSON.stringify(s), new Error('not mounted'));
        return res[i] === 'there' ? 'there' : res[i] || L('客體沒有回應', 'no answer from the guest');
      }));
    });
  }
  function ready(machine) {
    var st = machine.mounts; if (!st || st.started) { return Promise.resolve(); }
    st.started = true;
    return (window.AiChatQemuGpu ? window.AiChatQemuGpu.install(machine, st.o, DIR, ROUTE) : Promise.resolve()).then(function () { return mountConfigured(machine); });
  }
  function mountConfigured(machine) {
    var st = machine.mounts, specs = configured(st.o.guest, function (why) { st.o.say('[' + L('掛載設定有誤：', 'mount configuration: ') + why + ']', '31'); });
    if (!specs.length) { return Promise.resolve(); }
    return mount(machine, specs).then(function (r) { r.forEach(function (why, i) { if (why && why !== 'there' && !st.mounted[JSON.stringify(specs[i])]) { st.o.say('[' + specs[i].at + L(' 沒有掛載：', ' is not mounted: ') + why + ']', '31'); } }); })
      .catch(function (e) { st.o.say('[' + L('沒有掛載資料夾：', 'no folder is mounted: ') + e.message + ']', '31'); });
  }

  // ---- hibernate
  function pause(machine) {
    var st = machine.mounts; if (!st) { return Promise.resolve(); }
    return call(st, { op: 'pause' }).then(function (r) {
      if (r.bad.length) { return resume(machine).then(function () { throw new Error(L('掛載的資料夾有檔案無法寫回：', 'files of mounted folders could not be written: ') + r.bad.join(', ')); }); }
      if (r.lost.length) { st.o.say('[' + L('還原後需要重新掛載：', 'to be mounted again after the restore: ') + r.lost.join(', ') + ']', '33'); }
    });
  }
  function resume(machine) { return machine.mounts ? call(machine.mounts, { op: 'resume' }) : Promise.resolve(); }
  function stop(machine) {
    var st = machine.mounts; if (!st) { return; }
    machine.mounts = null; if (window.AiChatQemuGpu) { window.AiChatQemuGpu.stop(machine); } function end() { st.worker.terminate(); }
    call(st, { op: 'sync' }).then(function (r) { if (r.bad.length) { st.o.say('[' + L('沒有寫回：', 'not written: ') + r.bad.join(', ') + ']', '31'); } return call(st, { op: 'close' }); }).then(end, end);
  }

  // ---- commands
  function words(text) { var out = [], re = /((?:[^\s"']|"[^"]*"|'[^']*')+)/g, m; while ((m = re.exec(text))) { out.push(m[1].replace(/"([^"]*)"|'([^']*)'/g, function (x, a, b) { return a === undefined ? b : a; })); } return out; }
  function list(machine) {
    return call(machine.mounts, { op: 'list' }).then(function (r) {
      if (!r.list.length) { return L('沒有掛載任何資料夾。用法：/run-qemu-mount fap:<名稱>[/<路徑>] [at=/mnt/<名稱>] [mode=ro|rw]', 'No folder is mounted. Usage: /run-qemu-mount fap:<name>[/<path>] [at=/mnt/<name>] [mode=ro|rw]'); }
      return r.list.map(function (x) {
        var s = JSON.parse(x.key);
        return s.at + '  ' + shown(s) + '  ' + (s.mode === 'rw' ? L('可讀寫', 'read and write') : L('唯讀', 'read-only')) + (x.broken ? L('  （無法使用）', '  (cannot be used)') : '') + (x.unsaved.length ? L('  尚未寫回：', '  not written yet: ') + x.unsaved.join(', ') : '');
      }).join('\n');
    });
  }
  function command(machine, what, text) {
    var st = machine && machine.mounts, w = words(String(text || ''));
    if (!st || machine.state !== 'running') { return Promise.reject(new Error(L('沒有執行中的 QEMU 機器', 'no QEMU machine is running'))); }
    if (what === 'umount') {
      return call(st, { op: 'list' }).then(function (r) {
        var keys = r.list.map(function (x) { return x.key; }).filter(function (k) { return w[0] === 'all' || JSON.parse(k).at === cleanPath(w[0]); });
        if (!w[0] || !keys.length) { return list(machine).then(function (t) { throw new Error((w[0] ? L('沒有掛載在 ', 'nothing is mounted on ') + w[0] : L('用法：/run-qemu-umount <掛載位置>|all', 'Usage: /run-qemu-umount <mount point>|all')) + '\n' + t); }); }
        return keys.reduce(function (p, k) { return p.then(function (done) {
          return new Promise(function (ok, no) {
            var t = setTimeout(function () { settle(st, 'u' + k, new Error(L('客體沒有回應', 'no answer from the guest'))); }, 60000);
            st.waits['u' + k] = { ok: function (v) { clearTimeout(t); ok(v); }, no: function (e) { clearTimeout(t); no(e); } }; call(st, { op: 'unmount', key: k }).catch(function (e) { settle(st, 'u' + k, e); });
          }).then(function (bad) { return done.concat(JSON.parse(k).at + (bad.length ? L('（沒有寫回：', ' (not written: ') + bad.join(', ') + ')' : '')); });
        }); }, Promise.resolve([])).then(function (d) { return L('已卸載 ', 'Unmounted: ') + d.join(', '); });
      });
    }
    if (!w.length) { return list(machine); }
    if (w[0] === 'sync') { return call(st, { op: 'sync' }).then(function (r) { if (r.bad.length) { throw new Error(L('沒有寫回：', 'not written: ') + r.bad.join(', ')); } return L('全部都已寫回真實檔案。', 'Everything is in the real files.'); }); }
    var ref = null, at = null, mode = null, wrong = null;
    w.forEach(function (x) { var m; if (/^fap:/.test(x)) { ref = x.slice(4); } else if ((m = /^at=(.*)$/.exec(x))) { at = m[1]; } else if ((m = /^mode=(ro|rw)$/.exec(x))) { mode = m[1]; } else { wrong = x; } });
    if (wrong || !ref) { return Promise.reject(new Error((wrong ? L('不認得：', 'not understood: ') + wrong + '\n' : '') + L('用法：/run-qemu-mount fap:<名稱>[/<路徑>] [at=/mnt/<名稱>] [mode=ro|rw]　名稱有空格時加引號', 'Usage: /run-qemu-mount fap:<name>[/<path>] [at=/mnt/<name>] [mode=ro|rw]   (quotes around names with spaces)'))); }
    return window.AiChatFapStore.getAll().then(function (all) {
      var low = ref.toLowerCase(), r = all.filter(function (x) { var l = String(x.label).toLowerCase(); return low === l || low.indexOf(l + '/') === 0; }).sort(function (a, b) { return b.label.length - a.label.length; })[0];
      if (!r) { throw new Error(L('沒有這個 FAP：', 'there is no such File Access Point: ') + ref); }
      var path = cleanPath(ref.slice(r.label.length)), s = spec({ fap: r.label, path: path, at: at || '/mnt/' + (path === '/' ? r.label : path.replace(/^.*\//, '')).replace(/\s+/g, '-'), mode: mode }), key = JSON.stringify(s);
      st.declined = {};
      return allow(r, s.mode === 'rw' ? 'readwrite' : 'read').then(function () { return call(st, { op: 'list' }); }).then(function (l) {
        var same = l.list.filter(function (x) { return JSON.parse(x.key).at === s.at; })[0];
        if (same && same.key !== key) { throw new Error(s.at + L(' 已經掛載了別的資料夾，或模式不同；請先 /run-qemu-umount ', ' has another folder or another mode; first run /run-qemu-umount ') + quote(s.at)); }
        if (same) { return new Promise(function (ok, no) { st.waits[key] = { ok: ok, no: no }; serve(machine, key); }); }     // once more the folder and its permission
        return mount(machine, [s]).then(function (e) { if (e[0] && e[0] !== 'there') { call(st, { op: 'unmount', key: key }).catch(function () { /* the guest has nothing mounted */ }); } if (e[0]) { throw new Error(e[0] === 'there' ? s.at + L(' 已經是掛載點', ' is a mount point already') : e[0]); } });
      }).then(function () { return L('已掛載 ', 'Mounted: ') + shown(s) + ' → ' + s.at + (s.mode === 'rw' ? L('（可讀寫）', ' (read and write)') : L('（唯讀；要寫入請加 mode=rw）', ' (read-only; mode=rw to write)')); });
    });
  }

  window.AiChatQemuMount = { prepare: prepare, attach: attach, ready: ready, pause: pause, resume: resume, stop: stop, command: command, configured: configured, KEY: KEY };
})();
