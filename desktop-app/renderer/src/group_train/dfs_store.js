/* 群組分散式檔案系統：每台節點的區塊倉庫。
 * - 使用者明確指定一個資料夾與一個容量上限（位元組）；超過上限直接拒絕（CAPACITY）。
 * - 區塊檔名＝代號＋".blk"，代號必須通過 isBlockId，路徑由代號組成後再檢查父資料夾是否仍是倉庫資料夾，
 *   所以讀寫不會跑出資料夾外（路徑穿越被擋）。
 * - 寫入前核對雜湊（內容必須等於代號）；讀出時再核對一次，壞檔會被丟掉並回傳 null。
 * - fs／path 可以注入（瀏覽器端由 preload 提供；測試用真實的暫存資料夾）。 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./dfs_util.js'), null, require);
    else root.FaDfsStore = factory(root.FaDfsUtil, root, null);
})(typeof self !== 'undefined' ? self : this, function (U, root, req) {
    'use strict';
    const nodeReq = req || (typeof require === 'function' ? require : null);

    class BlockStore {
        // opts: { dir: string, capacityBytes: number, fs?: promises-style fs, path?: path module }
        constructor(opts) {
            opts = opts || {};
            if (typeof opts.dir !== 'string' || !opts.dir) throw new U.DfsError('CONFIG', '必須明確指定區塊資料夾');
            if (!(Number(opts.capacityBytes) > 0)) throw new U.DfsError('CONFIG', '必須明確指定容量上限（位元組，大於 0）');
            this.fs = opts.fs || (nodeReq && nodeReq('fs').promises);
            this.pathMod = opts.path || (nodeReq && nodeReq('path'));
            if (!this.fs || !this.pathMod) throw new U.DfsError('CONFIG', '這個環境沒有檔案系統，請注入 fs 與 path');
            this.dir = this.pathMod.resolve(opts.dir);
            this.capacity = Number(opts.capacityBytes);
            this.sizes = new Map(); // 區塊代號 → 位元組數（只含已登記的區塊）
            this.used = 0;
            this.corrupt = 0;
        }

        async open() {
            await this.fs.mkdir(this.dir, { recursive: true });
            for (const n of await this.fs.readdir(this.dir)) {
                if (!n.endsWith('.blk')) continue;
                const id = n.slice(0, -4);
                if (!U.isBlockId(id)) continue;
                const st = await this.fs.stat(this.pathMod.join(this.dir, n));
                this.sizes.set(id, st.size); this.used += st.size;
            }
            return this;
        }

        _file(id) {
            if (!U.isBlockId(id)) throw new U.DfsError('BAD_ID', '區塊代號格式不對');
            const p = this.pathMod.join(this.dir, id + '.blk');
            if (this.pathMod.dirname(p) !== this.dir) throw new U.DfsError('BAD_ID', '區塊路徑超出倉庫資料夾');
            return p;
        }

        has(id) { return this.sizes.has(id); }
        list() { return [...this.sizes.keys()]; }
        usage() { return { used: this.used, capacity: this.capacity, free: this.capacity - this.used, blocks: this.sizes.size }; }

        // 回傳 true＝新寫入；false＝已經有（不重複佔容量）。
        async put(id, bytes) {
            const file = this._file(id);
            const u8 = U.toU8(bytes);
            if (this.sizes.has(id)) return false;
            if ((await U.sha256Hex(u8)) !== id) throw new U.DfsError('HASH', '區塊內容與代號不符，拒絕寫入');
            if (this.sizes.has(id)) return false; // 等雜湊的時候可能已被別的寫入搶先
            if (this.used + u8.length > this.capacity) {
                throw new U.DfsError('CAPACITY', '超過容量上限：已用 ' + this.used + '，上限 ' + this.capacity + '，這個區塊 ' + u8.length);
            }
            // 先保留容量（同步完成），再寫檔；寫失敗就還原
            this.sizes.set(id, u8.length); this.used += u8.length;
            const tmp = file + '.' + Math.random().toString(36).slice(2) + '.tmp';
            try {
                await this.fs.writeFile(tmp, u8);
                await this.fs.rename(tmp, file);
            } catch (e) {
                this.sizes.delete(id); this.used -= u8.length;
                try { await this.fs.unlink(tmp); } catch (_) { /* 暫存檔可能還沒建立 */ }
                throw e;
            }
            return true;
        }

        // 回傳 Uint8Array；沒有或壞掉回傳 null（壞掉的會被刪掉）
        async get(id) {
            const file = this._file(id);
            if (!this.sizes.has(id)) return null;
            let u8 = null;
            try { u8 = new Uint8Array(await this.fs.readFile(file)); } catch (_) { return null; }
            if ((await U.sha256Hex(u8)) !== id) {
                this.corrupt++;
                await this.delete(id);
                return null;
            }
            return u8;
        }

        async delete(id) {
            const file = this._file(id);
            if (!this.sizes.has(id)) return false;
            const n = this.sizes.get(id);
            this.sizes.delete(id); this.used -= n;
            try { await this.fs.unlink(file); } catch (_) { /* 檔案已不在 */ }
            return true;
        }
    }

    return { BlockStore };
});
