(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FaLinkFrame = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    // 群組節點連線的二進位封包（G1）。純編解碼，不碰傳輸層。
    //
    // 封包＝14 位元組表頭（小端序）＋ 負載：
    //   u8  version   （= 1）
    //   u8  kind      （REQ=0 請求、RES=1 回應、DATA=2 資料推送，例如梯度分層）
    //   u8  wclass    （CTRL=0、TRAIN=1 訓練、SERVE=2 服務；訓練與服務可同時跑）
    //   u8  stream    （CONTROL=0 控制、SYNC=1 同步小封包、BULK=2 大宗區塊）
    //   u8  flags     （FIN=1 這則訊息的最後一框；ERR=2 回應為錯誤）
    //   u8  reserved  （0）
    //   u32 rid       （請求代號；推送類訊息用所屬的請求代號）
    //   u32 len       （負載位元組數）
    //
    // 一則訊息可以切成多框（見 link_mux.js）；同一串流內的框依序到達，所以接收端只靠 (stream, wclass, kind, rid) 重組。
    const VERSION = 1;
    const HEADER = 14;
    const KIND = { REQ: 0, RES: 1, DATA: 2 };
    const WCLASS = { CTRL: 0, TRAIN: 1, SERVE: 2 };
    const STREAM = { CONTROL: 0, SYNC: 1, BULK: 2 };
    const FLAG = { FIN: 1, ERR: 2 };
    const MAX_LEN = 0x7fffffff;

    function encodeFrame(h, payload) {
        const len = payload ? payload.length : 0;
        if (len > MAX_LEN) throw new Error('封包負載過大');
        const out = new Uint8Array(HEADER + len);
        const dv = new DataView(out.buffer);
        out[0] = VERSION;
        out[1] = h.kind;
        out[2] = h.wclass;
        out[3] = h.stream;
        out[4] = h.flags | 0;
        out[5] = 0;
        dv.setUint32(6, h.rid >>> 0, true);
        dv.setUint32(10, len, true);
        if (len) out.set(payload, HEADER);
        return out;
    }

    function parseHeader(hdr) {
        const dv = new DataView(hdr.buffer, hdr.byteOffset, HEADER);
        if (hdr[0] !== VERSION) throw new Error('封包版本不符：' + hdr[0]);
        if (hdr[1] > KIND.DATA) throw new Error('未知的封包種類：' + hdr[1]);
        if (hdr[2] > WCLASS.SERVE) throw new Error('未知的工作類別：' + hdr[2]);
        if (hdr[3] > STREAM.BULK) throw new Error('未知的串流：' + hdr[3]);
        return {
            kind: hdr[1], wclass: hdr[2], stream: hdr[3], flags: hdr[4],
            rid: dv.getUint32(6, true), len: dv.getUint32(10, true),
        };
    }

    // 增量解碼：傳輸層給多少位元組都可以（切在表頭中間、負載中間都行）。
    // 內部用區塊佇列，不反覆拼接整個緩衝區（大宗負載時避免 O(n²) 複製）。
    class FrameDecoder {
        constructor() { this.q = []; this.qlen = 0; this.hdr = null; }
        _take(n) {
            const out = new Uint8Array(n);
            let o = 0;
            while (o < n) {
                const c = this.q[0];
                const k = Math.min(c.length, n - o);
                out.set(c.subarray(0, k), o);
                o += k;
                if (k === c.length) this.q.shift(); else this.q[0] = c.subarray(k);
            }
            this.qlen -= n;
            return out;
        }
        // 回傳這次能完整解出的封包陣列：[{ h, payload }]
        push(chunk) {
            if (!chunk || chunk.length === 0) return [];
            this.q.push(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
            this.qlen += chunk.length;
            const out = [];
            for (;;) {
                if (!this.hdr) {
                    if (this.qlen < HEADER) break;
                    this.hdr = parseHeader(this._take(HEADER));
                }
                if (this.qlen < this.hdr.len) break;
                const payload = this._take(this.hdr.len);
                out.push({ h: this.hdr, payload });
                this.hdr = null;
            }
            return out;
        }
        pending() { return this.qlen; }
    }

    return { VERSION, HEADER, KIND, WCLASS, STREAM, FLAG, encodeFrame, parseHeader, FrameDecoder };
});
