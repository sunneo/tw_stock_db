// 本地CORS繞道代理——取代Cloudflare Worker（見tw_stock_db_code私有repo的
// code/cloudflare-worker/worker.js）。floating-assistant.js本身一律用
// 瀏覽器`fetch()`打外部API（LLM/git smart-http/TTS/搜尋…），這些外部服務
// 大多數不會對瀏覽器開CORS，webapp部署時才需要一個server端中繼把回應加上
// `Access-Control-Allow-Origin`。Electron桌面版把這個中繼跑在本機（Node的
// http模組，不需要額外套件），renderer打`http://127.0.0.1:<port>/proxy/<url>`
// （或別名`/git-proxy/<url>`，跟git_operations既有的`corsProxy+'/git-proxy'`
// 慣例對齊，不用改floating-assistant.js任何一行）就能繞過CORS，不需要
// 依賴使用者自己部署/維護一個Cloudflare Worker，也不需要任何雲端服務。
//
// 2026-09-15使用者追加要求——「server configure」：NVAPI_KEY/OPENROUTER_API_KEY
// 存在main.js管理的本機secrets.json（使用者要求JSON格式，不要.env），
// renderer完全看不到實際金鑰值（IPC只回報有沒有設定，見main.js的
// fa:secrets:status）。這裡新增`/nvidia/*`、`/openrouter/*`兩條「固定
// 上游、自動注入Authorization」的路由，呼應worker.js的
// handleNvidiaProxy/handleOpenRouterProxy——差別是那邊是多人共用一把雲端
// 金鑰、用假金鑰字串當身分識別，這裡是單人本機使用，金鑰對應關係單純
// （這個Electron app只有一個使用者），renderer送什麼Authorization都會被
// 這裡的真金鑰蓋掉，不需要共用假金鑰那套識別機制。
//

// 路徑格式跟worker.js的handleGitProxy完全對齊（同一次實機測試修好的bug
// 也一併帶過來）：目標URL可以帶完整scheme，也可以省略（isomorphic-git在
// corsProxy不是以"?"結尾時，會先把https://砍掉才接上去，這裡一樣自動補回）。
"use strict";
const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");
const { handleBrowserSearch } = require("./browser-search.js");
const { handleEdgeTts } = require("./edge-tts.js");

// tw_stock_db客製: 2026-09-18使用者要求的xterm終端機功能——wasi-sh的
// spawn()（互動式shell session）需要頁面`crossOriginIsolated===true`，
// 實測發現Electron用loadFile()載入file://頁面時，不管補多少COOP/COEP
// 標頭都無法讓crossOriginIsolated變成true（見main.js同一批註解的完整
// 追查過程），file://的origin模型走不到瀏覽器正常計算cross-origin
// isolation狀態的路徑。解法：改成把renderer/底下的靜態檔案（index.html/
// floating-assistant.js/bootstrap.js等）直接從這支本來就在跑的本地
// server用真正的http://127.0.0.1:<port>網址提供，main.js改用loadURL()
// 載入這個網址而不是loadFile()——http(s)://是「正常」origin，COOP/COEP
// 標頭在這裡才會真的被瀏覽器採信。
const RENDERER_DIR = path.join(__dirname, "renderer");
const STATIC_MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
};

// tw_stock_db客製: 見上面RENDERER_DIR的說明——這裡是實際的靜態檔案
// handler。requestPath是req.url解碼、去掉query string之後的路徑；
// path.normalize+檢查resolve後的絕對路徑是否仍在RENDERER_DIR底下，擋掉
// `/../../etc/passwd`這類path traversal（跟其餘/proxy等路由不同，這裡是
// 直接讀取本機檔案系統，必須自己做這層防護，不能只依賴Node內建行為）。
// 每個回應都補上COOP/COEP標頭：跨越cross-origin isolation門檻的關鍵
// 就是「載入頁面本身」這個HTML document的回應要帶這兩個標頭，其餘（JS/
// CSS等次要資源）帶不帶理論上不影響isolation狀態本身，但這裡全部一致
// 補上，行為單純、不用逐個資源判斷要不要加。
function serveStaticFile(req, res, requestPath) {
  const decoded = decodeURIComponentSafe(requestPath.split("?")[0]);
  const relPath = decoded === "/" ? "/index.html" : decoded;
  const resolved = path.normalize(path.join(RENDERER_DIR, relPath));
  if (!resolved.startsWith(RENDERER_DIR + path.sep) && resolved !== RENDERER_DIR) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "forbidden path" }));
    return;
  }
  fs.readFile(resolved, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not found: " + relPath }));
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      "Content-Type": STATIC_MIME_TYPES[ext] || "application/octet-stream",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    });
    res.end(data);
  });
}

