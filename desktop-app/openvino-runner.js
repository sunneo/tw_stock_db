// openvino-runner.js —— 桌面版原生 OpenVINO GenAI（Qwen 離線 LLM）。主行程模組，由 main-ext.js 掛上 IPC。
// 執行環境（openvino-node＋openvino-genai-node＋OpenVINO runtime）第一次使用時下載到 userData\ov-runtime（與模型相同：不用重裝）。
//   下載來源：storage.openvinotoolkit.org（runtime tar.gz，與 openvino-node 的 install 腳本相同網址）、registry.npmjs.org（兩個 npm 套件的 tgz）。
//   解壓用系統的 tar（Windows 10 以上內建 bsdtar）。
// 不用 npm／npx：使用者機器沒有 Node 的 npm；直接抓 tgz。
"use strict";
const fs = require("fs");
const path = require("path");
const https = require("https");
const { execFile } = require("child_process");
const { createRequire } = require("module");

const OV_VERSION = "2026.5.0";
const RUNTIME_URL = `https://storage.openvinotoolkit.org/repositories/openvino/nodejs_bindings/${OV_VERSION}/${process.platform}/openvino_nodejs_bindings_${process.platform}_${OV_VERSION}_${process.arch}.tar.gz`;
const GENAI_VERSION = "2026.5.0.0";
const GENAI_RUNTIME_URL = `https://storage.openvinotoolkit.org/repositories/openvino_genai/nodejs_bindings/${GENAI_VERSION}/${process.platform}/openvino_genai_nodejs_bindings_${process.platform}_${GENAI_VERSION}_${process.arch}.tar.gz`;
const NPM_TGZ = {
  "openvino-node": `https://registry.npmjs.org/openvino-node/-/openvino-node-${OV_VERSION}.tgz`,
  "openvino-genai-node": `https://registry.npmjs.org/openvino-genai-node/-/openvino-genai-node-${OV_VERSION}.tgz`,
};

let _mods = null;        // { ov, genai } 載入後快取
const _pipes = new Map(); // key = modelDir|device → pipeline
const _cancel = new Set(); // requestId 取消旗標

function rootOf(userData) { return path.join(userData, "ov-runtime"); }
function readReady(userData) {
  try { const r = JSON.parse(fs.readFileSync(path.join(rootOf(userData), "ready.json"), "utf8")); return r && r.version === OV_VERSION ? r : null; } catch (_) { return null; }
}
function status(userData) { return { ready: !!readReady(userData), version: OV_VERSION, dir: rootOf(userData), platform: process.platform, arch: process.arch }; }

function download(url, dest, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 5) {
        res.resume(); return resolve(download(new URL(res.headers.location, url).toString(), dest, onProgress, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error("下載失敗 HTTP " + res.statusCode + "：" + url)); }
      const total = Number(res.headers["content-length"]) || 0; let got = 0;
      const out = fs.createWriteStream(dest);
      res.on("data", (c) => { got += c.length; if (onProgress) onProgress(got, total); });
      res.on("end", () => { if (total && got !== total) { out.destroy(); reject(new Error("下載不完整：" + got + "／" + total + " 位元組")); } });
      res.pipe(out);
      out.on("finish", () => out.close(() => resolve(dest)));
      out.on("error", reject); res.on("error", reject);
    });
    req.on("error", reject);
  });
}
// 用系統的 tar（Windows：System32	ar.exe；Git 的 GNU tar 會把 C: 當成主機名稱）
const TAR = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\Windows", "System32", "tar.exe") : "tar";
function tarExtract(file, dest, strip) {
  fs.mkdirSync(dest, { recursive: true });
  const args = ["-xzf", file, "-C", dest]; if (strip) args.push("--strip-components=1");
  return new Promise((resolve, reject) => execFile(TAR, args, (err, _so, se) => (err ? reject(new Error("解壓失敗：" + (se || err.message))) : resolve())));
}

