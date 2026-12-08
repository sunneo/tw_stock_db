/* 群組分散式檔案系統：單一節點的邏輯（設計見 docs/DESIGN.TODO.group-parallel-training.md 第 2 節）。
 *
 * 行為摘要：
 *  - write：切成固定大小區塊，依代號排序的 rendezvous 分數挑 replicas 台（預設 2）放副本；本機也算一份。
 *  - read：先用本機區塊；其餘區塊依「目前請求數最少的持有者」分散到多台並行取；每塊收完核對 SHA-256，
 *    不符就丟掉並改向別的持有者。
 *  - holdersOf / locate：查詢「誰持有哪些區塊」，給之後的切片池把工作派給持有資料的節點。
 *  - rebalance：節點加入或離開後，持有該區塊且代號最小的那台負責補副本（避免多台同時補）。
 *  - restricted（不可再散布）：檔案的 redistribute=false 時，區塊只留在擁有者本機；不寫給別人、
 *    不回應別人的取用要求、不放進清單廣播、補副本也不碰。
 *  - 安全：只接受成員的訊息；清單只有擁有者能發布；區塊代號與檔名都先驗格式。
 *
 * 訊息格式（JSON，走 transport.send，ns 固定為 'dfs'）：
 *   請求 { ns, k, rid, ...}，回覆 { ns, k:'reply', rid, error? , ...}
 *   k: have（問有哪些區塊）、get（要區塊）、put（送區塊）、manifest（發布清單）、sync（要全部清單）
 * 已知限制：寫入中途失敗時，已送到別的節點的副本不會自動清掉（孤兒區塊）；覆寫同名檔案後舊區塊也不回收。 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./dfs_util.js'), require('./dfs_manifest.js'));
    else root.FaDfsNode = factory(root.FaDfsUtil, root.FaDfsManifest);
})(typeof self !== 'undefined' ? self : this, function (U, M) {
    'use strict';
    const LOOKUP_CHUNK = 256;     // 一次查詢最多幾個區塊代號
    const GET_TIMEOUT = 30000;    // 區塊可能較大，取與送用較長的逾時
    const PUT_TIMEOUT = 30000;

    class DfsNode {
        // opts: { transport, store (已 open 的 BlockStore), replicas=2, blockSize=1MiB, requestTimeoutMs=5000, concurrency=4 }
        constructor(opts) {
            opts = opts || {};
            if (!opts.transport || opts.transport.id === undefined) throw new U.DfsError('CONFIG', '需要傳輸層（含 id）');
            if (!opts.store) throw new U.DfsError('CONFIG', '需要區塊倉庫（BlockStore）');
            this.t = opts.transport;
            this.id = String(this.t.id);
            this.store = opts.store;
            this.replicas = Number.isInteger(opts.replicas) ? opts.replicas : 2;
            if (this.replicas < 1) throw new U.DfsError('CONFIG', '副本數至少 1');
            this.blockSize = opts.blockSize || (1 << 20);
            if (!Number.isSafeInteger(this.blockSize) || this.blockSize <= 0 || this.blockSize > U.MAX_BLOCK) throw new U.DfsError('CONFIG', '區塊大小不合法');
            this.timeoutMs = opts.requestTimeoutMs || 5000;
            this.concurrency = Math.max(1, opts.concurrency || 4);
            this.members = new Set();      // 其他節點的代號
            this.manifests = new Map();    // 檔名 → 清單
            this.restricted = new Set();   // 不可再散布檔案的區塊代號（只在本機）
            this.pending = new Map();      // rid → { resolve, reject }
            this.inflight = new Map();     // 節點 → 目前進行中的請求數
            this.seq = 0;
            this.stats = { hashFail: 0, fetched: 0, repaired: 0 };
            this.ext = new Map();          // 擴充訊息種類 → fn(fromId, msg) → 可 JSON 序列化的值（只接受成員）
            this.t.onMessage((from, msg) => { this._onMessage(String(from), msg); });
        }

        // ---------- 基本收發 ----------
        _send(to, msg) {
            return Promise.resolve().then(() => this.t.send(to, msg)).catch(() => { /* 對方不在線：由呼叫端決定 */ });
        }

        request(to, k, body, ms) {
            const rid = (++this.seq) + ':' + Math.random().toString(36).slice(2, 8);
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    this.pending.delete(rid);
                    reject(new U.DfsError('TIMEOUT', '對方沒有回應：' + to));
                }, ms || this.timeoutMs);
                this.pending.set(rid, {
                    resolve: (v) => { clearTimeout(timer); resolve(v); },
                    reject: (e) => { clearTimeout(timer); reject(e); },
                });
                Promise.resolve()
                    .then(() => this.t.send(to, Object.assign({ ns: 'dfs', k, rid }, body || {})))
                    .catch((e) => {
                        this.pending.delete(rid); clearTimeout(timer);
                        reject(new U.DfsError('UNREACHABLE', '送不出去：' + to + '（' + ((e && e.message) || e) + '）'));
                    });
            });
        }

        async _onMessage(from, msg) {
            if (!msg || msg.ns !== 'dfs') return;
            if (msg.k === 'reply') {
                const p = this.pending.get(msg.rid);
                if (!p) return;
                this.pending.delete(msg.rid);
                if (msg.error) p.reject(new U.DfsError('REMOTE', msg.error)); else p.resolve(msg);
                return;
            }
            const rid = msg.rid;
            const ok = (body) => this._send(from, Object.assign({ ns: 'dfs', k: 'reply', rid }, body || {}));
            const fail = (e) => this._send(from, { ns: 'dfs', k: 'reply', rid, error: (e && e.message) || String(e) });
            if (!this.members.has(from)) return fail(new U.DfsError('NOT_MEMBER', '不是群組成員'));
            try {
                switch (msg.k) {
                    case 'have': {
                        if (!Array.isArray(msg.ids)) throw new U.DfsError('BAD_REQ', '參數不對');
                        const ids = msg.ids.filter((id) => U.isBlockId(id) && this.store.has(id) && !this.restricted.has(id));
                        return ok({ ids });
                    }
                    case 'get': {
                        const id = msg.id;
                        if (!U.isBlockId(id)) throw new U.DfsError('BAD_ID', '區塊代號格式不對');
                        if (this.restricted.has(id)) throw new U.DfsError('NOT_REDISTRIBUTABLE', '這個區塊的檔案不可再散布');
                        const bytes = await this.store.get(id);
                        if (!bytes) throw new U.DfsError('MISSING', '沒有這個區塊');
                        return ok({ id, data: U.toB64(bytes) });
                    }
                    case 'put': {
                        const id = msg.id;
                        if (!U.isBlockId(id)) throw new U.DfsError('BAD_ID', '區塊代號格式不對');
                        const stored = await this.store.put(id, U.fromB64(msg.data)); // 內部會核對雜湊與容量
                        return ok({ stored });
                    }
                    case 'manifest': {
                        const m = M.checkManifest(msg.m);
                        this._accept(m, from, true);
                        return ok({});
                    }
                    case 'sync': {
                        const list = [...this.manifests.values()].filter((m) => m.redistribute);
                        return ok({ manifests: list });
                    }
                    default: {
                        // 擴充訊息（例如切片池的 pool.claim）：由 handle(k, fn) 註冊；回傳值放在 reply 的 value 欄位
                        const fn = this.ext.get(msg.k);
                        if (!fn) throw new U.DfsError('UNKNOWN', '未知的訊息種類');
                        const value = await fn(from, msg);
                        return ok({ value: value === undefined ? null : value });
                    }
                }
            } catch (e) {
                return fail(e);
            }
        }

        // 收下清單：版本較新才取代；同名不同擁有者一律拒絕；直接收到的清單必須來自擁有者本人
        _accept(m, from, direct) {
            if (direct && m.owner !== from) throw new U.DfsError('NOT_OWNER', '只有擁有者能發布自己的清單');
            if (m.owner === this.id && from !== this.id) throw new U.DfsError('NOT_OWNER', '不能替本機的檔案發布清單');
            const cur = this.manifests.get(m.name);
            if (cur && cur.owner !== m.owner) throw new U.DfsError('NAME_TAKEN', '檔名已被別的節點使用');
            if (cur && m.version <= cur.version) return false;
            this.manifests.set(m.name, m);
            return true;
        }

        // ---------- 成員 ----------
        // 連線建立後由群組層呼叫（兩邊都要 addPeer）：同步清單，然後補副本
        async addPeer(peerId, opts) {
            peerId = String(peerId);
            if (peerId === this.id) throw new U.DfsError('CONFIG', '不能加自己');
            this.members.add(peerId);
            try {
                const r = await this.request(peerId, 'sync', {});
                for (const m of r.manifests || []) {
                    try { this._accept(M.checkManifest(m), peerId, false); } catch (_) { /* 壞清單略過 */ }
                }
            } catch (e) {
                this.members.delete(peerId);
                throw e;
            }
            return opts && opts.repair === false ? null : this.rebalance();
        }

        // 節點離開（連線斷）：移出成員，然後補副本
        removePeer(peerId, opts) {
            peerId = String(peerId);
            this.members.delete(peerId);
            this.inflight.delete(peerId);
            return opts && opts.repair === false ? Promise.resolve({ repaired: 0 }) : this.rebalance();
        }

        // ---------- 持有者查詢 ----------
        // 回傳 Map: 區塊代號 → Set(節點代號)，包含本機
        async holdersOf(ids) {
            const uniq = [...new Set(ids)];
            const out = new Map(uniq.map((id) => [id, new Set()]));
            for (const id of uniq) if (this.store.has(id)) out.get(id).add(this.id);
            const groups = [];
            for (let i = 0; i < uniq.length; i += LOOKUP_CHUNK) groups.push(uniq.slice(i, i + LOOKUP_CHUNK));
            const jobs = [];
            for (const p of this.members) {
                for (const g of groups) {
                    jobs.push(this.request(p, 'have', { ids: g }).then((r) => {
                        const gs = new Set(g);
                        for (const id of r.ids || []) if (gs.has(id)) out.get(id).add(p);
                    }, () => { /* 查不到就當沒有 */ }));
                }
            }
            await Promise.all(jobs);
            return out;
        }

        // 檔案的每個區塊在哪些節點上（給切片池派工用）
        async locate(name) {
            const m = this.manifests.get(name);
            if (!m) throw new U.DfsError('NO_FILE', '沒有這個檔案');
            return { name, blocks: m.blocks.slice(), holders: await this.holdersOf(m.blocks) };
        }

        // ---------- 寫入 ----------
        _rank(id, nodes) {
            return nodes.map((n) => [U.score(id, n), n])
                .sort((a, b) => (b[0] - a[0]) || (a[1] < b[1] ? -1 : 1))
                .map((x) => x[1]);
        }

        async _putRemote(peer, id, bytes) {
            try {
                await this.request(peer, 'put', { id, data: U.toB64(bytes) }, PUT_TIMEOUT);
                return true;
            } catch (_) { return false; }
        }

        // opts: { redistribute: boolean（預設 true）}。回傳清單。
        async write(name, bytes, opts) {
            opts = opts || {};
            if (!U.isValidName(name)) throw new U.DfsError('BAD_NAME', '檔名不合法');
            const prev = this.manifests.get(name);
            if (prev && prev.owner !== this.id) throw new U.DfsError('NAME_TAKEN', '檔名已被別的節點使用');
            const redistribute = opts.redistribute !== false;
            const ch = await M.chunk(bytes, this.blockSize);
            const m = M.buildManifest({
                name, size: ch.size, blockSize: this.blockSize, blocks: ch.ids,
                owner: this.id, version: prev ? prev.version + 1 : 1, redistribute,
            });
            const uniq = new Map();
            ch.ids.forEach((id, i) => { if (!uniq.has(id)) uniq.set(id, ch.parts[i]); });

            const placed = []; // 本次寫入新放進本機的區塊（失敗時還原）
            const addedRestricted = [];
            try {
                for (const [id, part] of uniq) {
                    if (!redistribute) {
                        // 不可再散布：只留在本機，不複製到任何別的節點
                        if (!this.restricted.has(id)) { this.restricted.add(id); addedRestricted.push(id); }
                        if (!this.store.has(id)) { await this.store.put(id, part); placed.push(id); }
                        continue;
                    }
                    let copies = 0;
                    if (this.store.has(id)) copies++;
                    else {
                        try { await this.store.put(id, part); placed.push(id); copies++; }
                        catch (e) { if (e.code !== 'CAPACITY') throw e; } // 本機放不下，改放別人
                    }
                    const want = Math.min(this.replicas, this.members.size + 1);
                    for (const p of this._rank(id, [...this.members])) {
                        if (copies >= want) break;
                        if (await this._putRemote(p, id, part)) copies++;
                    }
                    if (copies === 0) throw new U.DfsError('CAPACITY', '沒有任何節點放得下區塊（容量不足）');
                }
            } catch (e) {
                for (const id of placed) await this.store.delete(id);
                for (const id of addedRestricted) this.restricted.delete(id);
                throw e;
            }

            this.manifests.set(name, m);
            if (redistribute) {
                await Promise.all([...this.members].map((p) => this.request(p, 'manifest', { m }).catch(() => null)));
            }
            return m;
        }

        // ---------- 讀取 ----------
        async read(name) {
            const m = this.manifests.get(name);
            if (!m) throw new U.DfsError('NO_FILE', '沒有這個檔案');
            const out = new Uint8Array(m.size);
            const n = m.blocks.length;
            if (!n) return out;
            const holders = await this.holdersOf(m.blocks);
            let next = 0;
            const worker = async () => {
                while (next < n) {
                    const i = next++;
                    const id = m.blocks[i];
                    const bytes = await this._fetchBlock(id, M.blockLength(m, i), holders.get(id));
                    out.set(bytes, i * m.blockSize);
                }
            };
            await Promise.all(Array.from({ length: Math.min(this.concurrency, n) }, worker));
            return out;
        }

        async _fetchBlock(id, len, holderSet) {
            const local = await this.store.get(id);
            if (local && local.length === len) return local;
            const cands = [...(holderSet || [])].filter((p) => p !== this.id);
            const errs = [];
            while (cands.length) {
                cands.sort((a, b) => ((this.inflight.get(a) || 0) - (this.inflight.get(b) || 0)) || (a < b ? -1 : 1));
                const p = cands.shift();
                this.inflight.set(p, (this.inflight.get(p) || 0) + 1);
                try {
                    const r = await this.request(p, 'get', { id }, GET_TIMEOUT);
                    const bytes = U.fromB64(r.data);
                    if (bytes.length !== len) throw Object.assign(new U.DfsError('BAD_LEN', '區塊長度不對'), { hashy: true });
                    if ((await U.sha256Hex(bytes)) !== id) throw Object.assign(new U.DfsError('HASH', '雜湊不符，已丟棄，改向別人取'), { hashy: true });
                    this.stats.fetched++;
                    return bytes;
                } catch (e) {
                    if (e.hashy) this.stats.hashFail++;
                    errs.push(p + '：' + e.message);
                } finally {
                    this.inflight.set(p, this.inflight.get(p) - 1);
                }
            }
            throw new U.DfsError('UNAVAILABLE', '區塊 ' + id.slice(0, 12) + ' 沒有可用的持有者（' + (errs.join('；') || '無持有者') + '）');
        }

        // ---------- 補副本 ----------
        // 只處理本機持有的區塊；持有者中代號最小的那台負責補（確定性，避免多台重複補）
        async rebalance() {
            const ids = new Set();
            for (const m of this.manifests.values()) if (m.redistribute) for (const b of m.blocks) ids.add(b);
            const mine = [...ids].filter((id) => this.store.has(id) && !this.restricted.has(id));
            let repaired = 0;
            if (!mine.length) return { repaired };
            const holders = await this.holdersOf(mine);
            for (const id of mine) {
                const hs = holders.get(id);
                const lowest = [...hs].sort()[0];
                if (lowest !== this.id) continue;
                const target = Math.min(this.replicas, this.members.size + 1);
                let need = target - hs.size;
                if (need <= 0) continue;
                const bytes = await this.store.get(id);
                if (!bytes) continue; // 本機那份壞了，已丟掉
                for (const p of this._rank(id, [...this.members].filter((x) => !hs.has(x)))) {
                    if (need <= 0) break;
                    if (await this._putRemote(p, id, bytes)) { hs.add(p); need--; repaired++; this.stats.repaired++; }
                }
            }
            return { repaired };
        }

        // 註冊擴充訊息處理函式（k 不可與內建種類 have/get/put/manifest/sync 重複）
        handle(k, fn) {
            if (['have', 'get', 'put', 'manifest', 'sync', 'reply'].includes(k)) throw new U.DfsError('CONFIG', '內建種類不能覆寫：' + k);
            this.ext.set(k, fn);
        }

        status() {
            return { id: this.id, members: [...this.members], files: this.manifests.size, store: this.store.usage() };
        }
    }

    return { DfsNode };
});
