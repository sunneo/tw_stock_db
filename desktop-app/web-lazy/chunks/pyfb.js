const FaPyFallback=function(){const e={};return function(e,t){var r,s;r=void 0!==t?t:this,s=function(){"use strict";const e={blocks:50,textChars:2e4,svgChars:5e5,imageChars:5e6,videoChars:5e6,tableRows:500,tableCols:50,paramJsonChars:2e5,needChars:2e3,stdoutChars:2e6},t=["text","table","svg","image","video","chart","widget"],r={text:"text",table:"table-viewer",svg:"inline-svg",image:"inline-image",video:"inline-video",chart:"chart-viewer",widget:"widget-registry"},s="<<FA_BLOCKS>>",n="<<END_FA_BLOCKS>>",o=String.raw`import base64, json, sys
P = json.loads(base64.b64decode("__B64__").decode("utf-8"))
BLOCKS = []
def emit(kind, **kw):
    b = {"kind": kind}
    b.update(kw)
    BLOCKS.append(b)
`,a=String.raw`
sys.stdout.write("\n<<FA_BLOCKS>>" + json.dumps(BLOCKS, ensure_ascii=True) + "<<END_FA_BLOCKS>>\n")
`,i={table_from_data:{id:"table_from_data",title:"表格資料整理（csv → 排序 → 表格）",keywords:["表格","csv","CSV","排序","整理","統計","試算表","列表","欄位"],params:{csv:{type:"string",required:!0,maxChars:1e6,desc:"csv 文字（第一列是欄位名）"},sort_by:{type:"string",required:!1,desc:"排序用的欄位名（不在欄位裡就不排）"},desc:{type:"boolean",required:!1,desc:"是否由大到小"},title:{type:"string",required:!1,desc:"表格標題"}},body:String.raw`import csv, io
text = str(P.get("csv", ""))
rows = list(csv.reader(io.StringIO(text)))
if not rows:
    raise SystemExit("csv 是空的")
header, body = rows[0], rows[1:]
key = P.get("sort_by")
if key in header:
    i = header.index(key)
    body.sort(key=lambda r: (r[i] if i < len(r) else ""), reverse=bool(P.get("desc")))
emit("text", text="共 %d 列" % len(body))
emit("table", title=str(P.get("title", "")), columns=header, rows=body[:500])
`},svg_chart:{id:"svg_chart",title:"長條圖（labels／values → SVG）",keywords:["圖","畫","長條","柱狀","圓餅","chart","Chart","視覺化","圖表"],params:{labels:{type:"array",required:!0,maxItems:200,desc:"每一根長條的名稱"},values:{type:"array",required:!0,maxItems:200,desc:"每一根長條的數值（數字）"},title:{type:"string",required:!1,desc:"圖的標題"}},body:String.raw`import html
labels = [str(x) for x in P["labels"]]
values = [float(x) for x in P["values"]]
if len(labels) != len(values) or not labels:
    raise SystemExit("labels 與 values 長度要相同且不能是空的")
W, H, PAD = 640, 360, 40
top = PAD + 20
n = len(values)
mx = max(max(values), 0) or 1.0
bw = (W - 2 * PAD) / n
parts = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" width="%d" height="%d">' % (W, H, W, H)]
parts.append('<text x="%d" y="24" font-size="16">%s</text>' % (PAD, html.escape(str(P.get("title", "")))))
for i, (lab, v) in enumerate(zip(labels, values)):
    h = (H - top - PAD) * max(v, 0) / mx
    x = PAD + i * bw + bw * 0.15
    y = H - PAD - h
    parts.append('<rect x="%.1f" y="%.1f" width="%.1f" height="%.1f" fill="#4e79a7"/>' % (x, y, bw * 0.7, h))
    parts.append('<text x="%.1f" y="%d" font-size="12" text-anchor="middle">%s</text>' % (x + bw * 0.35, H - PAD + 16, html.escape(lab)))
    parts.append('<text x="%.1f" y="%.1f" font-size="12" text-anchor="middle">%s</text>' % (x + bw * 0.35, y - 4, "%g" % v))
parts.append("</svg>")
emit("svg", title=str(P.get("title", "")), svg="".join(parts))
`},text_calc:{id:"text_calc",title:"算式計算（白名單 AST，只允許數字與四則／次方／取餘）",keywords:["計算","算","等於","多少","加","減","乘","除","百分之","%","平方","次方"],params:{expression:{type:"string",required:!0,maxChars:200,desc:"算式，例如 (3+4)*2**3"}},body:String.raw`import ast, operator
OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
       ast.Div: operator.truediv, ast.Pow: operator.pow, ast.Mod: operator.mod, ast.FloorDiv: operator.floordiv}
def ev(n):
    if isinstance(n, ast.Expression):
        return ev(n.body)
    if isinstance(n, ast.Constant) and isinstance(n.value, (int, float)) and not isinstance(n.value, bool):
        return n.value
    if isinstance(n, ast.BinOp) and type(n.op) in OPS:
        a = ev(n.left)
        b = ev(n.right)
        if isinstance(n.op, ast.Pow) and abs(b) > 1000:
            raise ValueError("指數太大")
        return OPS[type(n.op)](a, b)
    if isinstance(n, ast.UnaryOp) and isinstance(n.op, (ast.UAdd, ast.USub)):
        v = ev(n.operand)
        return v if isinstance(n.op, ast.UAdd) else -v
    raise ValueError("不允許的運算式")
expr = str(P.get("expression", ""))
val = ev(ast.parse(expr, mode="eval"))
emit("text", text="%s = %s" % (expr, val))
`}};function l(){return Object.keys(i)}function p(e,t){const r=String(t||"");let s=0;for(const t of e.keywords)r.indexOf(t)>=0&&s++;return s}function c(t,r){const s=i[String(t)],n=[];if(!s)return{ok:!1,errors:["未知模板"]};const o=r||{};let a="";try{a=JSON.stringify(o)}catch(e){return{ok:!1,errors:["params 無法序列化"]}}a.length>e.paramJsonChars&&n.push("params 太大（上限 "+e.paramJsonChars+" 字元）");for(const[e,t]of Object.entries(s.params)){const r=o[e];null!=r?("string"===t.type&&"string"!=typeof r?n.push(e+" 應為字串"):"boolean"===t.type&&"boolean"!=typeof r?n.push(e+" 應為布林值"):"array"===t.type&&(Array.isArray(r)?t.maxItems&&r.length>t.maxItems&&n.push(e+" 超過 "+t.maxItems+" 項"):n.push(e+" 應為陣列")),"string"===t.type&&t.maxChars&&r.length>t.maxChars&&n.push(e+" 超過 "+t.maxChars+" 字元")):t.required&&n.push("缺少必填欄位 "+e)}for(const e of Object.keys(o))s.params[e]||n.push("未知欄位 "+e);return{ok:0===n.length,errors:n}}function d(e,t){const r=i[String(e)];if(!r)return{ok:!1,errors:["未知模板"]};const s=c(e,t);if(!s.ok)return{ok:!1,errors:s.errors};const n=(l=JSON.stringify(t||{}),"undefined"!=typeof Buffer?Buffer.from(l,"utf8").toString("base64"):btoa(unescape(encodeURIComponent(l))));var l;return{ok:!0,script:o.replace("__B64__",n)+r.body+a,template:r.id}}function u(r){const o=String(r||"");if(o.length>e.stdoutChars)return{ok:!1,error:"stdout 太大",blocks:[],warnings:[]};const a=o.lastIndexOf(s),i=o.lastIndexOf(n);if(a<0||i<0||i<a)return{ok:!1,error:"腳本沒有輸出 blocks 標記",blocks:[],warnings:[]};let l;try{l=JSON.parse(o.slice(a+13,i))}catch(e){return{ok:!1,error:"blocks JSON 解析失敗："+String(e&&e.message||e),blocks:[],warnings:[]}}if(!Array.isArray(l))return{ok:!1,error:"blocks 不是陣列",blocks:[],warnings:[]};const p=[];let c=l;c.length>e.blocks&&(p.push("blocks 超過 "+e.blocks+"，已截斷"),c=c.slice(0,e.blocks));const d=[];for(const r of c){if(!r||"object"!=typeof r||t.indexOf(r.kind)<0){p.push("略過不認得的 block："+(r&&r.kind));continue}const s=Object.assign({},r);if("text"===s.kind)s.text=String(s.text||""),s.text.length>e.textChars&&(s.text=s.text.slice(0,e.textChars),p.push("文字已截斷"));else if("svg"===s.kind){if(s.svg=String(s.svg||""),s.svg.length>e.svgChars){p.push("svg 過大，略過");continue}if(!/^\s*<svg[\s>]/.test(s.svg)){p.push("svg 格式不對，略過");continue}}else if("image"===s.kind){if("string"!=typeof s.src||!/^data:image\//.test(s.src)||s.src.length>e.imageChars){p.push("image 來源不合法，略過");continue}}else if("video"===s.kind){if("string"!=typeof s.src||!/^data:video\//.test(s.src)&&!/^https:\/\//.test(s.src)||s.src.length>e.videoChars){p.push("video 來源不合法，略過");continue}}else if("table"===s.kind){const t=Array.isArray(s.columns)?s.columns.slice(0,e.tableCols):[],r=Array.isArray(s.rows)?s.rows:[];r.length>e.tableRows&&p.push("表格列數超過 "+e.tableRows+"，已截斷"),s.columns=t.map(String),s.rows=r.slice(0,e.tableRows).map(t=>Array.isArray(t)?t.slice(0,e.tableCols).map(e=>String(null==e?"":e)):[])}else if("widget"===s.kind&&("string"!=typeof s.widget||!s.widget)){p.push("widget 缺少名稱，略過");continue}d.push(s)}return{ok:!0,blocks:d,warnings:p}}function m(e){return r[e]||"text"}function f(e,t){const r=t||{},s=e||{};if(s.returncode&&0!==s.returncode)return{ok:!1,error:"腳本執行失敗（returncode "+s.returncode+"）",stderr:String(s.stderr||"").slice(0,4e3),template:r.template||null};const n=u(s.stdout);return n.ok?{ok:!0,template:r.template||null,blocks:n.blocks,warnings:n.warnings,viewers:n.blocks.map(e=>m(e.kind)),ask_save:n.blocks.length>0}:{ok:!1,error:n.error,stderr:String(s.stderr||"").slice(0,4e3),template:r.template||null}}function g(e){return!!e&&!0===e.show_terminal}const b=["sys","json","csv","io","base64","html","ast","operator","math","re","datetime","collections","itertools","functools","string","random","time","textwrap","decimal","fractions","statistics","heapq","bisect","copy","enum","dataclasses","typing","hashlib","struct","array","unicodedata"],h={subprocess:"沒有子行程（Pyodide 不能開 shell）",socket:"沒有原始網路",ctypes:"沒有原生函式庫",multiprocessing:"沒有多行程",threading:"Pyodide 無執行緒",tkinter:"沒有 GUI 工具包",urllib:"沒有網路（需透過 pybridge 的 fetch）",requests:"沒有網路（需透過 pybridge 的 fetch）",http:"沒有網路（需透過 pybridge）",ftplib:"沒有網路",smtplib:"沒有網路",numpy:"需要 Pyodide loadPackage（目前未載入）",pandas:"需要 Pyodide loadPackage（目前未載入）",matplotlib:"需要 Pyodide loadPackage（目前未載入）",PIL:"需要 micropip（目前未載入）"};function y(e){const t=new Set,r=/^\s*(?:import\s+([A-Za-z_][\w.]*(?:\s*,\s*[A-Za-z_][\w.]*)*)|from\s+([A-Za-z_][\w.]*)\s+import\b)/gm;let s;for(;null!==(s=r.exec(String(e||"")));){const e=s[1]?s[1].split(",").map(e=>e.trim().split(/\s+as\s+/)[0]):[s[2]];for(const r of e)t.add(r.split(".")[0])}return Array.from(t)}function k(e){const t=[],r=[];for(const s of y(e))h[s]?r.push({module:s,reason:h[s]}):b.indexOf(s)>=0?t.push(s):r.push({module:s,reason:"未在已驗證支援清單內（未確認 emulator 能否執行）"});return{supported:t,unsupported:r}}function v(e,t){const r=t||{};return"$ python "+String(e||"script")+"  （同一 runner，顯示用）\r\n"+String(r.stdout||"")+(r.stderr?"\n[stderr]\n"+String(r.stderr):"")+"\n[exit "+(null==r.returncode?"?":r.returncode)+"]\n"}return{LIMITS:e,KINDS:t,MARK_BEGIN:s,MARK_END:n,templateIds:l,TEMPLATES:Object.fromEntries(Object.entries(i).map(([e,t])=>[e,{id:t.id,title:t.title,params:t.params}])),pickTemplate:function(e,t,r){if(null!=e&&""!==e){const t=i[String(e)];return t?{ok:!0,template:t,params:r||{},by:"model"}:{ok:!1,reason:"unknown_template",error:"沒有這個模板："+String(e)+"。可用："+l().join("、")}}let s=null,n=0;for(const e of l()){const r=p(i[e],t);r>n&&(s=e,n=r)}return s?{ok:!0,template:i[s],params:r||{},by:"keyword"}:{ok:!1,reason:"no_template",error:"沒有合適的模板（需求不屬於表格整理、長條圖、算式計算）"}},validateParams:c,buildScript:d,parseBlocks:u,interpret:f,viewerFor:m,resolveShowTerminal:g,runPlan:function(e){const t=g(e);return{path:"shared_runner",showTerminal:t,opensTerminal:t,note:t?"同一 runner 執行；結果另外回顯到終端機分頁（驗證模式）":"同一 runner 執行；靜默（不開終端機）"}},scanImports:y,supportReport:k,transcript:v,runTemplate:async function(e,t,r){const s=r||{},n=d(e,t);if(!n.ok)return{ok:!1,error:"參數不合格："+n.errors.join("；"),template:String(e)};const o=k(n.script);if(o.unsupported.length)return{ok:!1,error:"emulator 不支援（未執行）："+o.unsupported.map(e=>e.module+"（"+e.reason+"）").join("；"),template:n.template,unsupported:o.unsupported};if("function"!=typeof s.runner)return{ok:!1,error:"沒有 runner",template:n.template};let a;try{a=await s.runner(n.script)}catch(e){return{ok:!1,error:"Python 執行失敗："+String(e&&e.message||e),template:n.template}}const i=f(a,{template:n.template});return s.visible&&"function"==typeof s.sink&&await s.sink(v(n.template+".py",a)),i},SUPPORTED_STDLIB:b,UNSUPPORTED:h}},"object"==typeof e&&e.exports?e.exports=s():r.FaPyFallback=s()}.call(null,void 0,e),e.FaPyFallback}();