// tw_stock_db客製: 2026-09-15使用者實測回報——同一個請求在Windows桌面版
// 幾乎不會撞到「端點完全沒有回應任何內容」，Linux桌面版卻常常發生。追查
// 這支本地proxy時發現：原本這裡連"content-length"都列進被剔除的request
// header清單，導致轉發給上游（NVIDIA/OpenRouter）的POST請求完全沒有
// Content-Length——`req.pipe(upstreamReq)`在沒有明確Content-Length時，
// Node的http.request()會自動改用Transfer-Encoding: chunked送出請求本體。
// 這裡轉發的是renderer端fetch()送來、完全沒有被這支proxy修改過的原始
// body，原始請求本來就帶著正確的Content-Length（bytes數完全對得上，因為
// 中間沒有任何轉碼/改寫），沒有任何理由要捨棄這個已知值、改用chunked
// encoding重新編碼——這會讓一個「單一TCP連線裡幾個request/response
// 交錯」在linux上更容易受OS層級socket/TLS堆疊的細微時序差異影響（chunked
// encoding需要額外的分段/收尾標記，比起帶Content-Length的body解析更容易
// 出現「上游還沒完全收到請求就提前判斷request結束/逾時」這類邊界情況），
// 這極可能就是「Linux比Windows更容易撞到完全空白回應」的根因之一——
// Windows/Linux的Node底層socket實作/計時器精度本來就有已知的細微差異，
// chunked encoding對這類時序差異更敏感。修法：不要剔除content-length，
// 讓它跟原始body一起原樣轉發，upstreamReq會直接用這個正確的
// Content-Length送出請求，不再依賴chunked encoding。
const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  "host", "origin", "referer", "connection",
  // Node的http/https client（跟Cloudflare Workers的fetch()不一樣）預設
  // 不會自動解壓縮回應本體，只會原樣把壓縮過的bytes交給我們——我們這裡是
  // 單純pipe()轉發，沒有自己解壓縮，所以乾脆請上游不要壓縮，回應本體就是
  // 未壓縮的原始bytes，headers也不用特別處理content-encoding/
  // content-length（不動它們，讓它們原樣跟著body一起转发，天然一致）。
  // 一開始沒注意到這個跟worker.js（Cloudflare fetch()會自動解壓縮）的
  // 行為差異，直接照抄「刪掉content-encoding/content-length」會讓有壓縮
  // 的上游回應（很常見）變成亂碼——起點就先擋掉壓縮，不用事後補救。
  "accept-encoding",
]);

function stripScheme(targetUrl) {
  if (!/^https?:\/\//i.test(targetUrl)) return "https://" + targetUrl;
  return targetUrl;
}

function setCorsHeaders(res, req) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  const reqHeaders = req.headers["access-control-request-headers"];
  res.setHeader("Access-Control-Allow-Headers", reqHeaders || "*");
  res.setHeader("Access-Control-Expose-Headers", "*");
}

