'use strict';
// node scripts/local-proxy-llama-local.test.js — GGUF 本地 merged 模型載入點（inference-idiom v3）
// 1) 表內有 v3 IQ4/Q4KM 本地條目（釘選 bytes+sha256、無 repo）
// 2) 缺檔/大小不符/sha 不符都明確拒絕並給期望路徑，不寫 .complete
// 3) 小檔注入規格驗證通過才寫 .complete；status 暴露 local/file/bytes；install plan 不把本地模型算下載量
// 4) prompt 走 qwen3 分支（空 think）
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const LP = require('../local-proxy.js');
let ok = 0; const bad = [];
const check = (n, c, x) => { if (c) ok++; else { bad.push(n); console.log('FAIL', n, x === undefined ? '' : JSON.stringify(x).slice(0, 300)); } };
(async () => {
  const iq4 = LP.LLAMA_MODELS['qwen3-0.6b-merged-v3-iq4'];
  const q4 = LP.LLAMA_MODELS['qwen3-0.6b-merged-v3-q4km'];
  check('v3 IQ4 本地條目', iq4 && iq4.local === true && !iq4.repo && iq4.file === 'merged_v3-IQ4_XS.gguf' && iq4.bytes === 369283648 && /^[0-9a-f]{64}$/.test(iq4.sha256), iq4);
  check('v3 Q4KM 本地條目', q4 && q4.local === true && q4.bytes === 396710464 && /^[0-9a-f]{64}$/.test(q4.sha256), q4);
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-llama-local-'));
  let msg = '';
  try { await LP.llamaEnsureModel(ud, 'qwen3-0.6b-merged-v3-iq4'); } catch (e) { msg = String(e.message || e); }
  check('缺檔拒絕並給期望路徑', /本地模型檔不存在/.test(msg) && msg.includes('merged_v3-IQ4_XS.gguf') && msg.includes('llama-models'), msg);
  check('缺檔不寫 .complete', !fs.existsSync(path.join(ud, 'llama-models', 'qwen3-0.6b-merged-v3-iq4', '.complete')));
  const dir = path.join(ud, 'llama-models', 'demo-local'); fs.mkdirSync(dir, { recursive: true });
  const content = Buffer.from('fake-gguf-content');
  const spec = { local: true, file: 'demo.gguf', bytes: content.length, sha256: crypto.createHash('sha256').update(content).digest('hex') };
  fs.writeFileSync(path.join(dir, 'demo.gguf'), Buffer.from('short'));
  msg = ''; try { await LP.llamaVerifyLocalModel(ud, 'demo-local', spec); } catch (e) { msg = String(e.message || e); }
  check('大小不符拒絕', /大小不符/.test(msg), msg);
  fs.writeFileSync(path.join(dir, 'demo.gguf'), Buffer.alloc(content.length, 7));
  msg = ''; try { await LP.llamaVerifyLocalModel(ud, 'demo-local', spec); } catch (e) { msg = String(e.message || e); }
  check('sha256 不符拒絕', /sha256 不符/.test(msg), msg);
  fs.writeFileSync(path.join(dir, 'demo.gguf'), content);
  const r = await LP.llamaVerifyLocalModel(ud, 'demo-local', spec);
  check('驗證通過寫 .complete', r.ok && r.local && fs.existsSync(path.join(dir, '.complete')), r);
  const st = LP.llamaStatus(ud);
  check('status 暴露本地條目', st.models['qwen3-0.6b-merged-v3-iq4'].local === true && st.models['qwen3-0.6b-merged-v3-iq4'].installed === false, st.models['qwen3-0.6b-merged-v3-iq4']);
  const plan = await LP.llamaInstallPlan(ud, [], 'qwen3-0.6b-merged-v3-iq4');
  check('install plan 本地模型不算下載量', plan.items.some((i) => /本地模型/.test(i.label) && i.bytes === 0), plan);
  const prompt = LP.llamaPrompt('qwen3-0.6b-merged-v3-iq4', [{ role: 'user', content: 'hi' }]);
  check('prompt 走 qwen3 空 think 分支', prompt.includes('<|im_start|>assistant') && prompt.includes('<think>'), prompt.slice(-120));
  console.log(`local-proxy-llama-local: ${ok} ok${bad.length ? ', FAIL ' + bad.join(',') : ''}`);
  if (bad.length) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
