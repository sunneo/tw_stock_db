(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./link_mux.js'));
    else root.FaReduceWire = factory(root.FaLinkMux);
})(typeof self !== 'undefined' ? self : this, function (M) {
    'use strict';
    // 梯度分層的線上格式（G1）：邊算邊送。每一層是一則 DATA 訊息（大宗串流），反向傳播算完該層就呼叫 pushLayer。
    //
    // 一則層訊息的負載（小端序）：
    //   u16 nameLen（0 ＝ 結束標記）| name（UTF-8）| u32 slice | u32 n（該切片序列數）
    //   | u8 dtype（0 ＝ f64、1 ＝ f32）| u32 count | count 個元素
    // 結束標記：nameLen＝0，之後的 slice／n 有效，表示這個切片的所有層都送完了。
    //
    // 同一切片的層在同一條大宗串流上依序送（FIFO），所以接收端不需要重排；不同切片可以交錯抵達，靠 merger 按切片序號合併。
    // dtype=f32 時線上只送一半位元組（有取捨：合併精度降到 f32；誤差門檻由呼叫端量測決定，不在這裡宣稱）。

    const DT = { F64: 0, F32: 1, Q8: 2 };
    // Q8：每 Q8_BLOCK 個元素一組，線上為 fp32 scale 陣列（每組一個）接著 int8 陣列。
    // 每組的 scale ＝ 該組最大絕對值 / 127；重建誤差約為該組最大值的 1/254 以內（實測梯度相對誤差約 0.7%）。
    const Q8_BLOCK = 128;

    function q8Bytes(count) { return Math.ceil(count / Q8_BLOCK) * 4 + count; }

    // 把 arr（數字陣列）壓成 Q8；回傳 Uint8Array（scale 區在前、int8 區在後）
    function q8Pack(arr) {
        const count = arr.length, nb = Math.ceil(count / Q8_BLOCK);
        const out = new Uint8Array(q8Bytes(count));
        const dv = new DataView(out.buffer);
        const qBase = nb * 4;
        for (let b = 0; b < nb; b++) {
            const lo = b * Q8_BLOCK, hi = Math.min(count, lo + Q8_BLOCK);
            let m = 0;
            for (let i = lo; i < hi; i++) { const a = Math.abs(arr[i]); if (a > m) m = a; }
            const scale = m / 127 || 1;
            dv.setFloat32(b * 4, scale, true);
            for (let i = lo; i < hi; i++) {
                let q = Math.round(arr[i] / scale);
                out[qBase + i] = (q > 127 ? 127 : q < -127 ? -127 : q) & 0xff;
            }
        }
        return out;
    }

    // 從 p（Uint8Array）的 offset 起，解出 count 個元素（回傳 Float64Array）
    function q8Unpack(p, offset, count) {
        const dv = new DataView(p.buffer, p.byteOffset + offset, q8Bytes(count));
        const nb = Math.ceil(count / Q8_BLOCK), qBase = nb * 4;
        const arr = new Float64Array(count);
        for (let b = 0; b < nb; b++) {
            const scale = dv.getFloat32(b * 4, true);
            const lo = b * Q8_BLOCK, hi = Math.min(count, lo + Q8_BLOCK);
            for (let i = lo; i < hi; i++) arr[i] = ((dv.getInt8(qBase + i)) * scale);
        }
        return arr;
    }

    function encodeLayer(name, slice, n, arr, dtype) {
        const nameBytes = M.utf8.toBytes(name);
        const head = 2 + nameBytes.length + 4 + 4 + 1 + 4;
        let body;
        if (dtype === DT.Q8) body = q8Pack(arr);
        else if (dtype === DT.F32) body = new Uint8Array(Float32Array.from(arr).buffer);   // 小端序整塊複製（run_group 只支援小端平台）
        else body = new Uint8Array(Float64Array.from(arr).buffer);
        const out = new Uint8Array(head + body.length);
        const dv = new DataView(out.buffer);
        let o = 0;
        dv.setUint16(o, nameBytes.length, true); o += 2;
        out.set(nameBytes, o); o += nameBytes.length;
        dv.setUint32(o, slice, true); o += 4;
        dv.setUint32(o, n, true); o += 4;
        out[o] = dtype; o += 1;
        dv.setUint32(o, arr.length, true); o += 4;
        out.set(body, o);
        return out;
    }

    function encodeEnd(slice, n) {
        const out = new Uint8Array(2 + 4 + 4);
        const dv = new DataView(out.buffer);
        dv.setUint16(0, 0, true);
        dv.setUint32(2, slice, true);
        dv.setUint32(6, n, true);
        return out;
    }

    function decodeLayer(p) {
        const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
        let o = 0;
        const nameLen = dv.getUint16(o, true); o += 2;
        if (nameLen === 0) {
            return { end: true, slice: dv.getUint32(2, true), n: dv.getUint32(6, true) };
        }
        const name = M.utf8.fromBytes(p.subarray(o, o + nameLen)); o += nameLen;
        const slice = dv.getUint32(o, true); o += 4;
        const n = dv.getUint32(o, true); o += 4;
        const dtype = p[o]; o += 1;
        const count = dv.getUint32(o, true); o += 4;
        let arr;
        if (dtype === DT.Q8) arr = q8Unpack(p, o, count);
        else if (dtype === DT.F32) arr = Float64Array.from(new Float32Array(p.buffer.slice(p.byteOffset + o, p.byteOffset + o + count * 4)));
        else if (dtype === DT.F64) arr = new Float64Array(p.buffer.slice(p.byteOffset + o, p.byteOffset + o + count * 8));
        else throw new Error('未知的層資料型別：' + dtype);
        return { end: false, name, slice, n, arr, dtype };
    }

    // 送端：pushLayer(name, arr) 每算完一層就呼叫；finish() 送結束標記。回傳的 Promise 在該層最後一框離開傳輸層時解析。
    function createLayerSender(opts) {
        const { mux, wclass, rid, slice, n } = opts;
        const dtype = opts.dtype === 'q8' ? DT.Q8 : opts.dtype === 'f32' ? DT.F32 : DT.F64;
        let bytes = 0;
        return {
            pushLayer(name, arr) {
                const payload = encodeLayer(name, slice, n, arr, dtype);
                bytes += payload.length;
                return mux.push(wclass, rid, payload, M.STREAM.BULK);
            },
            finish() {
                const payload = encodeEnd(slice, n);
                bytes += payload.length;
                return mux.push(wclass, rid, payload, M.STREAM.BULK);
            },
            payloadBytes() { return bytes; },
        };
    }

    // 收端：把層訊息轉給 merger。rid → 切片資訊的對應由呼叫端給（key 是 rid）。
    // resolveSlice(rid) → merger 物件（或 undefined：不屬於這次工作，忽略）。
    function attachLayerReceiver(mux, wclass, resolveMerger, onEnd) {
        mux.onData(wclass, (msg) => {
            const m = resolveMerger(msg.rid);
            if (!m) return;
            const d = decodeLayer(msg.payload);
            if (d.end) { if (onEnd) onEnd(msg.rid, d.slice, d.n); return; }
            m.pushLayer(d.slice, d.name, d.arr);
        });
    }

    return { DT, Q8_BLOCK, q8Pack, q8Unpack, encodeLayer, decodeLayer, encodeEnd, createLayerSender, attachLayerReceiver };
});
