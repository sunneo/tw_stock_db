/* 群組檢查點：按層分塊存放，讀取時可以只取部分層（給跨節點服務按層載入用）。
 * 每一層是一個獨立的 DFS 檔案（名稱 "<檢查點名>#<層名>"），各自有自己的區塊；
 * 另有一個小的索引檔 "<檢查點名>#_index" 列出各層的檔名、大小與 SHA-256。
 * 檢查點名與層名都不可含 "#"（層名不可為 "_index"）。 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./dfs_util.js'));
    else root.FaDfsCheckpoint = factory(root.FaDfsUtil);
})(typeof self !== 'undefined' ? self : this, function (U) {
    'use strict';
    const FORMAT = 'dfs-ckpt-1';

    function checkName(s, what) {
        if (!U.isValidName(s) || s.includes('#')) throw new U.DfsError('BAD_NAME', what + ' 不合法（不可含 #）');
    }

    // layers: { 層名: Uint8Array }；opts 原樣傳給 node.write（例如 { redistribute: false }）
    async function saveCheckpoint(node, ckpt, layers, opts) {
        checkName(ckpt, '檢查點名');
        const entries = Object.entries(layers || {});
        if (!entries.length) throw new U.DfsError('BAD_REQ', '沒有任何層');
        const index = { format: FORMAT, name: ckpt, layers: [] };
        for (const [layer, bytes] of entries) {
            checkName(layer, '層名');
            if (layer === '_index') throw new U.DfsError('BAD_NAME', '層名 _index 保留給索引');
            const u8 = U.toU8(bytes);
            const file = ckpt + '#' + layer;
            await node.write(file, u8, opts);
            index.layers.push({ layer, file, size: u8.length, sha: await U.sha256Hex(u8) });
        }
        const enc = new TextEncoder().encode(JSON.stringify(index));
        await node.write(ckpt + '#_index', enc, opts);
        return index;
    }

    async function loadIndex(node, ckpt) {
        checkName(ckpt, '檢查點名');
        const bytes = await node.read(ckpt + '#_index');
        const idx = JSON.parse(new TextDecoder().decode(bytes));
        if (!idx || idx.format !== FORMAT || !Array.isArray(idx.layers)) throw new U.DfsError('BAD_CKPT', '索引格式不對');
        return idx;
    }

    // names 省略＝全部層；只讀指定的層（只會去取那些層的區塊）
    async function loadLayers(node, ckpt, names) {
        const idx = await loadIndex(node, ckpt);
        const byName = new Map(idx.layers.map((l) => [l.layer, l]));
        const wanted = names ? names : idx.layers.map((l) => l.layer);
        const out = {};
        for (const layer of wanted) {
            const info = byName.get(layer);
            if (!info) throw new U.DfsError('NO_LAYER', '檢查點沒有這一層：' + layer);
            const bytes = await node.read(info.file);
            if (bytes.length !== info.size || (await U.sha256Hex(bytes)) !== info.sha) {
                throw new U.DfsError('HASH', '層 ' + layer + ' 的內容與索引不符');
            }
            out[layer] = bytes;
        }
        return out;
    }

    return { saveCheckpoint, loadIndex, loadLayers };
});
