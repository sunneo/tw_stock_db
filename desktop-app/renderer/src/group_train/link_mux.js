(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./link_frame.js'));
    else root.FaLinkMux = factory(root.FaLinkFrame);
})(typeof self !== 'undefined' ? self : this, function (F) {
    'use strict';
    // 多工雙向連線（G1）：在一條位元組傳輸上跑請求／回應與資料推送。傳輸層只需要：
    //   transport.write(Uint8Array) → Promise<void>   （資料已交給底層；兩端各自獨立）
    //   transport.onData(cb(Uint8Array))              （位元組依序到達，切法任意）
    //   transport.close()
    // 這樣之後換成瀏覽器的資料通道，只要換傳輸層，這裡不動。
    //
    // 排程（每送出一框前決定）：
    //   1. 控制串流永遠先送；2. 同步串流（小封包）其次；3. 大宗串流（區塊）最後。
    //   大宗訊息切成小框（bulk 預設 16 KB），所以同步封包最多等一框，不會被整則大宗卡住。
    //   在途位元組上限 window：超過就等底層寫完才送下一框，決定權留給排程器（優先序才有效）。
    // 背壓：每條串流的待送位元組有上限（maxQueued）；超過時 send() 的呼叫者等到佇列降下來才返回。
    //
    // 接收：框依 (stream, wclass, kind, rid) 重組成訊息；訊息完成（FIN）才派送。
    //   REQ → 交給 handle(wclass, fn) 註冊的處理函式，回傳值成為 RES。
    //   RES → 解開 request() 的等待。
    //   DATA → 交給 onData(wclass, fn) 的監聽者（梯度分層等推送）。

    const { KIND, WCLASS, STREAM, FLAG, encodeFrame, FrameDecoder } = F;
    const enc = (typeof TextEncoder !== 'undefined') ? new TextEncoder() : null;
    const dec = (typeof TextDecoder !== 'undefined') ? new TextDecoder() : null;
    const toBytes = (s) => enc ? enc.encode(s) : Uint8Array.from(Buffer.from(s, 'utf8'));
    const fromBytes = (u8) => dec ? dec.decode(u8) : Buffer.from(u8).toString('utf8');
    const DEFAULTS = {
        window: 64 * 1024,                                       // 在途位元組上限
        chunk: { [STREAM.CONTROL]: 64 * 1024, [STREAM.SYNC]: 64 * 1024, [STREAM.BULK]: 16 * 1024 },
        maxQueued: { [STREAM.CONTROL]: 1 << 20, [STREAM.SYNC]: 4 << 20, [STREAM.BULK]: 8 << 20 },
    };

    function concat(chunks, len) {
        if (chunks.length === 1) return chunks[0];
        const out = new Uint8Array(len);
        let o = 0;
        for (const c of chunks) { out.set(c, o); o += c.length; }
        return out;
    }

    function createMux(opts) {
        const o = Object.assign({}, DEFAULTS, opts || {});
        if (!o.transport) throw new Error('需要 transport');
        const tr = o.transport;
        const queues = [0, 1, 2].map(() => ({ frames: [], bytes: 0, waiters: [], limit: Infinity, chain: Promise.resolve() }));
        const stats = { txBytes: 0, rxBytes: 0, txFrames: 0, rxFrames: 0, txMsgs: 0, rxMsgs: 0, maxQueued: [0, 0, 0] };
        let inflight = 0, closed = false, nextRid = 1;
        const handlers = new Map();          // wclass → fn(msg) → Promise<Uint8Array> | Uint8Array
        const dataListeners = new Map();     // wclass → [fn(msg)]
        const pendingReq = new Map();        // rid → { resolve, reject }
        const reasm = new Map();             // key → { chunks, len, err }
        const decoder = new FrameDecoder();
        const fail = (err) => {
            if (closed) return;
            closed = true;
            for (const p of pendingReq.values()) p.reject(err);
            pendingReq.clear();
            // 放掉在背壓中等待的呼叫者（它們醒來後會看到 closed 而丟出錯誤）
            for (const q of queues) { q.limit = Infinity; while (q.waiters.length) q.waiters.shift()(); }
        };

        function pickQueue() {
            for (let s = 0; s < 3; s++) if (queues[s].frames.length) return queues[s];
            return null;
        }

        function pump() {
            while (!closed && inflight < o.window) {
                const q = pickQueue();
                if (!q) break;
                const f = q.frames.shift();
                q.bytes -= f.bytes.length;
                wake(q);
                inflight += f.bytes.length;
                stats.txFrames++; stats.txBytes += f.bytes.length;
                let p;
                try { p = Promise.resolve(tr.write(f.bytes)); } catch (e) { p = Promise.reject(e); }
                p.then(() => {
                    inflight -= f.bytes.length;
                    if (f.last) f.resolve();
                    pump();
                }, (err) => {
                    inflight -= f.bytes.length;
                    if (f.last) f.reject(err);
                    fail(err);
                });
            }
        }

        function wake(q) {
            while (q.waiters.length && q.bytes < q.limit) q.waiters.shift()();
        }

        // 把一則訊息切框、排進對應串流。背壓：每框入列前，若該串流待送位元組已達上限，呼叫者等到降下來為止。
        // 同一串流的訊息入列序列化（chain），確保同一則訊息的框在串流上連續，接收端才能靠 FIN 重組。
        // 傳輸（不是入列）才受排程與優先序影響；入列等待不阻擋其他串流。
        function enqueueMessage(q, stream, m) {
            const payload = m.payload || new Uint8Array(0);
            const chunk = o.chunk[stream];
            const nFrames = Math.max(1, Math.ceil(payload.length / chunk));
            let lastP = null;
            const addFrame = (i) => {
                const off = i * chunk;
                const part = payload.subarray(off, Math.min(payload.length, off + chunk));
                const last = i === nFrames - 1;
                const flags = (last ? FLAG.FIN : 0) | (m.err ? FLAG.ERR : 0);
                const bytes = encodeFrame({ kind: m.kind, wclass: m.wclass, stream, flags, rid: m.rid }, part);
                const f = { bytes, last, resolve: null, reject: null };
                if (last) lastP = new Promise((res, rej) => { f.resolve = res; f.reject = rej; });
                q.frames.push(f);
                q.bytes += bytes.length;
                if (q.bytes > stats.maxQueued[stream]) stats.maxQueued[stream] = q.bytes;
                pump();
            };
            return (async () => {
                for (let i = 0; i < nFrames; i++) {
                    while (q.bytes >= q.limit && q.bytes > 0) {
                        await new Promise((res) => q.waiters.push(res));
                        if (closed) throw new Error('連線已關閉');
                    }
                    addFrame(i);
                }
                stats.txMsgs++;
                // 包一層物件：避免 async 回傳的 Promise 被鏈條等待（否則入列要等傳輸完才開始下一則）
                return { lastP };
            })();
        }

        function sendMessage(m) {
            if (closed) return Promise.reject(new Error('連線已關閉'));
            const stream = m.stream === undefined ? STREAM.SYNC : m.stream;
            const q = queues[stream];
            q.limit = o.maxQueued[stream];
            const job = q.chain.then(() => enqueueMessage(q, stream, m));
            q.chain = job.then(() => {}, () => {});
            return job.then((r) => r.lastP);   // 最後一框離開傳輸層才解析
        }

        function dispatch(msg) {
            stats.rxMsgs++;
            if (msg.kind === KIND.REQ) {
                const fn = handlers.get(msg.wclass);
                const reply = (payload, err) => sendMessage({ wclass: msg.wclass, stream: msg.stream, kind: KIND.RES, rid: msg.rid, payload, err }).catch(() => {});
                if (!fn) { reply(toBytes('沒有處理函式：工作類別 ' + msg.wclass), true); return; }
                Promise.resolve().then(() => fn(msg)).then(
                    (out) => reply(out instanceof Uint8Array ? out : new Uint8Array(0), false),
                    (e) => reply(toBytes(String(e && e.message ? e.message : e)), true));
            } else if (msg.kind === KIND.RES) {
                const p = pendingReq.get(msg.rid);
                if (!p) return;
                pendingReq.delete(msg.rid);
                if (msg.err) p.reject(new Error(fromBytes(msg.payload))); else p.resolve(msg.payload);
            } else if (msg.kind === KIND.DATA) {
                const ls = dataListeners.get(msg.wclass);
                if (ls) for (const fn of ls) fn(msg);
            }
        }

        tr.onData((chunk) => {
            stats.rxBytes += chunk.length;
            for (const { h, payload } of decoder.push(chunk)) {
                stats.rxFrames++;
                const key = h.stream + ':' + h.wclass + ':' + h.kind + ':' + h.rid;
                let r = reasm.get(key);
                if (!r) { r = { chunks: [], len: 0, err: false }; reasm.set(key, r); }
                if (payload.length) { r.chunks.push(payload); r.len += payload.length; }
                if (h.flags & FLAG.ERR) r.err = true;
                if (h.flags & FLAG.FIN) {
                    reasm.delete(key);
                    dispatch({ wclass: h.wclass, kind: h.kind, stream: h.stream, rid: h.rid, err: r.err,
                        payload: concat(r.chunks, r.len) });
                }
            }
        });

        return {
            stats,
            // 註冊某工作類別的請求處理函式（fn(msg) → Uint8Array 或 Promise）
            handle(wclass, fn) { handlers.set(wclass, fn); },
            // 監聽某工作類別的推送（DATA）訊息
            onData(wclass, fn) {
                if (!dataListeners.has(wclass)) dataListeners.set(wclass, []);
                dataListeners.get(wclass).push(fn);
            },
            // 送請求，等對方回應（RES）。回傳 Promise<Uint8Array>
            request(wclass, payload, stream) {
                const rid = nextRid++;
                return new Promise((resolve, reject) => {
                    pendingReq.set(rid, { resolve, reject });
                    sendMessage({ wclass, stream: stream === undefined ? STREAM.SYNC : stream, kind: KIND.REQ, rid, payload })
                        .catch((e) => { pendingReq.delete(rid); reject(e); });
                });
            },
            // 推送資料（不等回應）。回傳的 Promise 在最後一框離開傳輸層時解析
            push(wclass, rid, payload, stream) {
                return sendMessage({ wclass, stream: stream === undefined ? STREAM.BULK : stream, kind: KIND.DATA, rid, payload });
            },
            // 送出一則已知種類的訊息（給測試與低階用途）
            sendMessage,
            close() { fail(new Error('連線已關閉')); closed = true; try { tr.close(); } catch (e) { /* 忽略 */ } },
            utf8: { toBytes, fromBytes },
        };
    }

    return { createMux, WCLASS, STREAM, KIND, FLAG, utf8: { toBytes, fromBytes } };
});
