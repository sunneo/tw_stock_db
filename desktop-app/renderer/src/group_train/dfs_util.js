/* 群組分散式檔案系統（DFS）共用小工具。設計見 docs/DESIGN.TODO.group-parallel-training.md 第 2 節。
 * - 區塊代號＝SHA-256（小寫十六進位 64 字元）；只接受這個格式，所以代號永遠不會變成路徑的一部分。
 * - 雜湊函式優先重用 remote/rg_files.js 的 sha256（同一份實作，瀏覽器與 node 都能用）。
 * - base64 轉換用於節點間的 JSON 訊息（與 rg_files 的轉送一致）。 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(null, require);
    else root.FaDfsUtil = factory(root, null);
})(typeof self !== 'undefined' ? self : this, function (root, req) {
    'use strict';
    let RF = null;
    try {
        if (req) RF = req('../remote/rg_files.js');
        else if (root && root.FaRemoteFiles) RF = root.FaRemoteFiles;
    } catch (_) { RF = null; }

    const BLOCK_RE = /^[0-9a-f]{64}$/;
    const MAX_BLOCK = 64 * 1024 * 1024;

    class DfsError extends Error {
        constructor(code, msg) { super(msg); this.name = 'DfsError'; this.code = code; }
    }
    const isBlockId = (id) => typeof id === 'string' && BLOCK_RE.test(id);
    // 檔名只是清單裡的鍵，不是檔案系統路徑；仍禁止分隔符與控制字元，免得之後被拿去當路徑用
    const isValidName = (n) => typeof n === 'string' && n.length > 0 && n.length <= 200 && n !== '.' && n !== '..' && !/[\x00-\x1f\\\/:*?"<>|]/.test(n);

    function toU8(x) {
        if (x instanceof Uint8Array) return x;
        if (x instanceof ArrayBuffer) return new Uint8Array(x);
        if (ArrayBuffer.isView(x)) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
        throw new DfsError('BAD_DATA', '需要位元組資料（Uint8Array／ArrayBuffer）');
    }

    function getCrypto() {
        if (typeof crypto !== 'undefined' && crypto.subtle) return crypto;
        return req('crypto').webcrypto;
    }
    async function sha256Hex(bytes) {
        const u8 = toU8(bytes);
        if (RF && typeof RF.sha256 === 'function') return RF.sha256(u8);
        const d = await getCrypto().subtle.digest('SHA-256', u8);
        return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
    }

    function toB64(u8) {
        if (typeof Buffer !== 'undefined') return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64');
        let s = '';
        for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        return btoa(s);
    }
    function fromB64(s) {
        if (typeof s !== 'string') throw new DfsError('BAD_DATA', '資料不是 base64 字串');
        if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(s, 'base64'));
        const bin = atob(s); const u = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        return u;
    }

    // 排序用的確定性雜湊（FNV-1a）：同一區塊與同一節點永遠得到同一分數，用來決定放在哪幾台（rendezvous hashing）
    function score(id, nodeId) {
        let h = 2166136261; const s = id + '|' + nodeId;
        for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
        return h >>> 0;
    }

    return { DfsError, MAX_BLOCK, isBlockId, isValidName, toU8, sha256Hex, toB64, fromB64, score };
});
