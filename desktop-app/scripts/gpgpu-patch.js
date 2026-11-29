'use strict';
// 補丁疊加層：子模組 renderer/src/gpgpu 只讀，本地客製放在 renderer/src/gpgpu-patches/<子目錄>/<檔名>。
// 每個補丁檔都在 renderer/src/gpgpu-patches/manifest.json 記錄它所覆蓋的「上游檔案 sha256」（base）。
// 解析時：有補丁且 base 與子模組目前內容相符 → 用補丁；base 不符（上游已變）→ 丟錯，不靜默退回。
// 沒有補丁 → 用子模組原檔。這樣子模組升級時，補丁不會悄悄套到不對的版本上。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sha256File(p) {
    return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

// 讀 manifest；沒有檔案就是沒有任何補丁
function loadManifest(patchDir) {
    const mp = path.join(patchDir, 'manifest.json');
    if (!fs.existsSync(mp)) return {};
    return JSON.parse(fs.readFileSync(mp, 'utf8')).patches || {};
}

// sub：子目錄（如 'ops'）；file：檔名（如 'nn_ops.js'）
// 回傳要嵌入的實際路徑（補丁或上游原檔）；上游檔不存在則回傳 null
function resolvePatched(gpgpuDir, patchDir, sub, file) {
    const upstream = path.join(gpgpuDir, sub, file);
    const key = sub + '/' + file;
    const manifest = loadManifest(patchDir);
    const entry = manifest[key];
    if (!entry) return fs.existsSync(upstream) ? upstream : null;
    const overlay = path.join(patchDir, sub, file);
    if (!fs.existsSync(overlay)) throw new Error('補丁清單有 ' + key + '，但補丁檔不存在：' + overlay);
    if (!fs.existsSync(upstream)) throw new Error('補丁覆蓋的上游檔不存在：' + upstream);
    const now = sha256File(upstream);
    if (now !== entry.base) {
        throw new Error('補丁 ' + key + ' 的上游基準不符（manifest base=' + entry.base + '，子模組現為 ' + now + '）；請重新核對補丁後更新 manifest');
    }
    return overlay;
}

// 列出所有補丁的狀態（給測試與人工檢查用）
function patchStatus(gpgpuDir, patchDir) {
    const manifest = loadManifest(patchDir);
    return Object.keys(manifest).map((key) => {
        const [sub, file] = key.split('/');
        const upstream = path.join(gpgpuDir, sub, file);
        const ok = fs.existsSync(upstream) && sha256File(upstream) === manifest[key].base;
        return { key, ok };
    });
}

module.exports = { resolvePatched, patchStatus, sha256File };
