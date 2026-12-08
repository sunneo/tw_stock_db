/* 群組分散式檔案系統的傳輸介面（最小集合）。
 * DFS 只需要一個 transport 物件：
 *   transport.id                 本機節點代號（字串）
 *   transport.send(toId, msg)    送出一個可 JSON 序列化的物件；對方不在線就回傳被拒絕的 Promise
 *   transport.onMessage(fn)      註冊回呼 fn(fromId, msg)；DFS 只處理 msg.ns === 'dfs' 的訊息
 * 底層是 WebRTC、WebSocket 或別的，由連線層實作即可；這裡不依賴它。
 *
 * 本檔提供兩個東西：
 *   createLoopbackNetwork()  同一行程內的假通道（測試與本機多實例用；訊息會經過 JSON 來回，模擬真實線路）
 *   fromRoom(room, id)       把既有「房間」物件（rg_files.js 用的 room：send(to,type,body)、on('message', m)）包成 transport
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FaDfsTransport = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    function createLoopbackNetwork(opts) {
        opts = opts || {};
        const delayMs = Number(opts.delayMs) || 0;
        const eps = new Map(); // id → { up, handlers }

        function deliver(from, to, msg) {
            const src = eps.get(from);
            if (!src || !src.up) return Promise.reject(new Error('本機已離線：' + from));
            const dst = eps.get(to);
            if (!dst || !dst.up) return Promise.reject(new Error('節點不在線：' + to));
            const copy = JSON.parse(JSON.stringify(msg)); // 模擬線路：只能傳 JSON
            // delayMs＝0 用 setImmediate：Windows 的 setTimeout 最小粒度約 15 毫秒，會把每次往返拖慢十幾倍
            const later = (fn) => (delayMs > 0 ? setTimeout(fn, delayMs) : setImmediate(fn));
            return new Promise((resolve) => later(() => {
                for (const h of dst.handlers) { try { h(from, copy); } catch (_) { /* 單一處理器出錯不影響其他 */ } }
                resolve();
            }));
        }

        return {
            connect(id) {
                id = String(id);
                const ep = { up: true, handlers: [] };
                eps.set(id, ep);
                return {
                    id,
                    send: (to, msg) => deliver(id, String(to), msg),
                    onMessage: (fn) => { ep.handlers.push(fn); },
                };
            },
            disconnect(id) {
                const ep = eps.get(String(id));
                if (ep) ep.up = false;
                eps.delete(String(id));
            },
        };
    }

    // room 介面（與 rg_files.js 相同）：room.send(toId, type, body) 回傳 Promise；room.on('message', m) 的 m = { type, from, body }
    function fromRoom(room, id) {
        const myId = String(id || (room.self && room.self.nodeId));
        if (!myId || myId === 'undefined') throw new Error('fromRoom 需要本機節點代號');
        return {
            id: myId,
            send: (to, msg) => room.send(String(to), 'dfs', msg),
            onMessage: (fn) => room.on('message', (m) => {
                if (m && m.type === 'dfs' && m.body) fn(String(m.from), m.body);
            }),
        };
    }

    return { createLoopbackNetwork, fromRoom };
});