function handleProxyRequest(req, res, targetUrlRaw, overrideHeaders) {
  let targetUrl;
  try {
    targetUrl = new URL(stripScheme(targetUrlRaw));
  } catch (err) {
    setCorsHeaders(res, req);
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "invalid target url: " + String(err.message || err) }));
    return;
  }

  // tw_stock_db客製: 2026-09-29實測發現的真實bug——這裡原本會把client端
  // 送來的user-agent／全部sec-*（Sec-Fetch-*/Sec-CH-UA-*這類Fetch
  // Metadata/Client Hints）headers直接丟掉，不轉發、也不用任何值補上。
  // 這些header瀏覽器端的fetch()呼叫是自動附加的（頁面JS不能手動設定
  // User-Agent，這是瀏覽器保留欄位），代表renderer端本來就是「真實瀏覽器
  // 發出的、帶有真實瀏覽器特徵」的請求，但轉發到真正的上游時卻被拔光，
  // 變成上游收到的請求完全沒有User-Agent、也沒有任何Sec-*標頭——用curl
  // 直接驗證過（httpbin.org/headers回顯）：明明client端送了user-agent／
  // sec-ch-ua／sec-fetch-mode，上游收到的request裡這幾個key完全消失，
  // 連Node預設值都沒有（Node的http.request()沒設就是完全不送）。這是
  // 任何自動化偵測系統最容易辨識的「這不是真瀏覽器」訊號之一——YouTube的
  // BotGuard/PO Token驗證卡住拿不到完整信任的token，追查到最後就是這個
  // 通用proxy轉發層造成的，不是BotGuard協議本身有什麼我們沒實作到的
  // 必要條件。這裡直接停止丟棄這兩類header、原樣轉發，讓上游看到的請求
  // 忠實反映真正發起請求的瀏覽器（而不是被砍成一個看起來像裸script的
  // 請求）——這個修正是通用性的，不只是為了YouTube，任何走這條/proxy/
  // 路徑的功能（browser_search／git操作／資源備援下載等）都會受益，
  // 沒有任何已知情境會因為「header變得更完整、更像真實瀏覽器」而變差。
  // 2026-09-30跟標準curl/wget對齊：呼叫端可以用x-fa-*請求標頭控制這一次轉發（這些標頭不會送給上游）——
  //   x-fa-follow: "1"＝由這裡跟隨轉址（curl -L／wget預設）；"0"＝不跟隨，把3xx原樣回傳（curl沒加-L）。
  //                瀏覽器的fetch遇到帶Location的3xx會自己跟隨，所以「不跟隨」時把Location改名成x-fa-location，
  //                狀態碼保持3xx，呼叫端就能讀到真正的狀態碼跟轉址目標。沒有這個標頭＝維持原本行為（原樣轉發）。
  //   x-fa-insecure: "1"＝不驗證上游TLS憑證（curl -k／wget --no-check-certificate）。
  //   x-fa-timeout: 毫秒，整個請求的逾時（curl -m）；逾時回504並帶x-fa-error: timeout。
  //   x-fa-referer / x-fa-cookie：瀏覽器fetch不准自訂Referer、Cookie，改由這兩個標頭帶，這裡還原成真正的標頭。
  // 錯誤時回應帶x-fa-error（timeout/tls/connect），呼叫端據此對應curl的離開碼（28/35/7）。
  const faFollow = req.headers["x-fa-follow"];
  const faInsecure = req.headers["x-fa-insecure"] === "1";
  const faTimeoutMs = parseInt(req.headers["x-fa-timeout"] || "0", 10) || 0;
  const outHeaders = {};
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_REQUEST_HEADERS.has(lower)) continue;
    if (lower.startsWith("x-fa-")) continue;
    outHeaders[key] = value;
  }
  if (req.headers["x-fa-referer"]) outHeaders.referer = req.headers["x-fa-referer"];
  if (req.headers["x-fa-cookie"]) outHeaders.cookie = req.headers["x-fa-cookie"];
  if (req.headers["x-fa-user-agent"]) outHeaders["user-agent"] = req.headers["x-fa-user-agent"];
  outHeaders.host = targetUrl.host;
  // /nvidia、/openrouter用這個蓋掉client端送來的Authorization（renderer端
  // floating-assistant.js的apiKey欄位填什麼都無所謂，真正的金鑰只在這裡
  // 才會被加上去）。
  if (overrideHeaders) Object.assign(outHeaders, overrideHeaders);

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

  const sendError = (err, kind) => {
    if (res.headersSent) { res.end(); return; }
    setCorsHeaders(res, req);
    const isTimeout = kind === "timeout" || (err && (err.code === "ETIMEDOUT" || err.code === "ESOCKETTIMEDOUT"));
    const isTls = err && /certificate|SSL|TLS|self.signed|CERT_/i.test(String((err.code || "") + " " + (err.message || "")));
    res.writeHead(isTimeout ? 504 : 502, { "Content-Type": "application/json", "x-fa-error": isTimeout ? "timeout" : (isTls ? "tls" : "connect") });
    res.end(JSON.stringify({ error: String((err && err.message) || err) }));
  };

  // 發一次上游請求；followMode==="1"時遇到3xx由這裡再發下一跳（最多10跳）。
  const send = (url, method, headers, bodyBuf, hops) => {
    const upstreamReq = (url.protocol === "http:" ? http : https).request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === "http:" ? 80 : 443),
        path: url.pathname + url.search,
        method,
        headers,
        rejectUnauthorized: !faInsecure,
        // 2026-11-08 實證（真 Electron 抓 www.youtube.com 首頁）：「502，x-fa-error: connect，Parse Error: Header overflow」。
        // YouTube 回應標頭很肥（Content-Security-Policy-Report-Only、connection-allowlist-report-only 等合計約 12～13KB），
        // 緊貼 Node 預設上限 16KB；cookie／實驗參數多一點就超過，上游明明回 200 卻被當成連線錯誤。放寬到 256KB。
        maxHeaderSize: 262144,
      },
      (upstreamRes) => {
        const status = upstreamRes.statusCode || 502;
        const location = upstreamRes.headers.location;
        if (faFollow === "1" && REDIRECT_CODES.has(status) && location && hops < 10) {
          upstreamRes.resume();
          let next;
          try { next = new URL(location, url); } catch (_) { next = null; }
          if (next) {
            const h = { ...headers, host: next.host };
            let m = method, b = bodyBuf;
            // 301/302/303：改成GET並丟掉請求本體（跟curl/瀏覽器一樣，HEAD維持HEAD）；307/308原樣保留
            if (status === 303 || ((status === 301 || status === 302) && method === "POST")) { m = method === "HEAD" ? "HEAD" : "GET"; b = null; delete h["content-length"]; delete h["content-type"]; }
            if (next.host !== url.host) { delete h.authorization; delete h.cookie; } // 換網域不外洩認證資訊
            send(next, m, h, b, hops + 1);
            return;
          }
        }
        // 原本的行為：headers原樣轉發（已請上游不要壓縮，content-encoding/content-length跟body本來就一致）
        const respHeaders = { ...upstreamRes.headers };
        if (faFollow === "0" && REDIRECT_CODES.has(status) && respHeaders.location) {
          respHeaders["x-fa-location"] = respHeaders.location;
          delete respHeaders.location;
        }
        if (faFollow === "1") respHeaders["x-fa-final-url"] = url.href;
        setCorsHeaders(res, req);
        res.writeHead(status, respHeaders);
        upstreamRes.pipe(res);
      }
    );
    if (faTimeoutMs > 0) upstreamReq.setTimeout(faTimeoutMs, () => upstreamReq.destroy(Object.assign(new Error("Operation timed out after " + faTimeoutMs + " milliseconds"), { code: "ETIMEDOUT" })));
    upstreamReq.on("error", (err) => sendError(err));
    if (bodyBuf) upstreamReq.end(bodyBuf);
    else if (hasBody && hops === 0 && !bodyBuf && faFollow !== "1") req.pipe(upstreamReq);
    else upstreamReq.end();
  };

  if (faFollow === "1" && hasBody) {
    // 要跟隨轉址時，307/308可能需要重送本體，所以先把整個本體收進記憶體
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => send(targetUrl, req.method, outHeaders, Buffer.concat(chunks), 0));
    req.on("error", (err) => sendError(err));
  } else {
    send(targetUrl, req.method, outHeaders, null, 0);
  }
}

