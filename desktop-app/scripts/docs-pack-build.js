// 把 WebServices 的編輯器與執行器做成資產包（docs-packs.js 的格式，每片 ≤20 MB＋manifest.json），並更新 docs-packs-list.js 釘住的 sha256。
// 用法：node scripts/docs-pack-build.js <輸出資料夾> [包名…]　（不給包名＝全做）。editors 是自己的程式：先過 docs-editors-clean.js 清掉公司與內網字樣；每一包都要掃描通過才會打包
// 只寫輸出資料夾與 docs-packs-list.js，不 push。
"use strict";
const fs = require("fs"), path = require("path"), P = require("../docs-packs.js"), C = require("./docs-editors-clean.js");
const APP = path.join(__dirname, ".."), SRC = process.env.FA_DOCS_EDITORS_ROOT || path.join(APP, "..", "..", "WebServices");
const BASE = "https://raw.githubusercontent.com/sunneo/wspi-wasm-assets/main/docs-runtimes/";
const D = "shared-documents-desktop/", PL = "redmine/plugins/", AI = PL + "redmine_ai_chat/assets/", ED = PL + "redmine_sharepoint_editors/assets/";
const java = (v) => ({ label: "Java " + v + " 類別庫", version: fs.existsSync(path.join(SRC, D, "runtimes/java", v, "README.txt")) ? (/build ([^)\s]+)/.exec(fs.readFileSync(path.join(SRC, D, "runtimes/java", v, "README.txt"), "utf8")) || [0, v])[1].replace(/[^\w.-]+/g, "-") : v, dirs: [D + "runtimes/java/" + v], licence: "GPL-2.0 with Classpath Exception（包內 legal/）", source: "https://github.com/openjdk" });
const PACKS = {
  "java-8": java("8"), "java-11": java("11"), "java-17": java("17"),
  dotnet: { label: ".NET 執行器與編譯器", version: "7.0.20", dirs: [D + "runtimes/dotnet"], licence: "MIT（包內 legal/）", source: "https://github.com/dotnet" },
  "cxx-headers": { label: "C/C++ 標頭", version: "22.0.0-git20695-13", dirs: [AI + "clang"], licence: "Apache-2.0 WITH LLVM-exception；wasi-libc 多重授權（包內 share/doc/fa-clang/licenses/）", source: "https://www.npmjs.com/package/@yowasp/clang" },
  editors: { label: "完整編輯器", clean: true, version: "1", licence: "編輯器程式：sunneo；第三方元件的授權見包內各 LICENSE／NOTICE／COPYING 檔與 NOTICE-editors.md", source: "https://github.com/sunneo/wspi-wasm-assets", dirs: [D + "web", ED.slice(0, -1)].concat(["javascripts", "stylesheets", "vendor", "wasm", "toolwire", "harness", "pybridge", "treesitter", "code_meaning", "codewrite", "elf-lib", "eip_forms", "images", "examples"].map((x) => AI + x)),
    files: ["server.js", "store.js", "tracker.js", "redmine.js", "zip.js", "formats.js", "formats.json", "paths.js"].map((x) => D + x).concat(fs.existsSync(path.join(SRC, "redmine/public/javascripts")) ? fs.readdirSync(path.join(SRC, "redmine/public/javascripts")).filter((x) => /^jquery-.*-ui-.*\.js$/.test(x)).map((x) => "redmine/public/javascripts/" + x) : []) },
};
const walk = (rel, out) => { for (const e of fs.readdirSync(path.join(SRC, rel), { withFileTypes: true })) { if (e.name === "__pycache__" || e.name === "node_modules") continue; const r = rel + "/" + e.name; if (e.isDirectory()) walk(r, out); else if (e.isFile()) out.push(r); } return out; };

const [out, ...names] = process.argv.slice(2); if (!out) { console.log("用法：node scripts/docs-pack-build.js <輸出資料夾> [包名…]"); process.exit(1); }
const file = path.join(APP, "docs-packs-list.js"), list = fs.existsSync(file) ? Object.assign({}, require(file)) : {};
for (const name of names.length ? names : Object.keys(PACKS)) {
  const k = PACKS[name]; if (!k) throw new Error("沒有這一包：" + name);
  let files = k.dirs.reduce((a, d) => walk(d, a), []).concat(k.files || []).map((p) => ({ path: p, data: fs.readFileSync(path.join(SRC, p)) }));
  if (k.clean) { const n = files.length; files = C.clean(files).concat([{ path: D + "NOTICE-editors.md", data: fs.readFileSync(path.join(__dirname, "docs-editors-notice.md")) }]); console.log("清理：" + n + " → " + files.length + " 個檔"); }
  const bad = C.scan(files); if (bad.length) { console.error("掃描沒過（" + bad.length + " 處），不打包 " + name + "：\n" + bad.slice(0, 40).join("\n")); process.exit(1); }
  const r = P.split(name, k.version, P.pack(files), { files: files.length, label: k.label, licence: k.licence, source: k.source }), dir = path.join(out, name, k.version);
  fs.mkdirSync(dir, { recursive: true }); for (const p of r.parts) fs.writeFileSync(path.join(dir, p.file), p.data); fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(r.manifest, null, 2) + "\n");
  list[name] = { name, label: k.label, url: BASE + name + "/" + encodeURIComponent(k.version) + "/", sha256: r.manifest.sha256, size: r.manifest.size };
  if (k.clean) list[name].formats = Object.keys(JSON.parse(files.find((f) => f.path === D + "formats.json").data).formats).filter((x) => x !== "bin");
  console.log(name + " " + k.version + "：" + files.length + " 個檔、" + (r.manifest.size / 1048576).toFixed(1) + " MB、" + r.parts.length + " 片");
}
fs.writeFileSync(file, "// 由 scripts/docs-pack-build.js 產生：可以下載的資產包與釘住的 sha256。\n\"use strict\";\nmodule.exports = " + JSON.stringify(list, null, 2) + ";\n");
