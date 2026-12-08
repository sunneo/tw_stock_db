/* 訓練資料切片池（G3）的狀態機，不碰網路。
 * 切片（shard）帶序號 seq，內容存在 DFS 上；節點向池子「租」一片，做完回報，池子只接受租約有效且仍屬於它的結果。
 *  - 每片只有一個租約；租約逾時或持有者離線就放回待辦（abandon），之後別人可以接。
 *  - 過期或重複的結果一律丟掉，並記在 stale 清單（reason 說明原因）。
 *  - 每個樣本只計一次：結果只在第一次被接受時計入；finish 依序號遞增合併（與誰先算完無關）。
 *  - 派工優先給持有該片區塊的節點（holders 由 DFS 的 holdersOf 提供）；沒有持有者的待辦片照樣派，不讓節點空等。
 * now 可注入（測試用假時鐘）。 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FaPoolCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    class Pool {
        // opts: { shards: [{ seq:int, name:string, samples:int }], leaseMs=30000, now=()=>Date.now(), holders?: Map(seq → Set(節點)) }
        constructor(opts) {
            opts = opts || {};
            if (!Array.isArray(opts.shards) || !opts.shards.length) throw new Error('切片池需要至少一片');
            this.now = opts.now || (() => Date.now());
            this.leaseMs = opts.leaseMs || 30000;
            this.shards = new Map();
            for (const s of opts.shards) {
                if (!Number.isSafeInteger(s.seq) || s.seq < 0) throw new Error('序號不合法：' + s.seq);
                if (this.shards.has(s.seq)) throw new Error('序號重複：' + s.seq);
                if (!Number.isSafeInteger(s.samples) || s.samples < 0) throw new Error('樣本數不合法：' + s.seq);
                this.shards.set(s.seq, { seq: s.seq, name: s.name, samples: s.samples, state: 'todo', worker: null, token: 0, until: 0, result: undefined });
            }
            this.order = [...this.shards.keys()].sort((a, b) => a - b);
            this.holders = new Map(opts.holders || []);
            this.nextToken = 1;
            this.doneCount = 0;
            this.stale = [];   // { seq, worker, token, reason, at }
            this.claims = [];  // { seq, worker, token, local }
        }

        setHolders(map) { this.holders = new Map(map); }

        // 租約逾時的片放回待辦
        sweep() {
            const t = this.now();
            for (const s of this.shards.values()) {
                if (s.state === 'leased' && s.until <= t) {
                    s.state = 'todo'; s.worker = null; s.token = 0; s.until = 0;
                }
            }
        }

        // 節點來要工作：回傳 { seq, name, samples, token, local } 或 null（沒有待辦了）
        claim(worker) {
            worker = String(worker);
            this.sweep();
            let pick = null, local = false;
            for (const seq of this.order) {
                const s = this.shards.get(seq);
                if (s.state !== 'todo') continue;
                const h = this.holders.get(seq);
                if (h && h.has(worker)) { pick = s; local = true; break; }
                if (!pick) pick = s;
            }
            if (!pick) return null;
            pick.state = 'leased';
            pick.worker = worker;
            pick.token = this.nextToken++;
            pick.until = this.now() + this.leaseMs;
            this.claims.push({ seq: pick.seq, worker, token: pick.token, local });
            return { seq: pick.seq, name: pick.name, samples: pick.samples, token: pick.token, local };
        }

        // 回報結果。回傳 { accepted:boolean, reason? }
        complete(worker, seq, token, result) {
            worker = String(worker);
            this.sweep(); // 逾時的租約先放回，逾時後才回來的結果一律過期
            const s = this.shards.get(seq);
            if (!s) throw new Error('沒有這一片：' + seq);
            const reject = (reason) => { this.stale.push({ seq, worker, token, reason, at: this.now() }); return { accepted: false, reason }; };
            if (s.state === 'done') return reject('duplicate');
            if (s.state !== 'leased') return reject('not-leased');
            if (s.worker !== worker) return reject('reassigned');
            if (s.token !== token) return reject('stale-token');
            s.state = 'done';
            s.result = result;
            this.doneCount++;
            return { accepted: true };
        }

        // 工作者離線：它手上的租約立刻放回待辦（不必等逾時）
        abandon(worker) {
            worker = String(worker);
            let n = 0;
            for (const s of this.shards.values()) {
                if (s.state === 'leased' && s.worker === worker) {
                    s.state = 'todo'; s.worker = null; s.token = 0; s.until = 0; n++;
                }
            }
            return n;
        }

        done() { return this.doneCount === this.shards.size; }

        status() {
            let todo = 0, leased = 0;
            for (const s of this.shards.values()) { if (s.state === 'todo') todo++; else if (s.state === 'leased') leased++; }
            return { total: this.shards.size, done: this.doneCount, todo, leased, stale: this.stale.length };
        }

        // 全部完成後依序號遞增合併：combine(acc, result, shardInfo) → acc
        finish(combine, init) {
            if (!this.done()) throw new Error('還有 ' + (this.shards.size - this.doneCount) + ' 片沒做完');
            let acc = init, samples = 0;
            for (const seq of this.order) {
                const s = this.shards.get(seq);
                samples += s.samples;
                acc = combine(acc, s.result, { seq: s.seq, name: s.name, samples: s.samples });
            }
            return { value: acc, shards: this.shards.size, samples };
        }
    }

    return { Pool };
});
