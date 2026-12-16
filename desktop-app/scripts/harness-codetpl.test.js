// codetpl（程式模板化的升版／回移植）移植測試：純 node，不開桌面程式。
// 對照參考版 codetpl.py 的 practice() 與各函式的行為。
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const C = require(path.join(ROOT, "renderer/src/harness/codetpl_core.js"));

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log("  ok  " + name); }
  catch (e) { fail++; console.log("  FAIL " + name + "\n       " + String(e && e.message || e).split("\n").slice(0, 3).join("\n       ")); }
}

console.log("practice（與參考版相同的案例）");
t("practice() 通過：舊→新的 load 搬到舊分支，API 名稱翻回舊版，其餘保留", () => {
  const p = C.practice();
  assert.strictEqual(p.ok, true, p.text);
  assert.deepStrictEqual(p.patches, ["replace load"]);
  assert.deepStrictEqual(p.report, [{ patch: "load", op: "replace", method: "name" }]);
});
t("結果逐段正確（import sys 保留、helper 保留、load 換成新版並翻名）", () => {
  const p = C.practice();
  assert.ok(p.text.indexOf("import sys\n") === 0);
  assert.ok(p.text.indexOf("    f = old_api_open(path, mode='r')\n    data = f.read()\n    f.close()\n    return data\n") !== -1);
  assert.ok(p.text.indexOf("def helper():\n    return 42\n") !== -1);
  assert.ok(p.text.endsWith("\n"));
});

console.log("節點與行為");
t("parseNodesPy：頂層 def、class、import 都切出，def 的 source 是整段、span 正確", () => {
  const ns = C.parseNodesPy("import os\n\ndef a():\n    return 1\n\nclass B:\n    x = 2\n");
  assert.deepStrictEqual(ns.map((n) => [n.kind, n.name]), [["Import", ""], ["FunctionDef", "a"], ["ClassDef", "B"]]);
  assert.deepStrictEqual(ns[1].span, [3, 4]);
  assert.strictEqual(ns[1].source, "def a():\n    return 1");
  assert.strictEqual(ns[0].source, "import os", "非 def 節點的 source 只取首行（參考版行為）");
});
t("behavior：calls 排序去重、returns、loops、branches", () => {
  const b = C.behavior("def f(x):\n    for i in x:\n        if g(i):\n            return h(i)\n    return g(1)\n");
  assert.deepStrictEqual(b.calls, ["g", "h"]);
  assert.strictEqual(b.returns, true);
  assert.strictEqual(b.loops, 1);
  assert.strictEqual(b.branches, 1);
});
t("toTemplate：signature 格式與參考版相同（kind|calls=…|ret=True|loop=…|branch=…）", () => {
  const n = C.parseNodesPy("def f():\n    return g()\n")[0];
  assert.strictEqual(C.toTemplate(n).signature, "FunctionDef|calls=g|ret=True|loop=0|branch=0");
});

console.log("退化階梯（L0／L1／L2）");
t("完整程式 → 全部 level 0", () => {
  const ns = C.parseNodesDegraded("def a():\n    return 1\n");
  assert.ok(ns.every((n) => n.level === 0));
});
t("壞掉的區塊降為 token（level 1），好的區塊照常（level 1，但仍是節點）", () => {
  const ns = C.parseNodesDegraded("def f(:\n  x\n\ndef g():\n    return 1\n");
  const g = ns.find((n) => n.name === "g");
  assert.ok(g && g.kind === "FunctionDef" && g.level === 1 && g.span[0] === 4, JSON.stringify(g));
  assert.ok(ns.some((n) => n.kind.indexOf("token:") === 0 && n.level === 1), "壞區塊要有 token 節點");
});
t("tokenNodes：永不失敗，每個非空白 token 一個節點，kind 為 token:類別", () => {
  const ns = C.tokenNodes("x = f(1)\n");
  assert.deepStrictEqual(ns.map((n) => n.source), ["x", "=", "f", "(", "1", ")"]);
  assert.ok(ns.every((n) => n.level === 2));
  assert.strictEqual(ns[0].kind, "token:name");
  assert.strictEqual(ns[4].kind, "token:number");
});

console.log("patch AST 化與 matching");
t("diffNodes：新增→add、刪除→delete、改內容→replace", () => {
  const ps = C.diffNodes("def a():\n    return 1\n\ndef b():\n    return 2\n", "def a():\n    return 9\n\ndef c():\n    return 3\n");
  assert.deepStrictEqual(ps.map((p) => p.op + ":" + p.name).sort(), ["add:c", "delete:b", "replace:a"]);
});
t("matchPatch：名稱找不到時用行為簽名；都找不到回 miss（不猜）", () => {
  const target = C.parseNodesPy("def zz():\n    return g()\n");
  const byName = C.matchPatch({ name: "zz", op: "replace" }, target);
  assert.strictEqual(byName.method, "name");
  const bySig = C.matchPatch({ name: "other", op: "replace", old_template: { signature: "FunctionDef|calls=g|ret=True|loop=0|branch=0" } }, target);
  assert.strictEqual(bySig.method, "behavior-signature");
  const miss = C.matchPatch({ name: "nope", op: "replace" }, target);
  assert.strictEqual(miss.method, "miss");
  assert.strictEqual(miss.node, null);
});
t("applyTemplatePatch：找不到就回報 miss，目標原樣保留", () => {
  const target = "def keep():\n    x = 1\n";
  const ps = C.diffNodes("def a():\n    return 1\n", "def a():\n    return 2\n");
  const r = C.applyTemplatePatch(target, ps, {});
  assert.strictEqual(r.text, target);
  assert.strictEqual(r.report[0].method, "miss");
});
t("applyTemplatePatch：delete 會移除命中的節點", () => {
  const target = "def a():\n    return 1\n\ndef b():\n    return 2\n";
  const ps = C.diffNodes("def a():\n    return 1\n\ndef b():\n    return 2\n", "def b():\n    return 2\n");
  const r = C.applyTemplatePatch(target, ps, {});
  assert.strictEqual(r.text.indexOf("def a"), -1);
  assert.ok(r.text.indexOf("def b") !== -1);
});

console.log("嵌入環境（vm）與工具接線");
t("嵌入區塊內 FaCodeTpl 能跑 practice()", () => {
  const src = fs.readFileSync(path.join(ROOT, "renderer/src/floating-assistant.js"), "utf8");
  const a = src.indexOf("/* MERGE3-BEGIN */"), b = src.indexOf("/* MERGE3-END */");
  assert.ok(a > 0 && b > a);
  const ctx = vm.createContext({});
  const T = vm.runInContext(src.slice(a, b) + "\n;FaCodeTpl", ctx);
  assert.strictEqual(T.practice().ok, true);
});
t("工具 code_template_port 已註冊、閘門存在，並在程式領域清單內", () => {
  const src = fs.readFileSync(path.join(ROOT, "renderer/src/floating-assistant.js"), "utf8");
  assert.ok(/registerOptional\('code_template_port',/.test(src));
  assert.ok(/if \(!this\._mergeSwitchOn\(\)\) return \{ ok: false, error: '三方合併開關未開/.test(src));
  assert.ok((src.match(/'code_template_port'/g) || []).length >= 3);
});

console.log("\n" + pass + " 通過、" + fail + " 失敗");
process.exit(fail ? 1 : 0);
