// WebNN 偵測與說明的 node 測試（純函式：假的 navigator.ml，不碰真的 GPU／NPU）。
// 真桌面版與真 Chrome 的驗證另外做（見 docs/INVESTIGATE.webnn.md）。
'use strict';
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/src/floating-assistant.js'), 'utf8').split('\r\n').join('\n');
let pass = 0, fail = 0;
const ok = (c, n, x) => { if (c) { pass++; console.log('ok   ' + n); } else { fail++; console.log('FAIL ' + n + (x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 300))); } };

const s0 = src.indexOf('/* WEBNN-BEGIN */'), s1 = src.indexOf('/* WEBNN-END */');
ok(s0 > 0 && s1 > s0, '找得到 WEBNN 區段');
const L = new Function(src.slice(s0, s1) + '\nreturn { faWebnnProbe, faWebnnSummaryLines, FA_WEBNN_HINT_LINES, FA_WEBNN_FLAG_URL, FA_WEBNN_DEVICES };')();

const mk = (table) => ({ createContext: async ({ deviceType }) => { const r = table[deviceType]; if (r === 'throw') throw Object.assign(new Error('not supported on ' + deviceType), { name: 'NotSupportedError' }); if (r === 'fail') throw new TypeError('boom'); return {}; } });

(async () => {
  // 1. navigator.ml 不存在（預設的 Chrome 158、未開 WebNN 的 Electron）
  let st = await L.faWebnnProbe(undefined);
  ok(st.present === false && st.usable === false, '沒有 navigator.ml：present=false、usable=false', st);
  ok(L.FA_WEBNN_DEVICES.every((d) => st.devices[d].ok === false && /不存在/.test(st.devices[d].error)), '沒有 navigator.ml：三個裝置都標不可用並說明原因', st);
  ok(L.faWebnnSummaryLines(st)[0].indexOf('沒有 WebNN') >= 0, '沒有 navigator.ml：摘要說這個瀏覽器沒有 WebNN');
  st = await L.faWebnnProbe(null);
  ok(st.present === false, 'navigator.ml 為 null 也當作不存在');
  st = await L.faWebnnProbe({});
  ok(st.present === false, '物件沒有 createContext：當作不存在');

  // 2. 有 navigator.ml 但每個 createContext 都失敗
  st = await L.faWebnnProbe(mk({ cpu: 'throw', gpu: 'throw', npu: 'throw' }));
  ok(st.present === true && st.usable === false, 'createContext 全失敗：present=true、usable=false', st);
  ok(L.FA_WEBNN_DEVICES.every((d) => st.devices[d].ok === false && st.devices[d].error.indexOf('NotSupportedError') === 0), 'createContext 失敗：錯誤名稱寫進 error 欄', st.devices);
  ok(L.faWebnnSummaryLines(st)[0].indexOf('沒有任何裝置') >= 0, '全失敗：摘要說沒有任何裝置可以建立執行環境');

  // 3. 只有 cpu 成功（gpu、npu 失敗）
  st = await L.faWebnnProbe(mk({ cpu: 'ok', gpu: 'fail', npu: 'throw' }));
  ok(st.usable === true && st.devices.cpu.ok && !st.devices.gpu.ok && !st.devices.npu.ok, '只有 cpu：usable=true，只有 cpu 標可用', st.devices);
  ok(/TypeError：boom/.test(st.devices.gpu.error), '非 DOMException 的例外也會留下名稱與訊息', st.devices.gpu);
  const lines = L.faWebnnSummaryLines(st);
  ok(lines[1] === '  裝置 cpu：可用' && /裝置 npu：不可用/.test(lines[3]), '只有 cpu：摘要逐行列出每個裝置', lines);

  // 4. npu 也可用（全部可用）
  st = await L.faWebnnProbe(mk({ cpu: 'ok', gpu: 'ok', npu: 'ok' }));
  ok(st.usable && L.FA_WEBNN_DEVICES.every((d) => st.devices[d].ok), '有 npu：三個裝置全部可用', st.devices);
  ok(L.faWebnnSummaryLines(st).every((l) => l.indexOf('不可用') < 0 || l.indexOf('沒有') >= 0), '全部可用：摘要沒有「不可用」');

  // 5. 偵測不改假物件、不留下狀態（重複呼叫結果一致）
  const ml = mk({ cpu: 'ok', gpu: 'ok', npu: 'throw' });
  const a = await L.faWebnnProbe(ml), b = await L.faWebnnProbe(ml);
  ok(JSON.stringify(a) === JSON.stringify(b), '重複偵測結果一致');

  // 6. 還沒偵測的摘要
  ok(L.faWebnnSummaryLines(null)[0].indexOf('尚未偵測') >= 0, 'null 摘要：尚未偵測');

  // 7. 說明文字與 flags 網址
  ok(L.FA_WEBNN_FLAG_URL === 'chrome://flags/#web-machine-learning-neural-network', 'flags 網址正確');
  ok(L.FA_WEBNN_HINT_LINES.some((t) => t.indexOf('NPU') >= 0) && L.FA_WEBNN_HINT_LINES.some((t) => t.indexOf('重新啟動') >= 0), '說明文字提到 NPU 與重新啟動');

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  if (fail) process.exit(1);
})().catch((e) => { console.log('FAIL 未預期的例外 ' + (e && e.stack)); process.exit(1); });
