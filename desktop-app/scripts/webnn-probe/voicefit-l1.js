// 聲音擬合 L1 實跑（獨立 Electron 小程式，不進安裝包）。
// 用法（desktop-app 目錄）：
//   $env:VF_PROC="wasm"; $env:VF_OUT="<輸出 JSON>"; node_modules\electron\dist\electron.exe scripts\webnn-probe\voicefit-l1.js --no-sandbox --user-data-dir=<暫存資料夾>
// 環境變數：
//   VF_PROC     wasm | webgpu | webnn-gpu | webnn-npu | webnn-cpu（預設 wasm；webnn-* 走退路鏈 webnn → webgpu → wasm）
//   VF_TARGET   留出的目標語音代號（預設 zf_001；不放進混合池）
//   VF_POOL     混合池（逗號分隔，預設 zf_002..zf_008）
//   VF_WAV      使用者錄音 WAV 路徑（有設定時，目標改用這個檔，不合成目標音；取代 VF_TARGET）
//   VF_GENS     演化代數（預設 10）；VF_LAMBDA 子代數（預設 8）；VF_SEED（預設 7）；VF_SIGMA0（預設 0.3）
//   VF_OUT      輸出 JSON 路徑（必填）
//   VF_PORT     本機埠（預設 18795）
// 量測鎖：取得 ai-temp\fa-measure.lock（mkdir 原子操作）；已被佔用就等待，不強制移除。結束時只刪自己取得的鎖。
// 判定標準見 docs/INVESTIGATE.webnn.md §10.3。
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.resolve(__dirname, '..', '..');
const AI = path.resolve(ROOT, '..', 'ai-temp');
const VOICEFIT = path.join(AI, 'voicefit');
const KOKORO = path.join(VOICEFIT, 'kokoro-zh');
const ECAPA = path.join(VOICEFIT, 'ecapa', 'ecapa_tdnn.onnx');
const LOCK = path.join(AI, 'fa-measure.lock');
const PORT = Number(process.env.VF_PORT || 18795);
const OUT = process.env.VF_OUT || '';
const WAV = process.env.VF_WAV || '';
const PROC = process.env.VF_PROC || 'wasm';
const TARGET = process.env.VF_TARGET || 'zf_001';
const POOL = (process.env.VF_POOL || 'zf_002,zf_003,zf_004,zf_005,zf_006,zf_007,zf_008').split(',').map((s) => s.trim()).filter(Boolean);
const CFG = {
  proc: PROC, wav: !!WAV, target: TARGET, pool: POOL, kOpt: process.env.VF_KOPT || '',
  texts: ['今天天氣很好，我們去公園散步。', '請問車站怎麼走？', '這本書的內容很有趣。'],
  targetTexts: ['明天會下雨，記得帶傘。', '謝謝你的幫忙。'],
  gens: Number(process.env.VF_GENS || 10), lambda: Number(process.env.VF_LAMBDA || 8),
  seed: Number(process.env.VF_SEED || 7), sigma0: Number(process.env.VF_SIGMA0 || 0.3),
};
const MODULES = {
  'voice_fit_core.js': path.join(ROOT, 'renderer', 'src', 'tts', 'voice_fit_core.js'),
  'train_processor_core.js': path.join(ROOT, 'renderer', 'src', 'studio-lib', 'core', 'train_processor_core.js'),
  'zh_g2p.js': path.join(ROOT, 'renderer', 'src', 'tts', 'zh_g2p.js'),
  'ecapa_embed.js': path.join(ROOT, 'renderer', 'src', 'voice', 'ecapa_embed.js'),
  'fbank.js': path.join(ROOT, 'renderer', 'src', 'voice', 'fbank.js'),
};

