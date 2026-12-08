/* 群組分散式檔案系統接上多工連線（link_mux.js）。
 * DFS 的 transport 介面（id／send(to,msg)／onMessage）在這裡實作：每個對端一條 mux 連線。
 *  - 訊息含區塊位元組（put 的 data、get 的回覆 data）→ 走大宗串流（BULK，切框、排程在控制與同步之後）；
 *    其餘（清單、查詢、錯誤、同步）→ 控制串流（CONTROL，永遠先送）。
 *  - 訊息本體是 JSON；區塊的 base64 在線路上換成二進位（節點層仍看到 base64，不用改 dfs_node.js）。
 *  - 對端身分：連線建立時用 hello 交換代號（connectPeer），不靠外部傳入。
 * 本檔只用 link_mux.js 與 link_frame.js 的公開介面；不改它們。 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./dfs_util.js'), require('./link_mux.js'), require('./link_frame.js'));
    else root.FaDfsLink = factory(root.FaDfsUtil, root.FaLinkMux, root.FaLinkFrame);
})(typeof self !== 'undefined' ? self : this, function (U, MX, F) {
    'use strict';
    const WCLASS = F.WCLASS.TRAIN;    // DFS 訊息的工作類別（hello 用 CTRL）
    const { STREAM } = F;
    const HELLO_WCLASS = F.WCLASS.CTRL;

    function encodeMsg(msg) {
        let obj = msg, bin = null;
        if (typeof msg.data === 'string') {
            bin = U.fromB64(msg.data);
            obj = Object.assign({}, msg);
            delete obj.data;
            obj.__bin = bin.length;
        }
        const json = MX.utf8.toBytes(JSON.stringify(obj));
        const out = new Uint8Array(4 + json.length + (bin ? bin.length : 0));
        new DataView(out.buffer).setUint32(0, json.length, true);
        out.set(json, 4);
        if (bin) out.set(bin, 4 + json.length);
        return { bytes: out, stream: bin ? STREAM.BULK : STREAM.CONTROL };
    }

    function decodeMsg(u8) {
        if (u8.length < 4) throw new U.DfsError('BAD_FRAME', '訊息太短');
        const jl = new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(0, true);
        if (4 + jl > u8.length) throw new U.DfsError('BAD_FRAME', '訊息長度不對');
        const obj = JSON.parse(MX.utf8.fromBytes(u8.subarray(4, 4 + jl)));
        if (obj.__bin !== undefined) {
            const bin = u8.subarray(4 + jl);
            if (bin.length !== obj.__bin) throw new U.DfsError('BAD_FRAME', '區塊長度不對');
            delete obj.__bin;
            obj.data = U.toB64(bin);
        }
        return obj;
    }

    function parseHello(u8) {
        const o = JSON.parse(MX.utf8.fromBytes(u8));
        if (!o || typeof o.id !== 'string' || !o.id) throw new U.DfsError('BAD_HELLO', '對端沒有給代號');
        return o.id;
    }

    // 建立一個 DFS 連線層。opts: { selfId, wclass? }
    function createDfsLink(opts) {
        opts = opts || {};
        if (!opts.selfId) throw new U.DfsError('CONFIG', '需要 selfId');
        const selfId = String(opts.selfId);
        const wclass = opts.wclass === undefined ? WCLASS : opts.wclass;
        const muxes = new Map();          // 對端代號 → mux
        const wired = new WeakSet();      // 已掛上接收監聽的 mux（每條 mux 只能掛一次）
        const handlers = [];
        let rid = 1;

        const transport = {
            id: selfId,
            send(to, msg) {
                const m = muxes.get(String(to));
                if (!m) return Promise.reject(new U.DfsError('UNREACHABLE', '沒有連到 ' + to));
                const enc = encodeMsg(msg);
                const r = rid; rid = (rid % 0xfffffffe) + 1;
                return m.push(wclass, r, enc.bytes, enc.stream);
            },
            onMessage(fn) { handlers.push(fn); },
        };

        return {
            transport,
            // 把一條 mux 綁到對端代號上（connectPeer 會替你呼叫）
            attach(peerId, mux) {
                peerId = String(peerId);
                if (wired.has(mux)) throw new U.DfsError('CONFIG', '這條連線已經掛過');
                wired.add(mux);
                muxes.set(peerId, mux);
                mux.onData(wclass, (m) => {
                    if (muxes.get(peerId) !== mux) return; // 已經 detach
                    let msg;
                    try { msg = decodeMsg(m.payload); } catch (_) { return; }
                    for (const h of handlers) { try { h(peerId, msg); } catch (_) { /* 單一處理器出錯不影響其他 */ } }
                });
            },
            detach(peerId) { muxes.delete(String(peerId)); },
            peers() { return [...muxes.keys()]; },
        };
    }

    // 雙方各自呼叫一次：交換代號。成功時 link 已 attach，並 resolve 對端代號。
    // onPeer(peerId) 在收到對端代號的當下呼叫（在回覆對方之前），讓成員表先登記，避免對方馬上送 sync 時被拒。
    function connectPeer(mux, link, selfId, onPeer) {
        const hello = MX.utf8.toBytes(JSON.stringify({ hello: 1, id: String(selfId) }));
        let peer = null;
        const wire = (other) => {
            if (other === String(selfId)) throw new U.DfsError('CONFIG', '對端代號與本機相同');
            if (peer !== null) { if (peer !== other) throw new U.DfsError('CONFIG', '對端代號改變'); return; }
            peer = other;
            link.attach(other, mux);
            if (onPeer) onPeer(other);
        };
        mux.handle(HELLO_WCLASS, (msg) => { wire(parseHello(msg.payload)); return hello; });
        return mux.request(HELLO_WCLASS, hello, STREAM.CONTROL).then((payload) => { wire(parseHello(payload)); return peer; });
    }

    return { createDfsLink, connectPeer, encodeMsg, decodeMsg };
});
