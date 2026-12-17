// Wine console 資產載入（瀏覽器／Worker／Node 共用）：依 manifest.json 下載每個檔案並驗證大小與 SHA-256，驗證失敗就丟錯。
// fetchBytes(相對路徑) → Promise<Uint8Array>：由呼叫端決定來源（HTTP 的 wspi-wasm-assets、桌面的本機目錄…）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.WineAssetsLoader = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const hex = (buf) => Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, '0')).join('');
  async function sha256(bytes) {
    const subtle = (typeof crypto !== 'undefined' && crypto.subtle) || (typeof require === 'function' ? require('crypto').webcrypto.subtle : null);
    if (!subtle) throw new Error('沒有 crypto.subtle，無法驗證資產');
    return hex(await subtle.digest('SHA-256', bytes));
  }
  async function loadWineAssets(fetchBytes, opts = {}) {
    const manifest = JSON.parse(new TextDecoder().decode(await fetchBytes('manifest.json')));
    if (manifest.schema !== 1 || manifest.name !== 'wine-console') throw new Error('不認得的資產 manifest');
    const got = {};
    let done = 0, next = 0;
    // 有限並行下載＋驗證（預設 8 路，opts.concurrency 可調）：87 檔 146.7MB 循序 await 時，
    // 每檔 SHA-256 又算兩次，本機 fs 也要 1.6-1.8s；並行＋單次 SHA 降到 0.45-0.58s（§2.103 microbench）。
    // 像熱更新：快取與 manifest 不符時只 fresh 重抓該檔並再驗一次，不必清快取、不重下載整組。
    const one = async (f) => {
      let b = await fetchBytes(f.path, false);
      if (b.length !== f.size || (await sha256(b)) !== f.sha256) {
        b = await fetchBytes(f.path, true);
        if (b.length !== f.size) throw new Error('資產大小不符：' + f.path + '（' + b.length + ' ≠ ' + f.size + '）');
        if ((await sha256(b)) !== f.sha256) throw new Error('資產 SHA-256 不符：' + f.path);
      }
      got[f.path] = b;
      if (opts.onProgress) opts.onProgress(++done, manifest.files.length, f.path);
    };
    const conc = Math.max(1, opts.concurrency || 8);
    await Promise.all(Array.from({ length: Math.min(conc, manifest.files.length) }, async () => {
      while (next < manifest.files.length) await one(manifest.files[next++]);
    }));
    const pick = (dir) => { const o = {}; for (const [k, v] of Object.entries(got)) if (k.startsWith(dir + '/')) o[k.slice(dir.length + 1)] = v; return o; };
    // fonts：只取頂層字型檔（fonts/licenses/ 是授權文字，不進覆蓋層）。舊資產沒有 fonts/ 時為空物件，執行期照舊（不掛字型）。
    const fonts = {};
    for (const [k, v] of Object.entries(pick('fonts'))) if (!k.includes('/')) fonts[k] = v;
    return { unixWasm: got['unix_min.wasm'], wsrv: got['wsrv.wasm'], dlls: pick('i386-windows'), nls: pick('nls'), prefix: pick('prefix'), fonts, manifest };
  }
  return { loadWineAssets, sha256 };
});