// FIXED_UPSTREAM_ROUTES：固定上游+自動注入金鑰的路由，跟通用/proxy/*不同
// （那個目標URL由client決定，這裡目標host是寫死的，client只能決定host
// 之後的path）。getSecrets是main.js傳進來的async callback，每次請求都重新
// 讀一次（不是啟動時snapshot一份），這樣使用者透過fa:secrets:set更新金鑰
// 後，下一個請求就會生效，不用重開app。
//
// 路徑巢狀是刻意對齊floating-assistant.js既有的_resolveModelRowConfig()
// URL組法（不是我自己發明的慣例）：一般row直接用`<seed base>/chat/completions`，
// modelName開頭是"openrouter/"的row則是`<seed base>/openrouter/chat/completions`
// ——也就是說OpenRouter永遠是「巢狀在NVIDIA base底下」，不是平行的獨立
// 路由，這裡的/nvidia/*handler要自己判斷restPath開頭是不是"openrouter/"
// 再決定轉發去哪個真正的上游，不能各自獨立成/nvidia、/openrouter兩條頂層
// 路由（一開始這樣寫過，實際測URL組出來對不上，改成現在這樣）。
function buildFixedUpstreamHandler(getSecrets) {
  return async (req, res, restPath) => {
    let upstreamBase = "https://integrate.api.nvidia.com/v1";
    let secretEnvKey = "NVAPI_KEY";
    let actualRestPath = restPath;
    if (restPath === "openrouter" || restPath.startsWith("openrouter/")) {
      upstreamBase = "https://openrouter.ai/api/v1";
      secretEnvKey = "OPENROUTER_API_KEY";
      actualRestPath = restPath.slice("openrouter".length).replace(/^\/+/, "");
    }
    const secrets = (await getSecrets()) || {};
    const key = secrets[secretEnvKey];
    if (!key) {
      setCorsHeaders(res, req);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        error: `尚未設定${secretEnvKey}。請在secrets.json填入這個值（或透過應用程式頂部列「設定API金鑰」按鈕）後重新送出請求，不需要重開app。`,
      }));
      return;
    }
    const targetUrl = upstreamBase.replace(/\/+$/, "") + "/" + actualRestPath.replace(/^\/+/, "");
    handleProxyRequest(req, res, targetUrl, { authorization: `Bearer ${key}` });
  };
}

