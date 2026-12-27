/* /media-presentation-live 主機轉接層:註冊斜線指令,開直播講解覆蓋層(FaDeckLive.mount)。
 * generate 骨架:之後接 media-presentation 代理人(search/find_photo/generate_image/render_chart)即時查證與生圖;
 * 目前先用本機 planNext 臨陣磨槍,查證/貼上素材由畫面輸入插入。設計見 DESIGN.media-presentation-live.md。 */
(function () {
    'use strict';
    if (typeof FaEditHost === 'undefined' || typeof FaDeckLive === 'undefined') return;
    const H = FaEditHost, M = H.methods;
    M._registerLiveDeckCommands = function () {
        const self0 = this;
        this.register_slash_command('/media-presentation-live', '[主題/手稿,例如:用直播的方式講解本週測試狀況]',
            '直播講解(新聞播報員版):AI 當主播/老師即時生成投影片與講稿,邊講邊查最新消息、生成圖片/SVG、想下一張;可選虛擬 avatar 播報(嘴型跟 TTS 同步),版面有主播桌+子母畫面、氣象伸展台、虛擬螢幕互動;投影筆 highlight 重點,查到的消息與貼上的素材即時插入下一張;按停止=進入結尾。例:/media-presentation-live 氣象新聞、/media-presentation-live 財經新聞、/media-presentation-live 本週週報測試狀況、/media-presentation-live Happy New Year。',
            async (argsText, run) => {
                const r = run || self0, a = String(argsText || '').trim();
                r.messages.push({ role: 'user', content: '/media-presentation-live' + (a ? ' ' + a : '') });
                const old = document.getElementById('fa-deck-live-overlay'); if (old) old.remove();
                const ov = document.createElement('div'); ov.id = 'fa-deck-live-overlay';
                ov.style.cssText = 'position:fixed;inset:4% 6%;z-index:9999;background:#0b1020;border-radius:14px;box-shadow:0 12px 48px rgba(0,0,0,.5);padding:10px;overflow:auto';
                const close = document.createElement('button'); close.textContent = '✕ 關閉直播';
                close.style.cssText = 'float:right;background:#c0392b;color:#fff;border:0;border-radius:6px;padding:6px 10px;cursor:pointer';
                close.onclick = () => { if (window.speechSynthesis) speechSynthesis.cancel(); ov.remove(); };
                ov.appendChild(close);
                const box = document.createElement('div'); ov.appendChild(box);
                document.body.appendChild(ov);
                const live = FaDeckLive.mount(box, { topic: a || '今日新聞' });
                await live.next();
                try { r._persistChatHistory(); r._renderMessageHistory(); } catch (_) { /* */ }
            });
    };
    const prevRegister = M._registerEditCommands;
    M._registerEditCommands = function () { if (prevRegister) prevRegister.call(this); this._registerLiveDeckCommands(); };
})();