// 第一次使用：下載並解壓 runtime 與兩個 npm 套件。已就緒就直接返回。
async function ensureRuntime(userData, onProgress) {
  if (readReady(userData)) return status(userData);
  const root = rootOf(userData); fs.mkdirSync(root, { recursive: true });
  const prog = (stage) => (got, total) => { if (onProgress) onProgress({ stage, got, total }); };
  // 1) OpenVINO runtime（DLL）放進 openvino-node 的 bin 目錄（與 openvino-node 的 install 腳本同一位置）
  const rtTgz = path.join(root, "runtime.tar.gz");
  await download(RUNTIME_URL, rtTgz, prog("runtime"));
  const bin = path.join(root, "node_modules", "openvino-node", "bin");
  await tarExtract(rtTgz, bin, false);
  fs.unlinkSync(rtTgz);
  // 2) npm 套件（tgz 內是 package/ 一層）
  for (const [name, url] of Object.entries(NPM_TGZ)) {
    const f = path.join(root, name + ".tgz");
    await download(url, f, prog(name));
    await tarExtract(f, path.join(root, "node_modules", name), true);
    fs.unlinkSync(f);
  }
  // 3) GenAI 原生 addon＋DLL（openvino-genai-node 的 install 腳本同一網址）
  const gaTgz = path.join(root, "genai-runtime.tar.gz");
  await download(GENAI_RUNTIME_URL, gaTgz, prog("genai-runtime"));
  await tarExtract(gaTgz, path.join(root, "node_modules", "openvino-genai-node", "bin"), false);
  fs.unlinkSync(gaTgz);
  fs.writeFileSync(path.join(root, "ready.json"), JSON.stringify({ version: OV_VERSION, at: new Date().toISOString() }));
  return status(userData);
}

function mods(userData) {
  if (_mods) return _mods;
  if (!readReady(userData)) throw new Error("OpenVINO 執行環境尚未安裝（先呼叫 ensureRuntime）");
  const req = createRequire(path.join(rootOf(userData), "noop.js"));
  _mods = { ov: req("openvino-node").addon, genai: req("openvino-genai-node") };
  return _mods;
}

// 可用裝置（CPU／GPU／NPU）與名稱
function devices(userData) {
  const { ov } = mods(userData);
  const core = new ov.Core();
  return core.getAvailableDevices().map((d) => {
    let name = d; try { name = core.getProperty(d, "FULL_DEVICE_NAME"); } catch (_) { /* 沒有名稱就用代號 */ }
    return { device: d, name: String(name) };
  });
}

// 載入 LLM 管線；CACHE_DIR 放在 userData\ov-cache\<裝置>，NPU 編譯結果可重用（冷啟動編譯 10–60 秒）。
async function loadPipeline(userData, modelDir, device) {
  const key = modelDir + "|" + device;
  if (_pipes.has(key)) return { pipe: _pipes.get(key), initMs: 0, cached: true };
  const { genai } = mods(userData);
  const cacheDir = path.join(userData, "ov-cache", String(device).toUpperCase());
  fs.mkdirSync(cacheDir, { recursive: true });
  const t0 = Date.now();
  const pipe = await genai.LLMPipeline(modelDir, device, { CACHE_DIR: cacheDir });
  _pipes.set(key, pipe);
  return { pipe, initMs: Date.now() - t0, cached: false };
}

// Qwen3 對話格式（thinking 關）：空的 <think></think> 接在 assistant 開頭。與 WebNN 路線的提示詞一致。
function buildQwenPrompt(messages) {
  let s = "";
  for (const m of messages || []) {
    const role = m.role === "assistant" ? "assistant" : m.role === "system" ? "system" : "user";
    s += "<|im_start|>" + role + "\n" + String(m.content || "") + "<|im_end|>\n";
  }
  return s + "<|im_start|>assistant\n<think>\n\n</think>\n\n";
}
function stripThink(text) { return String(text || "").replace(/<think>[\s\S]*?<\/think>/g, "").replace(/^\s+/, "").trim(); }

// 串流生成。onChunk(text) 每個 token 片段呼叫一次；cancel(requestId) 可中止。
async function generate(userData, { requestId, modelDir, device, messages, maxNewTokens, onChunk }) {
  const { genai } = mods(userData);
  const { pipe, initMs } = await loadPipeline(userData, modelDir, device);
  const prompt = buildQwenPrompt(messages);
  let first = null, n = 0; const t1 = Date.now();
  const cfg = { max_new_tokens: Number(maxNewTokens) > 0 ? Number(maxNewTokens) : 128, do_sample: false };
  const res = await pipe.generate(prompt, cfg, (chunk) => {
    if (first === null) first = Date.now() - t1;
    n++;
    if (onChunk) { try { onChunk(String(chunk)); } catch (_) { /* 回呼出錯不影響生成 */ } }
    return _cancel.has(requestId) ? genai.StreamingStatus.CANCEL : genai.StreamingStatus.RUNNING;
  });
  _cancel.delete(requestId);
  const genMs = Date.now() - t1;
  const raw = Array.isArray(res.texts) ? res.texts[0] : res;
  return { text: stripThink(raw), raw: String(raw || ""), device, initMs, firstChunkMs: first, chunks: n, genMs, tokS: genMs > 0 ? +(n / (genMs / 1000)).toFixed(2) : null };
}
function cancel(requestId) { _cancel.add(requestId); }
function unload() { _pipes.clear(); }

module.exports = { OV_VERSION, status, ensureRuntime, devices, loadPipeline, generate, cancel, unload, buildQwenPrompt, stripThink };
