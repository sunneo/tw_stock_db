/* 群組分散式檔案系統：檔案清單（manifest）與切塊。
 * 清單很小：檔名、大小、區塊大小、區塊代號（依序）、擁有者、版本、是否允許再散布。
 * 每個節點都留一份清單；只有擁有者能發布自己的清單（版本號較大者取代較小者）。 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./dfs_util.js'));
    else root.FaDfsManifest = factory(root.FaDfsUtil);
})(typeof self !== 'undefined' ? self : this, function (U) {
    'use strict';
    const MAX_BLOCK_SIZE = U.MAX_BLOCK;

    function checkManifest(m) {
        const bad = (msg) => { throw new U.DfsError('BAD_MANIFEST', '清單格式錯誤：' + msg); };
        if (!m || typeof m !== 'object') bad('不是物件');
        if (!U.isValidName(m.name)) bad('檔名不合法');
        if (!Number.isSafeInteger(m.size) || m.size < 0) bad('大小不合法');
        if (!Number.isSafeInteger(m.blockSize) || m.blockSize <= 0 || m.blockSize > MAX_BLOCK_SIZE) bad('區塊大小不合法');
        if (!Array.isArray(m.blocks) || !m.blocks.every(U.isBlockId)) bad('區塊代號不合法');
        if (m.blocks.length !== (m.size === 0 ? 0 : Math.ceil(m.size / m.blockSize))) bad('區塊數與大小不符');
        if (typeof m.owner !== 'string' || !m.owner) bad('沒有擁有者');
        if (!Number.isSafeInteger(m.version) || m.version < 1) bad('版本不合法');
        if (typeof m.redistribute !== 'boolean') bad('再散布旗標不合法');
        return m;
    }

    function buildManifest(o) {
        return checkManifest({
            name: o.name, size: o.size, blockSize: o.blockSize, blocks: o.blocks.slice(),
            owner: o.owner, version: o.version, redistribute: o.redistribute !== false,
        });
    }

    // 第 i 個區塊的實際長度（最後一塊可能較短）
    function blockLength(m, i) { return Math.min(m.blockSize, m.size - i * m.blockSize); }

    // 切塊：回傳區塊代號陣列與對應的資料片（資料片是原陣列的 subarray，不複製）
    async function chunk(bytes, blockSize) {
        const u8 = U.toU8(bytes);
        const ids = [], parts = [];
        for (let off = 0; off < u8.length; off += blockSize) {
            const part = u8.subarray(off, Math.min(u8.length, off + blockSize));
            ids.push(await U.sha256Hex(part));
            parts.push(part);
        }
        return { ids, parts, size: u8.length };
    }

    return { checkManifest, buildManifest, blockLength, chunk };
});