// 量測鎖：原子 mkdir；被佔用就每 30 秒重試，最多 60 分鐘
async function acquireLock() {
  const t0 = Date.now();
  for (;;) {
    try { fs.mkdirSync(LOCK); fs.writeFileSync(path.join(LOCK, 'owner.txt'), 'voicefit-l1 pid=' + process.pid + ' proc=' + PROC + ' at=' + new Date().toISOString() + '\n'); return; }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (Date.now() - t0 > 60 * 60 * 1000) throw new Error('量測鎖等待超過 60 分鐘，放棄：' + LOCK);
    console.log('VF 量測鎖被佔用，等待 30 秒…（' + (fs.existsSync(path.join(LOCK, 'owner.txt')) ? fs.readFileSync(path.join(LOCK, 'owner.txt'), 'utf8').trim() : '') + '）');
    await new Promise((r) => setTimeout(r, 30000));
  }
}
function releaseLock() {
  try { const o = fs.readFileSync(path.join(LOCK, 'owner.txt'), 'utf8'); if (o.includes('pid=' + process.pid + ' ')) fs.rmSync(LOCK, { recursive: true, force: true }); } catch (e) { /* 沒有自己的鎖就不動 */ }
}

app.commandLine.appendSwitch('enable-features', 'WebMachineLearningNeuralNetwork');
app.whenReady().then(async () => {
  await acquireLock();
  let resolveResult; const resultP = new Promise((r) => { resolveResult = r; });
  const PAGE = fs.readFileSync(path.resolve(__dirname, process.env.VF_PAGE || 'voicefit-l1-page.js'), 'utf8'); // VF_PAGE：診斷用替代頁（可為絕對路徑）
  const srv = http.createServer((q, r) => {
    const u = q.url.split('?')[0];
    const sendFile = (p, type) => { if (!fs.existsSync(p)) { r.writeHead(404); return r.end('missing ' + p); } const st = fs.statSync(p); r.writeHead(200, { 'content-type': type, 'content-length': st.size, 'access-control-allow-origin': '*' }); fs.createReadStream(p).pipe(r); };
    if (u === '/') { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return r.end('<!doctype html><meta charset="utf-8"><script src="/page.js"></script>'); }
    if (u === '/page.js') { r.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }); return r.end(PAGE); }
    if (u === '/cfg') { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify(CFG)); }
    if (u.startsWith('/m/')) return sendFile(MODULES[u.slice(3)], 'text/javascript; charset=utf-8');
    if (u === '/kokoro.onnx') return sendFile(path.join(KOKORO, 'onnx', 'model_quantized.onnx'), 'application/octet-stream');
    if (u === '/ecapa.onnx') return sendFile(ECAPA, 'application/octet-stream');
    if (u === '/tokenizer.json') return sendFile(path.join(KOKORO, 'tokenizer.json'), 'application/json');
    if (u.startsWith('/voice/')) { const id = path.basename(u.slice(7), '.bin'); return sendFile(path.join(KOKORO, 'voices', id + '.bin'), 'application/octet-stream'); }
    if (u === '/user.wav') return sendFile(WAV, 'audio/wav');
    if (u === '/log' || u === '/result') {
      let body = ''; q.on('data', (c) => { body += c; }); q.on('end', () => {
        r.writeHead(200); r.end('ok');
        if (u === '/log') console.log('VF ' + body);
        else resolveResult(JSON.parse(body));
      });
      return;
    }
    r.writeHead(404); r.end('not found');
  });
  await new Promise((r) => srv.listen(PORT, '127.0.0.1', r));
  const w = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false } });
  let res;
  try {
    await w.loadURL('http://127.0.0.1:' + PORT + '/');
    res = await resultP;
  } catch (e) { res = { error: String((e && e.stack) || e) }; }
  res.proc = PROC; res.lock = 'taken-and-released';
  const line = 'L1 ' + JSON.stringify(res);
  console.log(line);
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(res, null, 2));
  srv.close(); releaseLock(); app.quit();
}).catch((e) => { console.log('VF 失敗 ' + (e && e.stack || e)); releaseLock(); app.exit(1); });
