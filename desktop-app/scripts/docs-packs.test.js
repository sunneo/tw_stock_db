// 資產包與完整編輯器主機：打包→切片→合併→核對→安裝；壞片、路徑跳脫；開伺服器、金鑰、執行器隨用隨裝。用法：node scripts/docs-packs.test.js
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert"), http = require("http"), crypto = require("crypto");
const P = require("../docs-packs.js"), D = require("../docs-editors.js"), LIST = require("../docs-packs-list.js"); let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fa-docs-packs-"));
const ask = (url, headers) => new Promise((done, no) => http.get(url, { headers: headers || {} }, (r) => { const b = []; r.on("data", (d) => b.push(d)); r.on("end", () => done({ status: r.statusCode, headers: r.headers, body: Buffer.concat(b) })); }).on("error", no));
(async () => {
  const big = crypto.randomBytes(P.PART + 5000), files = [{ path: "a/b.txt", data: Buffer.from("你好") }, { path: "big.bin", data: big }, { path: "empty", data: Buffer.alloc(0) }];
  const s = P.split("t", "1", P.pack(files), { licence: "x" }); ok(s.parts.length === 2 && s.parts.every((p) => p.size <= P.PART), "每片 ≤20 MB");
  const store = { "manifest.json": Buffer.from(JSON.stringify(s.manifest)) }; s.parts.forEach((p) => { store[p.file] = p.data; });
  const want = { name: "t", label: "t", url: "https://x/t/", sha256: s.manifest.sha256 }, get = async (u) => store[u.slice("https://x/t/".length)], seen = [];
  ok(!P.installed(tmp, want), "還沒裝"); await P.install(tmp, want, { get, progress: (p) => seen.push(p.done) }); ok(P.installed(tmp, want) && seen.length === 3, "裝好、有進度");
  ok(fs.readFileSync(path.join(tmp, "big.bin")).equals(big) && fs.readFileSync(path.join(tmp, "a/b.txt"), "utf8") === "你好" && fs.readFileSync(path.join(tmp, "empty")).length === 0, "內容一樣");
  const bad = Buffer.from(s.parts[1].data); bad[9] ^= 1; const t2 = path.join(tmp, "bad"); await assert.rejects(P.install(t2, want, { get: async (u) => (u.endsWith(".001") ? bad : get(u)) }), /切片核對失敗/); ok(!fs.existsSync(t2), "壞片：什麼都不寫");
  await assert.rejects(P.install(t2, Object.assign({}, want, { sha256: "0".repeat(64) }), { get }), /合併後核對失敗/); ok(!fs.existsSync(t2), "跟釘住的不同：不裝");
  for (const p of ["../x", "/x", "a/../../x", "C:/x", "a\\b"]) assert.throws(() => P.pack([{ path: p, data: Buffer.alloc(1) }]), /路徑不合法/); n++;
  ok(Object.values(LIST).every((x) => /^[0-9a-f]{64}$/.test(x.sha256) && /^https:\/\/raw\.githubusercontent\.com\/sunneo\//.test(x.url)), "清單都有釘住 sha256");
  ok(LIST.editors && LIST.editors.formats.includes("dwg") && !LIST.editors.formats.includes("bin"), "編輯器包在清單裡");
  ok(D.packOf("/plugin_assets/redmine_sharepoint_editors/java/17/index.json").name === "java-17" && D.packOf("/plugin_assets/redmine_sharepoint_editors/dotnet/dotnet.js").name === "dotnet" && D.packOf("/plugin_assets/redmine_ai_chat/clang/SHA256SUMS.txt").name === "cxx-headers" && !D.packOf("/plugin_assets/redmine_sharepoint_editors/java-lib/swt.jar"), "看網址知道要哪一包");

  const proj = path.join(tmp, "proj"); fs.mkdirSync(proj); fs.writeFileSync(path.join(proj, "a.md"), "# hi\n"); fs.writeFileSync(path.join(proj, "b.zzz"), "x"); let asked = null;
  const h = D.host({ userDataDir: path.join(tmp, "ud"), ask: async (b) => { asked = b; return { choices: [{ message: { content: "<think>x</think>B" } }] }; } }), st = await h.status();
  if (!st.installedProgram) { ok(st.ready && (await h.supports("a.docx")) === "docx" && (await h.supports("a.zzz")) === null, "沒裝過：按鈕照樣出現，打開時才下載"); console.log("PASS " + n + "（這台沒有編輯器程式，伺服器部分略過）"); return; }
  for (const f of ["docx", "xlsx", "pptx", "pdf", "odt", "ods", "odp", "md", "ipynb", "dxf", "dwg", "scene"]) ok(await h.supports("x." + f), "支援 " + f);
  const a = await h.address(path.join(proj, "a.md")), r = await ask(a.url), c = { cookie: r.headers["set-cookie"][0].split(";")[0] }; ok(r.status === 302, "進門");
  const page = await ask(a.s.url + r.headers.location, c); ok(page.status === 200 && /spe-root/.test(page.body), "編輯頁"); ok((await ask(a.s.url + r.headers.location)).status === 403, "沒有金鑰不給看");
  const w = await h.address(proj), rw = await ask(w.url), ws = await ask(w.s.url + rw.headers.location, c); ok(w.s === a.s && ws.status === 200 && /"terminal":true/.test(ws.body), "同一個資料夾共用伺服器；專案頁有終端機");
  ok(/open=\d+/.test(decodeURIComponent((await h.address(path.join(proj, "a.md"), "project")).url)), "專案開到指定的檔");
  const csrf = /csrf-token" content="(\w+)"/.exec(page.body)[1], post = (p, d) => fetch(a.s.url + "/projects/local/office/" + p, { method: "POST", headers: { cookie: c.cookie, "x-csrf-token": csrf, "content-type": "application/json" }, body: JSON.stringify(d) }).then((x) => x.json());
  ok((await post("ai/choose", { messages: [{ role: "user", content: "?" }], letters: ["A", "B"] })).index === 1 && asked.messages.length === 1, "AI 轉給 FA 的模型");
  ok((await h.supports("b.zzz")) === null, "認不得的格式不出現按鈕"); // 真的主視窗路徑：請求送給渲染端代答；渲染端回錯誤就照實給編輯器
  let reply = (id) => h2.answer(id, { choices: [{ message: { content: "嗨" } }] }); const h2 = D.host({ userDataDir: path.join(tmp, "ud2"), getMainWindow: () => ({ isDestroyed: () => false, webContents: { send: (ch, m) => { if (m.type === "ai") setTimeout(() => reply(m.id), 5); } } }) });
  const b = await h2.address(path.join(proj, "a.md")), rb = await ask(b.url), cb = rb.headers["set-cookie"][0].split(";")[0], tok = /csrf-token" content="(\w+)"/.exec((await ask(b.s.url + rb.headers.location, { cookie: cb })).body)[1];
  const chat = () => fetch(b.s.url + "/projects/local/office/ai", { method: "POST", headers: { cookie: cb, "x-csrf-token": tok, "content-type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }) }).then((x) => x.json());
  ok((await chat()).choices[0].message.content === "嗨", "渲染端代答"); reply = (id) => h2.answer(id, { error: "沒有設定模型" }); ok(/沒有設定模型/.test((await chat()).error.message), "錯誤照實回"); h2.close();
  h.close(); console.log("PASS " + n);
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => { fs.rmSync(tmp, { recursive: true, force: true }); setTimeout(() => process.exit(), 100); });
