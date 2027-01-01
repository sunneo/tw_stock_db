// 編輯器本體要公開前的清理（只改打包出去的內容，不動 WebServices 原始碼）：只留編輯器用得到的檔、拿掉連公司建置機的功能、
// 改掉公司名稱與內網位址，最後逐檔掃描（文字與二進位都掃），有一處就停。純函式；測試 scripts/docs-editors-clean.test.js。
"use strict";
const zlib = require("zlib"), fs = require("fs"), path = require("path");
const ED = "redmine/plugins/redmine_sharepoint_editors/assets/", AI = "redmine/plugins/redmine_ai_chat/assets/", DESK = "shared-documents-desktop/";
const GONE = ["spe_farm", "spe_remote", "spe_remote_ui"]; // 遠端建置機：桌面版沒有它的伺服器端，IDE 沒有它們時自己會略過
const DROP = [/\/wasm\/domain_resolver_engine\.zip$/, /\/pybridge\/(?!gui\.py$|guitpl\w*\.py$|fa_mp_\w+\.py$|gpu\/|pyopencl_backend\/)/, /\.test\.js$/, /\/redmine_ai_chat\/assets\/images\//, /\/eip_forms\//, /\/assets\/vendor\/tesseract\//, /\/vendor\/(7z-wasm\/|pptxgen|opencc|OPENCC|pinyin|PINYIN|mp4-muxer|MP4_MUXER|viz-global|VIZ_JS|SYMBOLA)/];
const isText = (b) => !b.subarray(0, 8000).includes(0);
const code = (t) => t.replace(/^[ \t]*(\/\/|\*).*$/gm, ""); // 只拿掉整行註解，寧可多留檔案

// 從編輯器出發，留下直接或間接提到的 ai_chat_* 模組（聊天本體 ai_chat.js 不算）
function keep(files) {
  const mod = new Map(), dir = AI + "javascripts/", one = /^[^/]+\.(js|mjs|py)$/, stem = (f) => f.path.slice(dir.length).replace(/\.\w+$/, ""); for (const f of files) if (f.path.startsWith(dir) && one.test(f.path.slice(dir.length))) mod.set(stem(f), f);
  const skip = (p) => DROP.some((r) => r.test(p)) || GONE.some((g) => p === ED + "javascripts/" + g + ".js"), seen = new Set(), todo = files.filter((f) => !f.path.startsWith(AI) && !skip(f.path) && !/\/vendor\//.test(f.path) && /\.(js|mjs|json|py)$/.test(f.path));
  while (todo.length) for (const m of code(todo.pop().data.toString("utf8")).matchAll(/\bai_chat_[a-z0-9_]+\b/g)) if (mod.has(m[0]) && !seen.has(m[0])) { seen.add(m[0]); todo.push(mod.get(m[0])); }
  return files.filter((f) => !skip(f.path) && !(f.path.startsWith(dir) && one.test(f.path.slice(dir.length)) && !seen.has(stem(f))));
}
// 要改掉與不准出現的字（公司、人名、內部系統與主機）不寫在這裡：這個檔案是公開的。
// 放在同資料夾的 docs-editors-clean.private.json（不進版控）：{ "rules": [[正規式, 旗標, 換成]…], "bad": [[名稱, 正規式, 旗標]…] }；沒有它就不准打包。
const PRIVATE = path.join(__dirname, "docs-editors-clean.private.json");
let RULES = [], WORDS = [], ready = false;
function use(o) { RULES = o.rules.map(([r, g, to]) => [new RegExp(r, g), to]); WORDS = o.bad.map(([what, r, g]) => [what, new RegExp(r, g)]); ready = WORDS.length > 0; }
if (fs.existsSync(PRIVATE)) use(JSON.parse(fs.readFileSync(PRIVATE, "utf8")));
const words = (t) => RULES.reduce((a, [r, to]) => a.replace(r, to), t);
function rewrite(f) {
  if (!isText(f.data)) return f; const t = f.data.toString("utf8"); let o = words(t);
  if (f.path === DESK + "formats.json") o = JSON.stringify(JSON.parse(o, (k, v) => (Array.isArray(v) ? v.filter((x) => !GONE.includes(x)) : v)));
  return o === t ? f : { path: f.path, data: Buffer.from(o) };
}
// 192.168.127.x 是模擬器內建的虛擬網路，不是內網；私鑰要有內容才算（程式裡有辨識標頭用的字串）
const BAD = [["內網位址", /(?<![\d.])192\.168\.(?!127\.|0\.0)\d{1,3}\.\d{1,3}(?![\d.])|(?<![\d.])172\.(?:1[6-9]|2\d|3[01])\.(?!0\.0)\d{1,3}\.\d{1,3}(?![\d.])/], ["存取權杖", /gh[pousr]_[A-Za-z0-9]{30}|glpat-[\w-]{20}|xox[bp]-\d{6}/], ["私鑰", /BEGIN [A-Z ]*PRIVATE KEY-----(?:\\n|\s)+[A-Za-z0-9+/=]{40}/]];
// zip／jar／whl 的每個項目、gzip、內嵌的 base64（含再壓一層的）都拆開看
function inner(b, depth) {
  const out = []; if (depth > 2) return out; const push = (name, d) => { if (d && d.length) out.push([name, d], ...inner(d, depth + 1).map(([n, x]) => [name + "/" + n, x])); }, tryz = (f, d) => { try { return f(d); } catch (_) { return null; } };
  if (b[0] === 0x1f && b[1] === 0x8b) push("gzip", tryz(zlib.gunzipSync, b));
  const end = b.length > 22 && b.readUInt32LE(0) === 0x04034b50 ? b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])) : -1;
  if (end >= 0) for (let p = b.readUInt32LE(end + 16), n = b.readUInt16LE(end + 10); n-- > 0 && b.readUInt32LE(p) === 0x02014b50;) {
    const how = b.readUInt16LE(p + 10), size = b.readUInt32LE(p + 20), nl = b.readUInt16LE(p + 28), at = b.readUInt32LE(p + 42), name = b.toString("utf8", p + 46, p + 46 + nl), from = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28), raw = b.subarray(from, from + size);
    out.push([name, Buffer.from(name)]); const d = how === 0 ? raw : how === 8 ? tryz(zlib.inflateRawSync, raw) : null; if (!d && size) throw new Error("zip 項目解不開，沒辦法掃描：" + name); push(name, d); p += 46 + nl + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  if (isText(b)) for (const m of b.toString("latin1").split(/[^A-Za-z0-9+/=]+/)) { if (m.length < 200) continue; const d = Buffer.from(m, "base64"); push("base64", d); const z = tryz(zlib.unzipSync, d) || tryz(zlib.inflateRawSync, d); if (z) push("base64 解壓", z); }
  return out;
}
function scan(files) {
  if (!ready) return ["沒有 docs-editors-clean.private.json，不知道要找哪些字"];
  const out = []; for (const f of files) for (const [n, d] of [["", f.data], ["", Buffer.from(f.path)]].concat(inner(f.data, 0))) {
    const text = isText(d), t = d.toString(text ? "utf8" : "latin1"), wide = text ? "" : d.toString("utf16le");
    for (const [what, r] of WORDS.concat(BAD)) { const m = r.exec(t) || (wide && r.exec(wide)); if (m) out.push(what + "：" + f.path + (n ? "（" + n + "）" : "") + "：" + m[0].slice(0, 60)); }
  }
  return out;
}
const clean = (files) => keep(files).map(rewrite);
module.exports = { clean, keep, rewrite, scan, words, use, GONE, hasWords: () => ready };
