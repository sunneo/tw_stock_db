// video_report_fap_core.js — 「影片→逐字稿投影片報告」批次在桌面版存取點（fap）上的執行邏輯。
// 純函式＋依賴注入：所有存取點與檔案的實際讀寫、權限查詢、ffmpeg／python 流程都由應用程式傳進來
// （deps），這裡只決定「要處理哪些檔、要不要略過、寫到哪裡、失敗怎麼記」。
// deps（全部非同步，除了 parseRef／join／pathOf）：
//   parseRef(ref) → {fapIdOrLabel, path}          （同 _parseFapRef）
//   resolveRec(label) → rec                        （同 _resolveFapAccessPoint；rec.label、rec.realPathHint）
//   queryPerm(rec, mode) → 'granted'|'prompt'|'denied'（不跳授權框）
//   listDir(ref) → {entries:[{name,type}]}         （同 _fapListFiles(ref,{depth:1})：已略過 .git、node_modules 等）
//   readFile(ref) → {size, arrayBuffer()}           （讀取一個檔案；不存在就丟錯）
//   statFile(ref) → 位元組數（不存在回 0）
//   writeFile(ref, base64)                          （寫入一個檔案；走 createWritable）
//   localStat(path) → {size}|null                   （桌面版 rawfs.stat）
//   stageFile(path, base64)                         （寫到本機暫存路徑）
//   readLocalBase64(path) → base64                  （讀本機檔）
//   removeLocal(path)                               （刪本機暫存資料夾）
//   runPipeline({video, outDir, base, work, deliver, build, pptxKept, ...}) → {files:{pptx?,docx?,pdf?}}
//   join(a, b) → 路徑
//   log(text)                                       （逐檔進度，一行一則）
// 規則：輸出資料夾由存取點決定；寫入只走 fap 的寫入通道；輸出存取點不可寫就明確丟錯，不會改寫到別處。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./video_report_batch_core.js'));
  else root.FaVideoReportFap = factory(root.FaVideoReportBatch);
})(typeof self !== 'undefined' ? self : this, function (B) {
  'use strict';

  var OUT_DIR_NAME = B.DEFAULT_OUT_NAME;

  function trimSlash(s) { return String(s || '').replace(/^\/+|\/+$/g, ''); }
  function parentRef(ref, parseRef) {
    var p = parseRef(ref), parts = trimSlash(p.path).split('/').filter(Boolean);
    parts.pop();
    return 'fap:' + p.fapIdOrLabel + (parts.length ? '/' + parts.join('/') : '');
  }
  function childRef(ref, name, parseRef) {
    var p = parseRef(ref), base = trimSlash(p.path);
    return 'fap:' + p.fapIdOrLabel + '/' + (base ? base + '/' : '') + name;
  }
  // 輸出資料夾是否位於輸入資料夾底下，回傳相對路徑（否則 ''）
  function relUnder(outPath, inPath) {
    var o = trimSlash(outPath), i = trimSlash(inPath);
    if (!i) return o;
    if (o === i) return '';
    return o.indexOf(i + '/') === 0 ? o.slice(i.length + 1) : '';
  }

  // 遞迴列舉：每層都呼叫 listDir（＝fap_list_files 的同一段列舉與略過規則），不另寫掃描。
  async function listTree(deps, ref, recursive, prefix, out, depth) {
    var got = await deps.listDir(ref);
    var entries = (got && got.entries) || [];
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i], rel = prefix ? prefix + '/' + e.name : e.name;
      out.push({ rel: rel, name: e.name, type: e.type === 'directory' ? 'directory' : 'file', ref: childRef(ref, e.name, deps.parseRef) });
      if (recursive && e.type === 'directory' && depth < 8) await listTree(deps, childRef(ref, e.name, deps.parseRef), true, rel, out, depth + 1);
    }
    return out;
  }

  function assertPerm(deps, rec, mode, what) {
    return deps.queryPerm(rec, mode).then(function (perm) {
      if (perm !== 'granted') {
        var how = mode === 'readwrite' ? '不可寫入' : '不可讀取';
        throw new Error('存取點「' + rec.label + '」' + how + '（目前權限：' + perm + '），' + what + '。不會改寫到別處，請到存取點設定重新授權後再試。');
      }
    });
  }

  // 版面（預設 null＝舊版面；滿版＝{mode:'fullbleed', fit, caption}），由 prompt 的關鍵字／參數判讀（見 B.parseLayout）
  function layoutOf(prompt) {
    var lay = B.parseLayout(prompt || '');
    return lay.mode === 'fullbleed' ? { mode: 'fullbleed', fit: lay.fit, caption: lay.caption } : null;
  }

  // o: { inputs:[ref...], output?:ref, prompt?:string, recursive?:bool, force?:bool, python?, soffice? }
  // 回傳 { summary:{ok,failed,skipped}, outputRef, formats }
  // 同步檢查（工具回傳「已開始」之前做完）：輸入存在、可讀、輸出存取點可寫、唯讀就報錯。
  // 回傳 {outRef, plan, queue, opts}；任何檢查不過就丟錯，錯誤直接給呼叫者。
  async function prepare(deps, o) {
    var inputs = (o && o.inputs) || [];
    if (!inputs.length) throw new Error('沒有給輸入（單檔、多檔或資料夾，格式 fap:名稱/路徑）');
    var pf = B.parseFormats(o.prompt || '');
    var plan = B.planOutputs(pf.formats, o.keepPptx !== false);

    // 1. 解析輸入：每個輸入是資料夾還是檔案（listDir 失敗就當檔案）
    var sources = [];
    for (var a = 0; a < inputs.length; a++) {
      var ref = String(inputs[a]);
      var p = deps.parseRef(ref);
      var rec = await deps.resolveRec(p.fapIdOrLabel);
      await assertPerm(deps, rec, 'read', '無法讀取來源');
      var isDir = true, listed = null;
      try { listed = await deps.listDir(ref); } catch (_) { isDir = false; }
      if (!isDir) {
        try { await deps.readFile(ref); }
        catch (e) { throw new Error('找不到或無法讀取：' + ref + '（' + String((e && e.message) || e) + '）'); }
      }
      sources.push({ ref: ref, rec: rec, parsed: p, isDir: isDir, listed: listed });
    }

    // 2. 輸出存取點（必須可寫）。只輸出到對話（chatOnly）時不需要存取點：結果留在 chatDir，由呼叫端交付到對話
    var first = sources[0];
    var outRef = null, outP = null;
    if (!o.chatOnly) {
      outRef = o.output ? String(o.output) : (first.isDir ? childRef(first.ref, OUT_DIR_NAME, deps.parseRef) : childRef(parentRef(first.ref, deps.parseRef), OUT_DIR_NAME, deps.parseRef));
      outP = deps.parseRef(outRef);
      var outRec = await deps.resolveRec(outP.fapIdOrLabel);
      await assertPerm(deps, outRec, 'readwrite', '無法寫入輸出資料夾');
    }
    if (o.chatOnly && !o.chatDir) throw new Error('只輸出到對話時需要 chatDir（本機暫存資料夾）');

    // 3. 展開成影片清單（資料夾遞迴或第一層；檔案直接收）
    var items = [];
    for (var s = 0; s < sources.length; s++) {
      var src = sources[s];
      if (src.isDir) {
        var entries = await listTree(deps, src.ref, !!o.recursive, '', [], 1);
        var outRel = outP ? relUnder(outP.path, src.parsed.path) : '';
        if (outP && outP.fapIdOrLabel !== src.parsed.fapIdOrLabel) outRel = '';
        B.selectVideos(entries, { recursive: !!o.recursive, outRel: outRel }).forEach(function (v) {
          var found = entries.filter(function (x) { return x.rel === v.rel; })[0];
          items.push({ name: v.name, rel: v.rel, ref: found ? found.ref : childRef(src.ref, v.rel, deps.parseRef), inRec: src.rec, inLabel: src.rec.label });
        });
      } else {
        var nm = src.parsed.path.split('/').filter(Boolean).pop() || src.ref;
        if (!B.isVideoName(nm)) throw new Error('不是影片副檔名（mp4／mkv／mov／webm／avi）：' + nm);
        items.push({ name: nm, rel: nm, ref: src.ref, inRec: src.rec });
      }
    }
    var scanInfo = { location: sources.map(function (s) { return s.ref; }).join('、'), recursive: !!o.recursive, exts: B.VIDEO_EXT.slice(), found: items.length,
      entries: sources.reduce(function (n, s) { return n + (s.isDir && s.listed && s.listed.entries ? s.listed.entries.length : 1); }, 0),
      sample: sources.reduce(function (acc, s) { return acc.concat(s.isDir && s.listed && s.listed.entries ? s.listed.entries.slice(0, 8).map(function (e) { return e.name; }) : []); }, []).slice(0, 10) };
    // 診斷：每個輸入的真實路徑（桌面版＝存取點指向的資料夾；網頁版瀏覽器看不到，只能用使用者填的提示）、是否存在、找到幾支影片
    scanInfo.inputs = [];
    for (var si = 0; si < sources.length; si++) {
      var sr = sources[si], real = (sr.rec && (sr.rec.rootPath || sr.rec.realPathHint)) || null;
      if (!real && deps.realPathOf && sr.rec) { try { real = (await deps.realPathOf(sr.rec.label)) || null; } catch (_) { real = null; } }
      var exists = null;
      if (real && deps.localExists) { try { exists = !!(await deps.localExists(String(real))); } catch (_) { exists = null; } }
      scanInfo.inputs.push({ ref: sr.ref, label: sr.rec && sr.rec.label, kind: sr.isDir ? '資料夾' : '檔案', realPath: real, realPathKnown: !!real, existsOnDisk: exists,
        videosFound: items.filter(function (it) { return it.inRec === sr.rec; }).length });
    }
    if (!items.length) {
      // 找不到任何影片：直接回傳「沒有找到影片」的結構化說明（不是「完成」）
      var noVid = new Error(B.buildRunResult({ scan: scanInfo, summary: { ok: [], failed: [], skipped: [] }, outputs: [] }).text);
      noVid.code = 'NO_VIDEOS'; noVid.scan = scanInfo;
      throw noVid;
    }

    // 4. 續跑判斷＋逐檔執行（逐檔獨立，失敗只記錄）
    var queue = [];
    for (var q = 0; q < items.length; q++) {
      var it = items[q];
      if (it.error) { queue.push({ name: it.name, skipReason: null, _err: it.error }); continue; }
      var base = it.rel.replace(/\.[^./\\]+$/, '').split('/').join(' - ');
      it.base = base;
      var skip = null;
      if (!o.force && outRef) {
        var sizes = {};
        for (var d = 0; d < plan.deliver.length; d++) {
          var f = plan.deliver[d];
          sizes[base + '.' + f] = await deps.statFile(childRef(outRef, base + '.' + f, deps.parseRef));
        }
        if (B.isComplete(base, plan.deliver, sizes)) skip = '已完成（續跑：' + plan.deliver.join('、') + ' 都在）';
      }
      queue.push({ name: it.name, skipReason: skip, item: it });
    }

    var outReal = (outRec && (outRec.rootPath || outRec.realPathHint)) || null;
    if (!outReal && outRec && deps.realPathOf) { try { outReal = (await deps.realPathOf(outRec.label)) || null; } catch (_) { outReal = null; } }
    return { outRef: outRef, plan: plan, layout: layoutOf(o.prompt), queue: queue, opts: o, chatDir: o.chatDir ? String(o.chatDir) : null, chatOnly: !!o.chatOnly, scan: scanInfo,
      outRealPath: outReal };
  }

  // 背景執行（長時間的轉換）：逐檔獨立，回傳 summary。
  async function execute(deps, prep) {
    var outRef = prep.outRef, plan = prep.plan, queue = prep.queue, o = prep.opts;
    // 內建後端尚未接滿版（見 docs/HANDOFF-fullbleed-pptx.md §8）：明說一次，不默默改版面
    if (prep.layout && typeof deps.isInapp === 'function' && deps.isInapp(o) && deps.log) {
      deps.log('內建後端尚未支援滿版版面，本次以預設版面產生（桌面版 python 後端才有滿版）');
    }
    var chatDir = prep.chatDir, chatItems = [], verified = [];
    var counter = 0, diagItems = [], envSeen = null;
    var summary = await B.runBatch(queue, async function (q2) {
      if (q2._err) { diagItems.push({ name: q2.name, error: q2._err, diag: null }); throw new Error(q2._err); }
      var item = q2.item, n = ++counter, lastDiag = null;
      var work = deps.join(o.workRoot, 'job-' + Date.now() + '-' + n);
      try {
        // 來源：有實體路徑提示且大小一致 → 直接用本機檔（不複製）；否則把位元組暫存到本機
        // 內建後端（deps.isInapp(o) 為真）：不需要本機檔，位元組直接交給流程（網頁版也能跑）；
        // python 後端仍照舊先暫存到本機。
        var inapp = typeof deps.isInapp === 'function' ? !!deps.isInapp(o) : false;
        var videoPath = null;
        var f0 = await deps.readFile(item.ref);
        var hint = item.inRec.realPathHint ? String(item.inRec.realPathHint).replace(/[\\\/]+$/, '') : '';
        if (hint) {
          var hintPath = hint + '/' + item.rel;
          var st = await deps.localStat(hintPath);
          if (st && st.size === f0.size) videoPath = hintPath;
        }
        if (!inapp && !videoPath) {
          videoPath = deps.join(work, 'src-' + item.name);
          var bytes = await f0.arrayBuffer();
          await deps.stageFile(videoPath, deps.bytesToBase64(bytes));
        }
        // 有對話輸出時，產物留在 chatDir/<序號>/（finally 只清 work，不清它）；只有資料夾輸出時照舊放在 work 裡
        var outDir = chatDir ? deps.join(chatDir, String(n)) : deps.join(work, 'out');
        var onVideoStage = function (s, d) { if (deps.onVideoStage) deps.onVideoStage(item.name, s, d); };
        if (deps.onVideoStage) deps.onVideoStage(item.name, 'start', '');
        var res = null;
        try {
        res = await deps.runPipeline({ video: videoPath || item.name, blob: inapp ? f0 : null, backend: inapp ? 'inapp' : 'python', outDir: outDir, base: item.base, work: deps.join(work, 'work'), deliver: plan.deliver, build: plan.build, pptxKept: plan.pptxKept, layout: prep.layout, python: o.python, soffice: o.soffice, plan: o.plan || null, onStage: onVideoStage });
        } catch (pe) {
          // 流程失敗：把它的診斷（環境、已完成的階段、失敗階段與退出碼）記下來，錯誤照舊往上丟
          diagItems.push({ name: item.name, base: item.base, error: String((pe && pe.message) || pe), diag: (pe && pe.diag) || null, videoPath: videoPath });
          if (pe && typeof pe === 'object') pe.__diagRecorded = true;
          if (!envSeen && pe && pe.diag && pe.diag.env) envSeen = pe.diag.env;
          throw pe;
        }
        lastDiag = res && res.diag ? res.diag : null;
        if (lastDiag && lastDiag.env && !envSeen) envSeen = lastDiag.env;
        for (var k = 0; k < plan.deliver.length; k++) {
          var fmt = plan.deliver[k], local = res.files && res.files[fmt], hasBytes = !!(res.bytes && res.bytes[fmt]);
          if (!local && !hasBytes) throw new Error('產生 ' + fmt + ' 失敗（pipeline 沒有回傳這個檔）');
          // 資料夾輸出：每個要交付的檔走存取點的寫入通道（記憶體內的位元組直接寫；否則讀本機檔）
          if (outRef) {
            var b64 = hasBytes ? deps.bytesToBase64(res.bytes[fmt]) : await deps.readLocalBase64(local);
            var target = childRef(outRef, item.base + '.' + fmt, deps.parseRef);
            await deps.writeFile(target, b64);
            // 寫入後重新讀取確認：存在且大小 > 0 才算產出（寫入函式沒丟錯不算；位元組與本機檔來源都適用）
            var wsize = await deps.statFile(target);
            if (!(wsize > 0)) throw new Error('寫入後驗證失敗：' + item.base + '.' + fmt + ' 在輸出位置找不到或是空檔（請確認輸出存取點可寫入）');
            verified.push({ name: item.base + '.' + fmt, size: wsize, where: outRef });
          }
          // 對話輸出：記下本機路徑，由呼叫端讀出來交付到對話；這裡也確認本機檔存在且 > 0
          if (chatDir) {
            if (!local) throw new Error('對話交付需要本機檔案（網頁版請輸出到存取點資料夾）');
            var lsize = deps.localStat ? await deps.localStat(local) : null;
            var lsz = lsize && lsize.size != null ? lsize.size : 0;
            if (!(lsz > 0)) throw new Error('轉換後驗證失敗：' + item.base + '.' + fmt + ' 沒有產生或是空檔');
            chatItems.push({ name: item.base + '.' + fmt, fmt: fmt, local: local, item: item.base });
            verified.push({ name: item.base + '.' + fmt, size: lsz, where: 'chat' });
          }
        }
        if (deps.onVideoStage) deps.onVideoStage(item.name, 'done', '');
        diagItems.push({ name: item.name, base: item.base, ok: true, diag: lastDiag, videoPath: videoPath });
        return { files: plan.deliver.slice() };
      } catch (ve) {
        // 流程成功但之後的驗證失敗（寫入／本機檔）：流程的診斷還是要留下
        if (!(ve && ve.__diagRecorded)) diagItems.push({ name: item.name, base: item.base, error: String((ve && ve.message) || ve), diag: lastDiag, videoPath: videoPath });
        throw ve;
      } finally {
        try { await deps.removeLocal(work); } catch (_) { /* 暫存清不掉不影響結果 */ }
      }
    }, function (line) { if (deps.log) deps.log(line); });

    summary.chatFiles = chatItems;
    summary.outputs = verified;
    summary.outputDir = outRef || chatDir || null;
    summary.scan = prep.scan || null;
    // 診斷：環境（作業系統、Python、ffmpeg、LibreOffice 實際找到的路徑與版本）＋每支影片的階段結果
    summary.diag = { kind: 'desktop', env: envSeen, items: diagItems };
    return summary;
  }

  async function run(deps, o) {
    var prep = await prepare(deps, o);
    var summary = await execute(deps, prep);
    return { summary: summary, outputRef: prep.outRef, formats: prep.plan.deliver };
  }

  return { run: run, prepare: prepare, execute: execute, OUT_DIR_NAME: OUT_DIR_NAME, _listTree: listTree, _relUnder: relUnder, _parentRef: parentRef, _childRef: childRef };
});
