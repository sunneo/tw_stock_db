// /edit-video: the editor FRAME (DOM). Left: the object bar (the video, later the dubs) -- resizable by its splitter, hideable. Middle: the video player. Right: tabs (transcript | job queue).
// The frame itself is an AiChatWindow viewer: docked in the conversation, floating window, maximized. Design: DESIGN.edit-video.md.
//   TwVideoEditUI.mount({ id, project, container, host: { save(project), loadFile(id), putFile(File) }, restoring }) -> element (el._ve = { project, setVideo(file|{id}), tab(name), panel(hidden?), panelWidth(w) })
(function (root) {
  'use strict';
  var C = function () { return root.TwVideoEdit; };
  function zh() { return /^zh/i.test(String((root.document.documentElement && root.document.documentElement.lang) || (root.navigator && root.navigator.language) || '')); }
  function T(a, b) { return zh() ? a : b; }
  function el(tag, cls, text) { var e = root.document.createElement(tag); if (cls) { e.className = cls; } if (text != null) { e.textContent = text; } return e; }
  function css() {
    if (root.document.getElementById('tw-ve-css')) { return; }
    var s = root.document.createElement('style'); s.id = 'tw-ve-css';
    s.textContent = '.tw-ve{display:flex;flex-direction:column;border:1px solid #888;border-radius:8px;overflow:hidden;background:var(--ai-win-bg,#fff);color:var(--ai-win-fg,inherit);height:560px;min-height:240px}' +
      '.tw-ve-bar{display:flex;align-items:center;gap:.5em;padding:.3em .6em;border-bottom:1px solid #ccc;background:rgba(120,140,200,.10);flex:0 0 auto}.tw-ve-bar strong{white-space:nowrap}.tw-ve-name{opacity:.7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}' +
      '.tw-ve-bar button,.tw-ve-tabs button{border:1px solid #8250df;border-radius:6px;background:transparent;color:inherit;padding:2px 9px;cursor:pointer}.tw-ve-bar button.on,.tw-ve-tabs button.on{background:#8250df;color:#fff}' +
      '.tw-ve-body{flex:1 1 auto;min-height:0;display:flex}.tw-ve-panel{flex:0 0 auto;overflow:auto;border-right:1px solid #ccc;padding:6px;box-sizing:border-box}.tw-ve-panel h4{margin:0 0 6px;font-size:13px}' +
      '.tw-ve-split{flex:0 0 6px;cursor:ew-resize;background:rgba(120,140,200,.18)}.tw-ve-split:hover{background:#8250df}.tw-ve-hidden{display:none!important}' +
      '.tw-ve-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column}.tw-ve-stage{flex:1 1 55%;min-height:80px;background:#000;display:flex;align-items:center;justify-content:center;position:relative}' +
      '.tw-ve-stage video{max-width:100%;max-height:100%;display:block}.tw-ve-empty{color:#ccc;text-align:center;padding:10px}.tw-ve-tabs{display:flex;gap:6px;padding:4px 6px;border-top:1px solid #ccc;flex:0 0 auto}' +
      '.tw-ve-tabbody{flex:1 1 45%;min-height:60px;overflow:auto;padding:6px}.tw-ve-objrow{padding:3px 6px;border:1px solid #bbb;border-radius:6px;margin:3px 0;font-size:12px}.tw-ve-note{font-size:12px;opacity:.7}.tw-ve-tool{position:sticky;top:-6px;z-index:2;display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:-6px -6px 6px;padding:6px;background:var(--ai-win-bg,#fff);border-bottom:1px solid #ccc}.tw-ve-tool button{border:1px solid #8250df;border-radius:6px;background:transparent;color:inherit;padding:2px 9px;cursor:pointer}.tw-ve-tool button:disabled{opacity:.4;cursor:default}.tw-ve-tool button.on{background:#8250df;color:#fff}.tw-ve-err{color:#cf222e;font-size:12px}.tw-ve-job{display:flex;gap:6px;align-items:center;padding:4px 6px;border:1px solid #bbb;border-radius:6px;margin:3px 0;font-size:12px}.tw-ve-job .st{font-weight:600;min-width:64px}.tw-ve-job .pg{flex:1;opacity:.75;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tw-ve-job button{border:1px solid #8250df;border-radius:6px;background:transparent;color:inherit;padding:1px 7px;cursor:pointer}.tw-ve-tool select{padding:1px 3px}.tw-ve-dub{display:flex;gap:4px;align-items:center;flex-wrap:wrap;cursor:pointer}.tw-ve-dub input{width:62px;padding:1px 3px}.tw-ve-dub .x{border:0;background:transparent;cursor:pointer;color:#cf222e;font-size:14px;margin-left:auto}.tw-ve-bar button.rec{background:#cf222e;border-color:#cf222e;color:#fff}.tw-ve-stage:fullscreen video{width:100%;height:100%;max-width:none;max-height:none}.tw-ve-stage:fullscreen .tw-ve-sub{font-size:3vw;bottom:9%}.tw-ve-fs{position:absolute;top:6px;right:6px;z-index:3;border:1px solid #fff8;border-radius:6px;background:rgba(0,0,0,.45);color:#fff;padding:1px 7px;cursor:pointer;opacity:.7}.tw-ve-fs:hover{opacity:1}.tw-ve-menu{position:absolute;right:8px;top:34px;z-index:7;display:flex;flex-direction:column;gap:4px;padding:6px;border:1px solid #888;border-radius:8px;background:var(--ai-win-bg,#fff);color:var(--ai-win-fg,inherit);box-shadow:0 2px 8px rgba(0,0,0,.3)}.tw-ve-menu button{border:1px solid #8250df;border-radius:6px;background:transparent;color:inherit;padding:3px 10px;cursor:pointer;text-align:left}.tw-ve-cue .tts{position:absolute;right:30px;bottom:3px;border:1px solid #8250df;border-radius:50%;width:20px;height:20px;line-height:16px;padding:0;background:var(--ai-win-bg,#fff);cursor:pointer;font-size:11px}.tw-ve-ask{display:flex;flex-direction:column;gap:6px}.tw-ve-asklog>div{padding:4px 6px;border-radius:6px;margin:3px 0;font-size:12px;white-space:pre-wrap}.tw-ve-ask-me{background:rgba(130,80,223,.14);margin-left:24px!important}.tw-ve-ask-ai{border:1px solid #bbb}.tw-ve-ask-err{color:#cf222e}.tw-ve-askin{display:flex;gap:6px;align-items:flex-end}.tw-ve-askin textarea{flex:1;min-height:40px;font:inherit;padding:3px 5px}.tw-ve-askin button,.tw-ve-prop button{border:1px solid #8250df;border-radius:6px;background:transparent;color:inherit;padding:3px 12px;cursor:pointer}.tw-ve-prop{border:1px dashed #8250df;border-radius:6px;padding:6px;font-size:12px}.tw-ve-prop button.go{background:#8250df;color:#fff}.tw-ve-sub{position:absolute;left:4%;right:4%;bottom:12%;text-align:center;color:#fff;font-size:17px;line-height:1.3;white-space:pre-wrap;pointer-events:none;text-shadow:0 0 3px #000,0 0 3px #000,1px 1px 2px #000}' +
      '.tw-ve-cue{position:relative;display:flex;gap:6px;align-items:flex-start;padding:4px;border:1px solid #bbb;border-radius:6px;margin:3px 0;cursor:pointer}.tw-ve-cue.on{border-color:#8250df;background:rgba(130,80,223,.14)}.tw-ve-cue input{width:70px;padding:2px 3px}.tw-ve-cue input.bad{border-color:#cf222e;background:rgba(207,34,46,.12)}.tw-ve-cue textarea{flex:1;min-width:120px;min-height:34px;resize:vertical;padding:2px 4px;font:inherit}.tw-ve-cue .add{position:absolute;right:4px;bottom:3px;border:1px solid #8250df;border-radius:50%;width:20px;height:20px;line-height:16px;padding:0;background:var(--ai-win-bg,#fff);color:#8250df;cursor:pointer;font-size:14px}.tw-ve-cue textarea{padding-bottom:22px}.tw-ve-cue .x{border:0;background:transparent;cursor:pointer;color:#cf222e;font-size:15px}';
    s.textContent += '.tw-ve-ctl{display:flex;align-items:center;gap:6px;padding:3px 6px;flex:0 0 auto;border-top:1px solid #333;background:rgba(0,0,0,.06)}.tw-ve-ctl input[type=range]{flex:1;min-width:60px}.tw-ve-ctl button,.tw-ve-edbar button{border:1px solid #8250df;border-radius:6px;background:transparent;color:inherit;padding:2px 8px;cursor:pointer}.tw-ve-ctl button:disabled,.tw-ve-edbar button:disabled{opacity:.4;cursor:default}.tw-ve-ctl .tm{font:12px/1 monospace;white-space:nowrap}' +
      '.tw-ve-edbar{display:flex;gap:5px;align-items:center;flex-wrap:wrap;padding:3px 6px;flex:0 0 auto;border-top:1px solid #ccc;font-size:12px}.tw-ve-edbar input.mk{width:66px;padding:1px 3px}.tw-ve-ovl{position:absolute;pointer-events:none;overflow:hidden}.tw-ve-ovl img{position:absolute;transform:translate(-50%,-50%);max-width:none}.tw-ve-fade{position:absolute;inset:0;background:#000;opacity:0;pointer-events:none}' +
      '.tw-ve-clip{display:flex;gap:4px;align-items:center;flex-wrap:wrap;cursor:pointer}.tw-ve-clip select{max-width:150px;font-size:11px}.tw-ve-clip input{width:52px;padding:1px 3px}.tw-ve-clip .x,.tw-ve-ov .x{border:0;background:transparent;cursor:pointer;color:#cf222e;font-size:14px;margin-left:auto}.tw-ve-ov{display:flex;gap:4px;align-items:center;flex-wrap:wrap}.tw-ve-ov input{width:52px;padding:1px 3px}';
    root.document.head.appendChild(s);
  }
  function mount(o) {
    css();
    var core = C(), project = o.project || core.newProject(''), host = o.host || {}, lay = core.layout(project.layout), url = null;
    var box = el('div', 'tw-ve'); box.setAttribute('data-tw-ve', o.id || '');
    var bar = el('div', 'tw-ve-bar'); bar.appendChild(el('strong', '', '🎬 ' + T('影片逐字稿編輯器', 'Video transcript editor')));
    var name = el('span', 'tw-ve-name', project.video ? project.video.name : ''); bar.appendChild(name);
    var slot = el('span', 'ai-win-btns-slot'); slot.style.cssText = 'margin-left:auto;display:inline-flex;gap:.4em;align-items:center';
    var bLoad = el('button', '', '📂 ' + T('載入影片', 'Load video')), bPanel = el('button', '', '☰ ' + T('物件列', 'Objects')); bLoad.type = bPanel.type = 'button'; bLoad.setAttribute('data-ve', 'load'); bPanel.setAttribute('data-ve', 'panel');
    var pick = el('input'); pick.type = 'file'; pick.accept = 'video/*,audio/*,.mkv,.mov'; pick.style.display = 'none';
    var bRec = el('button', '', '🎤 ' + T('配音', 'Dub')); bRec.type = 'button'; bRec.setAttribute('data-ve', 'rec'); bRec.title = T('從目前播放位置開始錄麥克風配音(建議戴耳機);再按一次停止', 'Record a voice-over from the microphone starting at the playhead (headphones recommended); press again to stop');
    slot.appendChild(bRec); slot.appendChild(bLoad); slot.appendChild(bPanel); slot.appendChild(pick); bar.appendChild(slot); box.appendChild(bar);
    // 「🛰️ AI 在：本機／別台機器」（host.aiWhere 由桌面版的遠端橋接提供；見 DESIGN.edit-remote.md）：Ask AI 與語音辨識交給那台做，專案與影片留在本機
    var aiSel = null;
    function refreshAi() {
      var w = host.aiWhere; if (!w) { return; } var vis = true; try { vis = w.visible ? !!w.visible() : true; } catch (e) { vis = true; }
      if (!aiSel) { aiSel = el('select'); aiSel.title = T('Ask AI 與語音辨識交給群組裡哪台機器做；專案與影片留在這台。選「本機」就跟以前一樣。', 'Which machine runs Ask AI and speech recognition; the project and video stay here.'); aiSel.onchange = function () { try { var r = w.set(aiSel.value); if (r && r.then) { r.then(refreshAi); } } catch (e) { /* keep as is */ } }; bar.insertBefore(aiSel, slot); }
      aiSel.style.display = vis ? '' : 'none'; if (!vis) { return; }
      var cur = ''; try { cur = w.get() || ''; } catch (e) { cur = ''; } aiSel.textContent = '';
      var opts = []; try { opts = w.options() || []; } catch (e) { opts = []; } if (cur && !opts.some(function (x) { return x.value === cur; })) { opts.push({ value: cur, label: T('（離線的機器）', '(offline machine)') }); }
      opts.forEach(function (x) { var o2 = el('option', '', '🛰️ ' + T('AI 在：', 'AI on: ') + x.label); o2.value = x.value; if (x.disabled) { o2.disabled = true; } aiSel.appendChild(o2); }); aiSel.value = cur;
    }
    refreshAi(); bar.addEventListener('mouseenter', refreshAi);
    var body = el('div', 'tw-ve-body');
    var panel = el('div', 'tw-ve-panel'); panel.setAttribute('data-ve', 'objbar'); panel.appendChild(el('h4', '', T('物件', 'Objects')));
    var objMsg = el('div', 'tw-ve-err'); objMsg.setAttribute('data-ve', 'obj-msg'); panel.appendChild(objMsg);
    var objs = el('div'); panel.appendChild(objs);
    var split = el('div', 'tw-ve-split'); split.setAttribute('data-ve', 'split'); split.title = T('拖曳調整物件列寬度', 'Drag to resize the object bar');
    var main = el('div', 'tw-ve-main'), stage = el('div', 'tw-ve-stage'), empty = el('div', 'tw-ve-empty', T('按「載入影片」選一個影片檔', 'Press "Load video" and pick a video file')); stage.appendChild(empty);
    var tabs = el('div', 'tw-ve-tabs'), tabBody = el('div', 'tw-ve-tabbody'), tabBtn = {};
    var LABEL = { transcript: T('逐字稿', 'Transcript'), ask: T('Ask AI', 'Ask AI'), jobs: T('工作佇列', 'Job queue') };
    core.TABS.forEach(function (t) { var b = el('button', '', LABEL[t]); b.type = 'button'; b.setAttribute('data-ve-tab', t); b.addEventListener('click', function () { setTab(t); }); tabs.appendChild(b); tabBtn[t] = b; });
    var ctlBar = el('div', 'tw-ve-ctl'), bPlay = el('button', '', '▶'), slider = el('input'), tmLabel = el('span', 'tm', '0:00 / 0:00'); bPlay.type = 'button'; bPlay.setAttribute('data-ve', 'play'); slider.type = 'range'; slider.min = '0'; slider.max = '1000'; slider.value = '0'; slider.setAttribute('data-ve', 'seek');
    ctlBar.appendChild(bPlay); ctlBar.appendChild(slider); ctlBar.appendChild(tmLabel);
    var edBar = el('div', 'tw-ve-edbar'); edBar.setAttribute('data-ve', 'edbar');
    main.appendChild(stage); main.appendChild(ctlBar); main.appendChild(edBar); main.appendChild(tabs); main.appendChild(tabBody);
    body.appendChild(panel); body.appendChild(split); body.appendChild(main); box.appendChild(body);

    var tl = root.TwVideoTimeline, clips = tl.normalizeClips(project.clips), ovs = tl.normalizeOverlays(project.overlays), srcs = {}, imgs = {}, pv = null, F = null, ovLayer = null, fadeEl = null, ovEls = {};
    var curIdx = -1, playing = false, atEnd = false, switching = false, navTok = 0, tPending = 0, editHist = [];
    var cues = core.normalize(project.cues), hist = core.history(cues), errBox = null, listBox = null;
    function dur() { var v = box._ve && box._ve.video; return v && isFinite(v.duration) ? v.duration : 0; }
    function now() { var v = box._ve && box._ve.video; return v ? v.currentTime || 0 : 0; }
    function commit(next) { if (collab) { ownUndo.push(collab.diff({ cues: next }, { cues: cues })); ownRedo = []; if (ownUndo.length > 100) { ownUndo.shift(); } } cues = next; project.cues = cues; hist.push(cues); save(); if (lay.tab === 'transcript') { renderTranscript(); } }
    function flash(msg) { if (errBox) { errBox.textContent = msg || ''; } }
    var ERR = { negative: T('時間不能小於 0', 'Time cannot be negative'), order: T('結束時間要大於開始時間', 'End must be after start'), beyond: T('超過影片長度', 'Beyond the end of the video'), time: T('時間格式:mm:ss.s 或秒數', 'Time format: mm:ss.s or seconds'), full: T('逐字稿列數已達上限', 'Transcript is full'), missing: T('找不到這一列', 'Line not found') };
    function edit(id, patch) { var r = core.updateCue(cues, id, patch, dur()); if (!r.ok) { renderTranscript(); flash(ERR[r.error] || r.error); return; } commit(r.cues); }
    function addAt(t) { var r = core.addCue(cues, { at: t, duration: dur() }); if (!r.ok) { flash(ERR[r.error] || r.error); return; } commit(r.cues); var row = listBox && listBox.querySelector('[data-cue="' + r.id + '"] textarea'); if (row) { row.focus(); } }
    function seek(t) { var v = box._ve && box._ve.video; if (v) { v.currentTime = t; } }
    var subEl = null, curBlob = null, jobsBox = null, q = null;
    var JST = { queued: T('排隊中', 'Queued'), running: T('進行中', 'Running'), done: T('完成', 'Done'), failed: T('失敗', 'Failed'), canceled: T('已取消', 'Canceled'), interrupted: T('中斷', 'Interrupted') };
    function applyTranscript(job, res) {
      if (job.payload && job.payload.fillId) {   // "fill from audio" of ONE line: the recognized words replace that line's text (its times stay)
        var txt = ((res && res.segments) || []).map(function (s) { return String(s.text || '').trim(); }).filter(Boolean).join(zh() ? '' : ' ');
        if (!txt) { throw new Error(T('這一列的時間範圍內沒有辨識出文字', 'No speech was recognized inside this line')); }
        if (!cues.some(function (x) { return x.id === job.payload.fillId; })) { throw new Error(T('這一列已經不在了', 'That line no longer exists')); }
        edit(job.payload.fillId, { text: txt }); flash(T('已從聲音填入文字(可復原)', 'Text filled from the audio (undo available)')); return { filled: 1 };
      }
      var add = core.fromSegments(res && res.segments, res && res.abs ? 0 : job.payload && job.payload.startSec, dur());
      if (!add.length) { throw new Error(T('沒有辨識出任何文字', 'No speech was recognized')); }
      commit(core.normalize(cues.concat(add))); flash(T('辨識完成,新增 ', 'Done: added ') + add.length + T(' 列(可復原;原有的列都保留)', ' lines (undo available; existing lines are kept)'));
      return { added: add.length };
    }
    function runJob(job, report) {
      if (job.kind !== 'transcribe' && job.kind !== 'burn') { return { promise: Promise.reject(new Error('unknown job kind ' + job.kind)) }; }
      if (!clips.length) { return { promise: Promise.reject(new Error(T('沒有影片', 'No video loaded'))) }; }
      if (job.kind === 'burn') {
        if (!host.burn) { return { promise: Promise.reject(new Error(T('這裡不能燒錄字幕', 'Burning subtitles is not available here'))) }; }
        var pd = job.payload.mix === 'all' ? (job.payload.dubs || []) : [], hb = null, gone = false;
        var prep = pd.length ? Promise.all(pd.map(function (d) {
          var a = audios[d.id]; if (a && a.blob) { return Promise.resolve({ start: d.start, blob: a.blob }); }
          return (d.fileId && host.loadFile ? host.loadFile(d.fileId).then(function (r) { return { start: d.start, blob: new root.Blob([r.arrayBuffer], { type: r.mimeType || 'audio/webm' }) }; }) : Promise.reject(new Error('no file'))).catch(function () { return null; });
        })).then(function (l) { var got = l.filter(Boolean); if (got.length < pd.length) { report(T('有 ', '') + (pd.length - got.length) + T(' 個配音讀不到,沒有混進去', ' dubs could not be read and are left out')); } return got; }) : Promise.resolve([]);
        return { cancel: function () { gone = true; if (hb) { hb.cancel(); } }, promise: prep.then(function (list) {
          if (gone) { throw new Error('canceled'); }
          hb = host.burn((srcs[clips[0].fileId || '_local'] || {}).blob || curBlob, job.payload.segments || [], report, (project.video && project.video.name) || 'video', { dubs: list, timeline: job.payload.timeline || null });
          return hb.promise; }).then(function (res) { var cur = q.get(job.id); if (!cur || cur.status !== 'running') { return null; } q.patch(job.id, { out: res.id ? { id: res.id, name: res.name } : null }); return { name: res.name, bytes: res.bytes, id: res.id }; }) };
      }
      if (!host.transcribe) { return { promise: Promise.reject(new Error(T('這裡不能做語音辨識', 'Speech recognition is not available here'))) }; }
      var h = transcribeTimeline(job, report);
      return { cancel: h.cancel, promise: h.promise.then(function (res) { var cur = q.get(job.id); if (!cur || cur.status !== 'running') { return null; } return applyTranscript(job, res); }) };
    }
    function jobsChanged(list) {
      project.jobs = q ? q.serialize() : []; var n = list.filter(function (j) { return j.status === 'queued' || j.status === 'running'; }).length;
      if (tabBtn.jobs) { tabBtn.jobs.textContent = LABEL.jobs + (n ? ' (' + n + ')' : ''); }
      if (lay.tab === 'jobs') { renderJobs(); }
      save();
    }
    function renderJobs() {
      tabBody.textContent = ''; jobsBox = el('div'); jobsBox.setAttribute('data-ve', 'jobs'); var list = q.list();
      if (!list.length) { jobsBox.appendChild(el('div', 'tw-ve-note', T('沒有工作。在「逐字稿」分頁按「🎙 產生逐字稿」會排進這裡。', 'No jobs. "🎙 Generate transcript" in the Transcript tab queues one here.'))); }
      else { var tool = el('div', 'tw-ve-tool'), bc = el('button', '', T('清除已結束', 'Clear finished')); bc.type = 'button'; bc.setAttribute('data-ve', 'jobs-clear'); bc.addEventListener('click', function () { q.clearFinished(); }); tool.appendChild(bc); jobsBox.appendChild(tool); }
      list.forEach(function (j) {
        var r = el('div', 'tw-ve-job'); r.setAttribute('data-job', j.id); r.setAttribute('data-status', j.status);
        r.appendChild(el('span', 'st', JST[j.status] || j.status)); r.appendChild(el('span', '', (j.kind === 'burn' ? '🔥 ' : '🎙 ') + j.label)); r.appendChild(el('span', 'pg', j.status === 'failed' ? j.error : j.progress));
        function btn(txt, tag, fn) { var b = el('button', '', txt); b.type = 'button'; b.setAttribute('data-ve', tag); b.addEventListener('click', fn); r.appendChild(b); }
        if (j.status === 'queued' || j.status === 'running') { btn(T('取消', 'Cancel'), 'job-cancel', function () { q.cancel(j.id); }); }
        else { if (j.kind === 'burn' && j.status === 'done') { btn('⬇ ' + T('下載', 'Download'), 'job-download', function () { downloadJob(j); }); var oid = j.payload && j.payload.out && j.payload.out.id; if (oid && host.openEditor) { btn('✏️ ' + T('繼續編輯輸出', 'Edit the output'), 'job-edit-output', function () { host.openEditor(oid); }); } }
          if (j.status !== 'done') { btn(T('重試', 'Retry'), 'job-retry', function () { q.retry(j.id); }); } btn('✕', 'job-remove', function () { q.remove(j.id); }); }
        jobsBox.appendChild(r);
      });
      tabBody.appendChild(jobsBox);
    }
    function enqueueBurn() {
      if (!clips.length) { flash(T('先載入影片', 'Load a video first')); return; }
      var needTl = tlNeeded();
      if (!cues.length && !needTl) { flash(T('沒有逐字稿可燒錄', 'No transcript to burn')); return; }
      var mix = lay.burnMix === 'all' && dubs.length > 0, nm = (project.video && project.video.name) || '', id = q.enqueue({ kind: 'burn', label: nm + ' (' + cues.length + T(' 列', ' lines') + (mix ? ' + ' + dubs.length + T(' 配音', ' dubs') : '') + ')', payload: { segments: cues.map(function (c) { return { start: c.start, end: c.end, text: c.text }; }), mix: mix ? 'all' : 'subs', timeline: needTl ? { clips: clips, overlays: ovs } : null, dubs: mix ? dubs.map(function (d) { return { id: d.id, start: d.start, fileId: d.fileId }; }) : [] } });   // what is on screen NOW is what gets burned
      flash(id ? T('已排入工作佇列(看「工作佇列」分頁)', 'Queued (see the Job queue tab)') : T('工作佇列已滿', 'The job queue is full'));
    }
    function download(blob, name) { var url = root.URL.createObjectURL(blob), a = el('a'); a.href = url; a.download = name; root.document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { root.URL.revokeObjectURL(url); }, 4000); }
    function downloadJob(j) {
      var out = j.payload && j.payload.out, nm = (j.result && j.result.name) || (out && out.name) || 'video-subtitled.mp4';
      if (j.result && j.result.bytes) { download(new root.Blob([j.result.bytes], { type: 'video/mp4' }), nm); return; }
      if (out && out.id && host.loadFile) { host.loadFile(out.id).then(function (rec) { download(new root.Blob([rec.arrayBuffer], { type: 'video/mp4' }), nm); }, function () { flash(T('輸出檔已不在這個瀏覽器的檔案儲存裡,請重新燒錄', 'The output is no longer in this browser\'s file storage; burn again')); }); return; }
      flash(T('沒有可下載的輸出(重新燒錄)', 'No output to download (burn again)'));
    }
    // mode: 'whole' | 'playhead' (CUE_SECONDS) | 'custom' (secs seconds from the playhead)
    function enqueueTranscribe(language, mode, secs) {
      if (!clips.length) { flash(T('先載入影片', 'Load a video first')); return; }
      var fromPlayhead = mode === 'playhead' || mode === 'custom', len = mode === 'custom' ? (+secs > 0 ? +secs : core.CUE_SECONDS) : core.CUE_SECONDS;
      var start = fromPlayhead ? Math.round(now() * 100) / 100 : 0, nm = (project.video && project.video.name) || '';
      var id = q.enqueue({ kind: 'transcribe', label: nm + (fromPlayhead ? ' @' + core.clock(start) + ' +' + len + T(' 秒', ' s') : ''), payload: { language: language || null, startSec: start, lenSec: fromPlayhead ? len : 0 } });
      flash(id ? T('已排入工作佇列(看「工作佇列」分頁)', 'Queued (see the Job queue tab)') : T('工作佇列已滿', 'The job queue is full'));
    }
    function updateOverlay() { updateTimelineLayer(); if (!subEl) { return; } var a = lay.subs ? core.activeCue(cues, now()) : null, t = a ? a.text : ''; if (subEl.textContent !== t) { subEl.textContent = t; } subEl.style.display = t ? '' : 'none'; }
    var raf = 0;
    function loop() { checkBoundary(); updateOverlay(); highlight(); syncDubs(); refreshCtl(); var v = box._ve && box._ve.video; raf = v && !v.paused && !v.ended ? root.requestAnimationFrame(loop) : 0; }
    function startLoop() { if (!raf) { raf = root.requestAnimationFrame(loop); } }
    function importText(text, nm) {
      var r = core.parseSrt(text); if (!r.cues.length) { flash(T('讀不到任何字幕(支援 .srt / .vtt)', 'No subtitles could be read (.srt / .vtt)') + (r.skipped ? ' — ' + r.skipped + T(' 段時間不正確', ' blocks with bad times') : '')); return false; }
      commit(r.cues); flash(T('已匯入 ', 'Imported ') + r.cues.length + T(' 列', ' lines') + (r.skipped ? T(',略過 ', ', skipped ') + r.skipped : '') + T('(可復原)', ' (undo available)')); return true;
    }
    function exportSrt() {
      if (!cues.length) { flash(T('沒有逐字稿可匯出', 'Nothing to export')); return; }
      var base = String((project.video && project.video.name) || project.name || 'transcript').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_') || 'transcript';
      var url = root.URL.createObjectURL(new root.Blob([core.formatSrt(cues)], { type: 'application/x-subrip;charset=utf-8' })), a = el('a'); a.href = url; a.download = base + '.srt'; root.document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { root.URL.revokeObjectURL(url); }, 4000);
    }
    function highlight() {
      updateOverlay();
      if (!listBox) { return; } var a = core.activeCue(cues, now()), id = a ? a.id : null;
      [].forEach.call(listBox.querySelectorAll('.tw-ve-cue'), function (r) { var on = r.getAttribute('data-cue') === id; if (on !== r.classList.contains('on')) { r.classList.toggle('on', on); if (on && !listBox.contains(root.document.activeElement)) { r.scrollIntoView({ block: 'nearest' }); } } });
    }
    function renderTranscript() {
      tabBody.textContent = ''; var tool = el('div', 'tw-ve-tool'), bAdd = el('button', '', '➕ ' + T('在播放位置新增', 'Add at playhead')), bUndo = el('button', '', '↶'), bRedo = el('button', '', '↷');
      var bImp = el('button', '', '📥 ' + T('匯入 SRT', 'Import SRT')), bExp = el('button', '', '📤 ' + T('匯出 SRT', 'Export SRT')), bSub = el('button', lay.subs ? 'on' : '', '💬 ' + T('字幕', 'Subtitles')), fin = el('input'); fin.type = 'file'; fin.accept = '.srt,.vtt,.txt,text/*'; fin.style.display = 'none'; fin.setAttribute('data-ve', 'srt-file');
      bImp.setAttribute('data-ve', 'srt-import'); bExp.setAttribute('data-ve', 'srt-export'); bSub.setAttribute('data-ve', 'subs'); bSub.title = T('播放時在影片上顯示字幕', 'Show the subtitles over the video while playing');
      bImp.addEventListener('click', function () { fin.click(); });
      fin.addEventListener('change', function () { var f = fin.files && fin.files[0]; fin.value = ''; if (f) { f.text().then(function (tx) { importText(tx, f.name); }, function (e) { flash((e && e.message) || String(e)); }); } });
      bExp.addEventListener('click', exportSrt);
      bSub.addEventListener('click', function () { lay.subs = !lay.subs; bSub.classList.toggle('on', lay.subs); updateOverlay(); save(); });
      var bGen = el('button', '', '🎙 ' + T('產生逐字稿', 'Generate transcript')), selL = el('select'), scope = el('select');
      [['zh', '中文'], ['en', 'English'], ['', T('自動', 'Auto')]].forEach(function (o) { var op = el('option', '', o[1]); op.value = o[0]; selL.appendChild(op); }); selL.value = lay.genLang; selL.addEventListener('change', function () { lay.genLang = selL.value; save(); }); selL.setAttribute('data-ve', 'gen-lang'); selL.title = T('辨識語言(會記住)', 'Recognition language (remembered)');
      [['whole', T('整支影片', 'Whole video')], ['playhead', T('播放位置起 ', 'At playhead ') + core.CUE_SECONDS + T(' 秒', ' s')], ['custom', T('播放位置起 自訂秒數', 'At playhead, custom seconds')]].forEach(function (o) { var op = el('option', '', o[1]); op.value = o[0]; scope.appendChild(op); }); scope.value = lay.genScope;
      var secsIn = el('input'); secsIn.type = 'number'; secsIn.min = '1'; secsIn.max = '600'; secsIn.step = '1'; secsIn.value = String(lay.genSecs); secsIn.style.cssText = 'width:60px'; secsIn.setAttribute('data-ve', 'gen-secs'); secsIn.title = T('從播放位置起要辨識幾秒(會記住)', 'Seconds to recognize from the playhead (remembered)');
      function showSecs() { secsIn.style.display = scope.value === 'custom' ? '' : 'none'; } secsIn.addEventListener('change', function () { var n = +secsIn.value; lay.genSecs = n >= 1 && n <= 600 ? Math.round(n * 10) / 10 : 10; secsIn.value = String(lay.genSecs); save(); });
      scope.addEventListener('change', function () { lay.genScope = scope.value === 'whole' ? 'whole' : scope.value === 'custom' ? 'custom' : 'playhead'; showSecs(); save(); }); showSecs(); scope.setAttribute('data-ve', 'gen-scope'); scope.title = T('辨識的範圍:只辨識播放位置起短短 ' + core.CUE_SECONDS + ' 秒(和「在播放位置新增」一樣長),或整支影片', 'What to recognize: only a few seconds (' + core.CUE_SECONDS + ' s, as long as a line added at the playhead) from the playhead, or the whole video');
      bGen.setAttribute('data-ve', 'gen'); bGen.title = T('在瀏覽器裡用 Whisper 辨識(第一次要下載約 77MB 模型);排進工作佇列,可繼續編輯', 'Recognize with Whisper in this browser (first use downloads a ~77 MB model); queued, you can keep editing');
      bGen.addEventListener('click', function () { enqueueTranscribe(selL.value, scope.value, secsIn.value); });
      var bBurn = el('button', '', '🔥 ' + T('燒錄字幕', 'Burn subtitles')); bBurn.setAttribute('data-ve', 'burn'); bBurn.title = T('把目前的逐字稿燒進影片,輸出 <影片名>-subtitled.mp4(排進工作佇列)', 'Burn the current transcript into the video, output <name>-subtitled.mp4 (queued)'); bBurn.addEventListener('click', enqueueBurn);
      bGen.type = 'button'; tool.appendChild(bGen); tool.appendChild(scope); tool.appendChild(secsIn); tool.appendChild(selL); [bAdd, bUndo, bRedo, bImp, bExp, bSub, bBurn].forEach(function (b) { b.type = 'button'; tool.appendChild(b); });
      var mixSel = el('select'); [['all', T('字幕+配音', 'Subtitles + dubs')], ['subs', T('僅字幕', 'Subtitles only')]].forEach(function (o2) { var op = el('option', '', o2[1]); op.value = o2[0]; mixSel.appendChild(op); }); mixSel.value = lay.burnMix; mixSel.setAttribute('data-ve', 'burn-mix'); mixSel.title = T('燒錄輸出要不要把配音(麥克風、TTS)混進聲音', 'Whether the burned video also gets the dubs (microphone, TTS) mixed into its audio'); mixSel.addEventListener('change', function () { lay.burnMix = mixSel.value === 'subs' ? 'subs' : 'all'; save(); }); tool.appendChild(mixSel); tool.appendChild(fin); bAdd.setAttribute('data-ve', 'cue-add'); bUndo.setAttribute('data-ve', 'undo'); bRedo.setAttribute('data-ve', 'redo'); bUndo.title = T('復原', 'Undo'); bRedo.title = T('重做', 'Redo');
      bUndo.disabled = collab ? !ownUndo.length : !hist.canUndo(); bRedo.disabled = collab ? !ownRedo.length : !hist.canRedo();
      bAdd.addEventListener('click', function () { addAt(now()); });
      bUndo.addEventListener('click', function () { if (collab) { var inv = ownUndo.pop(); if (!inv) { return; } var before = cues, d = collab.apply(shareDoc(), inv); cues = core.normalize(d.cues); project.cues = cues; ownRedo.push(collab.diff({ cues: cues }, { cues: before })); hist.push(cues); } else { cues = hist.undo(); project.cues = cues; } save(); renderTranscript(); });
      bRedo.addEventListener('click', function () { if (collab) { var fwd = ownRedo.pop(); if (!fwd) { return; } var before2 = cues, d2 = collab.apply(shareDoc(), fwd); cues = core.normalize(d2.cues); project.cues = cues; ownUndo.push(collab.diff({ cues: cues }, { cues: before2 })); hist.push(cues); } else { cues = hist.redo(); project.cues = cues; } save(); renderTranscript(); });
      tool.appendChild(el('span', 'tw-ve-note', cues.length + T(' 列', ' lines'))); errBox = el('span', 'tw-ve-err'); errBox.setAttribute('data-ve', 'cue-msg'); tool.appendChild(errBox); tabBody.appendChild(tool);
      listBox = el('div'); listBox.setAttribute('data-ve', 'cues');
      if (!cues.length) { listBox.appendChild(el('div', 'tw-ve-note', T('還沒有逐字稿:按「在播放位置新增」(產生逐字稿、匯入 SRT 之後會加上)', 'No transcript yet: press "Add at playhead" (generate and SRT import come later)'))); }
      cues.forEach(function (c) {
        var row = el('div', 'tw-ve-cue'); row.setAttribute('data-cue', c.id);
        var a = el('input'), b = el('input'), tx = el('textarea'), x = el('button', 'x', '✕'); a.value = core.clock(c.start); b.value = core.clock(c.end); tx.value = c.text; x.type = 'button'; x.title = T('刪除', 'Delete');
        a.setAttribute('data-f', 'start'); b.setAttribute('data-f', 'end'); tx.setAttribute('data-f', 'text'); x.setAttribute('data-f', 'del');
        function timeField(inp, key) { inp.addEventListener('change', function () { var t = core.parseT(inp.value); if (t === null) { inp.classList.add('bad'); flash(ERR.time); return; } var o = {}; o[key] = t; edit(c.id, o); }); }
        timeField(a, 'start'); timeField(b, 'end');
        tx.addEventListener('change', function () { edit(c.id, { text: tx.value }); });
        x.addEventListener('click', function (e) { e.stopPropagation(); var r = core.removeCue(cues, c.id); if (r.ok) { commit(r.cues); } });
        row.addEventListener('click', function (e) { if (e.target.closest('input,textarea,button')) { return; } seek(c.start); highlight(); });
        var plus = el('button', 'add', '+'); plus.type = 'button'; plus.setAttribute('data-f', 'add-after'); plus.title = T('在這一列後面新增一列(從播放位置起;播放位置在這列結束前就從這列結束時間起)', 'Add a line after this one (at the playhead; from the end of this line when the playhead is earlier)');
        plus.addEventListener('click', function (e) { e.stopPropagation(); addAt(Math.max(now(), c.end)); });
        var tb = el('button', 'tts', '🔊'); tb.type = 'button'; tb.setAttribute('data-f', 'cue-tts'); tb.title = T('用 TTS 唸這一句,加成配音(從這句開始時間起)', 'Speak this line with TTS and add it as a dub (starting at this line)');
        tb.addEventListener('click', function (e) { e.stopPropagation(); openTts({ text: tx.value, start: c.start }); });
        var sb = el('button', 'stt', '🎙'); sb.type = 'button'; sb.setAttribute('data-f', 'cue-stt'); sb.title = T('自聲音填入:辨識這一列時間範圍內的聲音,把文字填進來(排進工作佇列)', 'Fill from audio: recognize the sound inside this line\'s time range and put the text here (queued)');
        sb.addEventListener('click', function (e) { e.stopPropagation(); if (!clips.length) { flash(T('先載入影片', 'Load a video first')); return; } var qid = q.enqueue({ kind: 'transcribe', label: T('自聲音填入 ', 'Fill from audio ') + core.clock(c.start) + ' +' + Math.round((c.end - c.start) * 10) / 10 + T(' 秒', ' s'), payload: { language: lay.genLang || null, startSec: c.start, lenSec: c.end - c.start, fillId: c.id } }); flash(qid ? T('已排入工作佇列', 'Queued') : T('工作佇列已滿', 'The job queue is full')); });
        row.appendChild(a); row.appendChild(b); row.appendChild(tx); row.appendChild(x); row.appendChild(plus); row.appendChild(sb); if (canTts()) { row.appendChild(tb); } listBox.appendChild(row);
      });
      tabBody.appendChild(listBox); highlight();
    }
    // ---- Ask AI: say what to change; the program (plain sentences) or the online model (closed JSON actions) answers with a PROPOSAL, shown first; "Apply" makes it ONE undo step of the transcript (and then speaks the TTS dubs it asked for)
    var askLog = [], askProp = null, askBusy = false, askDraft = '', Ai = function () { return root.TwVideoEditAi; };
    function askSay(kind, text, lines) { askLog.push({ k: kind, t: text, l: lines || [] }); if (lay.tab === 'ask') { renderAsk(); } }
    function lineSummary(list, bad) { return list.map(function (a) { return '• ' + a.text; }).concat(bad.map(function (x) { return '✗ ' + x.text; })); }
    function tlCtx() { return { clips: clips, TL: tl, now: now() }; }
    function clipSummary() { var st = starts(); return clips.map(function (c, i) { return (i + 1) + ': ' + (c.name || 'clip') + ' ' + core.clock(st[i]) + '–' + core.clock(st[i] + c.out - c.in) + (i > 0 && c.tr && c.tr.type !== 'none' ? ' [' + c.tr.type + ' ' + c.tr.dur + 's]' : ''); }).join('\n'); }
    function askModel(text, base) {
      var P = Ai().editPrompt(base, text, { duration: dur(), clips: clipSummary() });
      var onStep = function (line) { askSay('ai', String(line).replace(/^\s+/, '')); };   // the host tries the online model first and only then the offline one: say which
      return host.ai.chat(P.system, P.user, onStep).then(function (rep) {
        var pr = Ai().parseReply(rep); if (!pr.ok) { return { edits: [], unreadable: true, say: T('AI 的回覆我讀不懂(要是 JSON 動作)。換個說法再試,或用程式讀得懂的句子,例如「第 3 句改成…」。', 'I could not read the AI\'s answer (it has to be JSON actions). Rephrase, or use a sentence the program reads, e.g. "set line 3 to …".'), dropped: [] }; }
        var ap = Ai().applyEdits(base, pr.edits, dur(), true, tlCtx()), problems = ap.rejected.map(function (x) { return x.op + ': ' + x.error; }).concat(pr.droppedOps.map(function (o) { return o + ': not an allowed action'; }));
        if (!problems.length) { return { edits: pr.edits, say: pr.say, dropped: [] }; }
        // one more round: the model gets the reasons and corrects itself; what is still wrong is shown, never dropped silently
        return host.ai.chat(P.system, P.user + '\n\nYour previous answer:\n' + String(rep).slice(0, 1800) + '\n\nProblems found (fix them, answer the complete JSON again):\n- ' + problems.join('\n- '), onStep).then(function (rep2) {
          var p2 = Ai().parseReply(rep2); return p2.ok ? { edits: p2.edits, say: p2.say, dropped: p2.droppedOps } : { edits: pr.edits, say: pr.say, dropped: pr.droppedOps };
        }, function () { return { edits: pr.edits, say: pr.say, dropped: pr.droppedOps }; });
      });
    }
    // The sentence the program cannot read: ONLINE model first; when it fails (error, timeout, unreadable answer) the OFFLINE harness takes over (learned cases, intent engine, plan templates, CoLU/UML units -- host.ai.offline).
    // With the app's "offline mode" on the order is the other way round: the harness first, the online model as the way out when it finds nothing.
    function aiState() { return { clips: clips, cues: cues, now: now(), duration: dur(), TL: tl, overlays: ovs, dubs: dubs }; }
    function viaOffline(text) {
      if (!host.ai || !host.ai.offline) { return Promise.resolve(null); }
      return host.ai.offline(text, aiState(), function (line) { askSay('ai', String(line).replace(/^\s+/, '')); }).then(function (r) { return r && r.edits && r.edits.length ? { edits: r.edits, say: r.say || T('離線 AI(程式＋訓練器＋計畫＋CoLU)讀懂了。', 'The offline AI (program + trainer + plans + CoLU) understood.'), dropped: [], via: 'offline', notes: r.notes } : null; }, function () { return null; });
    }
    function askChain(text, base) {
      if (!host.ai) { return Promise.resolve({ edits: [], say: T('這句話程式讀不懂,而且這裡沒有 AI。', 'The program could not read this and there is no AI here.'), dropped: [] }); }
      var none = { edits: [], say: T('這句話程式、線上 AI、離線 AI 都讀不懂。可以說「第 3 句改成…」「在 0:30 分割」「刪除 0:10 到 0:20」「所有片段之間加淡入淡出」「每 10 秒辨識一次」「把第 3 句用英文配音」。', 'Neither the program, the online AI nor the offline AI could read this.'), dropped: [] };
      return host.ai.mode().then(function (m) {
        var online = function () { return askModel(text, base).then(function (r) { if (r.unreadable) { throw new Error(T('線上 AI 的回覆讀不懂', 'the online answer was not readable')); } r.via = 'online'; return r; }); };
        if (m === 'offline') { return viaOffline(text).then(function (r) { return r || online().then(null, function () { return none; }); }); }
        return online().then(null, function (e) { askSay('ai', T('線上 AI 沒成功(', 'The online AI did not work (') + String((e && e.message) || e).slice(0, 80) + T('),改用離線 AI。', '): using the offline AI.')); return viaOffline(text).then(function (r) { return r || none; }); });
      });
    }
    function submitAsk(text) {
      text = String(text || '').trim(); if (!text || askBusy) { return Promise.resolve(); }
      askProp = null; askDraft = ''; askSay('me', text); askBusy = true; var base = cues, local = Ai().localParseMulti(text, cues, { now: now(), duration: dur() }), p;
      if (local.edits.length) { p = Promise.resolve({ edits: local.edits, say: T('程式讀懂了你的句子。', 'Read your sentence directly.'), dropped: [] }); }
      else { p = askChain(text, base); }
      return p.then(function (res) {
        askBusy = false; var ap = Ai().applyEdits(base, res.edits, dur(), /^zh/i.test(String(root.document.documentElement.lang || '')), tlCtx());
        var bad = ap.rejected.concat((res.dropped || []).map(function (o) { return { text: o + T(':不在可做的清單裡,沒有執行', ': not an allowed action, not run') }; }));
        if (ap.applied.length) { askProp = { base: base, ap: ap, text: text, edits: res.edits, via: res.via || 'program' }; }
        askSay('ai', res.say || (ap.applied.length ? '' : T('沒有任何變更。', 'No change.')), lineSummary(ap.applied, bad));
      }, function (e) { askBusy = false; askSay('err', '⚠️ ' + ((e && e.message) || e)); });
    }
    function applyAsk() {
      var pr = askProp; if (!pr || askBusy) { return Promise.resolve(); } askProp = null;
      if (cues !== pr.base) { askSay('err', T('逐字稿在這之間改過了,請再說一次。', 'The transcript changed in the meantime; say it again.')); return Promise.resolve(); }
      return runProposal(pr.ap, pr);
    }
    // carry out a checked proposal (the Ask AI "Apply" button, and runOps for the agent tools): transcript edits + timeline actions (ONE undo step) + queued recognition jobs + TTS dubs
    function runProposal(ap, pr) {
      pr = pr || {}; var tlOps = ap.timeline || [], editsTl = tlOps.some(function (o2) { return o2.op === 'split' || o2.op === 'remove_range' || o2.op === 'set_transition' || o2.op === 'clip_op'; });
      if (editsTl) { snap(); inBatch = true; }   // the whole timeline part of this answer is ONE step of "undo edit" (which also restores the transcript)
      try {
        if (JSON.stringify(ap.cues) !== JSON.stringify(cues)) { commit(ap.cues); }
        tlOps.forEach(function (o2) {
          if (o2.op === 'split') { doSplit(o2.at); } else if (o2.op === 'remove_range') { doRemoveRange(o2.start, o2.end); }
          else if (o2.op === 'set_transition') { o2.n.forEach(function (ci) { if (clips[ci - 1]) { setTransition(clips[ci - 1].id, o2.dur != null ? { type: o2.type, dur: o2.dur } : { type: o2.type }); } }); }
          else if (o2.op === 'clip_op') { o2.n.forEach(function (ci) { if (clips[ci - 1]) { applyClipOp(clips[ci - 1].id, o2.effect, o2.on); } }); }
        });
      } finally { inBatch = false; }
      tlOps.filter(function (o2) { return o2.op === 'add_video' || o2.op === 'add_picture' || o2.op === 'add_sound'; }).slice(0, 1).forEach(function (o2) {   // a file has to be chosen by the user: the picker opens (the Apply click is the user gesture)
        pickAt = o2.op === 'add_video' ? null : o2.at; (o2.op === 'add_video' ? inVid : o2.op === 'add_picture' ? inImg : inAud).click();
      });
      askSay('ok', T('已套用(逐字稿分頁的 ↶ 可以一次復原)。', 'Applied (↶ in the Transcript tab undoes it in one step).'));
      if (pr.via === 'online' && host.ai && host.ai.learn) { host.ai.learn({ text: pr.text, edits: pr.edits, via: pr.via }).then(null, function () { /* learning back is a bonus */ }); }   // an ONLINE answer that worked is taught to the offline trainer
      (ap.jobs || []).forEach(function (j) {   // "recognize this stretch": one job per stretch in the JOB QUEUE (not run inline)
        var qid = q.enqueue({ kind: 'transcribe', label: ((project.video && project.video.name) || '') + ' @' + core.clock(j.start) + ' +' + (Math.round(j.len * 10) / 10) + T(' 秒', ' s'), payload: { language: j.lang || lay.genLang || null, startSec: j.start, lenSec: j.len } });
        askSay(qid ? 'ok' : 'err', qid ? '🎙 ' + core.clock(j.start) + T(' 已排入工作佇列(看「工作佇列」分頁)', ' queued (see the Job queue tab)') : T('工作佇列已滿', 'The job queue is full'));
      });
      askBusy = true; var voices = host.voices ? host.voices() : [];
      return ap.tts.reduce(function (chain, t) {
        return chain.then(function () {
          var v = voices.filter(function (x) { return x.id === t.voice; })[0] || (host.pickVoice ? host.pickVoice(t.text, t.lang) : null), vid = v ? v.id : '', lang = t.lang || (v && v.lang) || '';
          askSay('ai', T('TTS 配音 ', 'TTS dub ') + core.clock(t.start) + T(':合成中…', ': synthesizing…'));
          return addTtsDub({ text: t.text, lang: lang, voiceId: vid, start: t.start }).then(function () { askSay('ok', '🔊 ' + core.clock(t.start) + T(' 已加入配音(在物件列,按播放就會混音)', ' dub added (object bar; press play to hear the mix)')); }, function (e) { askSay('err', '✗ TTS ' + core.clock(t.start) + ': ' + ((e && e.message) || e)); });
        });
      }, Promise.resolve()).then(function () { askBusy = false; if (lay.tab === 'ask') { renderAsk(); } });
    }
    // the closed actions, checked and carried out at once (no preview): the agent tools of the app (video_split, video_cut_range, ...) and the offline harness use this
    function runOps(ops) {
      var ap = Ai().applyEdits(cues, ops, dur(), zh(), tlCtx()); if (!ap.applied.length) { return Promise.resolve({ ok: false, applied: [], rejected: ap.rejected.map(function (r) { return r.text; }) }); }
      return runProposal(ap, {}).then(function () { return { ok: true, applied: ap.applied.map(function (a) { return a.text; }), rejected: ap.rejected.map(function (r) { return r.text; }), clips: clips.length, lines: cues.length, dubs: dubs.length, total: tlTotal() }; });
    }
    function renderAsk() {
      tabBody.textContent = ''; var wrap = el('div', 'tw-ve-ask'), log = el('div', 'tw-ve-asklog'); wrap.setAttribute('data-ve', 'ask'); log.setAttribute('data-ve', 'ask-log');
      if (!askLog.length) { log.appendChild(el('div', 'tw-ve-note', T('說你要怎麼改逐字稿、剪輯或加配音,例如:「第 3 句改成…」「每 10 秒辨識一次」「在 0:30 分割」「刪除 0:10 到 0:20」「刪掉第 2 個片段」「所有片段之間加圓圈展開轉場」「在 0:05 用英文配音 說 hello」「加入影片」「全部提早 0.5 秒」「刪掉空白句」「把第 2 句用英文配音」「把整段翻成英文」(最後一種需要線上 AI)。先給你看會改什麼,按「套用」才生效,可復原。', 'Say how to change the transcript or add a dub, e.g. "set line 3 to …", "shift all 0.5 s earlier", "delete empty lines", "dub line 2 in English", "translate everything to English" (the last one needs the online AI). You see what would change first; "Apply" makes it happen, undo works.'))); }
      askLog.forEach(function (e) { var r = el('div', 'tw-ve-ask-' + e.k, e.t); e.l.forEach(function (ln) { r.appendChild(el('div', /^✗/.test(ln) ? 'tw-ve-err' : '', ln)); }); log.appendChild(r); });
      wrap.appendChild(log);
      if (askProp) {
        var pb = el('div', 'tw-ve-prop'), go = el('button', 'go', T('套用 ', 'Apply ') + askProp.ap.applied.length + T(' 項', ' change(s)')), no = el('button', '', T('放棄', 'Discard')); go.type = no.type = 'button'; pb.setAttribute('data-ve', 'ask-proposal'); go.setAttribute('data-ve', 'ask-apply'); no.setAttribute('data-ve', 'ask-discard');
        go.addEventListener('click', function () { applyAsk(); }); no.addEventListener('click', function () { askProp = null; askSay('ok', T('已放棄。', 'Discarded.')); }); pb.appendChild(go); pb.appendChild(no); wrap.appendChild(pb);
      }
      var inRow = el('div', 'tw-ve-askin'), ta = el('textarea'), sb = el('button', '', askBusy ? '…' : T('送出', 'Send')); ta.setAttribute('data-f', 'ask-text'); sb.setAttribute('data-f', 'ask-send'); sb.type = 'button'; ta.value = askDraft; ta.placeholder = T('例如:第 2 句用英文配音', 'e.g. dub line 2 in English'); sb.disabled = askBusy;
      ta.addEventListener('input', function () { askDraft = ta.value; }); ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submitAsk(ta.value); } }); sb.addEventListener('click', function () { submitAsk(ta.value); });
      inRow.appendChild(ta); inRow.appendChild(sb); wrap.appendChild(inRow); tabBody.appendChild(wrap); log.scrollTop = log.scrollHeight;
    }
    function save() { project.layout = lay; if (host.save) { try { host.save(project); } catch (e) { /* the editor works without saving */ } } if (collab && !applying) { if (editHist.length) { editAfter[editHist.length - 1] = shareDoc(); } syncOut(); } }
    // ───── 多人共編（DESIGN.edit-remote.md §6.5）：這個編輯器先在本機套用（畫面是就地改的），再把「跟上次同步的差異」以 id 定址的 patch 送給主持機；別人的 commit 以同樣的 patch 併進目前文件。
    // 共享的是 cues／overlays／dubs（的描述）／name；剪輯時間軸（clips）與影片檔、配音檔各機器自己的（clips 引用各機器自己的檔案代號），layout 也是各人的。
    var ownUndo = [], ownRedo = [], collab = null, base = null, inflight = false, dirty = false, applying = false, collabEl = null, editAfter = [];
    function shareDoc() { return JSON.parse(JSON.stringify({ name: project.name || '', cues: project.cues || [], overlays: project.overlays || [], dubs: project.dubs || [] })); }
    function adoptDoc(doc) {
      applying = true;
      try {
        cues = core.normalize(doc.cues || []); project.cues = cues; dubs = core.normalizeDubs(doc.dubs || []); project.dubs = dubs; ovs = tl.normalizeOverlays(doc.overlays || []); project.overlays = ovs; if (typeof doc.name === 'string') { project.name = doc.name; }
        renderObjs(); if (lay.tab === 'transcript') { renderTranscript(); } try { refreshCtl(); } catch (e) { /* 畫面還沒好 */ } if (host.save) { try { host.save(project); } catch (e) { /* 照常 */ } }
      } finally { applying = false; }
    }
    function syncOut() {
      if (!collab || applying) { return; } if (inflight) { dirty = true; return; }
      var next = shareDoc(), patch = collab.diff(base, next); if (!patch.length) { return; } inflight = true;
      Promise.resolve(collab.propose(patch, { summary: '', kind: 'panel', src: 'user' })).then(function (r) {
        inflight = false;
        if (r && r.queued) { base = next; renderCollab(); }   // 主持機離線：暫存在副本裡，回來自動送出
        else if (r && (!r.ok || (r.rejected && r.rejected.length))) { msg('✗ ' + (r.error === 'readonly' ? T('你在這個共編裡是唯讀的', 'You are read-only here') : T('有些改動因為別人已改過而沒有套上，已換成共同的版本', 'Some changes did not apply because others changed them; replaced by the shared version'))); adoptDoc(base); }
        if (dirty) { dirty = false; syncOut(); }
      }, function () { inflight = false; });
    }
    function onCollabCommit(c) {
      var mine = c.by && c.by.nodeId === collab.selfId(); base = collab.apply(base, c.patch || []); if (mine) { return; }
      adoptDoc(collab.apply(shareDoc(), c.patch || [])); flash((c.by && c.by.name ? c.by.name : '') + (c.summary ? '：' + c.summary : T(' 改了逐字稿', ' edited the transcript')));
    }
    function renderCollab() {
      if (!collab) { return; } if (!collabEl) { collabEl = el('span', 'tw-ve-name'); collabEl.style.cssText = 'display:inline-flex;gap:6px;flex-wrap:wrap'; bar.insertBefore(collabEl, slot); }
      collabEl.textContent = ''; var ms = []; try { ms = collab.members() || []; } catch (e) { ms = []; }
      ms.forEach(function (m) { var c = el('span', '', '● ' + (m.kind === 'web' ? '🌐 ' : '') + m.name + (m.host ? T('（主持）', ' (host)') : '') + (m.readonly ? T('（唯讀）', ' (read-only)') : '')); c.style.color = collab.color(m.name); collabEl.appendChild(c); });
      var st = ''; try { st = collab.status(); } catch (e) { st = ''; } if (st === 'offline') { collabEl.appendChild(el('span', '', T('⚠️ 主持機離線', '⚠️ host offline'))); } else if (st === 'closed') { collabEl.appendChild(el('span', '', T('⛔ 共編已結束', '⛔ session ended'))); }
    }
    function attachCollab(c) {
      if (collab === c) { return; } collab = c; if (!collab) { return; } base = collab.spec(); renderCollab();
      collab.on('commit', onCollabCommit); collab.on('members', renderCollab);
      collab.on('status', function () { renderCollab(); if (collab && collab.status() === 'online') { syncOut(); } }); collab.on('closed', function (why) { renderCollab(); flash(why || T('共編已結束', 'Session ended')); });
      collab.on('reset', function () { var un = collab.diff(base, shareDoc()); base = collab.spec(); adoptDoc(collab.apply(base, un)); syncOut(); });
      syncOut();
    }
    function detachCollab() { collab = null; base = null; if (collabEl) { collabEl.remove(); collabEl = null; } }
    // 復原只復原自己的：把「那一步前後」的差異反過來，套在現在的文件上（別人在這之間改的不動）
    function inverseOnto(afterDoc, beforeDoc) { var cur = shareDoc(); return collab.apply(cur, collab.diff(afterDoc, beforeDoc)); }
    function applyPanel() {
      var total = box.clientWidth || root.innerWidth || 800; lay.panelW = core.clampPanelWidth(lay.panelW, total);
      panel.style.width = lay.panelW + 'px'; panel.classList.toggle('tw-ve-hidden', lay.panelHidden); split.classList.toggle('tw-ve-hidden', lay.panelHidden); bPanel.classList.toggle('on', !lay.panelHidden);
    }
    function setTab(t) {
      lay.tab = core.TABS.indexOf(t) >= 0 ? t : 'transcript'; core.TABS.forEach(function (k) { tabBtn[k].classList.toggle('on', k === lay.tab); });
      tabBody.textContent = ''; tabBody.setAttribute('data-ve-active', lay.tab);
      listBox = null; errBox = null;
      if (lay.tab === 'transcript') { renderTranscript(); } else if (lay.tab === 'ask') { renderAsk(); } else { renderJobs(); }
      save();
    }
    var dubs = core.normalizeDubs(project.dubs), audios = {}, rec = null;
    var DERR = { negative: T('時間不能小於 0', 'Time cannot be negative'), beyond: T('起始時間超過影片長度', 'Start is beyond the end of the video'), time: T('時間格式:mm:ss.s 或秒數', 'Time format: mm:ss.s or seconds'), full: T('配音已達上限', 'Too many dubs'), missing: T('找不到這個配音', 'Dub not found') };
    function msg(t) { objMsg.textContent = t || ''; }
    function commitDubs(next) { dubs = next; project.dubs = dubs; save(); renderObjs(); }
    function freeAudio(id) { var a = audios[id]; if (a) { try { if (a.el) { a.el.pause(); } if (a.url) { root.URL.revokeObjectURL(a.url); } } catch (e) { /* gone */ } delete audios[id]; } }
    // one <audio> per dub, made on first need (from the blob just recorded, or read back from the file storage after a refresh)
    function audioFor(d) {
      var a = audios[d.id]; if (a && a.el) { return a; } if (a && a.loading) { return null; }
      if (!a) { a = audios[d.id] = { el: null, url: null, blob: null }; } a.loading = true;
      var got = a.blob ? Promise.resolve(a.blob) : (d.fileId && host.loadFile ? host.loadFile(d.fileId).then(function (r) { return new root.Blob([r.arrayBuffer], { type: r.mimeType || 'audio/webm' }); }) : Promise.reject(new Error('no file')));
      got.then(function (b) { if (audios[d.id] !== a) { return; } a.url = root.URL.createObjectURL(b); a.el = new root.Audio(a.url); a.el.preload = 'auto'; a.loading = false; syncDubs(); }, function () { /* the dub stays silent */ });
      return null;
    }
    // the dubs that cover the playhead play (from the right offset), the others are silent; nothing plays while the video is paused
    function syncDubs() {
      var v = box._ve && box._ve.video, t = v ? v.currentTime : 0, play = v && !v.paused && !v.ended, act = core.activeDubs(dubs, t).map(function (d) { return d.id; });
      dubs.forEach(function (d) {
        var on = play && act.indexOf(d.id) >= 0, a = on ? audioFor(d) : audios[d.id];
        if (!a || !a.el) { return; }
        if (!on) { if (!a.el.paused) { a.el.pause(); } return; }
        var want = t - d.start; if (Math.abs(a.el.currentTime - want) > 0.3) { a.el.currentTime = Math.max(0, want); } if (a.el.paused) { a.el.play().catch(function () { /* autoplay refused */ }); }
      });
    }
    function renderObjs() {
      objs.textContent = '';
      var r = el('div', 'tw-ve-objrow', project.video ? '🎞 ' + project.video.name : T('(還沒有影片)', '(no video yet)')); r.setAttribute('data-ve', 'obj-video'); objs.appendChild(r); renderTimelineRows();
      if (!dubs.length) { objs.appendChild(el('div', 'tw-ve-note', T('按標題列的「🎤 配音」錄音或用 TTS 唸文字;配音會列在這裡(起始時間、時長)', 'Press "🎤 Dub" in the title bar to record or to speak a text (TTS); dubs are listed here (start time, length)'))); }
      dubs.forEach(function (d) {
        var row = el('div', 'tw-ve-objrow tw-ve-dub'); row.setAttribute('data-dub', d.id);
        var st = el('input'); st.value = core.clock(d.start); st.setAttribute('data-f', 'dstart'); st.title = T('起始時間', 'Start time');
        var du = el('span', '', T('時長 ', 'len ') + core.clock(d.duration)); du.setAttribute('data-f', 'ddur'); var x = el('button', 'x', '✕'); x.type = 'button'; x.setAttribute('data-f', 'ddel'); x.title = T('刪除配音', 'Delete the dub');
        st.addEventListener('change', function () { var t = core.parseT(st.value), vd = box._ve && box._ve.video, m = t === null ? { ok: false, error: 'time' } : core.moveDub(dubs, d.id, t, vd && isFinite(vd.duration) ? vd.duration : 0); if (!m.ok) { renderObjs(); msg(DERR[m.error] || m.error); return; } msg(''); commitDubs(m.dubs); });
        x.addEventListener('click', function (e) { e.stopPropagation(); var m = core.removeDub(dubs, d.id); if (m.ok) { freeAudio(d.id); commitDubs(m.dubs); } });
        row.addEventListener('click', function (e) { if (e.target.closest('input,button')) { return; } seek(d.start); });
        var nm = el('span', '', (d.kind === 'tts' ? '🔊 ' : d.kind === 'file' ? '🎵 ' : '🎤 ') + d.name); if (d.kind === 'tts') { nm.title = d.text + (d.voiceId ? ' · ' + d.voiceId : ''); } row.appendChild(nm); row.appendChild(st); row.appendChild(du); row.appendChild(x); objs.appendChild(row);
      });
    }
    function micError(e) { var n = e && e.name; return n === 'NotAllowedError' || n === 'SecurityError' ? T('麥克風被拒絕(請在瀏覽器允許麥克風;需要 https 或 localhost)', 'Microphone was refused (allow it in the browser; needs https or localhost)') : n === 'NotFoundError' ? T('找不到麥克風', 'No microphone found') : T('無法錄音:', 'Cannot record: ') + ((e && e.message) || e); }
    function stopRec() { if (rec && rec.mr && rec.mr.state !== 'inactive') { rec.mr.stop(); } }
    function startRec() {
      var v = box._ve && box._ve.video; if (!v) { msg(T('先載入影片', 'Load a video first')); return; }
      if (!root.navigator.mediaDevices || !root.navigator.mediaDevices.getUserMedia || typeof root.MediaRecorder === 'undefined') { msg(T('這個瀏覽器不能錄音', 'This browser cannot record audio')); return; }
      msg(''); var start = v.currentTime || 0;
      root.navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
        var types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'], mt = ''; types.some(function (t) { if (root.MediaRecorder.isTypeSupported && root.MediaRecorder.isTypeSupported(t)) { mt = t; return true; } return false; });
        var mr = mt ? new root.MediaRecorder(stream, { mimeType: mt }) : new root.MediaRecorder(stream), chunks = [], t0 = root.performance.now();
        rec = { mr: mr, timer: null }; bRec.classList.add('rec');
        function tick() { bRec.textContent = '⏹ ' + core.clock((root.performance.now() - t0) / 1000); } tick(); rec.timer = root.setInterval(tick, 200);
        mr.ondataavailable = function (ev) { if (ev.data && ev.data.size) { chunks.push(ev.data); } };
        mr.onstop = function () {
          root.clearInterval(rec.timer); rec = null; bRec.classList.remove('rec'); bRec.textContent = '🎤 ' + T('配音', 'Dub'); stream.getTracks().forEach(function (tr) { tr.stop(); }); if (!v.paused) { v.pause(); }
          var elapsed = (root.performance.now() - t0) / 1000, blob = new root.Blob(chunks, { type: mr.mimeType || mt || 'audio/webm' });
          if (!blob.size) { msg(T('沒有錄到聲音', 'Nothing was recorded')); return; }
          finishDub(blob, start, elapsed).then(null, function () { /* shown by msg */ });
        };
        mr.start(); if (v.paused) { v.play().catch(function () { /* the user can press play */ }); }
      }, function (e) { msg(micError(e)); });
    }
    // the length is the DECODED length of the recording when the browser can decode it (a MediaRecorder file has no reliable header length), else the time it was recording
    function finishDub(blob, start, elapsed, extra) {
      var Ctx = root.AudioContext || root.webkitAudioContext;
      var len = Ctx ? blob.arrayBuffer().then(function (ab) { return new Ctx().decodeAudioData(ab); }).then(function (b) { return b.duration; }, function () { return elapsed; }) : Promise.resolve(elapsed);
      return len.then(function (d) {
        var ext = /wav/.test(blob.type) ? 'wav' : /mpeg|mp3/.test(blob.type) ? 'mp3' : /mp4/.test(blob.type) ? 'm4a' : /ogg/.test(blob.type) ? 'ogg' : 'webm', file = new root.File([blob], 'dub-' + Date.now().toString(36) + '.' + ext, { type: blob.type });
        var save1 = host.putFile ? host.putFile(file).catch(function () { return null; }) : Promise.resolve(null);
        return save1.then(function (fileId) {
          var m = core.addDub(dubs, Object.assign({ start: start, duration: d > 0.05 ? d : elapsed, fileId: fileId }, extra || {})); if (!m.ok) { msg(DERR[m.error] || m.error); throw new Error(DERR[m.error] || m.error); }
          audios[m.id] = { el: null, url: null, blob: blob }; commitDubs(m.dubs); if (!fileId) { msg(T('做好了,但存不進瀏覽器檔案儲存:重新整理後會消失', 'Done, but it could not be saved in this browser: it is gone after a refresh')); } return m.id;
        });
      });
    }
    // "Dub": while recording, a press stops it; otherwise the choice -- the microphone, or text-to-speech (only when this page has voices)
    var menu = null;
    function closeMenu() { if (menu) { menu.remove(); menu = null; root.document.removeEventListener('click', outsideMenu, true); } }
    function outsideMenu(e) { if (menu && !menu.contains(e.target) && e.target !== bRec) { closeMenu(); } }
    function canTts() { return !!(host.synthesize && host.voices && host.voices().length); }
    // a dub made from text: the host speaks it (this browser's Kokoro / the server's CJK relay), the audio becomes a dub starting at `start` -- the same kind of object as a microphone one, played with the video from then on
    function addTtsDub(r) {
      if (!host.synthesize) { return Promise.reject(new Error(T('這裡不能語音合成', 'Text to speech is not available here'))); }
      if (!box._ve || !box._ve.video) { return Promise.reject(new Error(T('先載入影片', 'Load a video first'))); }
      msg(T('合成中… ', 'Synthesizing… ') + String(r.text).slice(0, 20));
      return host.synthesize(r.text, r.voiceId, r.lang).then(function (blob) { return finishDub(blob, r.start, 1, { kind: 'tts', text: r.text, lang: r.lang, voiceId: r.voiceId, name: 'TTS ' + String(r.text).replace(/\s+/g, ' ').slice(0, 14) }); }).then(function (id) { msg(''); return id; }, function (e) { msg('⚠️ ' + ((e && e.message) || e)); throw e; });
    }
    function openTts(pre) {
      if (!box._ve || !box._ve.video) { msg(T('先載入影片', 'Load a video first')); return; }
      root.TwVideoTtsDialog.open({ container: box, T: T, text: pre.text, lang: pre.lang, voiceId: pre.voiceId, voices: host.voices(), pickVoice: host.pickVoice }).then(function (r) { if (r) { addTtsDub({ text: r.text, lang: r.lang, voiceId: r.voiceId, start: pre.start }).then(null, function () { /* shown by msg */ }); } });
    }
    bRec.addEventListener('click', function () {
      if (rec) { stopRec(); return; } if (menu) { closeMenu(); return; } if (!canTts()) { startRec(); return; }
      menu = el('div', 'tw-ve-menu'); menu.setAttribute('data-ve', 'dub-menu');
      var m1 = el('button', '', '🎤 ' + T('麥克風錄音', 'Record with the microphone')), m2 = el('button', '', '🔊 ' + T('TTS 文字轉語音…', 'Text to speech…')); m1.type = m2.type = 'button'; m1.setAttribute('data-ve', 'dub-mic'); m2.setAttribute('data-ve', 'dub-tts');
      m1.addEventListener('click', function () { closeMenu(); startRec(); }); m2.addEventListener('click', function () { closeMenu(); openTts({ text: '', start: now() }); });
      menu.appendChild(m1); menu.appendChild(m2); box.appendChild(menu); root.document.addEventListener('click', outsideMenu, true);
    });
    // full screen is the STAGE's (the video + the subtitle layer + the dubs keep playing), not the <video>'s own: the native one would show the picture alone, without the subtitles
    var fsBtn = el('button', 'tw-ve-fs', '⛶'); fsBtn.type = 'button'; fsBtn.setAttribute('data-ve', 'fullscreen'); fsBtn.title = T('全螢幕(字幕會一起顯示);Esc 離開', 'Full screen (the subtitles stay); Esc to leave');
    function toggleFs() { var d = root.document; if (d.fullscreenElement) { d.exitFullscreen(); } else if (stage.requestFullscreen) { stage.requestFullscreen().then(null, function () { msg(T('這個瀏覽器不允許全螢幕', 'Full screen is not allowed here')); }); } }
    fsBtn.addEventListener('click', toggleFs);
    // ===== the player: ONE <video> (pv) plays the source of the clip under the playhead; F is what the rest of the editor sees as "the video": a timeline clock (currentTime / duration / paused / ended / play / pause + events)
    function fileKey(c) { return c.fileId || '_local'; }
    function waitFor(target, ev, ms) { return new Promise(function (res) { var done = false, to = root.setTimeout(fin, ms || 4000); function fin() { if (done) { return; } done = true; root.clearTimeout(to); target.removeEventListener(ev, fin); res(); } target.addEventListener(ev, fin); }); }
    function probeDur(url) { return new Promise(function (res, rej) { var v = el('video'); v.preload = 'metadata'; v.onloadedmetadata = function () { res(v.duration); }; v.onerror = function () { rej(new Error(T('讀不到這個影片的長度', 'cannot read the length of this video'))); }; v.src = url; }); }
    function loadSrc(key) {
      var s = srcs[key]; if (s && s.blob) { return Promise.resolve(s); }
      if (key === '_local' || !(host.loadBlob || host.loadFile)) { return Promise.reject(new Error(T('這個影片來源讀不到', 'cannot read this video source'))); }
      var got = host.loadBlob ? host.loadBlob(key) : host.loadFile(key).then(function (r) { return new root.Blob([r.arrayBuffer], { type: r.mimeType || 'video/mp4' }); });
      return got.then(function (b) { s = srcs[key] = srcs[key] || {}; s.blob = b; s.url = root.URL.createObjectURL(b); return s; });
    }
    function starts() { return tl.starts(clips); }
    function tlTotal() { return tl.total(clips); }
    function tlNow() {
      if (curIdx < 0 || !pv || switching || !clips[curIdx]) { return tPending; }
      var c = clips[curIdx], l = Math.max(0, Math.min(c.out - c.in, (pv.currentTime || 0) - c.in)); return starts()[curIdx] + l;
    }
    function fire(name) { if (F) { F.dispatchEvent(new root.Event(name)); } }
    function gotoClip(i, local, thenPlay) {
      var tok = ++navTok, c = clips[i]; if (!c) { return Promise.resolve(); } switching = true; previewOps(c); tPending = (starts()[i] || 0) + local; refreshCtl();
      return loadSrc(fileKey(c)).then(function (s) {
        if (tok !== navTok) { return; }
        var p0 = Promise.resolve(); if (pv.getAttribute('data-src') !== s.url) { pv.setAttribute('data-src', s.url); pv.src = s.url; p0 = waitFor(pv, 'loadedmetadata', 8000); }
        return p0.then(function () {
          if (tok !== navTok) { return; } if (isFinite(pv.duration)) { s.dur = pv.duration; } curBlob = s.blob;
          var tgt = c.in + local, sk = Math.abs((pv.currentTime || 0) - tgt) > 0.02 ? (pv.currentTime = tgt, waitFor(pv, 'seeked', 3000)) : Promise.resolve();
          return sk.then(function () { if (tok !== navTok) { return; } curIdx = i; switching = false; if (thenPlay) { pv.play().catch(function () { /* the user can press play */ }); } fire('seeked'); highlight(); refreshCtl(); });
        });
      }, function (e) { if (tok === navTok) { switching = false; } throw e; });
    }
    function tlSeek(t) {
      if (!clips.length) { return; } var loc = tl.locate(clips, t); atEnd = false; tPending = t;
      if (loc.i === curIdx && !switching && pv && pv.getAttribute('data-src') === (srcs[fileKey(clips[loc.i])] || {}).url) { pv.currentTime = loc.src; fire('seeked'); refreshCtl(); return; }
      gotoClip(loc.i, loc.local, playing).then(null, function (e) { msg('⚠️ ' + ((e && e.message) || e)); });
    }
    function tlPlay() {
      if (!clips.length || !pv) { return Promise.resolve(); } if (atEnd || tlNow() >= tlTotal() - 0.05) { tlSeek(0); } playing = true; atEnd = false; bPlay.textContent = '⏸';
      if (!switching) { pv.play().catch(function () { /* the user can press play */ }); } fire('play'); startLoop(); return Promise.resolve();
    }
    function tlPause() { playing = false; bPlay.textContent = '▶'; if (pv) { pv.pause(); } fire('pause'); }
    // the end of the clip being played: go on with the next (no seek when it continues the same source), or stop at the end of the timeline
    function checkBoundary() {
      if (!playing || switching || curIdx < 0 || !pv) { return; } var c = clips[curIdx]; if (!c || !(pv.currentTime >= c.out - 0.04 || pv.ended)) { return; }
      var n = clips[curIdx + 1];
      if (!n) { pv.currentTime = c.out; atEnd = true; tlPause(); fire('ended'); return; }
      if (fileKey(n) === fileKey(c) && Math.abs(n.in - c.out) < 0.06) { curIdx++; return; }
      gotoClip(curIdx + 1, 0, true).then(null, function (e) { tlPause(); msg('⚠️ ' + ((e && e.message) || e)); });
    }
    function refreshCtl() {
      var tot = tlTotal(), t = Math.min(tot, tlNow()); tmLabel.textContent = core.clock(t) + ' / ' + core.clock(tot); if (root.document.activeElement !== slider) { slider.value = tot > 0 ? String(Math.round(t / tot * 1000)) : '0'; }
      edBar.querySelectorAll('button[data-needs]').forEach(function (b) { b.disabled = !clips.length; });
    }
    slider.addEventListener('input', function () { tlSeek(+slider.value / 1000 * tlTotal()); });
    bPlay.addEventListener('click', function () { if (playing) { tlPause(); } else { tlPlay(); } });
    function imgUrl(fileId) {
      if (imgs[fileId]) { return imgs[fileId]; } imgs[fileId] = ''; var got = host.loadBlob ? host.loadBlob(fileId) : host.loadFile(fileId).then(function (r) { return new root.Blob([r.arrayBuffer], { type: r.mimeType || 'image/png' }); });
      got.then(function (b) { imgs[fileId] = root.URL.createObjectURL(b); updateOverlay(); }, function () { /* the overlay stays invisible */ }); return '';
    }
    // the picture overlays + the preview of a transition (dip to black/white: the other types show their real look only in the exported video)
    function layoutOv() {
      if (!ovLayer || !pv || !pv.videoWidth) { return; } var sw = stage.clientWidth, sh = stage.clientHeight, k = Math.min(sw / pv.videoWidth, sh / pv.videoHeight), w = pv.videoWidth * k, h = pv.videoHeight * k;
      ovLayer.style.left = (sw - w) / 2 + 'px'; ovLayer.style.top = (sh - h) / 2 + 'px'; ovLayer.style.width = w + 'px'; ovLayer.style.height = h + 'px'; return { w: w, h: h };
    }
    function updateTimelineLayer() {
      if (!ovLayer) { return; } var t = tlNow(), act = tl.activeOverlays(ovs, t), box2 = layoutOv(), live = {};
      act.forEach(function (ov) {
        live[ov.id] = 1; var im = ovEls[ov.id]; if (!im) { im = ovEls[ov.id] = el('img'); ovLayer.appendChild(im); }
        var u = ov.fileId ? imgUrl(ov.fileId) : ''; if (u && im.getAttribute('src') !== u) { im.src = u; }
        im.style.left = ov.x * 100 + '%'; im.style.top = ov.y * 100 + '%'; im.style.width = ov.w * 100 + '%';
      });
      Object.keys(ovEls).forEach(function (id) { if (!live[id]) { ovEls[id].remove(); delete ovEls[id]; } });
      var tr = tl.transitionAt(clips, t); if (fadeEl) { fadeEl.style.opacity = tr ? String(1 - Math.abs(2 * tr.p - 1)) : '0'; fadeEl.style.background = tr && tr.type === 'fade-white' ? '#fff' : '#000'; }
    }
    function buildPlayer() {
      stage.textContent = ''; pv = el('video'); pv.controls = false; pv.setAttribute('data-ve', 'video'); pv.setAttribute('playsinline', ''); pv.preload = 'auto';
      ovLayer = el('div', 'tw-ve-ovl'); fadeEl = el('div', 'tw-ve-fade'); ovEls = {};
      F = new root.EventTarget();
      Object.defineProperties(F, { currentTime: { get: tlNow, set: tlSeek }, duration: { get: function () { return tlTotal() || NaN; } }, paused: { get: function () { return !playing; } }, ended: { get: function () { return atEnd; } } });
      F.play = tlPlay; F.pause = tlPause; F.element = pv;
      F.addEventListener('timeupdate', highlight); F.addEventListener('seeked', function () { highlight(); syncDubs(); }); F.addEventListener('play', function () { startLoop(); syncDubs(); }); F.addEventListener('pause', syncDubs); F.addEventListener('ended', syncDubs);
      pv.addEventListener('timeupdate', function () { checkBoundary(); fire('timeupdate'); refreshCtl(); }); pv.addEventListener('ended', checkBoundary); pv.addEventListener('loadedmetadata', layoutOv); pv.addEventListener('resize', layoutOv);
      subEl = el('div', 'tw-ve-sub'); subEl.setAttribute('data-ve', 'subtitle'); subEl.style.display = 'none'; pv.setAttribute('controlsList', 'nofullscreen');
      stage.appendChild(pv); stage.appendChild(ovLayer); stage.appendChild(fadeEl); stage.appendChild(subEl); stage.appendChild(fsBtn); box._ve.video = F; curIdx = -1; playing = false; atEnd = false; bPlay.textContent = '▶';
    }
    // the FIRST video of the project: it becomes the one clip of the timeline
    function showVideo(blob, nm) {
      var key = (project.video && project.video.id) || '_local'; curBlob = blob;
      Object.keys(srcs).forEach(function (k) { if (srcs[k].url) { root.URL.revokeObjectURL(srcs[k].url); } }); srcs = {}; srcs[key] = { blob: blob, url: root.URL.createObjectURL(blob), dur: 0 };
      buildPlayer(); name.textContent = nm || '';
      return probeDur(srcs[key].url).then(function (d) {
        srcs[key].dur = d; clips = tl.fromVideo(project.video && project.video.id, nm, d); project.clips = clips; renderObjs(); return gotoClip(0, 0, false);
      }).then(function () { refreshCtl(); });
    }
    function restorePlayer() {
      buildPlayer(); name.textContent = (project.video && project.video.name) || ''; renderObjs();
      return gotoClip(0, 0, false).then(function () { refreshCtl(); }, function () { stage.textContent = ''; stage.appendChild(el('div', 'tw-ve-empty', T('影片不在這個程式的檔案儲存裡了,請重新載入', 'The video is no longer in this app\'s file storage; load it again'))); });
    }
    function setVideo(src) {
      if (src && typeof src.arrayBuffer === 'function' && host.putFile) {         // a File the user picked: keep it in this browser's file storage so a refresh can load it again
        return host.putFile(src).then(function (id) { project.video = { id: id, name: src.name }; return showVideo(src, src.name).then(function () { save(); return id; }); });
      }
      if (src && typeof src.arrayBuffer === 'function') { project.video = { id: null, name: src.name }; return showVideo(src, src.name).then(function () { save(); return null; }); }
      if (src && src.id && host.loadFile) {
        return host.loadFile(src.id).then(function (rec) { var b = new root.Blob([rec.arrayBuffer], { type: rec.mimeType || 'video/mp4' }); project.video = { id: src.id, name: rec.filename || src.name || '' }; if (host.pin) { host.pin(src.id); } return showVideo(b, project.video.name).then(function () { save(); }); });
      }
      return Promise.reject(new Error(T('這個影片來源讀不到', 'cannot read this video source')));
    }
    bLoad.addEventListener('click', function () {
      if (!root.TwVideoSourcePicker || !(host.chatFiles || host.fapFolders || host.storedFiles)) { pick.click(); return; }
      root.TwVideoSourcePicker.open({ container: box, T: T, mediaKind: root.TwVideoIntent ? root.TwVideoIntent.mediaKind : function () { return 'video'; }, chatFiles: host.chatFiles, fapFolders: host.fapFolders, storedFiles: host.storedFiles, computer: function () { pick.click(); }, start: 'chat' }).then(function (f) {
        if (!f) { return; }
        (f.twClientFileId ? setVideo({ id: f.twClientFileId }) : setVideo(f)).then(null, function (e) { msg('⚠️ ' + ((e && e.message) || e)); });
      });
    });
    pick.addEventListener('change', function () { var f = pick.files && pick.files[0]; pick.value = ''; if (f) { setVideo(f).then(null, function (e) { stage.textContent = '⚠️ ' + ((e && e.message) || e); }); } });
    bPanel.addEventListener('click', function () { lay.panelHidden = !lay.panelHidden; applyPanel(); save(); });
    split.addEventListener('pointerdown', function (e) {
      e.preventDefault(); var x0 = e.clientX, w0 = lay.panelW;
      var mv = function (m) { lay.panelW = core.clampPanelWidth(w0 + m.clientX - x0, box.clientWidth); applyPanel(); };
      var up = function () { root.document.removeEventListener('pointermove', mv); root.document.removeEventListener('pointerup', up); save(); };
      root.document.addEventListener('pointermove', mv); root.document.addEventListener('pointerup', up);
    });
    root.addEventListener('resize', applyPanel);

    // ===== editing the timeline: split, take a stretch out, add videos (merge), pictures, sounds, transitions. Every edit is one step of the "undo edit" list (clips + transcript + dubs + overlays together).
    function tlNeeded() {
      if (clips.some(function (c) { return tl.clipHasOps(c); })) { return true; }
      if (ovs.length || clips.length > 1) { return true; } var c = clips[0], s = c && srcs[fileKey(c)]; return !!(c && (c.in > 0.05 || (s && s.dur && c.out < s.dur - 0.1)));
    }
    var TLERR = { edge: T('這裡離片段的邊緣太近(要至少 0.05 秒)', 'Too close to the edge of the clip (at least 0.05 s)'), full: T('片段數已達上限', 'Too many clips'), range: T('要刪的範圍太短或不合法', 'The range is too short or not valid'), all: T('不能把整支影片都刪掉', 'You cannot remove the whole video'), time: T('時間或長度不合法', 'Invalid time or length'), missing: T('找不到', 'Not found'), first: T('第一個片段沒有轉場', 'The first clip has no transition'), effect: T('不認得的效果', 'Unknown effect') };
    var inBatch = false, pickAt = null;
    // undo / redo of the timeline (clips, transcript timing, dubs, pictures): snapshots of these lists only (no video bytes), EDIT_STEPS each way. A new edit clears the redo list.
    var EDIT_STEPS = 50, editRedo = [], redoStash = null;
    function editState() { return JSON.stringify({ clips: clips, cues: cues, dubs: dubs, ovs: ovs }); }
    function refreshUndoBtns() { bUndoEdit.disabled = !editHist.length; bRedoEdit.disabled = !!collab || !editRedo.length; }
    function snap() { if (inBatch) { return; } editHist.push(editState()); editAfter[editHist.length - 1] = null; if (editHist.length > EDIT_STEPS) { editHist.shift(); editAfter.shift(); } redoStash = editRedo.splice(0, editRedo.length); refreshUndoBtns(); }
    function dropSnap() { if (inBatch) { return; } editHist.pop(); editAfter.length = editHist.length; if (redoStash) { editRedo = redoStash; redoStash = null; } refreshUndoBtns(); }
    function setClips(next, keepT) {
      var t = keepT == null ? tlNow() : keepT; clips = next; project.clips = clips; save(); renderObjs(); refreshCtl();
      if (!clips.length) { return; } var loc = tl.locate(clips, t);
      tPending = t; curIdx = -1; var was = playing; gotoClip(loc.i, loc.local, was).then(null, function (e) { msg('⚠️ ' + ((e && e.message) || e)); });
    }
    function applyAnnotations(c2, d2, o2) { cues = core.normalize(c2); project.cues = cues; hist.push(cues); dubs = core.normalizeDubs(d2); project.dubs = dubs; ovs = tl.normalizeOverlays(o2); project.overlays = ovs; if (lay.tab === 'transcript') { renderTranscript(); } }
    function undoEdit() {
      var raw = editHist.pop(), after = editAfter[editHist.length]; editAfter.length = editHist.length; refreshUndoBtns(); if (!raw) { return; } var st = JSON.parse(raw), t = tlNow();
      if (!collab) { editRedo.push(editState()); if (editRedo.length > EDIT_STEPS) { editRedo.shift(); } }   // the state being left is what redo brings back (taken before anything is applied)
      if (collab) { var d3 = inverseOnto(after || shareDoc(), { name: project.name || '', cues: st.cues, overlays: st.ovs, dubs: st.dubs }); st.cues = d3.cues; st.dubs = d3.dubs; st.ovs = d3.overlays; }
      applyAnnotations(st.cues, st.dubs, st.ovs); setClips(tl.normalizeClips(st.clips), t); refreshUndoBtns(); flash(T('已復原剪輯', 'Edit undone'));
    }
    // redo is not offered while a collaborator shares the editor (the undo there works against the shared document; a redo would overwrite their edits)
    function redoEdit() {
      var raw = editRedo.pop(); refreshUndoBtns(); if (!raw || collab) { return; }
      editHist.push(editState()); editAfter[editHist.length - 1] = null; if (editHist.length > EDIT_STEPS) { editHist.shift(); editAfter.shift(); }
      var st = JSON.parse(raw), t = tlNow(); applyAnnotations(st.cues, st.dubs, st.ovs); setClips(tl.normalizeClips(st.clips), t); refreshUndoBtns(); flash(T('已重做', 'Redone'));
    }
    function doSplit(at) {
      if (!clips.length) { msg(T('先載入影片', 'Load a video first')); return; } snap(); var r = tl.splitAt(clips, typeof at === 'number' ? at : tlNow()); if (!r.ok) { dropSnap(); msg(TLERR[r.error] || r.error); return; } msg('');
      var tp = tlNow(); clips = r.clips; project.clips = clips; save(); renderObjs(); curIdx = tl.locate(clips, tp).i; refreshCtl();   // same source, contiguous: the player does not move
    }
    function doRemoveRange(a, b) {
      if (!clips.length) { msg(T('先載入影片', 'Load a video first')); return; } if (!(b > a)) { msg(TLERR.range); return; } snap(); var r = tl.removeRange(clips, a, b); if (!r.ok) { dropSnap(); msg(TLERR[r.error] || r.error); return; } msg('');
      var rc = tl.rippleRemove(cues, r.a, r.b), rd = tl.rippleRemove(dubs, r.a, r.b, { end: 'duration', keepLen: true }), ro = tl.rippleRemove(ovs, r.a, r.b, { end: 'dur' });
      applyAnnotations(rc.items, rd.items, ro.items); dubs.forEach(function (d) { /* kept dubs keep their audio */ }); setClips(r.clips, r.a); renderObjs();
      flash(T('已刪除 ', 'Removed ') + core.clock(r.a) + ' – ' + core.clock(r.b) + (rc.dropped + rd.dropped + ro.dropped ? T(';同時刪掉 ', '; also removed ') + (rc.dropped + rd.dropped + ro.dropped) + T(' 個在這段裡的逐字稿/配音/圖片', ' transcript lines / dubs / pictures inside it') : '') + T('(可「復原剪輯」)', ' (undo edit available)'));
    }
    // clip effects (reverse, flips, turn, mute): one undo step each; the clip is the one under the playhead (Ask AI and the agent name the clip by number). The preview shows flips, turn and mute; reverse shows in the exported video only.
    var EFFECT_NAME = { disable: [T('停用(變黑、無聲,時間位置不變)', 'disabled (black, silent; timing kept)'), T('啟用', 'enabled')], reverse: [T('倒轉', 'reversed'), T('取消倒轉', 'not reversed')], flipH: [T('水平翻轉', 'flipped H'), T('取消水平翻轉', 'unflipped H')], flipV: [T('垂直翻轉', 'flipped V'), T('取消垂直翻轉', 'unflipped V')], rot90: [T('旋轉 90°', 'turned 90°'), T('旋轉 90°', 'turned 90°')], mute: [T('靜音', 'muted'), T('取消靜音', 'unmuted')] };
    function setOpById(id, effect, on) {
      snap(); var r = tl.applyOp(clips, id, effect, on); if (!r.ok) { dropSnap(); msg(TLERR[r.error] || r.error); return false; }
      msg(''); clips = r.clips; project.clips = clips; save(); renderObjs(); previewOps(clips[curIdx]); return true;
    }
    // reverse is a COPY: a reversed copy of the clip goes in right after it (the original stays). The transcript lines, dubs and pictures after the cut move by the copy's length.
    function duplicateReverse(id) {
      snap(); var r = tl.duplicateReversed(clips, id); if (!r.ok) { dropSnap(); msg(TLERR[r.error] || r.error); return null; }
      var rc = tl.rippleInsert(cues, r.at, r.len, { end: 'end' }), rd = tl.rippleInsert(dubs, r.at, r.len, { end: 'duration' }), ro = tl.rippleInsert(ovs, r.at, r.len, { end: 'dur' });
      msg(''); applyAnnotations(rc.items, rd.items, ro.items); clips = r.clips; project.clips = clips; save(); renderObjs(); previewOps(clips[curIdx]); return r;
    }
    function applyClipOp(id, effect, on) { return effect === 'reverse' ? !!duplicateReverse(id) : setOpById(id, effect, on); }
    function doClipOp(effect) {
      if (!clips.length) { msg(T('先載入影片', 'Load a video first')); return false; }
      var loc = tl.locate(clips, tlNow()), c = clips[loc.i]; if (!c || !applyClipOp(c.id, effect)) { return false; }
      if (effect === 'reverse') { flash(T('已插入倒轉的複本(片段 #', 'Inserted a reversed copy (clip #') + (loc.i + 2) + T(');預覽不會倒著播,輸出的影片才會倒轉(可復原)', '); the preview does not play backwards, the exported video does (undo available)')); return true; }
      var nc = clips.filter(function (x) { return x.id === c.id; })[0] || c, on = effect === 'rot90' ? true : !!nc[effect === 'disable' ? 'off' : effect];
      flash(T('片段 #', 'Clip #') + (loc.i + 1) + ' ' + EFFECT_NAME[effect][on ? 0 : 1] + T(' (可復原)', ' (undo available)') + (effect === 'reverse' && on ? T(';預覽不會倒著播,輸出的影片才會倒轉', '; the preview does not play backwards, the exported video does') : ''));
      return true;
    }
    function previewOps(c) {
      if (!pv || !c) { return; } pv.muted = !!c.mute || !!c.off; pv.style.visibility = c.off ? 'hidden' : '';
      pv.style.transform = ((c.rot ? 'rotate(' + c.rot + 'deg) ' : '') + (c.flipH ? 'scaleX(-1) ' : '') + (c.flipV ? 'scaleY(-1)' : '')).trim();
    }
    function opBadges(c) { var s = ''; if (c.rev) { s += ' ⏪'; } if (c.flipH) { s += ' ↔'; } if (c.flipV) { s += ' ↕'; } if (c.rot) { s += ' ⟳' + c.rot + '°'; } if (c.mute) { s += ' 🔇'; } if (c.off) { s += ' 🚫'; } return s; }
    function putMedia(f) { return host.putFile ? host.putFile(f) : Promise.reject(new Error(T('這裡不能存檔案', 'No file storage here'))); }
    // merge: more videos go to the END of the timeline (one after the other)
    function addVideos(files) {
      files = Array.prototype.slice.call(files || []); if (!files.length) { return Promise.resolve(); }
      if (!clips.length) { var f0 = files.shift(); return setVideo(f0).then(function () { return addVideos(files); }); }
      return files.reduce(function (p, f) {
        return p.then(function () {
          msg(T('加入影片… ', 'Adding… ') + f.name); var url = root.URL.createObjectURL(f), id = null;
          return putMedia(f).then(function (fid) { id = fid; return probeDur(url); }).then(function (d) {
            snap(); var r = tl.append(clips, { fileId: id, name: f.name, in: 0, out: d }); if (!r.ok) { dropSnap(); throw new Error(TLERR[r.error] || r.error); }
            srcs[id] = { blob: f, url: url, dur: d }; clips = r.clips; project.clips = clips; save(); renderObjs(); refreshCtl(); msg('');
          });
        });
      }, Promise.resolve()).then(null, function (e) { msg('⚠️ ' + ((e && e.message) || e)); });
    }
    function addImage(f) {
      if (!clips.length) { msg(T('先載入影片', 'Load a video first')); return Promise.resolve(); }
      return putMedia(f).then(function (id) {
        imgs[id] = root.URL.createObjectURL(f); snap(); var r = tl.addOverlay(ovs, { fileId: id, name: f.name, start: pickAt != null ? pickAt : tlNow(), dur: 3 }); pickAt = null; if (!r.ok) { dropSnap(); throw new Error(TLERR[r.error] || r.error); }
        ovs = r.overlays; project.overlays = ovs; save(); renderObjs(); updateOverlay(); msg(''); return r.id;
      }).then(null, function (e) { msg('⚠️ ' + ((e && e.message) || e)); });
    }
    // a sound is a DUB (kind 'file'): the object list, moving it, playing with the video and the burn mix are the dubs' own
    function addAudio(f) {
      if (!clips.length) { msg(T('先載入影片', 'Load a video first')); return Promise.resolve(); }
      var Ctx = root.AudioContext || root.webkitAudioContext;
      return putMedia(f).then(function (id) {
        return (Ctx ? f.arrayBuffer().then(function (ab) { return new Ctx().decodeAudioData(ab); }).then(function (b) { return b.duration; }) : Promise.reject(new Error(T('這個瀏覽器不能解碼音訊', 'This browser cannot decode audio')))).then(function (d) {
          snap(); var r = core.addDub(dubs, { start: pickAt != null ? pickAt : tlNow(), duration: d, fileId: id, name: f.name.replace(/\.[^.]+$/, ''), kind: 'file' }); if (!r.ok) { dropSnap(); throw new Error(DERR[r.error] || r.error); }
          audios[r.id] = { el: null, url: null, blob: f }; commitDubs(r.dubs); msg(''); return r.id;
        });
      }).then(null, function (e) { msg('⚠️ ' + ((e && e.message) || e)); });
    }
    // 配樂:MIDI 或 mp3／wav 鋪滿整條時間軸(循環、淡入淡出、音量由宿主端的配樂模組處理),存成一筆配音;之後在物件列移動、刪除,燒錄時一起混進去
    function addSoundtrack(src) {
      if (!clips.length) { msg(T('先載入影片', 'Load a video first')); return Promise.resolve(); }
      if (!host.soundtrack) { msg(T('這裡不能做配樂', 'Soundtrack is not available here')); return Promise.resolve(); }
      var total = tlTotal(); msg(T('製作配樂中…(MIDI 第一次要下載音色庫)', 'Making the soundtrack… (MIDI downloads the sound bank the first time)'));
      return host.soundtrack(src, { seconds: total, volume: 0.3, fadeIn: 1.5, fadeOut: 2 }).then(function (r) {
        var name = T('配樂 ', 'Music ') + r.title, wf = new File([r.blob], name + '.wav', { type: 'audio/wav' });
        return putMedia(wf).then(function (id) {
          snap(); var res = core.addDub(dubs, { start: 0, duration: r.duration, fileId: id, name: name, kind: 'file' }); if (!res.ok) { dropSnap(); throw new Error(DERR[res.error] || res.error); }
          audios[res.id] = { el: null, url: null, blob: wf }; commitDubs(res.dubs); msg(''); flash(T('已加入配樂(整條時間軸,在物件列可移動或刪除)', 'Soundtrack added over the whole timeline')); return res.id;
        });
      }).then(null, function (e) { msg('⚠️ ' + ((e && e.message) || e)); });
    }
    function setTransition(id, patch) { snap(); var r = tl.setTransition(clips, id, patch); if (!r.ok) { dropSnap(); msg(TLERR[r.error] || r.error); return false; } clips = r.clips; project.clips = clips; save(); renderObjs(); return true; }
    // recognition runs per clip: the range of the timeline is cut along the clips, each piece is recognized in ITS source file and moved to timeline time
    function transcribeTimeline(job, report) {
      var P = job.payload, a = P.startSec || 0, tot = tlTotal(), b = Math.min(tot, P.lenSec > 0 ? a + P.lenSec : tot), st = starts(), pieces = [], cancelled = false, cur = null, segs = [];
      clips.forEach(function (c, i) { var s0 = Math.max(a, st[i]), s1 = Math.min(b, st[i] + (c.out - c.in)); if (s1 - s0 > 0.05) { pieces.push({ c: c, tStart: s0, srcStart: c.in + (s0 - st[i]), len: s1 - s0 }); } });
      if (!host.transcribe) { return { promise: Promise.reject(new Error(T('這裡不能做語音辨識', 'Speech recognition is not available here'))) }; }
      var p = pieces.reduce(function (chain, pc, k) {
        return chain.then(function () {
          if (cancelled) { throw new Error('canceled'); }
          return loadSrc(fileKey(pc.c)).then(function (s) { cur = host.transcribe(s.blob, { language: P.language || null, startSec: pc.srcStart, lenSec: pc.len }, function (m) { report((pieces.length > 1 ? (k + 1) + '/' + pieces.length + ' ' : '') + m); }); return cur.promise; })
            .then(function (res) { ((res && res.segments) || []).forEach(function (sg) { segs.push({ start: sg.start + pc.tStart, end: sg.end == null ? null : sg.end + pc.tStart, text: sg.text }); }); });
        });
      }, Promise.resolve()).then(function () { return { segments: segs, abs: true }; });
      return { cancel: function () { cancelled = true; if (cur && cur.cancel) { cur.cancel(); } }, promise: p };
    }
    function renderTimelineRows() {
      if (!clips.length) { return; } var st = starts(), zhUi = zh();
      clips.forEach(function (c, i) {
        var row = el('div', 'tw-ve-objrow tw-ve-clip'); row.setAttribute('data-clip', c.id);
        var nm = el('span', '', '#' + (i + 1) + ' ' + (c.name || T('片段', 'clip')) + opBadges(c)); nm.title = c.name + ' ' + core.clock(c.in) + ' – ' + core.clock(c.out); row.appendChild(nm); row.appendChild(el('span', 'tw-ve-note', core.clock(c.in) + '–' + core.clock(c.out) + ' · ' + core.clock(c.out - c.in)));
        if (i > 0) {
          var sel = el('select'); sel.setAttribute('data-f', 'clip-tr'); sel.title = T('進入這個片段的轉場', 'Transition into this clip'); tl.TRANSITION_LIST.forEach(function (t) { var op = el('option', '', zhUi ? t[1] : t[2]); op.value = t[0]; sel.appendChild(op); }); sel.value = c.tr.type;
          var d = el('input'); d.type = 'number'; d.step = '0.1'; d.min = String(tl.TR_MIN); d.max = String(tl.TR_MAX); d.value = String(c.tr.dur); d.setAttribute('data-f', 'clip-trdur'); d.title = T('轉場長度(秒)', 'Transition length (s)'); d.style.display = c.tr.type === 'none' ? 'none' : '';
          sel.addEventListener('change', function () { setTransition(c.id, { type: sel.value }); }); d.addEventListener('change', function () { setTransition(c.id, { dur: +d.value }); }); row.appendChild(sel); row.appendChild(d);
        }
        var x = el('button', 'x', '✕'); x.type = 'button'; x.setAttribute('data-f', 'clip-del'); x.title = T('刪除這個片段(後面的內容往前接)', 'Remove this clip (what follows moves up)'); x.disabled = clips.length < 2;
        x.addEventListener('click', function (e) { e.stopPropagation(); doRemoveRange(st[i], st[i] + (c.out - c.in)); }); row.appendChild(x);
        row.addEventListener('click', function (e) { if (e.target.closest('input,button,select')) { return; } seek(st[i]); }); objs.appendChild(row);
      });
      ovs.forEach(function (ov) {
        var row = el('div', 'tw-ve-objrow tw-ve-ov'); row.setAttribute('data-ov', ov.id); row.appendChild(el('span', '', '🖼 ' + (ov.name || T('圖片', 'picture'))));
        function num(tag, val, title, patch) { var i2 = el('input'); i2.type = 'number'; i2.step = '0.1'; i2.value = String(val); i2.setAttribute('data-f', tag); i2.title = title; i2.addEventListener('change', function () { snap(); var r = tl.updateOverlay(ovs, ov.id, patch(+i2.value)); if (!r.ok) { dropSnap(); renderObjs(); msg(TLERR[r.error] || r.error); return; } ovs = r.overlays; project.overlays = ovs; save(); renderObjs(); updateOverlay(); }); row.appendChild(i2); }
        num('ostart', Math.round(ov.start * 10) / 10, T('起始(秒)', 'Start (s)'), function (v) { return { start: v }; }); num('odur', Math.round(ov.dur * 10) / 10, T('長度(秒)', 'Length (s)'), function (v) { return { dur: v }; });
        num('ow', Math.round(ov.w * 100), T('寬度(占畫面 %)', 'Width (% of the frame)'), function (v) { return { w: v / 100 }; }); num('ox', Math.round(ov.x * 100), T('水平位置(%)', 'Horizontal position (%)'), function (v) { return { x: v / 100 }; }); num('oy', Math.round(ov.y * 100), T('垂直位置(%)', 'Vertical position (%)'), function (v) { return { y: v / 100 }; });
        var x = el('button', 'x', '✕'); x.type = 'button'; x.setAttribute('data-f', 'odel'); x.addEventListener('click', function (e) { e.stopPropagation(); snap(); ovs = tl.removeOverlay(ovs, ov.id).overlays; project.overlays = ovs; save(); renderObjs(); updateOverlay(); }); row.appendChild(x);
        row.addEventListener('click', function (e) { if (e.target.closest('input,button')) { return; } seek(ov.start); }); objs.appendChild(row);
      });
    }
    var bSplit = el('button', '', '✂ ' + T('分割', 'Split')), mkA = el('input', 'mk'), mkB = el('input', 'mk'), bMkA = el('button', '', '['), bMkB = el('button', '', ']'), bCut = el('button', '', '🗑 ' + T('刪除這段', 'Remove range'));
    var bAddVid = el('button', '', '➕ ' + T('加入影片', 'Add videos')), bAddImg = el('button', '', '🖼 ' + T('插入圖片', 'Insert picture')), bAddAud = el('button', '', '🎵 ' + T('插入聲音', 'Insert sound')), bUndoEdit = el('button', '', '↶ ' + T('復原', 'Undo')), bRedoEdit = el('button', '', '↷ ' + T('重做', 'Redo')), bRev = el('button', '', '⏪ ' + T('倒轉複本', 'Reversed copy')), bOff = el('button', '', '🚫 ' + T('停用／啟用', 'Disable / enable')), bFlipH = el('button', '', '↔ ' + T('水平翻轉', 'Flip H')), bFlipV = el('button', '', '↕ ' + T('垂直翻轉', 'Flip V')), bRot = el('button', '', '⟳ ' + T('旋轉 90°', 'Turn 90°')), bMute = el('button', '', '🔇 ' + T('靜音', 'Mute')), bAddBgm = el('button', '', '🎼 ' + T('配樂', 'Soundtrack')), selBgm = el('select');
    var inVid = el('input'), inImg = el('input'), inAud = el('input'), inBgm = el('input'); inVid.type = inImg.type = inAud.type = inBgm.type = 'file'; inBgm.accept = 'audio/*,.m4a,.flac,.mid,.midi'; inBgm.style.display = 'none'; inVid.multiple = true; inVid.accept = 'video/*,audio/*,.mkv,.mov'; inImg.accept = 'image/*'; inAud.accept = 'audio/*,.m4a,.flac'; [inVid, inImg, inAud].forEach(function (i2) { i2.style.display = 'none'; });
    [bSplit, bMkA, bMkB, bCut, bAddVid, bAddImg, bAddAud, bUndoEdit, bAddBgm].forEach(function (b) { b.type = 'button'; }); bAddBgm.setAttribute('data-ve', 'add-soundtrack'); bAddBgm.setAttribute('data-needs', '1'); bAddBgm.title = T('選 MIDI 或 mp3／wav 當背景音樂:鋪滿整條時間軸、循環、淡入淡出(變成物件列的配音)', 'Pick a MIDI or mp3/wav as background music: spread over the whole timeline, looped, faded (it becomes a dub in the object list)'); selBgm.title = T('用對話裡剛做好的配樂', 'Use a soundtrack just made in the chat'); selBgm.style.display = 'none'; mkA.placeholder = T('起', 'from'); mkB.placeholder = T('迄', 'to'); mkA.setAttribute('data-ve', 'mark-a'); mkB.setAttribute('data-ve', 'mark-b');
    bSplit.setAttribute('data-ve', 'split-clip'); bCut.setAttribute('data-ve', 'cut-range'); bAddVid.setAttribute('data-ve', 'add-video'); bAddImg.setAttribute('data-ve', 'add-image'); bAddAud.setAttribute('data-ve', 'add-sound'); bUndoEdit.setAttribute('data-ve', 'undo-edit'); bUndoEdit.disabled = true; bRedoEdit.setAttribute('data-ve', 'redo-edit'); bRedoEdit.disabled = true;
    bUndoEdit.title = T('復原上一步(Ctrl+Z):剪輯、逐字稿時間、配音、圖片、效果;最多 50 步', 'Undo the last step (Ctrl+Z): clips, transcript timing, dubs, pictures, effects; up to 50 steps');
    bRedoEdit.title = T('重做剛復原的一步(Ctrl+Y 或 Ctrl+Shift+Z)', 'Redo the step just undone (Ctrl+Y or Ctrl+Shift+Z)');
    bRev.title = T('複製播放位置所在的片段、把複本倒著播,插在它後面(原片段不動;後面的逐字稿、配音、圖片往後移)', 'Copy the clip under the playhead, reverse the copy and insert it right after it (the original stays; transcript, dubs and pictures after it move later)');
    bOff.title = T('停用播放位置所在的片段:畫面變黑、聲音關掉,時間位置不變(再按啟用)', 'Disable the clip under the playhead: black picture, no sound, timing kept (press again to enable)');
    bFlipH.title = T('把播放位置所在的片段左右翻轉(再按取消)', 'Mirror the clip under the playhead left-right (press again to undo)');
    bFlipV.title = T('把播放位置所在的片段上下翻轉(再按取消)', 'Mirror the clip under the playhead top-bottom (press again to undo)');
    bRot.title = T('把播放位置所在的片段順時針轉 90°(每按一次再轉 90°)', 'Turn the clip under the playhead 90° clockwise (each press turns 90° more)');
    bMute.title = T('關掉播放位置所在片段自己的聲音(再按打開;配音不受影響)', 'Silence the clip\'s own sound under the playhead (press again to restore; dubs are not affected)');
    bSplit.title = T('在播放位置把片段切成兩段', 'Cut the clip in two at the playhead'); bMkA.title = T('把播放位置設為要刪除範圍的起點', 'Use the playhead as the start of the range to remove'); bMkB.title = T('把播放位置設為要刪除範圍的終點', 'Use the playhead as the end of the range to remove'); bCut.title = T('把起~迄之間的影片整段拿掉,後面的內容(逐字稿、配音、圖片)往前接', 'Take out everything between from and to; what follows (transcript, dubs, pictures) moves up');
    bAddVid.title = T('選多個影片,依序接在時間軸最後面(合併)', 'Pick several videos: they are appended to the end of the timeline (merge)'); bAddImg.title = T('在播放位置疊上一張圖片(長度、位置、大小在物件列改)', 'Overlay a picture at the playhead (length, position and size in the object list)'); bAddAud.title = T('在播放位置加入一段聲音(變成物件列的配音)', 'Add a sound at the playhead (it becomes a dub in the object list)');
    [bSplit, bCut, bAddImg, bAddAud].forEach(function (b) { b.setAttribute('data-needs', '1'); });
    bSplit.addEventListener('click', function () { doSplit(); }); bMkA.addEventListener('click', function () { mkA.value = core.clock(now()); }); bMkB.addEventListener('click', function () { mkB.value = core.clock(now()); });
    bCut.addEventListener('click', function () { var a = core.parseT(mkA.value), b = core.parseT(mkB.value); if (a === null || b === null) { msg(T('起、迄要填時間(mm:ss.s 或秒數),或按 [ ] 用播放位置', 'Fill from / to (mm:ss.s or seconds), or press [ ] to use the playhead')); return; } doRemoveRange(a, b); mkA.value = mkB.value = ''; });
    bAddVid.addEventListener('click', function () { inVid.click(); }); bAddImg.addEventListener('click', function () { inImg.click(); }); bAddAud.addEventListener('click', function () { inAud.click(); }); bUndoEdit.addEventListener('click', undoEdit); bRedoEdit.addEventListener('click', redoEdit);
    bRev.addEventListener('click', function () { doClipOp('reverse'); }); bFlipH.addEventListener('click', function () { doClipOp('flipH'); }); bFlipV.addEventListener('click', function () { doClipOp('flipV'); }); bRot.addEventListener('click', function () { doClipOp('rot90'); }); bMute.addEventListener('click', function () { doClipOp('mute'); }); bOff.addEventListener('click', function () { doClipOp('disable'); });
    // Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z) while the editor has the focus; inside text fields the field's own undo keeps working
    box.tabIndex = -1; box.addEventListener('keydown', function (e) {
      var tg = e.target && e.target.tagName; if (tg === 'INPUT' || tg === 'TEXTAREA' || tg === 'SELECT' || (e.target && e.target.isContentEditable)) { return; }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) { return; } var k = String(e.key || '').toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); undoEdit(); } else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redoEdit(); }
    });
    bAddBgm.addEventListener('click', function () { inBgm.click(); }); inBgm.addEventListener('change', function () { var f2 = inBgm.files && inBgm.files[0]; inBgm.value = ''; if (f2) { addSoundtrack(f2); } });
    selBgm.addEventListener('change', function () { var v2 = selBgm.value; selBgm.value = ''; if (v2) { addSoundtrack({ soundtrackId: v2 }); } });
    if (host.soundtrackRecent) { var fillBgm = function () { var l = host.soundtrackRecent() || []; selBgm.innerHTML = ''; var o0 = el('option', '', T('對話裡的配樂…', 'From the chat…')); o0.value = ''; selBgm.appendChild(o0); l.forEach(function (x) { var o1 = el('option', '', x.title); o1.value = x.id; selBgm.appendChild(o1); }); selBgm.style.display = l.length ? '' : 'none'; }; bAddBgm.addEventListener('mouseenter', fillBgm); fillBgm(); }
    inVid.addEventListener('change', function () { var l = inVid.files; var arr = Array.prototype.slice.call(l); inVid.value = ''; addVideos(arr); }); inImg.addEventListener('change', function () { var f = inImg.files && inImg.files[0]; inImg.value = ''; if (f) { addImage(f); } }); inAud.addEventListener('change', function () { var f = inAud.files && inAud.files[0]; inAud.value = ''; if (f) { addAudio(f); } });
    [bRev, bFlipH, bFlipV, bRot, bMute, bOff].forEach(function (b) { b.type = 'button'; b.setAttribute('data-needs', '1'); });
    bRedoEdit.type = 'button'; bOff.setAttribute('data-ve', 'clip-disable'); bRev.setAttribute('data-ve', 'clip-reverse'); bFlipH.setAttribute('data-ve', 'clip-fliph'); bFlipV.setAttribute('data-ve', 'clip-flipv'); bRot.setAttribute('data-ve', 'clip-rot90'); bMute.setAttribute('data-ve', 'clip-mute');
    [bUndoEdit, bRedoEdit, bRev, bOff, bFlipH, bFlipV, bRot, bMute, bSplit, mkA, bMkA, mkB, bMkB, bCut, bAddVid, bAddImg, bAddAud, bAddBgm, selBgm, inVid, inImg, inAud, inBgm].forEach(function (n) { edBar.appendChild(n); });
    q = root.TwVideoJobs.create({ run: runJob, onChange: jobsChanged }); q.restore(project.jobs);
    box._ve = { attachCollab: attachCollab, detachCollab: detachCollab, shareDoc: shareDoc, project: project, say: msg, runOps: runOps, state: aiState, clips: function () { return clips; }, overlays: function () { return ovs; }, split: doSplit, removeRange: doRemoveRange, addVideos: addVideos, addImage: addImage, addAudio: addAudio, setTransition: setTransition, undoEdit: undoEdit, loadSrc: loadSrc, srcs: function () { return srcs; }, dubs: function () { return dubs; }, dubAudio: function (id) { return audios[id] && audios[id].el; }, queue: q, enqueueBurn: enqueueBurn, enqueueTranscribe: enqueueTranscribe, importText: importText, ask: submitAsk, applyAsk: applyAsk, addTtsDub: addTtsDub, cues: function () { return cues; }, addAt: addAt, edit: edit, video: null, setVideo: setVideo, tab: setTab, panel: function (hidden) { if (hidden !== undefined) { lay.panelHidden = !!hidden; applyPanel(); save(); } return !lay.panelHidden; },
      panelWidth: function (w) { if (w !== undefined) { lay.panelW = core.clampPanelWidth(w, box.clientWidth); applyPanel(); save(); } return lay.panelW; }, layout: function () { return lay; } };
    (o.container || root.document.body).appendChild(box);
    var FW = o.windowApi || root.FaWin || (typeof FaWin !== 'undefined' ? FaWin : null);   // desktop-app: the shared window shell (pop out / maximize / dock)
    if (FW && FW.decorate) { box._win = FW.decorate(box, { id: 'ev:' + (o.id || ''), title: T('影片逐字稿編輯器', 'Video transcript editor'), bar: bar, minW: 520, minH: 360 }); }
    else if (root.AiChatWindow) { root.AiChatWindow.attach(box, { key: 'edit-video/' + (o.id || ''), title: T('影片逐字稿編輯器', 'Video transcript editor'), bar: bar, body: body, minW: 420, minH: 300 }); }
    applyPanel(); renderObjs(); setTab(lay.tab);
    if (clips.length) { restorePlayer(); }
    else if (project.video && project.video.id) { setVideo({ id: project.video.id, name: project.video.name }).then(null, function () { stage.textContent = ''; stage.appendChild(el('div', 'tw-ve-empty', T('影片不在這個瀏覽器的檔案儲存裡了,請重新載入', 'The video is no longer in this browser\'s file storage; load it again'))); }); }
    return box;
  }
  root.TwVideoEditUI = { mount: mount };
}(typeof window !== 'undefined' ? window : globalThis));
