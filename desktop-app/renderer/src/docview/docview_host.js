// docview_host.js — 文件檢視器的瀏覽器端轉接（只在瀏覽器執行；node 測試不載入這支）。
// 提供 window.FaDocView：
//   readPages(blob, filename, JSZip, mime) → Promise<{ kind:'pptx'|'docx', pages, warnings }>   頁面模型（唯讀）
//   pageSvg(page) → SVG 字串
//   pageTexts(page) → [{ text, x, y, w, h, base, size, font, color, b, i, item }]   每段文字的實際座標（pt，原點左上）
//   pagePng(page, scale) → Promise<Blob>   把一頁轉成 PNG（scale 1 = 1pt 一像素；預設 2）
//   openViewer(blob, filename, { loadJSZip }) → 跳出唯讀檢視視窗（上一頁／下一頁、縮放、存成 PNG）。不修改檔案。
// 讀檔用 JSZip（助理本身已有 _ensureJSZipLoaded），由呼叫端用 loadJSZip 傳進來。
(function (root, factory) {
  root.FaDocView = factory(root.FaDocCore, root.FaDocPptx, root.FaDocDocx);
}(typeof self !== 'undefined' ? self : this, function (C, P, D) {
  'use strict';

  function kindOf(name, mime) {
    var n = String(name || ''), m = String(mime || '');
    if (/\.pptx$/i.test(n) || /presentationml/.test(m)) return 'pptx';
    if (/\.docx$/i.test(n) || /wordprocessingml/.test(m)) return 'docx';
    return null;
  }

  // JSZip → 讀取器介面 { text(path), b64(path) }
  async function zipAdapter(blob, JSZipCtor) {
    var z = await JSZipCtor.loadAsync(blob);
    return {
      text: async function (p) { var f = z.file(p); return f ? await f.async('string') : null; },
      b64: async function (p) { var f = z.file(p); return f ? await f.async('base64') : null; }
    };
  }

  async function readPages(blob, filename, JSZipCtor, mime) {
    var kind = kindOf(filename, mime || (blob && blob.type));
    if (!kind) throw new Error('這不是 pptx 或 docx（' + (filename || '未命名') + '）');
    var zip = await zipAdapter(blob, JSZipCtor);
    var r = kind === 'pptx' ? await P.readPptx(zip) : await D.readDocx(zip);
    return { kind: kind, pages: r.pages, warnings: r.warnings || [] };
  }

  function pageSvg(page) { return C.pageSvg(page); }
  function pageTexts(page) { return C.pageTexts(page); }

  function loadImage(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('頁面無法光柵化（SVG 載入失敗）')); };
      img.src = url;
    });
  }

  async function pagePng(page, scale) {
    var s = scale || 2;
    var svg = C.pageSvg(page);
    var url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    try {
      var img = await loadImage(url);
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(page.w * s);
      canvas.height = Math.round(page.h * s);
      var ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return await new Promise(function (resolve, reject) {
        canvas.toBlob(function (b) { if (b) resolve(b); else reject(new Error('PNG 編碼失敗')); }, 'image/png');
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // ───── 檢視視窗（唯讀，不寫回檔案） ─────
  function el(tag, css, text) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function btn(label, css) {
    var b = el('button', 'border:none; padding:4px 12px; border-radius:6px; background:#555; color:#fff; cursor:pointer; font-size:13px;' + (css || ''), label);
    b.type = 'button';
    return b;
  }

  async function openViewer(blob, filename, opts) {
    opts = opts || {};
    var overlay = el('div', 'position:fixed; inset:0; z-index:2147483000; background:rgba(0,0,0,0.7); display:flex; align-items:center; justify-content:center; padding:24px; box-sizing:border-box;');
    var box = el('div', 'background:#3a3a3a; border-radius:10px; width:min(960px,96vw); height:min(92vh,1200px); display:flex; flex-direction:column; overflow:hidden; box-shadow:0 8px 40px rgba(0,0,0,0.5);');
    var head = el('div', 'display:flex; align-items:center; justify-content:space-between; padding:8px 14px; background:#222; flex:none;');
    var title = el('div', 'color:#fff; font-size:13px; font-weight:bold; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;', '🔍 ' + (filename || '文件'));
    var close = el('button', 'border:none; background:transparent; color:#fff; font-size:18px; cursor:pointer; line-height:1;', '✕');
    close.type = 'button';
    head.appendChild(title); head.appendChild(close);
    var note = el('div', 'color:#ffd27a; font-size:12px; padding:4px 14px; display:none; background:#2b2b2b;');
    var body = el('div', 'flex:1; overflow:auto; display:flex; flex-direction:column; align-items:center; padding:16px; gap:12px;');
    body.appendChild(el('div', 'color:#ccc; font-size:13px;', '載入中…'));
    var foot = el('div', 'display:flex; align-items:center; justify-content:center; gap:10px; padding:8px; background:#222; flex:none; flex-wrap:wrap;');
    var prev = btn('◀ 上一頁'), next = btn('下一頁 ▶');
    var info = el('span', 'color:#fff; font-size:13px; min-width:90px; text-align:center;', '-');
    var zout = btn('－'), zin = btn('＋');
    var zinfo = el('span', 'color:#fff; font-size:13px; min-width:44px; text-align:center;', '100%');
    var png = btn('存成 PNG');
    foot.appendChild(prev); foot.appendChild(info); foot.appendChild(next);
    foot.appendChild(el('span', 'width:1px; height:20px; background:#555; margin:0 4px;'));
    foot.appendChild(zout); foot.appendChild(zinfo); foot.appendChild(zin);
    foot.appendChild(el('span', 'width:1px; height:20px; background:#555; margin:0 4px;'));
    foot.appendChild(png);
    box.appendChild(head); box.appendChild(note); box.appendChild(body); box.appendChild(foot);
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    var state = { doc: null, index: 0, zoom: 1 };
    function onKey(ev) {
      if (ev.key === 'Escape') close_();
      else if (ev.key === 'ArrowRight' || ev.key === 'PageDown') go(1);
      else if (ev.key === 'ArrowLeft' || ev.key === 'PageUp') go(-1);
    }
    function close_() { overlay.remove(); document.removeEventListener('keydown', onKey); }
    close.addEventListener('click', close_);
    overlay.addEventListener('click', function (ev) { if (ev.target === overlay) close_(); });
    document.addEventListener('keydown', onKey);

    function render() {
      var pages = state.doc.pages;
      info.textContent = pages.length ? (state.index + 1) + ' / ' + pages.length : '0 頁';
      zinfo.textContent = Math.round(state.zoom * 100) + '%';
      prev.disabled = state.index <= 0; next.disabled = state.index >= pages.length - 1;
      body.innerHTML = '';
      if (!pages.length) { body.appendChild(el('div', 'color:#ccc; font-size:13px;', '這個檔案沒有頁面')); return; }
      var wrap = el('div', 'background:#fff; width:' + Math.round(pages[state.index].w * 1.333 * state.zoom) + 'px; max-width:none; box-shadow:0 2px 12px rgba(0,0,0,0.4);');
      wrap.innerHTML = C.pageSvg(pages[state.index]);
      var svg = wrap.querySelector('svg');
      if (svg) { svg.style.width = '100%'; svg.style.height = 'auto'; svg.style.display = 'block'; }
      body.appendChild(wrap);
    }
    function go(d) {
      if (!state.doc) return;
      var n = Math.min(state.doc.pages.length - 1, Math.max(0, state.index + d));
      if (n !== state.index) { state.index = n; render(); body.scrollTop = 0; }
    }
    prev.addEventListener('click', function () { go(-1); });
    next.addEventListener('click', function () { go(1); });
    zin.addEventListener('click', function () { state.zoom = Math.min(3, state.zoom + 0.25); render(); });
    zout.addEventListener('click', function () { state.zoom = Math.max(0.5, state.zoom - 0.25); render(); });
    png.addEventListener('click', async function () {
      try {
        var b = await pagePng(state.doc.pages[state.index], 2);
        var a = el('a'); a.href = URL.createObjectURL(b);
        a.download = String(filename || 'page').replace(/\.[^.]+$/, '') + '-p' + (state.index + 1) + '.png';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
      } catch (e) { note.style.display = 'block'; note.textContent = '存成 PNG 失敗：' + String((e && e.message) || e); }
    });

    try {
      var JSZipCtor = opts.loadJSZip ? await opts.loadJSZip() : root_JSZip();
      if (!JSZipCtor) throw new Error('JSZip 沒有載入，無法讀取 pptx／docx（它是 zip 檔）');
      state.doc = await readPages(blob, filename, JSZipCtor, blob && blob.type);
      if (state.doc.warnings.length) {
        var uniq = state.doc.warnings.filter(function (x, i, a) { return a.indexOf(x) === i; });
        note.style.display = 'block';
        note.textContent = '未完整呈現：' + uniq.join('；');
      }
      render();
    } catch (e) {
      body.innerHTML = '';
      body.appendChild(el('div', 'color:#ffb3b3; font-size:13px; white-space:pre-wrap;', '讀取失敗：' + String((e && e.message) || e)));
    }
    return { close: close_ };
  }

  function root_JSZip() { return (typeof window !== 'undefined' && window.JSZip) || null; }

  return {
    readPages: readPages,
    pageSvg: pageSvg,
    pageTexts: pageTexts,
    pagePng: pagePng,
    openViewer: openViewer,
    kindOf: kindOf,
  };
}));