// prefix：這個server要回應的路徑前綴清單（例如["/proxy/", "/git-proxy/"]），
// 每個前綴之後接的就是目標URL。回傳實際監聽的port（EADDRINUSE時自動往上找
// 下一個，直到找到可用的，最多嘗試20次）。getSecrets（選填）：
// async()=>{NVAPI_KEY,OPENROUTER_API_KEY}，提供時才會開放/nvidia這條固定
// 上游路由（openrouter巢狀在它底下，見buildFixedUpstreamHandler說明）。
// 原生 OpenVINO 路由（openvino-runner.js 是新檔：載入失敗只讓 /ov/* 回 503，前端退回既有路線）。
// GET /ov/status；POST /ov/install、/ov/model {modelId}、/ov/devices、/ov/cancel {requestId}；POST /ov/generate {requestId,modelId,device,messages,maxNewTokens}（SSE：chunk／done／error）。
// 原生 OpenVINO runner（內嵌於本檔：local-proxy.js 是 live-patch 名單內的檔案，新檔不會被熱更新送到已安裝的桌面版）。
const OV_RUNNER_FACTORY = () => {
  // openvino-runner.js —— 桌面版原生 OpenVINO GenAI（Qwen 離線 LLM）。主行程模組。
  // 由 local-proxy.js 的 /ov/* 路由呼叫（live-patch 可更新；不需要 preload 或重新安裝）。
  //   執行環境（openvino-node＋openvino-genai-node＋OpenVINO runtime）第一次使用時下載到 userData\ov-runtime。
  //   模型（OpenVINO IR，int4）第一次使用時從 Hugging Face 下載到 userData\ov-models\<模型 id>。
  // 不用 npm／npx：使用者機器沒有 npm；直接抓 tgz／檔案。解壓用系統的 System32\tar.exe。
  "use strict";
  const fs = require("fs");
  const path = require("path");
  const https = require("https");
  const { execFile } = require("child_process");
  const { createRequire } = require("module");

  const OV_VERSION = "2026.5.0";
  const GENAI_VERSION = "2026.5.0.0";
  const RUNTIME_URL = `https://storage.openvinotoolkit.org/repositories/openvino/nodejs_bindings/${OV_VERSION}/${process.platform}/openvino_nodejs_bindings_${process.platform}_${OV_VERSION}_${process.arch}.tar.gz`;
  const GENAI_RUNTIME_URL = `https://storage.openvinotoolkit.org/repositories/openvino_genai/nodejs_bindings/${GENAI_VERSION}/${process.platform}/openvino_genai_nodejs_bindings_${process.platform}_${GENAI_VERSION}_${process.arch}.tar.gz`;
  const NPM_TGZ = {
    "openvino-node": `https://registry.npmjs.org/openvino-node/-/openvino-node-${OV_VERSION}.tgz`,
    "openvino-genai-node": `https://registry.npmjs.org/openvino-genai-node/-/openvino-genai-node-${OV_VERSION}.tgz`,
  };
  // 模型 id（應用程式內）→ Hugging Face repo（OpenVINO 官方預量化 int4 IR）
  const MODEL_REPO = { "qwen3-0.6b": "OpenVINO/Qwen3-0.6B-int4-ov", "qwen3-1.7b": "OpenVINO/Qwen3-1.7B-int4-ov" };
  const TAR = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";

  let _mods = null;          // { ov, genai } 載入後快取
  const _pipes = new Map();  // key = modelDir|device → pipeline
  const _cancel = new Set(); // requestId 取消旗標

  // 主行程才有 electron；其他情況（測試）用環境變數指定
  function defaultUserData() {
    try { return require("electron").app.getPath("userData"); } catch (_) { return process.env.FA_USER_DATA || null; }
  }
  function rootOf(ud) { return path.join(ud, "ov-runtime"); }
  function modelsOf(ud) { return path.join(ud, "ov-models"); }
  function readReady(ud) {
    try { const r = JSON.parse(fs.readFileSync(path.join(rootOf(ud), "ready.json"), "utf8")); return r && r.version === OV_VERSION ? r : null; } catch (_) { return null; }
  }
  function status(ud) {
    const models = {}; for (const id of Object.keys(MODEL_REPO)) models[id] = { installed: fs.existsSync(path.join(modelsOf(ud), id, ".complete")), repo: MODEL_REPO[id] };
    return { ready: !!readReady(ud), version: OV_VERSION, platform: process.platform, arch: process.arch, models };
  }

  function httpGet(url, redirects = 0) {
    return new Promise((resolve, reject) => {
      https.get(url, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 5) { res.resume(); return resolve(httpGet(new URL(res.headers.location, url).toString(), redirects + 1)); }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error("HTTP " + res.statusCode + "：" + url)); }
        const chunks = []; res.on("data", (c) => chunks.push(c)); res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8"))); res.on("error", reject);
      }).on("error", reject);
    });
  }
  function download(url, dest, onProgress, redirects = 0) {
    return new Promise((resolve, reject) => {
      https.get(url, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 5) { res.resume(); return resolve(download(new URL(res.headers.location, url).toString(), dest, onProgress, redirects + 1)); }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error("下載失敗 HTTP " + res.statusCode + "：" + url)); }
        const total = Number(res.headers["content-length"]) || 0; let got = 0;
        const out = fs.createWriteStream(dest);
        res.on("data", (c) => { got += c.length; if (onProgress) onProgress(got, total); });
        res.on("end", () => { if (total && got !== total) { out.destroy(); reject(new Error("下載不完整：" + got + "／" + total + " 位元組")); } });
        res.pipe(out);
        out.on("finish", () => out.close(() => resolve(dest)));
        out.on("error", reject); res.on("error", reject);
      }).on("error", reject);
    });
  }
  function tarExtract(file, dest, strip) {
    fs.mkdirSync(dest, { recursive: true });
    const args = ["-xzf", file, "-C", dest]; if (strip) args.push("--strip-components=1");
    return new Promise((resolve, reject) => execFile(TAR, args, (err, _so, se) => (err ? reject(new Error("解壓失敗：" + (se || err.message))) : resolve())));
  }

  // 第一次使用：下載並解壓 runtime（DLL）與兩個 npm 套件；已就緒就直接返回。
  async function ensureRuntime(ud, onProgress) {
    if (readReady(ud)) return status(ud);
    const root = rootOf(ud); fs.mkdirSync(root, { recursive: true });
    const prog = (stage) => (got, total) => { if (onProgress) onProgress({ stage, got, total }); };
    const rt = path.join(root, "runtime.tar.gz");
    await download(RUNTIME_URL, rt, prog("runtime"));
    await tarExtract(rt, path.join(root, "node_modules", "openvino-node", "bin"), false);
    fs.unlinkSync(rt);
    for (const [name, url] of Object.entries(NPM_TGZ)) {
      const f = path.join(root, name + ".tgz");
      await download(url, f, prog(name));
      await tarExtract(f, path.join(root, "node_modules", name), true);
      fs.unlinkSync(f);
    }
    const ga = path.join(root, "genai-runtime.tar.gz");
    await download(GENAI_RUNTIME_URL, ga, prog("genai-runtime"));
    await tarExtract(ga, path.join(root, "node_modules", "openvino-genai-node", "bin"), false);
    fs.unlinkSync(ga);
    fs.writeFileSync(path.join(root, "ready.json"), JSON.stringify({ version: OV_VERSION, at: new Date().toISOString() }));
    return status(ud);
  }

  // 第一次使用：從 Hugging Face 下載預量化 IR（清單來自 HF API；大小逐檔核對；完成後寫 .complete）
  async function ensureModel(ud, modelId, onProgress) {
    const repo = MODEL_REPO[modelId]; if (!repo) throw new Error("不支援的模型：" + modelId);
    dirOk(ud, modelId);
    const dir = path.join(modelsOf(ud), modelId);
    if (fs.existsSync(path.join(dir, ".complete"))) return { ok: true, dir, cached: true };
    fs.mkdirSync(dir, { recursive: true });
    const tree = JSON.parse(await httpGet(`https://huggingface.co/api/models/${repo}/tree/main?recursive=true`));
    const files = tree.filter((f) => f.type === "file");
    const total = files.reduce((a, f) => a + (f.size || 0), 0); let done = 0;
    for (const f of files) {
      const dest = path.join(dir, f.path);
      if (fs.existsSync(dest) && fs.statSync(dest).size === f.size) { done += f.size; continue; }
      const base = done;
      await download(`https://huggingface.co/${repo}/resolve/main/${f.path}`, dest, (got) => { if (onProgress) onProgress({ stage: "model", file: f.path, got: base + got, total }); });
      if (fs.statSync(dest).size !== f.size) throw new Error("模型檔大小不符：" + f.path);
      done += f.size;
    }
    fs.writeFileSync(path.join(dir, ".complete"), JSON.stringify({ repo, files: files.length, total, at: new Date().toISOString() }));
    return { ok: true, dir, cached: false };
  }
  function dirOk(ud) { if (!ud) throw new Error("沒有 userData 目錄"); }

  function mods(ud) {
    if (_mods) return _mods;
    if (!readReady(ud)) throw new Error("OpenVINO 執行環境尚未安裝（先呼叫 ensureRuntime）");
    const req = createRequire(path.join(rootOf(ud), "noop.js"));
    _mods = { ov: req("openvino-node").addon, genai: req("openvino-genai-node") };
    return _mods;
  }

  function devices(ud) {
    const { ov } = mods(ud);
    const core = new ov.Core();
    return core.getAvailableDevices().map((d) => {
      let name = d; try { name = core.getProperty(d, "FULL_DEVICE_NAME"); } catch (_) { /* 沒有名稱就用代號 */ }
      return { device: d, name: String(name) };
    });
  }

  // 載入 LLM 管線；CACHE_DIR 放在 userData\ov-cache\<裝置>（NPU 編譯結果可重用）。
  async function loadPipeline(ud, modelDir, device) {
    const key = modelDir + "|" + device;
    if (_pipes.has(key)) return { pipe: _pipes.get(key), initMs: 0, cached: true };
    const { genai } = mods(ud);
    const cacheDir = path.join(ud, "ov-cache", String(device).toUpperCase());
    fs.mkdirSync(cacheDir, { recursive: true });
    const t0 = Date.now();
    const pipe = await genai.LLMPipeline(modelDir, device, { CACHE_DIR: cacheDir });
    _pipes.set(key, pipe);
    return { pipe, initMs: Date.now() - t0, cached: false };
  }

  // Qwen3 對話格式，thinking 關：與 enable_thinking=false 的模板輸出相同（空的 think 區塊接在 assistant 開頭）。
  // 生成設定關掉管線自己的 chat template（apply_chat_template=false），避免套用兩次。
  function buildQwenPrompt(messages) {
    let s = "";
    for (const m of messages || []) {
      const role = m.role === "assistant" ? "assistant" : m.role === "system" ? "system" : "user";
      s += "<|im_start|>" + role + "\n" + String(m.content || "") + "<|im_end|>\n";
    }
    return s + "<|im_start|>assistant\n<think>\n\n</think>\n\n";
  }
  function stripThink(text) { return String(text || "").replace(/<think>[\s\S]*?<\/think>/g, "").replace(/^\s+/, "").trim(); }

  // 串流生成。modelId 必須已用 ensureModel 下載。onChunk(text) 每個片段呼叫一次；cancel(requestId) 可中止。
  async function generate(ud, { requestId, modelId, device, messages, maxNewTokens, onChunk }) {
    const modelDir = path.join(modelsOf(ud), String(modelId));
    if (!fs.existsSync(path.join(modelDir, ".complete"))) throw new Error("模型尚未下載：" + modelId);
    const { genai } = mods(ud);
    const { pipe, initMs } = await loadPipeline(ud, modelDir, device);
    const prompt = buildQwenPrompt(messages);
    let first = null, n = 0; const t1 = Date.now();
    const cfg = { max_new_tokens: Number(maxNewTokens) > 0 ? Number(maxNewTokens) : 256, do_sample: false, apply_chat_template: false };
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
  function cancel(requestId) { _cancel.add(String(requestId || "")); }
  function unload() { _pipes.clear(); }

  return { OV_VERSION, MODEL_REPO, defaultUserData, status, ensureRuntime, ensureModel, devices, loadPipeline, generate, cancel, unload, buildQwenPrompt, stripThink };
};
let _ovRunner = null;
function ovRunner() {
  if (!_ovRunner) { try { _ovRunner = OV_RUNNER_FACTORY(); } catch (e) { _ovRunner = { loadError: String((e && e.message) || e) }; } }
  return _ovRunner;
}
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const c = []; req.on('data', (d) => c.push(d));
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(c).toString('utf8') || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
async function handleOvRoute(req, res) {
  const R = ovRunner();
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
  if (R.loadError) return send(503, { ok: false, error: 'openvino-runner 載入失敗：' + R.loadError });
  const ud = R.defaultUserData();
  const p = req.url.split('?')[0];
  if (req.method === 'GET' && p === '/ov/status') return send(200, Object.assign({ ok: true }, R.status(ud)));
  if (req.method !== 'POST') return send(404, { ok: false, error: 'unknown ov route' });
  const body = await readJsonBody(req);
  if (p === '/ov/install') return send(200, { ok: true, status: await R.ensureRuntime(ud) });
  if (p === '/ov/model') return send(200, Object.assign({ ok: true }, await R.ensureModel(ud, String(body.modelId || ''))));
  if (p === '/ov/devices') return send(200, { ok: true, devices: R.devices(ud) });
  if (p === '/ov/cancel') { R.cancel(body.requestId); return send(200, { ok: true }); }
  if (p === '/ov/generate') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const rid = String(body.requestId || '');
    res.on('close', () => { if (!res.writableEnded) R.cancel(rid); });
    const sse = (ev, obj) => { try { res.write('event: ' + ev + '\ndata: ' + JSON.stringify(obj) + '\n\n'); } catch (_) { /* 連線已關 */ } };
    try {
      const r = await R.generate(ud, { requestId: rid, modelId: String(body.modelId || ''), device: String(body.device || 'CPU'), messages: Array.isArray(body.messages) ? body.messages : [], maxNewTokens: body.maxNewTokens, onChunk: (t) => sse('chunk', { text: t }) });
      sse('done', Object.assign({ ok: true }, r));
    } catch (e) { sse('error', { ok: false, error: String((e && e.message) || e) }); }
    res.end();
    return;
  }
  send(404, { ok: false, error: 'unknown ov route' });
}
function buildRequestListener({ prefixes = ["/proxy/", "/git-proxy/"], getSecrets } = {}) {
  const nvidiaHandler = getSecrets ? buildFixedUpstreamHandler(getSecrets) : null;
  return (req, res) => {
    if (req.method === "OPTIONS") {
      setCorsHeaders(res, req);
      res.writeHead(204);
      res.end();
      return;
    }
    if (nvidiaHandler && req.url.startsWith("/nvidia/")) {
      nvidiaHandler(req, res, req.url.slice("/nvidia/".length));
      return;
    }
    // tw_stock_db客製: 2026-09-17使用者要求——browser_search工具原本設計成
    // 打Cloudflare Worker的/browser-search路由，但桌面版bootstrap.js早就
    // 把browserSearchProxyUrl seed成這支本地proxy的base URL（見
    // bootstrap.js第389行），這裡卻一直沒有對應的實作，導致每次呼叫都落進
    // 下面的「unknown route」404分支。使用者明確要求桌面版不要依賴任何
    // Cloudflare Worker/雲端服務——這裡直接在本機實作（見browser-search.js，
    // 完整語意port自worker.js的handleBrowserSearch），Node環境沒有瀏覽器
    // 的CORS限制，不需要任何代理繞道就能直接打Wikipedia/StackExchange/
    // GitHub/DuckDuckGo/Google News這些上游。
    // 2026-09-21：中文/粵語/日文/韓文語音（Microsoft Edge神經網路語音）——原本只有Cloudflare Worker有這條
    // /edge-tts路由，本機proxy一直沒實作，桌面版打過來只會得到unknown route。見edge-tts.js。
    if (req.url.startsWith("/ov/")) {
      setCorsHeaders(res, req);
      handleOvRoute(req, res).catch((err) => { if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err) })); });
      return;
    }
    if (req.method === "POST" && req.url === "/edge-tts") {
      setCorsHeaders(res, req);
      handleEdgeTts(req, res).catch((err) => { if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err) })); });
      return;
    }
    if (req.method === "POST" && req.url === "/browser-search") {
      setCorsHeaders(res, req);
      handleBrowserSearch(req, res);
      return;
    }
    const matchedPrefix = prefixes.find((p) => req.url.startsWith(p));
    if (!matchedPrefix) {
      // tw_stock_db客製: 2026-09-18——見serveStaticFile/RENDERER_DIR的說明，
      // 任何不符合上面幾個特殊路由的GET請求，一律當成renderer/底下的靜態
      // 檔案來服務（main.js改用loadURL()載入這個server、不再用loadFile()/
      // file://，見那邊的完整說明）。只接受GET/HEAD——POST/PUT等其餘方法
      // 打到這裡代表打錯路徑，維持原本「unknown route」錯誤訊息比較清楚，
      // 不要誤判成靜態檔案請求後端回404卻讓人誤以為是proxy路由本身錯了。
      if (req.method === "GET" || req.method === "HEAD") {
        serveStaticFile(req, res, req.url);
        return;
      }
      setCorsHeaders(res, req);
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unknown route, expected one of: " + prefixes.concat(["/nvidia/", "/nvidia/openrouter/"]).join(", ") }));
      return;
    }
    const targetUrlRaw = req.url.slice(matchedPrefix.length);
    handleProxyRequest(req, res, decodeURIComponentSafe(targetUrlRaw));
  };
}

