(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FaLinkFake = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    // 假傳輸（G1 測試用）：記憶體內的一對端點，帶假延遲與假頻寬。
    //   latencyMs：單向延遲（送達時間＝送出時間＋延遲）
    //   bytesPerMs：送出速率（Infinity ＝ 不限速）；write() 在位元組「離開網卡」時解析，像真實 socket 的背壓
    // 送達順序與寫入順序相同（每端一條佇列、單一計時器），不靠 setTimeout 的同毫秒順序。

    function makeEnd(cfg) {
        const end = {
            peer: null, cb: null, closed: false, sentBytes: 0, free: 0, inq: [], armed: false,
            write(u8) {
                if (end.closed) return Promise.reject(new Error('假傳輸已關閉'));
                const copy = new Uint8Array(u8);      // 送出後呼叫端可重用緩衝
                const now = performance.now();
                const start = Math.max(now, end.free);
                const txMs = cfg.bytesPerMs === Infinity ? 0 : copy.length / cfg.bytesPerMs;
                end.free = start + txMs;
                end.sentBytes += copy.length;
                end.peer._enqueue(copy, end.free + cfg.latencyMs);
                return new Promise((res) => setTimeout(res, Math.max(0, end.free - now)));
            },
            onData(cb) { end.cb = cb; if (end.inq.length) end._arm(); },
            close() { end.closed = true; },
            _enqueue(u8, at) { end.inq.push({ u8, at }); end._arm(); },
            _arm() {
                if (end.armed || end.inq.length === 0 || !end.cb) return;
                end.armed = true;
                const head = end.inq[0];
                setTimeout(function fire() {
                    end.armed = false;
                    const now = performance.now();
                    while (end.inq.length && end.inq[0].at <= now + 0.0001 && end.cb) {
                        const it = end.inq.shift();
                        end.cb(it.u8);
                    }
                    end._arm();
                }, Math.max(0, head.at - performance.now()));
            },
        };
        return end;
    }

    function createFakePair(opts) {
        const cfg = Object.assign({ latencyMs: 0, bytesPerMs: Infinity }, opts || {});
        const a = makeEnd(cfg), b = makeEnd(cfg);
        a.peer = b; b.peer = a;
        return [a, b];
    }

    return { createFakePair };
});
