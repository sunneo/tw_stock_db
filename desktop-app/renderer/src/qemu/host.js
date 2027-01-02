// QEMU 視窗的宿主：給外掛抄來的程式（ported/）它原本從聊天頁拿的東西，並接主行程 qemu-guest.js 的指令。
//   FaQemuHost.start(guest, args, restore)   備妥系統檔後開一台（同一台已在執行時只是多一個視窗）
//             .conf()  .mount('mount'|'umount', text) -> { ok, text }  .closing() -> { running, kept }  .leave()
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s), box = $('#prepare');
  const machine = () => { const m = window.__aiChatQemu && window.__aiChatQemu(); return m && m.state !== 'stopped' && m.state !== 'hibernated' ? m : null; };

  // ai_chat_terminal.js 給設定模組的那組函式，這裡也要用（關窗前在客體裡 sync）；所以這個檔排在它前面載入
  let api = {}; const conf = window.AiChatQemuConf, connect = conf.connect; conf.connect = (a) => { api = a; connect(a); };

  // 資料夾（File Access Point）：名稱找記錄、確認權限；瀏覽器要求先有點擊才給權限，所以先問
  window.AiChatApp = {
    resolveFapAccessPoint: async (name) => { const all = await window.AiChatFapStore.getAll(), low = String(name || '').toLowerCase(); return all.find((r) => r.id === name) || all.find((r) => String(r.label || '').toLowerCase() === low) || null; },
    checkFapPermission: async (rec, mode) => {
      if (await rec.handle.queryPermission({ mode }) === 'granted') return true; const ask = () => rec.handle.requestPermission({ mode }).then((s) => s === 'granted');
      try { return await ask(); } catch (_) { /* 沒有點擊 */ }
      return await window.AiChatDialog.confirm('要' + (mode === 'readwrite' ? '讀寫' : '讀取') + '資料夾「' + rec.label + '」，可以嗎？', { ok: '允許', cancel: '不要' }) ? ask().catch(() => false) : false;
    },
    loadFapList: () => {}
  };

  const mb = (n) => Math.round(n / 1048576) + ' MB', ready = {};
  // 系統檔：第一次用到才下載；主行程一行一行回報進度
  async function prepare(guest) {
    if (ready[guest]) return; const t = box.querySelector('.t'), d = box.querySelector('.d'), bar = box.querySelector('progress'), again = box.querySelector('button');
    for (;;) {
      let error = null; again.hidden = true; t.textContent = '準備系統檔…'; d.textContent = ''; bar.removeAttribute('value'); const show = setTimeout(() => { box.style.display = 'flex'; }, 300);
      try {
        const r = await fetch('/prepare?guest=' + guest), rd = r.body.pipeThrough(new TextDecoderStream()).getReader(); let rest = '', done = false; if (!r.ok) throw new Error('HTTP ' + r.status);
        for (let s; !(s = await rd.read()).done;) {
          const lines = (rest + s.value).split('\n'); rest = lines.pop();
          for (const l of lines) { const m = JSON.parse(l); if (m.error) throw new Error(m.error); if (m.ok) done = true; else if (m.total) { t.textContent = '下載系統檔（只有第一次）'; bar.value = m.done / m.total; d.textContent = mb(m.done) + '／' + mb(m.total); } }
        }
        if (!done) throw new Error('下載中斷');
      } catch (e) { error = e; } finally { clearTimeout(show); }
      if (!error) { box.style.display = 'none'; ready[guest] = true; return; }
      box.style.display = 'flex'; t.textContent = '系統檔準備失敗'; d.textContent = error.message; again.hidden = false; await new Promise((ok) => { again.onclick = ok; });
    }
  }

  let first = true;
  window.FaQemuHost = {
    start: async (guest, args, restore) => {
      if (first) { first = false; const moved = new URLSearchParams(location.search).get('moved'); if (moved) window.AiChatDialog.notify('連接埠 ' + moved + ' 被別的程式占用，這次改用別的：先前存的虛擬磁碟、休眠影像與授權的資料夾，要等它空出來才看得到。'); }
      await prepare(guest); return window.AiChatTerminal.handleQemuSlashCommand(window.jQuery('#machines'), guest, args || '', !!restore);
    },
    conf: () => { window.AiChatQemuConf.open('sum', (machine() || { views: [] }).views[0]); return true; },
    mount: (what, text) => window.AiChatQemuMount.command(machine(), what, text).then((t) => ({ ok: true, text: t }), (e) => ({ ok: false, text: String((e && e.message) || e) })),
    closing: () => { const m = machine(); return { running: !!m, kept: !!(m && m.disk) }; },
    leave: async () => { const m = machine(); if (!m) return; for (let i = 0; i < 20; i++) { try { await api.exec(m, 'sync', 15000); break; } catch (_) { await new Promise((ok) => setTimeout(ok, 100)); } } /* 指令剛結束、提示字元還沒出來時會被拒絕，所以重試；客體一直在跑別的程式就等於斷電，日誌會救回來 */ if (m.mounts) window.AiChatQemuMount.stop(m); if (m.disk) await m.disk.close(); await new Promise((ok) => setTimeout(ok, 300)); }
  };
})();