function startLocalProxy({ preferredPort = 47891, prefixes = ["/proxy/", "/git-proxy/"], getSecrets, onLog } = {}) {
  const log = onLog || (() => {});
  const server = http.createServer(buildRequestListener({ prefixes, getSecrets }));

  return new Promise((resolve, reject) => {
    let attempt = 0;
    const tryListen = (port) => {
      server.once("error", (err) => {
        if (err.code === "EADDRINUSE" && attempt < 20) {
          attempt++;
          tryListen(port + 1);
        } else {
          reject(err);
        }
      });
      server.listen(port, "127.0.0.1", () => {
        // tw_stock_db客製: 用server.address().port而不是閉包裡的port參數——
        // 兩者在指定明確port時剛好相等，但如果呼叫端傳preferredPort:0
        // （交給OS自動選一個可用port），閉包裡的port只會是原封不動的0，
        // 回傳一個假的port號碼給呼叫端。目前唯一的呼叫端固定傳47891，不會
        // 踩到這個差異，但用真正的listen結果回報才是正確、不會因為將來
        // 改用0而悄悄壞掉。
        const actualPort = server.address().port;
        log(`[local-proxy] 監聽 http://127.0.0.1:${actualPort}`);
        resolve({ server, port: actualPort });
      });
    };
    tryListen(preferredPort);
  });
}

