// OpenCL in the QEMU guests, computed by this browser's GPU (WebGPU, WebGL2) or, without one, by its CPU:
//   program in the guest <-> libOpenCL.so.1 (tools/qemu/gpu/fa_opencl.c) <-> the guest's network card <-> ai_chat_qemu_mount_worker.js <-> ai_chat_qemu_gpu_worker.js
// The guest gets the library when it starts; the worker starts with the first program that uses it. As with mounted folders, no part of the
// emulator takes part and nothing of it is a device. What a program has on the GPU is not in a hibernate image: after a restore the program gets errors.
// Python programs in the guest that import numba.cuda, cupy, torch or pycuda and do not have them get the page's CUDA layer (assets/pybridge/gpu):
//   program <-> tools/qemu/gpu/fa_cuda_hook.py <-> ai_chat_qemu_mount_worker.js <-> this page's AiChatGpu
// Compiled CUDA programs use tools/qemu/gpu/fa_cuda.c, over the same connection as OpenCL (ai_chat_gpu_cuda_host.js computes). A program that has
// NVIDIA's runtime built in, as nvcc does by default, is noticed when it starts (fa_cuda_auto.c, /etc/ld.so.preload): nobody has to do anything for it.
//   AiChatQemuGpu.install(machine, {exec, say, shareCmd}, dir, route)   .start(machine, mountWorker, say)   .stop(machine)
(function () {
  'use strict';
  var src = document.currentScript && document.currentScript.src || '', version = window.AiChatAssetVersion ? '?v=' + encodeURIComponent(window.AiChatAssetVersion) : '';
  var base = src.replace(/ai_chat_qemu_gpu\.js.*$/, '');
  function L(zh, en) { return /^zh/i.test(document.documentElement.lang || '') ? zh : en; }
  function gunzip(b) { return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer().then(function (x) { return new Uint8Array(x); }); }
  function hash(s) { var h = 5381; for (var i = 0; i < s.length; i++) { h = (h * 33 ^ s.charCodeAt(i)) >>> 0; } return h.toString(16) + '-' + s.length; }

  // libOpenCL.so.1 is ours only as long as the guest has no ICD loader of its own; that one finds the library through fa.icd
  function install(machine, o, dir, route) {
    if (!window.AiChatQemuGpuBin) { return Promise.resolve(); }
    var FS = machine.module.FS, id = hash(window.AiChatQemuGpuBin + window.AiChatQemuCudaBin + window.AiChatQemuCudaAuto + window.AiChatQemuCudaSmi), unpack = function (b) { return gunzip(Uint8Array.from(atob(b), function (c) { return c.charCodeAt(0); })); };
    return Promise.all([window.AiChatQemuGpuBin, window.AiChatQemuCudaBin, window.AiChatQemuCudaAuto, window.AiChatQemuCudaSmi].map(unpack)).then(function (so) {
      try { FS.mkdir(dir); } catch (e) { /* there */ }
      ['opencl', 'cuda', 'cuda_auto'].forEach(function (n, i) { FS.writeFile(dir + '/libfa_' + n + '.so', so[i]); });
      FS.writeFile(dir + '/nvidia-smi', so[3]);
      for (var f in window.AiChatQemuCudaHook) { FS.writeFile(dir + '/' + f, window.AiChatQemuCudaHook[f]); }
      FS.writeFile(dir + '/gpu', [route, 'D=/usr/lib/x86_64-linux-gnu; L=$D/libfa_opencl.so', 'if [ "$(cat $D/.libfa_opencl 2>/dev/null)" != ' + id + ' ]; then',
        'cp /mnt' + dir + '/libfa_opencl.so $L.new && mv -f $L.new $L && mkdir -p /etc/OpenCL/vendors && echo libfa_opencl.so > /etc/OpenCL/vendors/fa.icd && for F in cuda cuda_auto; do cp /mnt' + dir + '/libfa_$F.so $D/libfa_$F.so.new && mv -f $D/libfa_$F.so.new $D/libfa_$F.so; done && { [ -e /usr/bin/nvidia-smi ] && ! grep -qs libfa_cuda /usr/bin/nvidia-smi || { cp /mnt' + dir + '/nvidia-smi /usr/bin/nvidia-smi && chmod 755 /usr/bin/nvidia-smi; }; } && echo ' + id + ' > $D/.libfa_opencl', 'N=1; fi',
        // a guest that has files of NVIDIA's under these names keeps them
        'for F in libcudart.so.11.0 libcudart.so.12 libcuda.so.1 libnvidia-ml.so.1; do [ -e $D/$F ] || ln -sf libfa_cuda.so $D/$F; done',
        // for every program of the guest: only when it loads without a word, and not where 32-bit programs would complain about it
        'A=$D/libfa_cuda_auto.so; if ! grep -qs fa_cuda_auto /etc/ld.so.preload && [ ! -e /lib/ld-linux.so.2 ] && [ -z "$(LD_PRELOAD=$A /bin/true 2>&1)" ]; then echo $A >> /etc/ld.so.preload; fi',
        'P=/usr/lib/python3/dist-packages; if [ -d $P ]; then for F in fa_cuda_hook.py fa_cuda_link.py; do cmp -s /mnt' + dir + '/$F $P/$F || cp /mnt' + dir + '/$F $P/; done; cmp -s /mnt' + dir + '/fa_cuda.pth $P/fa_cuda.pth || cp /mnt' + dir + '/fa_cuda.pth $P/; fi',
        '[ -e $D/libOpenCL.so.1 ] || ln -sf libfa_opencl.so $D/libOpenCL.so.1; [ -e $D/libOpenCL.so ] || ln -sf libOpenCL.so.1 $D/libOpenCL.so', '[ -z "$N" ] || (ldconfig >/dev/null 2>&1 &)', ''].join('\n'));
      return o.exec(o.shareCmd + ' && sh /mnt' + dir + '/gpu' + (machine.shareMounted ? '' : '; umount /mnt/share || { cd /; umount /mnt/share; }'), 60000);
    }).catch(function (e) { o.say('[' + L('沒有安裝 OpenCL：', 'OpenCL is not installed: ') + e.message + ']', '31'); });
  }

  function start(machine, mountWorker, say) {
    var w = machine.gpu = new Worker(base + 'ai_chat_qemu_gpu_worker.js' + version), ch = new MessageChannel();
    w.onmessage = function (ev) {
      var m = ev.data;
      if (m.ready !== undefined) {
        w.about = m;
        say('[OpenCL: ' + (m.backend === 'js' ? L('這個瀏覽器沒有可用的 GPU，由 CPU 計算', 'this browser has no GPU to use; its CPU computes') : L('由 ', 'computed by ') + (m.gpu || m.backend) + L(' 計算', '')) + ']', '90');
      } else if (m.failed) { say('[OpenCL: ' + L('無法啟動：', 'could not be started: ') + m.failed + ']', '31'); }
      else if (m.lost) { say('[OpenCL: ' + L('GPU 已重設，使用中的程式會收到錯誤；重新執行即可：', 'the GPU was reset; the programs that use it get an error and can be run again: ') + m.lost + ']', '31'); }
    };
    w.onerror = function (e) { say('[OpenCL: ' + L('計算程式發生錯誤：', 'the computing program failed: ') + (e.message || 'error') + ']', '31'); };
    w.postMessage({ port: ch.port1, base: base, version: version, force: window.AiChatQemuGpu.force || '' }, [ch.port1]);
    mountWorker.postMessage({ op: 'gpu', port: ch.port2 }, [ch.port2]);
  }
  // ---- the CUDA layer: {op, name, args} as JSON, answered with what hostOps/asyncOps of ai_chat_gpu_py.js say
  var host = null, files = null, told = null;
  function text(url) { return fetch(url + version).then(function (r) { if (!r.ok) { throw new Error(url + ': ' + r.status); } return r.text(); }); }
  function layer() {
    return files || (files = Promise.all(window.AiChatGpuPy.FILES.map(function (f) { return text(base + '../pybridge/gpu/' + f); }).concat([text(base + '../pybridge/pyopencl_backend/_cl.py')])).then(function (t) {
      var o = {}; window.AiChatGpuPy.FILES.concat(['_cl.py']).forEach(function (f, i) { o[f] = t[i]; }); return { version: hash(t.join('')), files: o };
    }).catch(function (e) { files = null; throw e; }));
  }
  function cuda(machine, mountWorker, m, say) {
    var per = machine.cuda = machine.cuda || {}, c = m.cuda; if (m.gone) { delete per[c]; return; }
    function answer(x) { var b = new TextEncoder().encode(JSON.stringify(x)); mountWorker.postMessage({ op: 'cuda', c: c, b: b }, [b.buffer]); }
    var q; Promise.resolve().then(function () {
      q = JSON.parse(new TextDecoder().decode(m.b));
      if (!window.AiChatGpuPy || !window.AiChatGpu) { throw new Error(L('這個頁面沒有載入 CUDA 相容層', 'the CUDA layer is not loaded on this page')); }
      if (q.op === 'version') { return layer().then(function (l) { var f = window.AiChatGpu.config(); return { version: l.version, lang: document.documentElement.lang || '', f64: f.float64, off: f.compat === 'off' }; }); }
      if (q.op === 'files') { return layer().then(function (l) { return l.files; }); }
      if (told !== machine) { told = machine; say('[' + L('CUDA 相容層：Python 程式的 GPU 計算由這個頁面執行', "CUDA layer: this page does the GPU work of a Python program") + ']', '90'); if (window.AiChatGpuSelect) { window.AiChatGpuSelect.ensure(); } }
      host = host || window.AiChatGpuPy.hostOps(window.AiChatGpu);
      return q.op === 'aop' ? (per[c] = per[c] || window.AiChatGpuPy.asyncOps(host))(q.name, q.args) : host(q.name, q.args);
    }).then(function (r) { answer({ ok: true, result: r }); }, function (e) { answer({ ok: false, error: String(e && e.message || e) }); });
  }
  function stop(machine) { if (machine.gpu) { machine.gpu.terminate(); machine.gpu = null; } }

  window.AiChatQemuGpu = { install: install, start: start, cuda: cuda, stop: stop, force: '' };
})();