// 目標URL本身可能帶query string（例如info/refs?service=git-upload-pack），
// 直接原樣接在路徑後面即可（不需要decode，Node的URL建構子會自己處理），
// 這裡保留一個no-op包裝只是讓「這段刻意不decode」的決定有名字、方便閱讀。
function decodeURIComponentSafe(s) {
  return s;
}

// 2026-09-21：in-process模式（不開任何TCP監聽埠）。同一份路由邏輯（buildRequestListener）
// 改由Electron的自訂protocol（main.js註冊的fa-local://）接進來：把fetch Request轉成
// Node風格的req/res（Readable/Writable），listener照舊寫入res，這邊再把res變成Response
// 串流回去。listener完全不用改，兩種模式行為一致（含串流回應/SSE）。
function createInProcessFetchHandler({ prefixes, getSecrets } = {}) {
  const { Readable, Writable } = require("stream");
  const listener = buildRequestListener({ prefixes, getSecrets });
  return async function handle(request) {
    const url = new URL(request.url);
    const headers = {};
    request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    // 請求本體先整份讀進來、補上明確的content-length再往上游送（跟http模式一樣不走chunked encoding，
    // 見HOP_BY_HOP_REQUEST_HEADERS上面關於Linux空白回應的說明）；LLM請求的JSON本體不大。
    const hasBody = request.method !== "GET" && request.method !== "HEAD" && request.body;
    let bodyBuf = null;
    if (hasBody) {
      bodyBuf = Buffer.from(await request.arrayBuffer());
      headers["content-length"] = String(bodyBuf.length);
    }
    const req = bodyBuf ? Readable.from([bodyBuf]) : new Readable({ read() { this.push(null); } });
    req.method = request.method;
    req.url = url.pathname + url.search;
    req.headers = headers;

    return new Promise((resolve) => {
      const respHeaders = new Headers();
      let status = 200;
      let started = false;
      let writer = null;
      let streamCtrl = null;
      const stream = new ReadableStream({ start(c) { streamCtrl = c; } });
      const begin = () => {
        if (started) return;
        started = true;
        const bodyless = request.method === "HEAD" || status === 204 || status === 304;
        resolve(new Response(bodyless ? null : stream, { status, headers: respHeaders }));
        if (bodyless) { try { streamCtrl.close(); } catch (_) {} }
      };
      const setHeader = (k, v) => {
        respHeaders.delete(k);
        if (Array.isArray(v)) for (const x of v) respHeaders.append(k, String(x)); else respHeaders.set(k, String(v));
      };
      const res = new Writable({
        write(chunk, _enc, cb) { begin(); try { streamCtrl.enqueue(new Uint8Array(chunk)); } catch (_) {} cb(); },
        final(cb) { begin(); try { streamCtrl.close(); } catch (_) {} cb(); },
      });
      res.setHeader = setHeader;
      res.getHeader = (k) => respHeaders.get(k);
      res.headersSent = false;
      res.writeHead = (code, hdrs) => {
        status = code;
        if (hdrs) for (const [k, v] of Object.entries(hdrs)) if (v !== undefined) setHeader(k, v);
        res.headersSent = true;
        begin();
        return res;
      };
      Object.defineProperty(res, "statusCode", { get: () => status, set: (v) => { status = v; } });
      try { listener(req, res); }
      catch (err) { res.writeHead(500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: String((err && err.message) || err) })); }
    });
  };
}

module.exports = { startLocalProxy, createInProcessFetchHandler };
