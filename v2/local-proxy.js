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
  // 2026-12-18：瀏覽器的fetch禁止呼叫端設Sec-Fetch-*／Sec-CH-*，會自己加上「cors／cross-site／empty」。臉書對這種請求回400或縮水頁面（沒有影片資料），
  // 而yt-dlp送的是「Sec-Fetch-Mode: navigate」。呼叫端用x-fa-h-<標頭名>帶真正要送的值；有帶時，瀏覽器自動加的sec-*全部丟掉，改用呼叫端給的。
  const faH = Object.keys(req.headers).filter((k) => k.toLowerCase().startsWith("x-fa-h-"));
  if (faH.length) {
    for (const k of Object.keys(outHeaders)) { if (k.toLowerCase().startsWith("sec-")) delete outHeaders[k]; }
    for (const k of faH) outHeaders[k.slice(7)] = req.headers[k];
  }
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
// ── 原生 llama.cpp（node-llama-cpp 3.22.4，Windows x64）：CPU／Vulkan／CUDA，第一次使用才下載，不重裝 ──
// 執行環境：userData\llama-runtime\node_modules\…（由 npm registry 的 tgz 依 integrity 下載解壓，不需要 npm）。
// 變體套件（@node-llama-cpp/win-x64、-vulkan、-cuda）依需要才下載；node-llama-cpp 用 build:"never"，不在使用者機器編譯。
const LLAMA_NLC_VERSION = "3.22.4";
// [路徑, 版本, 下載網址, integrity, 變體]。變體：'' 為共用，'cpu'／'vulkan'／'cuda'。由 npm install --package-lock-only 產生後過濾（Windows x64）。
const LLAMA_NLC_LOCK = [["node_modules/@huggingface/jinja","0.5.13","https://registry.npmjs.org/@huggingface/jinja/-/jinja-0.5.13.tgz","sha512-jM17MqFily1iyT/1LD3r5w8/CZiyapVB0+7vOw48PfVtzyKsXStmHE4jVTyDAD05Tqv3un1xrS9ILUU1ugQAYQ==",""],["node_modules/@isaacs/fs-minipass","4.0.1","https://registry.npmjs.org/@isaacs/fs-minipass/-/fs-minipass-4.0.1.tgz","sha512-wgm9Ehl2jpeqP3zw/7mo3kRHFp5MEDhqAdwy1fTGkHAwnkGOVsgpvQhL8B5n1qlb01jV3n/bI0ZfZp5lWA1k4w==",""],["node_modules/@kwsites/file-exists","1.1.1","https://registry.npmjs.org/@kwsites/file-exists/-/file-exists-1.1.1.tgz","sha512-m9/5YGR18lIwxSFDwfE3oA7bWuq9kdau6ugN4H2rJeyhFQZcG9AgSHkQtSD15a8WvTgfz9aikZMrKPHvbpqFiw==",""],["node_modules/@kwsites/promise-deferred","1.1.1","https://registry.npmjs.org/@kwsites/promise-deferred/-/promise-deferred-1.1.1.tgz","sha512-GaHYm+c0O9MjZRu0ongGBRbinu8gVAMd2UZjji6jVmqKtZluZnptXGWhz1E8j8D2HJ3f/yMxKAUC0b+57wncIw==",""],["node_modules/@node-llama-cpp/win-x64","3.22.4","https://registry.npmjs.org/@node-llama-cpp/win-x64/-/win-x64-3.22.4.tgz","sha512-5RxMuCV5P2dRlhqWgu/9LypXT2u7FKf8y65Qu0JDd4mTxBhobVt0H0ciwGmmhYi8yhBMWt7R93rlq+RW0oZSgw==","cpu"],["node_modules/@node-llama-cpp/win-x64-cuda","3.22.4","https://registry.npmjs.org/@node-llama-cpp/win-x64-cuda/-/win-x64-cuda-3.22.4.tgz","sha512-/dTAclSuGyIhPhYm/OUuDwBjRiY20zoSSPCK2WRLp/ryvXmIrpx4+GPNjAV+lhWy7TYY0Obhmz21jMuhQYrMgQ==","cuda"],["node_modules/@node-llama-cpp/win-x64-cuda-ext","3.22.4","https://registry.npmjs.org/@node-llama-cpp/win-x64-cuda-ext/-/win-x64-cuda-ext-3.22.4.tgz","sha512-Nf3df7qSMsyUM21XCAgczc69ouNOwOe1YJ7eputv3LFYBAhjJpxl6HUVUsypXRZ4yiyoW+wY+ScfSJz9kA3MaA==","cuda"],["node_modules/@node-llama-cpp/win-x64-vulkan","3.22.4","https://registry.npmjs.org/@node-llama-cpp/win-x64-vulkan/-/win-x64-vulkan-3.22.4.tgz","sha512-rkiHcMF+vr/kNn7yPGR5dtrtCCUn48iUNz/oCsk5rl1bdQ86zIVpg/FvyQMb1a8gdO9iBqELJLjXWGkFvMUqzg==","vulkan"],["node_modules/@reflink/reflink","0.1.19","https://registry.npmjs.org/@reflink/reflink/-/reflink-0.1.19.tgz","sha512-DmCG8GzysnCZ15bres3N5AHCmwBwYgp0As6xjhQ47rAUTUXxJiK+lLUxaGsX3hd/30qUpVElh05PbGuxRPgJwA==",""],["node_modules/@reflink/reflink-win32-x64-msvc","0.1.19","https://registry.npmjs.org/@reflink/reflink-win32-x64-msvc/-/reflink-win32-x64-msvc-0.1.19.tgz","sha512-E//yT4ni2SyhwP8JRjVGWr3cbnhWDiPLgnQ66qqaanjjnMiu3O/2tjCPQXlcGc/DEYofpDc9fvhv6tALQsMV9w==",""],["node_modules/@simple-git/args-pathspec","1.0.4","https://registry.npmjs.org/@simple-git/args-pathspec/-/args-pathspec-1.0.4.tgz","sha512-EtMX6XjRWSastG2SdkmSQByPtJ9dx/NIjnHbpQPCYt62j4RmSx5rgLTGpw0YCjF5h191gZOmBfheOT23cRSFdw==",""],["node_modules/@simple-git/argv-parser","3.0.0","https://registry.npmjs.org/@simple-git/argv-parser/-/argv-parser-3.0.0.tgz","sha512-MhLm6/9J7PiVZghJnaJG4tOc+rTotsSINJkjbUqZA7lYmYklOXdk+d0UZ8Pm8WFcMuxafx3oSUIYYYnPY92GTQ==",""],["node_modules/@tinyhttp/content-disposition","2.2.4","https://registry.npmjs.org/@tinyhttp/content-disposition/-/content-disposition-2.2.4.tgz","sha512-5Kc5CM2Ysn3vTTArBs2vESUt0AQiWZA86yc1TI3B+lxXmtEq133C1nxXNOgnzhrivdPZIh3zLj5gDnZjoLL5GA==",""],["node_modules/ansi-escapes","6.2.1","https://registry.npmjs.org/ansi-escapes/-/ansi-escapes-6.2.1.tgz","sha512-4nJ3yixlEthEJ9Rk4vPcdBRkZvQZlYyu8j4/Mqz5sgIkddmEnH2Yj2ZrnP9S3tQOvSNRUIgVNF/1yPpRAGNRig==",""],["node_modules/ansi-regex","6.6.0","https://registry.npmjs.org/ansi-regex/-/ansi-regex-6.6.0.tgz","sha512-XZ5apbzreCbXSKwPjJstu8R0zOi247w3XYwWxtwBXgpZrCyc1Ka7p9/xY0A9/diMewmHbEKz+FIraWaEWjlN5g==",""],["node_modules/ansi-styles","6.2.3","https://registry.npmjs.org/ansi-styles/-/ansi-styles-6.2.3.tgz","sha512-4Dj6M28JB+oAH8kFkTLUo+a2jwOFkuqb3yucU0CANcRRUbxS0cP0nZYCGjcc3BNXwRIsUVmDGgzawme7zvJHvg==",""],["node_modules/async-retry","1.3.3","https://registry.npmjs.org/async-retry/-/async-retry-1.3.3.tgz","sha512-wfr/jstw9xNi/0teMHrRW7dsz3Lt5ARhYNZ2ewpadnhaIp5mbALhOAP+EAdsC7t4Z6wqsDVv9+W6gm1Dk9mEyw==",""],["node_modules/bytes","3.1.2","https://registry.npmjs.org/bytes/-/bytes-3.1.2.tgz","sha512-/Nf7TyzTx6S3yRJObOAV7956r8cr2+Oj8AC5dt8wSP3BQAoeX58NoHyCU8P8zGkNXStjTSi6fzO6F0pBdcYbEg==",""],["node_modules/chalk","5.6.2","https://registry.npmjs.org/chalk/-/chalk-5.6.2.tgz","sha512-7NzBL0rN6fMUW+f7A6Io4h40qQlG+xGmtMxfbnH/K7TAtt8JQWVQK+6g0UXKMeVJoyV5EkkNsErQ8pVD3bLHbA==",""],["node_modules/chmodrp","1.0.2","https://registry.npmjs.org/chmodrp/-/chmodrp-1.0.2.tgz","sha512-TdngOlFV1FLTzU0o1w8MB6/BFywhtLC0SzRTGJU7T9lmdjlCWeMRt1iVo0Ki+ldwNk0BqNiKoc8xpLZEQ8mY1w==",""],["node_modules/chownr","3.0.0","https://registry.npmjs.org/chownr/-/chownr-3.0.0.tgz","sha512-+IxzY9BZOQd/XuYPRmrvEVjF/nqj5kgT4kEq7VofrDoM1MxoRjEWkrCC3EtLi59TVawxTAn+orJwFQcrqEN1+g==",""],["node_modules/ci-info","4.5.0","https://registry.npmjs.org/ci-info/-/ci-info-4.5.0.tgz","sha512-d1uM8k5UZEyPza1n/MG3ko8nKupKN0KJpFsipgPcgaCCvV+IqIfJ+NzTjetlLM+UcXZx3+cLrNr76+eAO7G1Mw==",""],["node_modules/cli-cursor","5.0.0","https://registry.npmjs.org/cli-cursor/-/cli-cursor-5.0.0.tgz","sha512-aCj4O5wKyszjMmDT4tZj93kxyydN/K5zPWSCe6/0AV/AA1pqe5ZBIw0a2ZfPQV7lL5/yb5HsUreJ6UFAF1tEQw==",""],["node_modules/cli-spinners","2.9.2","https://registry.npmjs.org/cli-spinners/-/cli-spinners-2.9.2.tgz","sha512-ywqV+5MmyL4E7ybXgKys4DugZbX0FC6LnwrhjuykIjnK9k8OQacQ7axGKnjDXWNhns0xot3bZI5h55H8yo9cJg==",""],["node_modules/cliui","8.0.1","https://registry.npmjs.org/cliui/-/cliui-8.0.1.tgz","sha512-BSeNnyus75C4//NQ9gQt1/csTXyo/8Sb+afLAkzAptFuMsod9HFokGNudZpi/oQV73hnVK+sR+5PVRMd+Dr7YQ==",""],["node_modules/cliui/node_modules/ansi-regex","5.0.1","https://registry.npmjs.org/ansi-regex/-/ansi-regex-5.0.1.tgz","sha512-quJQXlTSUGL2LH9SUXo8VwsY4soanhgo6LNSm84E1LBcE8s3O0wpdiRzyR9z/ZZJMlMWv37qOOb9pdJlMUEKFQ==",""],["node_modules/cliui/node_modules/is-fullwidth-code-point","3.0.0","https://registry.npmjs.org/is-fullwidth-code-point/-/is-fullwidth-code-point-3.0.0.tgz","sha512-zymm5+u+sCsSWyD9qNaejV3DFvhCKclKdizYaJUuHA83RLjb7nSuGnddCHGv0hk+KY7BMAlsWeK4Ueg6EV6XQg==",""],["node_modules/cliui/node_modules/string-width","4.2.3","https://registry.npmjs.org/string-width/-/string-width-4.2.3.tgz","sha512-wKyQRQpjJ0sIp62ErSZdGsjMJWsap5oRNihHhu6G7JVO/9jIB6UyevL+tXuOqrng8j/cxKTWyWUwvSTriiZz/g==",""],["node_modules/cliui/node_modules/strip-ansi","6.0.1","https://registry.npmjs.org/strip-ansi/-/strip-ansi-6.0.1.tgz","sha512-Y38VPSHcqkFrCpFnQ9vuSXmquuv5oXOKpGeT6aGrr3o3Gc9AlVa6JBfUSOCnbxGGZF+/0ooI7KrPuUSztUdU5A==",""],["node_modules/cmake-js","8.0.0","https://registry.npmjs.org/cmake-js/-/cmake-js-8.0.0.tgz","sha512-YbUP88RDwCvoQkZhRtGURYm9RIpWdtvZuhT87fKNoLjk8kIFIFeARpKfuZQGdwfH99GZpUmqSfcDrK62X7lTgg==",""],["node_modules/color-convert","2.0.1","https://registry.npmjs.org/color-convert/-/color-convert-2.0.1.tgz","sha512-RRECPsj7iu/xb5oKYcsFHSppFNnsj/52OVTRKb4zP5onXwVF3zVmmToNcOfGC+CRDpfK/U584fMg38ZHCaElKQ==",""],["node_modules/color-name","1.1.4","https://registry.npmjs.org/color-name/-/color-name-1.1.4.tgz","sha512-dOy+3AuW3a2wNbZHIuMZpTcgjGuLU/uBL/ubcZF9OXbDo8ff4O8yVp5Bf0efS8uEoYo5q4Fx7dY9OgQGXgAsQA==",""],["node_modules/commander","10.0.1","https://registry.npmjs.org/commander/-/commander-10.0.1.tgz","sha512-y4Mg2tXshplEbSGzx7amzPwKKOCGuoSRP/CjEdwwk0FOGlUbq6lKuoyDZTNZkmxHdJtp54hdfY/JUrdL7Xfdug==",""],["node_modules/cross-spawn","7.1.2","https://registry.npmjs.org/cross-spawn/-/cross-spawn-7.1.2.tgz","sha512-8BPK2r+sKWC8sDinRwLwrFMq2lXTBBwzYYEB9LiCznfMurOi4FOvQflq3XOLGG+HPdMSVpe+k/s96+AtDEOgPg==",""],["node_modules/cross-spawn/node_modules/isexe","2.0.0","https://registry.npmjs.org/isexe/-/isexe-2.0.0.tgz","sha512-RHxMLp9lnKHGHRng9QFhRCMbYAcVpn69smSGcq3f36xjgVVWThj4qqLbTLlq7Ssj8B+fIQ1EuCEGI2lKsyQeIw==",""],["node_modules/cross-spawn/node_modules/which","2.0.2","https://registry.npmjs.org/which/-/which-2.0.2.tgz","sha512-BLI3Tl1TW3Pvl70l3yq3Y64i+awpwXqsGBYWkkqMtnbXgrMD+yj7rhW0kuEDxzJaYXGjEW5ogapKNMEKNMjibA==",""],["node_modules/debug","4.4.3","https://registry.npmjs.org/debug/-/debug-4.4.3.tgz","sha512-RGwwWnwQvkVfavKVt22FGLw+xYSdzARwm0ru6DhTVA3umU5hZc28V3kO4stgYryrTlLpuvgI9GiijltAjNbcqA==",""],["node_modules/deep-extend","0.6.0","https://registry.npmjs.org/deep-extend/-/deep-extend-0.6.0.tgz","sha512-LOHxIOaPYdHlJRtCQfDIVZtfw/ufM8+rVj649RIHzcm/vGwQRXFt6OPqIFWsm2XEMrNIEtWR64sY1LEKD2vAOA==",""],["node_modules/emoji-regex","8.0.0","https://registry.npmjs.org/emoji-regex/-/emoji-regex-8.0.0.tgz","sha512-MSjYzcWNOA0ewAHpz0MxpYFvwg6yjy1NG3xteoqz644VCo/RPgnr1/GGt+ic3iJTzQ8Eu3TdM14SawnVUmGE6A==",""],["node_modules/env-var","7.5.0","https://registry.npmjs.org/env-var/-/env-var-7.5.0.tgz","sha512-mKZOzLRN0ETzau2W2QXefbFjo5EF4yWq28OyKb9ICdeNhHJlOE/pHHnz4hdYJ9cNZXcJHo5xN4OT4pzuSHSNvA==",""],["node_modules/escalade","3.2.0","https://registry.npmjs.org/escalade/-/escalade-3.2.0.tgz","sha512-WUj2qlxaQtO4g6Pq5c29GTcWGDyd8itL8zTlipgECz3JesAiiOKotd8JU6otB3PACgG6xkJUyVhboMS+bje/jA==",""],["node_modules/eventemitter3","5.0.4","https://registry.npmjs.org/eventemitter3/-/eventemitter3-5.0.4.tgz","sha512-mlsTRyGaPBjPedk6Bvw+aqbsXDtoAyAzm5MO7JgU+yVRyMQ5O8bD4Kcci7BS85f93veegeCPkL8R4GLClnjLFw==",""],["node_modules/filename-reserved-regex","3.0.0","https://registry.npmjs.org/filename-reserved-regex/-/filename-reserved-regex-3.0.0.tgz","sha512-hn4cQfU6GOT/7cFHXBqeBg2TbrMBgdD0kcjLhvSQYYwm3s4B6cjvBfb7nBALJLAXqmU5xajSa7X2NnUud/VCdw==",""],["node_modules/filenamify","6.0.0","https://registry.npmjs.org/filenamify/-/filenamify-6.0.0.tgz","sha512-vqIlNogKeyD3yzrm0yhRMQg8hOVwYcYRfjEoODd49iCprMn4HL85gK3HcykQE53EPIpX3HcAbGA5ELQv216dAQ==",""],["node_modules/fs-extra","11.4.1","https://registry.npmjs.org/fs-extra/-/fs-extra-11.4.1.tgz","sha512-KYAb4c9BJQI6QqGKthV68OHe0badztdXJWKo0WtBA9IuCFPTKvE5ZdUBglP833aMjhaSPNO4A5j/EkzZtGlKjA==",""],["node_modules/get-caller-file","2.0.5","https://registry.npmjs.org/get-caller-file/-/get-caller-file-2.0.5.tgz","sha512-DyFP3BM/3YHTQOCUL/w0OZHR0lpKeGrxotcHWcqNEdnltqFwXVfhEBQ94eIo34AfQpo0rGki4cyIiftY06h2Fg==",""],["node_modules/get-east-asian-width","1.7.0","https://registry.npmjs.org/get-east-asian-width/-/get-east-asian-width-1.7.0.tgz","sha512-XjH1AECxf0giL2V1aU8vKyRR2ppRUb5c0EvT7zuJTokQ74bNo52zOtghqdWIqrhUD79fo3x0WfKZdOqxF6LG1Q==",""],["node_modules/graceful-fs","4.2.12","https://registry.npmjs.org/graceful-fs/-/graceful-fs-4.2.12.tgz","sha512-iuyGF2E4oafQfPsRrG2wtY2ILupMhvtdrhzrxB+0VcjsPpSPttpfYdjnGFGsTi5MaJFjI1jOKHPQ6UTbTj9TAw==",""],["node_modules/ignore","7.0.17","https://registry.npmjs.org/ignore/-/ignore-7.0.17.tgz","sha512-0c3zcBRlWmcKhcIQWckzkYncJRv5HHB8O32wO/FcWL8DDXWDJgiEF6SX9ThbTv5h/eZ+xJK+VvDjjQ+cQJhp3Q==",""],["node_modules/ini","1.3.8","https://registry.npmjs.org/ini/-/ini-1.3.8.tgz","sha512-JV/yugV2uzW5iMRSiZAyDtQd+nxtUnjeLt0acNdw98kKLrvuRVyB80tsREOE7yvGVgalhZ6RNXCmEHkUKBKxew==",""],["node_modules/ipull","3.9.5","https://registry.npmjs.org/ipull/-/ipull-3.9.5.tgz","sha512-5w/yZB5lXmTfsvNawmvkCjYo4SJNuKQz/av8TC1UiOyfOHyaM+DReqbpU2XpWYfmY+NIUbRRH8PUAWsxaS+IfA==",""],["node_modules/ipull/node_modules/lifecycle-utils","2.1.0","https://registry.npmjs.org/lifecycle-utils/-/lifecycle-utils-2.1.0.tgz","sha512-AnrXnE2/OF9PHCyFg0RSqsnQTzV991XaZA/buhFDoc58xU7rhSCDgCz/09Lqpsn4MpoPHt7TRAXV1kWZypFVsA==",""],["node_modules/ipull/node_modules/parse-ms","3.0.0","https://registry.npmjs.org/parse-ms/-/parse-ms-3.0.0.tgz","sha512-Tpb8Z7r7XbbtBTrM9UhpkzzaMrqA2VXMT3YChzYltwV3P3pM6t8wl7TvpMnSTosz1aQAdVib7kdoys7vYOPerw==",""],["node_modules/ipull/node_modules/pretty-ms","8.0.0","https://registry.npmjs.org/pretty-ms/-/pretty-ms-8.0.0.tgz","sha512-ASJqOugUF1bbzI35STMBUpZqdfYKlJugy6JBziGi2EE+AL5JPJGSzvpeVXojxrr0ViUYoToUjb5kjSEGf7Y83Q==",""],["node_modules/ipull/node_modules/slice-ansi","7.1.2","https://registry.npmjs.org/slice-ansi/-/slice-ansi-7.1.2.tgz","sha512-iOBWFgUX7caIZiuutICxVgX1SdxwAVFFKwt1EvMYYec/NWO5meOJ6K5uQxhrYBdQJne4KxiqZc+KptFOWFSI9w==",""],["node_modules/is-fullwidth-code-point","5.1.0","https://registry.npmjs.org/is-fullwidth-code-point/-/is-fullwidth-code-point-5.1.0.tgz","sha512-5XHYaSyiqADb4RnZ1Bdad6cPp8Toise4TzEjcOYDHZkTCbKgiUl7WTUCpNWHuxmDt91wnsZBc9xinNzopv3JMQ==",""],["node_modules/is-interactive","2.0.0","https://registry.npmjs.org/is-interactive/-/is-interactive-2.0.0.tgz","sha512-qP1vozQRI+BMOPcjFzrjXuQvdak2pHNUMZoeG2eRbiSqyvbEf/wQtEOTOX1guk6E3t36RkaqiSt8A/6YElNxLQ==",""],["node_modules/is-unicode-supported","2.1.0","https://registry.npmjs.org/is-unicode-supported/-/is-unicode-supported-2.1.0.tgz","sha512-mE00Gnza5EEB3Ds0HfMyllZzbBrmLOX3vfWoj9A9PEnTfratQ/BcaJOuMhnkhjXvb2+FkY3VuHqtAGpTPmglFQ==",""],["node_modules/isexe","4.0.0","https://registry.npmjs.org/isexe/-/isexe-4.0.0.tgz","sha512-FFUtZMpoZ8RqHS3XeXEmHWLA4thH+ZxCv2lOiPIn1Xc7CxrqhWzNSDzD+/chS/zbYezmiwWLdQC09JdQKmthOw==",""],["node_modules/jsonfile","6.2.1","https://registry.npmjs.org/jsonfile/-/jsonfile-6.2.1.tgz","sha512-zwOTdL3rFQ/lRdBnntKVOX6k5cKJwEc1HdilT71BWEu7J41gXIB2MRp+vxduPSwZJPWBxEzv4yH1wYLJGUHX4Q==",""],["node_modules/lifecycle-utils","4.5.2","https://registry.npmjs.org/lifecycle-utils/-/lifecycle-utils-4.5.2.tgz","sha512-3C1g98pNKGmtakPeIfRqvOiiBJflKAvNjo/WsDI/70vsOy/DJDoutsLM+wGuAdfcOitlbUQfl6UcfvyeIimh7g==",""],["node_modules/lodash.debounce","4.0.8","https://registry.npmjs.org/lodash.debounce/-/lodash.debounce-4.0.8.tgz","sha512-FT1yDzDYEoYWhnSGnpE/4Kj1fLZkDFyqRb7fNt6FdYOSxlUWAtp42Eh6Wb0rGIv/m9Bgo7x4GhQbm5Ys4SG5ow==",""],["node_modules/log-symbols","7.0.1","https://registry.npmjs.org/log-symbols/-/log-symbols-7.0.1.tgz","sha512-ja1E3yCr9i/0hmBVaM0bfwDjnGy8I/s6PP4DFp+yP+a+mrHO4Rm7DtmnqROTUkHIkqffC84YY7AeqX6oFk0WFg==",""],["node_modules/lowdb","7.0.1","https://registry.npmjs.org/lowdb/-/lowdb-7.0.1.tgz","sha512-neJAj8GwF0e8EpycYIDFqEPcx9Qz4GUho20jWFR7YiFeXzF1YMLdxB36PypcTSPMA+4+LvgyMacYhlr18Zlymw==",""],["node_modules/mimic-function","5.0.1","https://registry.npmjs.org/mimic-function/-/mimic-function-5.0.1.tgz","sha512-VP79XUPxV2CigYP3jWwAUFSku2aKqBH7uTAapFWCBqutsbmDo96KY5o8uh6U+/YSIn5OxJnXp73beVkpqMIGhA==",""],["node_modules/minimist","1.2.8","https://registry.npmjs.org/minimist/-/minimist-1.2.8.tgz","sha512-2yyAR8qBkN3YuheJanUpWC5U3bb5osDywNB8RzDVlDwDHbocAJveqqj1u8+SVD7jkWT4yvsHCpWqqWqAxb0zCA==",""],["node_modules/minipass","7.1.3","https://registry.npmjs.org/minipass/-/minipass-7.1.3.tgz","sha512-tEBHqDnIoM/1rXME1zgka9g6Q2lcoCkxHLuc7ODJ5BxbP5d4c2Z5cGgtXAku59200Cx7diuHTOYfSBD8n6mm8A==",""],["node_modules/minizlib","3.1.0","https://registry.npmjs.org/minizlib/-/minizlib-3.1.0.tgz","sha512-KZxYo1BUkWD2TVFLr0MQoM8vUUigWD3LlD83a/75BqC+4qE0Hb1Vo5v1FgcfaNXvfXzr+5EhQ6ing/CaBijTlw==",""],["node_modules/ms","2.1.3","https://registry.npmjs.org/ms/-/ms-2.1.3.tgz","sha512-6FlzubTLZG3J2a/NVCAleEhjzq5oxgHyaCU9yYXvcLsvoVaHJq/s5xXI6/XXP6tz7R9xAOtHnSO/tXtF3WRTlA==",""],["node_modules/nanoid","5.1.16","https://registry.npmjs.org/nanoid/-/nanoid-5.1.16.tgz","sha512-kVrnsrJqMR8+oLJnGEmSWw9BivK5mt7H3FZatVRjrc5wGqFYuBxX1yG7+A7Gi5AefkX6t/oCkizcQgpu0cY1dQ==",""],["node_modules/node-addon-api","8.9.2","https://registry.npmjs.org/node-addon-api/-/node-addon-api-8.9.2.tgz","sha512-VijLXbi3UACN69I0JVXJsX4tjACjNoQDgv2gTF6sx2wWEi8tkSg2eX8p5gSIFi8z2+DL3oHmY6OyKce38SDolg==",""],["node_modules/node-api-headers","1.9.0","https://registry.npmjs.org/node-api-headers/-/node-api-headers-1.9.0.tgz","sha512-2oNILP4jXwRB4ywnYKjVk1YyJ96n2D4EOVJO6S3oYZ5PtbJrw3Yt9TpAuX3nBLMuzn74rnfGQrv13pS9vC+YiA==",""],["node_modules/node-llama-cpp","3.22.4","https://registry.npmjs.org/node-llama-cpp/-/node-llama-cpp-3.22.4.tgz","sha512-858llnlJZTvW8aFP5aBexBZBNZdKndcPTFnPGrobTFnDzw8mT8rdG0hG0mWhQpA7/9woApipXenu4OgM/BhVTQ==",""],["node_modules/onetime","7.0.0","https://registry.npmjs.org/onetime/-/onetime-7.0.0.tgz","sha512-VXJjc87FScF88uafS3JllDgvAm+c/Slfz06lorj2uAY34rlUu0Nt+v8wreiImcrgAjjIHp1rXpTDlLOGw29WwQ==",""],["node_modules/ora","9.4.1","https://registry.npmjs.org/ora/-/ora-9.4.1.tgz","sha512-6VlU9MLXbjVQD04AZCMX28hVtA5bUoadvUqO76MUCVA0ilwJbMiHsITRPfyVm6p/BC0Av/BXMujx39WCe1LEqw==",""],["node_modules/ora/node_modules/cli-spinners","3.4.0","https://registry.npmjs.org/cli-spinners/-/cli-spinners-3.4.0.tgz","sha512-bXfOC4QcT1tKXGorxL3wbJm6XJPDqEnij2gQ2m7ESQuE+/z9YFIWnl/5RpTiKWbMq3EVKR4fRLJGn6DVfu0mpw==",""],["node_modules/parse-ms","4.0.0","https://registry.npmjs.org/parse-ms/-/parse-ms-4.0.0.tgz","sha512-TXfryirbmq34y8QBwgqCVLi+8oA3oWx2eAnSn62ITyEhEYaWRlVZ2DvMM9eZbMs/RfxPu/PK/aBLyGj4IrqMHw==",""],["node_modules/path-key","3.1.1","https://registry.npmjs.org/path-key/-/path-key-3.1.1.tgz","sha512-ojmeN0qd+y0jszEtoY48r0Peq5dwMEkIlCOu6Q5f41lfkswXuKtYrhgoTpLnyIcHm24Uhqx+5Tqm2InSwLhE6Q==",""],["node_modules/pretty-bytes","6.1.1","https://registry.npmjs.org/pretty-bytes/-/pretty-bytes-6.1.1.tgz","sha512-mQUvGU6aUFQ+rNvTIAcZuWGRT9a6f6Yrg9bHs4ImKF+HZCEK+plBvnAZYSIQztknZF2qnzNtr6F8s0+IuptdlQ==",""],["node_modules/pretty-ms","9.3.1","https://registry.npmjs.org/pretty-ms/-/pretty-ms-9.3.1.tgz","sha512-HzMy3Geq23nVALD/M2LliU+F+M+gVNsvkQWWqeBZ8HDiCgzo6YPJ/Omrmtq24EFrIsk0a3EkQGEd7bDOo+IhGA==",""],["node_modules/proper-lockfile","4.1.2","https://registry.npmjs.org/proper-lockfile/-/proper-lockfile-4.1.2.tgz","sha512-TjNPblN4BwAWMXU8s9AEz4JmQxnD1NNL7bNOY/AKUzyamc379FWASUhc/K1pL2noVb+XmZKLL68cjzLsiOAMaA==",""],["node_modules/proper-lockfile/node_modules/retry","0.12.0","https://registry.npmjs.org/retry/-/retry-0.12.0.tgz","sha512-9LkiTwjUh6rT555DtE9rTX+BKByPfrMzEAtnlEtdEwr3Nkffwiihqe2bWADg+OQRjt9gl6ICdmB/ZFDCGAtSow==",""],["node_modules/rc","1.2.8","https://registry.npmjs.org/rc/-/rc-1.2.8.tgz","sha512-y3bGgqKj3QBdxLbLkomlohkvsA8gdAiUQlSBJnBhfn+BPxg4bc62d8TcBW15wavDfgexCgccckhcZvywyQYPOw==",""],["node_modules/require-directory","2.1.1","https://registry.npmjs.org/require-directory/-/require-directory-2.1.1.tgz","sha512-fGxEI7+wsG9xrvdjsrlmL22OMTTiHRwAMroiEeMgq8gzoLC/PQr7RsRDSTLUg/bZAZtF+TVIkHc6/4RIKrui+Q==",""],["node_modules/restore-cursor","5.1.0","https://registry.npmjs.org/restore-cursor/-/restore-cursor-5.1.0.tgz","sha512-oMA2dcrw6u0YfxJQXm342bFKX/E4sG9rbTzO9ptUcR/e8A33cHuvStiYOwH7fszkZlZ1z/ta9AAoPk2F4qIOHA==",""],["node_modules/restore-cursor/node_modules/signal-exit","4.1.0","https://registry.npmjs.org/signal-exit/-/signal-exit-4.1.0.tgz","sha512-bzyZ1e88w9O1iNJbKnOlvYTrWPDl46O1bG0D3XInv+9tkPrxrN8jUUTiFlDkkmKWgn1M6CfIA13SuGqOa9Korw==",""],["node_modules/retry","0.13.1","https://registry.npmjs.org/retry/-/retry-0.13.1.tgz","sha512-XQBQ3I8W1Cge0Seh+6gjj03LbmRFWuoszgK9ooCpwYIrhhoO80pfq4cUkU5DkknwfOfFteRwlZ56PYOGYyFWdg==",""],["node_modules/semver","7.8.6","https://registry.npmjs.org/semver/-/semver-7.8.6.tgz","sha512-9lpSSU4Mly3mrtruwLs1eLK6+gzbzqeBFwRNjIjE+9LuDpWdYctrQlQ3ej1Ilgi7gknpsTRnPoLP8DpCHqHIJw==",""],["node_modules/shebang-command","2.0.0","https://registry.npmjs.org/shebang-command/-/shebang-command-2.0.0.tgz","sha512-kHxr2zZpYtdmrN1qDjrrX/Z1rR1kG8Dx+gkpK1G4eXmvXswmcE1hTWBWYUzlraYw1/yZp6YuDY77YtvbN0dmDA==",""],["node_modules/shebang-regex","3.0.0","https://registry.npmjs.org/shebang-regex/-/shebang-regex-3.0.0.tgz","sha512-7++dFhtcx3353uBaq8DDR4NuxBetBzC7ZQOhmTQInHEd6bSrXdiEyzCvG07Z44UYdLShWUyXt5M/yhz8ekcb1A==",""],["node_modules/signal-exit","3.0.7","https://registry.npmjs.org/signal-exit/-/signal-exit-3.0.7.tgz","sha512-wnD2ZE+l+SPC/uoS0vXeE9L1+0wuaMqKlfz9AMUo38JsyLSBWSFcHR1Rri62LZc12vLr1gb3jl7iwQhgwpAbGQ==",""],["node_modules/simple-git","4.1.0","https://registry.npmjs.org/simple-git/-/simple-git-4.1.0.tgz","sha512-FZJESy4Vxahk4eOadmRsWF5TjhCrfpDP563j8jAMbMEi/phIHPDgzN/tDkRIZ2GyQdLKEeXMPXqA8hhWjAdQZA==",""],["node_modules/sleep-promise","9.1.0","https://registry.npmjs.org/sleep-promise/-/sleep-promise-9.1.0.tgz","sha512-UHYzVpz9Xn8b+jikYSD6bqvf754xL2uBUzDFwiU6NcdZeifPr6UfgU43xpkPu67VMS88+TI2PSI7Eohgqf2fKA==",""],["node_modules/slice-ansi","8.0.0","https://registry.npmjs.org/slice-ansi/-/slice-ansi-8.0.0.tgz","sha512-stxByr12oeeOyY2BlviTNQlYV5xOj47GirPr4yA1hE9JCtxfQN0+tVbkxwCtYDQWhEKWFHsEK48ORg5jrouCAg==",""],["node_modules/stdin-discarder","0.3.2","https://registry.npmjs.org/stdin-discarder/-/stdin-discarder-0.3.2.tgz","sha512-eCPu1qRxPVkl5605OTWF8Wz40b4Mf45NY5LQmVPQ599knfs5QhASUm9GbJ5BDMDOXgrnh0wyEdvzmL//YMlw0A==",""],["node_modules/stdout-update","4.0.1","https://registry.npmjs.org/stdout-update/-/stdout-update-4.0.1.tgz","sha512-wiS21Jthlvl1to+oorePvcyrIkiG/6M3D3VTmDUlJm7Cy6SbFhKkAvX+YBuHLxck/tO3mrdpC/cNesigQc3+UQ==",""],["node_modules/stdout-update/node_modules/emoji-regex","10.6.0","https://registry.npmjs.org/emoji-regex/-/emoji-regex-10.6.0.tgz","sha512-toUI84YS5YmxW219erniWD0CIVOo46xGKColeNQRgOzDorgBi1v4D71/OFzgD9GO2UGKIv1C3Sp8DAn0+j5w7A==",""],["node_modules/stdout-update/node_modules/string-width","7.2.0","https://registry.npmjs.org/string-width/-/string-width-7.2.0.tgz","sha512-tsaTIkKW9b4N+AEj+SVA+WhJzV7/zMhcSu78mLKWSk7cXMOSHsBKFWUs0fWwq8QyK3MgJBQRX6Gbi4kYbdvGkQ==",""],["node_modules/steno","4.0.2","https://registry.npmjs.org/steno/-/steno-4.0.2.tgz","sha512-yhPIQXjrlt1xv7dyPQg2P17URmXbuM5pdGkpiMB3RenprfiBlvK415Lctfe0eshk90oA7/tNq7WEiMK8RSP39A==",""],["node_modules/string-width","8.3.0","https://registry.npmjs.org/string-width/-/string-width-8.3.0.tgz","sha512-ZbmZM0JCihQN91dWnxoipT2KOEyHqEyfRXUyjuRhW8b/xnqPDoq4gWEVApTVa9db2wN8mmoikgFBbjh71+cGeQ==",""],["node_modules/strip-ansi","7.2.0","https://registry.npmjs.org/strip-ansi/-/strip-ansi-7.2.0.tgz","sha512-yDPMNjp4WyfYBkHnjIRLfca1i6KMyGCtsVgoKe/z1+6vukgaENdgGBZt+ZmKPc4gavvEZ5OgHfHdrazhgNyG7w==",""],["node_modules/strip-json-comments","2.0.1","https://registry.npmjs.org/strip-json-comments/-/strip-json-comments-2.0.1.tgz","sha512-4gB8na07fecVVkOI6Rs4e7T6NOTki5EmL7TUduTs6bu3EdnSycntVJ4re8kgZA+wx9IueI2Y11bfbgwtzuE0KQ==",""],["node_modules/tar","7.5.24","https://registry.npmjs.org/tar/-/tar-7.5.24.tgz","sha512-to/OxuCk5DeVONcjjODT7aeoRq5NIPPlfPc0tNML+wLlnf6u5BcJz97Uukv3pT3jzorkFhUevylkAiBr+ZmV2w==",""],["node_modules/universalify","2.0.1","https://registry.npmjs.org/universalify/-/universalify-2.0.1.tgz","sha512-gptHNQghINnc/vTGIk0SOFGFNXw7JVrlRUtConJRlvaw6DuX0wO5Jeko9sWrMBhh+PsYAZ7oXAiOnf/UKogyiw==",""],["node_modules/url-join","4.0.1","https://registry.npmjs.org/url-join/-/url-join-4.0.1.tgz","sha512-jk1+QP6ZJqyOiuEI9AEWQfju/nB2Pw466kbA0LEZljHwKeMgd9WrAEgEGxjPDD2+TNbbb37rTyhEfrCXfuKXnA==",""],["node_modules/validate-npm-package-name","7.0.2","https://registry.npmjs.org/validate-npm-package-name/-/validate-npm-package-name-7.0.2.tgz","sha512-hVDIBwsRruT73PbK7uP5ebUt+ezEtCmzZz3F59BSr2F6OVFnJ/6h8liuvdLrQ88Xmnk6/+xGGuq+pG9WwTuy3A==",""],["node_modules/which","6.0.1","https://registry.npmjs.org/which/-/which-6.0.1.tgz","sha512-oGLe46MIrCRqX7ytPUf66EAYvdeMIZYn3WaocqqKZAxrBpkqHfL/qvTyJ/bTk5+AqHCjXmrv3CEWgy368zhRUg==",""],["node_modules/wrap-ansi","7.0.0","https://registry.npmjs.org/wrap-ansi/-/wrap-ansi-7.0.0.tgz","sha512-YVGIj2kamLSTxw6NsZjoBxfSwsn0ycdesmc4p+Q21c5zPuZ1pl+NfxVdxPtdHvmNVOQ6XSYG4AUtyt/Fi7D16Q==",""],["node_modules/wrap-ansi/node_modules/ansi-regex","5.0.1","https://registry.npmjs.org/ansi-regex/-/ansi-regex-5.0.1.tgz","sha512-quJQXlTSUGL2LH9SUXo8VwsY4soanhgo6LNSm84E1LBcE8s3O0wpdiRzyR9z/ZZJMlMWv37qOOb9pdJlMUEKFQ==",""],["node_modules/wrap-ansi/node_modules/ansi-styles","4.3.0","https://registry.npmjs.org/ansi-styles/-/ansi-styles-4.3.0.tgz","sha512-zbB9rCJAT1rbjiVDb2hqKFHNYLxgtk8NURxZ3IZwD3F6NtxbXZQCnnSi1Lkx+IDohdPlFp222wVALIheZJQSEg==",""],["node_modules/wrap-ansi/node_modules/is-fullwidth-code-point","3.0.0","https://registry.npmjs.org/is-fullwidth-code-point/-/is-fullwidth-code-point-3.0.0.tgz","sha512-zymm5+u+sCsSWyD9qNaejV3DFvhCKclKdizYaJUuHA83RLjb7nSuGnddCHGv0hk+KY7BMAlsWeK4Ueg6EV6XQg==",""],["node_modules/wrap-ansi/node_modules/string-width","4.2.3","https://registry.npmjs.org/string-width/-/string-width-4.2.3.tgz","sha512-wKyQRQpjJ0sIp62ErSZdGsjMJWsap5oRNihHhu6G7JVO/9jIB6UyevL+tXuOqrng8j/cxKTWyWUwvSTriiZz/g==",""],["node_modules/wrap-ansi/node_modules/strip-ansi","6.0.1","https://registry.npmjs.org/strip-ansi/-/strip-ansi-6.0.1.tgz","sha512-Y38VPSHcqkFrCpFnQ9vuSXmquuv5oXOKpGeT6aGrr3o3Gc9AlVa6JBfUSOCnbxGGZF+/0ooI7KrPuUSztUdU5A==",""],["node_modules/y18n","5.0.8","https://registry.npmjs.org/y18n/-/y18n-5.0.8.tgz","sha512-0pfFzegeDWJHJIAmTLRP2DwHjdF5s7jo9tuztdQxAhINCdvS+3nGINqPd00AphqJR/0LhANUS6/+7SCb98YOfA==",""],["node_modules/yallist","5.0.0","https://registry.npmjs.org/yallist/-/yallist-5.0.0.tgz","sha512-YgvUTfwqyc7UXVMrB+SImsVYSmTS8X/tSrtdNZMImM+n7+QTriRXyXim0mBrTXNeqzVF0KWGgHPeiyViFFrNDw==",""],["node_modules/yargs","17.7.3","https://registry.npmjs.org/yargs/-/yargs-17.7.3.tgz","sha512-GZtjxm/J/4TSxuL3FNYjCmLktBTnIw/rVmKSIyKeYAZpmJB2ig9VauCC5xsa82GNKVKDAqpOn3KVzNt0zmrU0g==",""],["node_modules/yargs-parser","21.1.1","https://registry.npmjs.org/yargs-parser/-/yargs-parser-21.1.1.tgz","sha512-tVpsJW7DdjecAiFpbIB1e3qxIQsE6NoPc5/eTdrbbIC4h0LVsWhnoa3g+m2HclBIujHzsxZ4VJVA+GUuc2/LBw==",""],["node_modules/yargs/node_modules/ansi-regex","5.0.1","https://registry.npmjs.org/ansi-regex/-/ansi-regex-5.0.1.tgz","sha512-quJQXlTSUGL2LH9SUXo8VwsY4soanhgo6LNSm84E1LBcE8s3O0wpdiRzyR9z/ZZJMlMWv37qOOb9pdJlMUEKFQ==",""],["node_modules/yargs/node_modules/is-fullwidth-code-point","3.0.0","https://registry.npmjs.org/is-fullwidth-code-point/-/is-fullwidth-code-point-3.0.0.tgz","sha512-zymm5+u+sCsSWyD9qNaejV3DFvhCKclKdizYaJUuHA83RLjb7nSuGnddCHGv0hk+KY7BMAlsWeK4Ueg6EV6XQg==",""],["node_modules/yargs/node_modules/string-width","4.2.3","https://registry.npmjs.org/string-width/-/string-width-4.2.3.tgz","sha512-wKyQRQpjJ0sIp62ErSZdGsjMJWsap5oRNihHhu6G7JVO/9jIB6UyevL+tXuOqrng8j/cxKTWyWUwvSTriiZz/g==",""],["node_modules/yargs/node_modules/strip-ansi","6.0.1","https://registry.npmjs.org/strip-ansi/-/strip-ansi-6.0.1.tgz","sha512-Y38VPSHcqkFrCpFnQ9vuSXmquuv5oXOKpGeT6aGrr3o3Gc9AlVa6JBfUSOCnbxGGZF+/0ooI7KrPuUSztUdU5A==",""],["node_modules/yoctocolors","2.2.0","https://registry.npmjs.org/yoctocolors/-/yoctocolors-2.2.0.tgz","sha512-xYqdZFUK/VYazNl/oCDYN+3WloWQwMfZxBoiNt6qNyk+xfOdi598muWE42rNZFp1kNOiqW936q5RhUdnpqElSg==",""]];
// 模型：官方 Qwen GGUF（只有 Q8_0；Q4_K_M 只在社群倉庫 unsloth／bartowski，見 HANDOFF）。
const LLAMA_MODELS = {
  "qwen3-0.6b": { repo: "Qwen/Qwen3-0.6B-GGUF", file: "Qwen3-0.6B-Q8_0.gguf" },
  "qwen3-1.7b": { repo: "Qwen/Qwen3-1.7B-GGUF", file: "Qwen3-1.7B-Q8_0.gguf" },
  // 官方 GGUF（Q8_0）。提示格式見 llamaPrompt。
  "qwen2.5-0.5b": { repo: "Qwen/Qwen2.5-0.5B-Instruct-GGUF", file: "qwen2.5-0.5b-instruct-q8_0.gguf" },
  "qwen2.5-1.5b": { repo: "Qwen/Qwen2.5-1.5B-Instruct-GGUF", file: "qwen2.5-1.5b-instruct-q8_0.gguf" },
  "smollm2-360m": { repo: "HuggingFaceTB/SmolLM2-360M-Instruct-GGUF", file: "smollm2-360m-instruct-q8_0.gguf" },
  "granite-4.0-350m": { repo: "ibm-granite/granite-4.0-350m-GGUF", file: "granite-4.0-350m-Q8_0.gguf" },
  "granite-4.0-1b": { repo: "ibm-granite/granite-4.0-1b-GGUF", file: "granite-4.0-1b-Q8_0.gguf" },
  // 本地 merged 模型（inference-idiom LoRA v3，2026-12-29）：不在 HF、不下載；
  // 使用者把檔案放進 llama-models/<id>/<file>，llamaEnsureModel 驗大小+sha256 後才寫 .complete。
  // gate（insydesp1，held-out 36）：IQ4_XS 35/36（tool 12/12）、Q4_K_M 36/36；prompt 走 qwen3 分支。
  "qwen3-0.6b-merged-v3-iq4": { local: true, file: "merged_v3-IQ4_XS.gguf", bytes: 369283648,
    sha256: "62aa7140ac007a1cc1c812d659dc28e8294a52ec1da60bbb2b844f26d18797d9" },
  "qwen3-0.6b-merged-v3-q4km": { local: true, file: "merged_v3-Q4_K_M.gguf", bytes: 396710464,
    sha256: "f568bcbf9d665719a1cdc1f5928b497c2c6e7fec723efc94af549ac34cc57609" },
};
const LLAMA_VARIANT_PKG = { cpu: "@node-llama-cpp/win-x64", vulkan: "@node-llama-cpp/win-x64-vulkan", cuda: "@node-llama-cpp/win-x64-cuda" };
const _llamaInst = {};      // variant → Llama（getLlama 結果）
const _llamaLoaded = new Map(); // variant|modelId → { completion, initMs }
const _llamaAbort = new Map();  // requestId → AbortController

function llamaRoot(ud) { return path.join(ud, "llama-runtime"); }
function llamaModelsDir(ud) { return path.join(ud, "llama-models"); }
function llamaVariantOk(v) { return v === "cpu" || v === "vulkan" || v === "cuda"; }

function llamaStatus(ud) {
  const root = llamaRoot(ud);
  const models = {};
  for (const id of Object.keys(LLAMA_MODELS)) { const m = LLAMA_MODELS[id];
    models[id] = { installed: fs.existsSync(path.join(llamaModelsDir(ud), id, ".complete")), repo: m.repo || null,
      local: !!m.local, file: m.file, bytes: m.bytes || null }; }
  return {
    version: LLAMA_NLC_VERSION, platform: process.platform, arch: process.arch,
    base: fs.existsSync(path.join(root, "base.complete")),
    variants: { cpu: fs.existsSync(path.join(root, "cpu.complete")), vulkan: fs.existsSync(path.join(root, "vulkan.complete")), cuda: fs.existsSync(path.join(root, "cuda.complete")) },
    models,
  };
}

// 下載到 dest，可選 integrity（sha512-<base64> 或 sha256 hex）與大小檢查。
function llamaDownload(url, dest, { integrity, sha256Hex, expectSize, onProgress } = {}, redirects = 0) {
  const crypto = require("crypto");
  return new Promise((resolve, reject) => {
    if (redirects > 8) return reject(new Error("重新導向太多"));
    https.get(url, { headers: { "User-Agent": "desktop-app" } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(llamaDownload(new URL(res.headers.location, url).toString(), dest, { integrity, sha256Hex, expectSize, onProgress }, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error("HTTP " + res.statusCode + "：" + url)); }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = dest + ".part";
      const out = fs.createWriteStream(tmp);
      const h512 = crypto.createHash("sha512"), h256 = crypto.createHash("sha256");
      const total = Number(res.headers["content-length"] || expectSize || 0);
      let got = 0;
      res.on("data", (c) => { got += c.length; h512.update(c); h256.update(c); if (onProgress) onProgress({ got, total }); });
      res.pipe(out);
      out.on("finish", () => {
        out.close(() => {
          try {
            if (total && got !== total) throw new Error("下載不完整：" + got + "/" + total);
            if (integrity) {
              const want = String(integrity);
              const have = "sha512-" + h512.digest("base64");
              if (want.startsWith("sha512-") && have !== want) throw new Error("integrity 不符（sha512）");
            }
            if (sha256Hex && h256.digest("hex") !== sha256Hex) throw new Error("sha256 不符");
            fs.renameSync(tmp, dest);
            resolve(dest);
          } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch (_) { /* */ } reject(e); }
        });
      });
      out.on("error", reject);
      res.on("error", reject);
    }).on("error", reject);
  });
}

function llamaExtractTgz(tgz, dest) {
  const { execFileSync } = require("child_process");
  fs.mkdirSync(dest, { recursive: true });
  const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  execFileSync(tar, ["-xzf", tgz, "-C", dest, "--strip-components=1"], { stdio: "ignore" });
}

// 安裝 node-llama-cpp 共用套件與（可選）一個變體。已存在 .complete 就跳過。
async function llamaEnsureRuntime(ud, variant, onProgress) {
  if (process.platform !== "win32" || process.arch !== "x64") throw new Error("目前只支援 Windows x64（llama 執行環境）");
  if (variant && !llamaVariantOk(variant)) throw new Error("未知的變體：" + variant);
  const root = llamaRoot(ud);
  const steps = [];
  if (!fs.existsSync(path.join(root, "base.complete"))) steps.push({ marker: "base", entries: LLAMA_NLC_LOCK.filter((e) => !e[4]) });
  if (variant && !fs.existsSync(path.join(root, variant + ".complete"))) {
    const want = LLAMA_NLC_LOCK.filter((e) => e[4] === variant);
    steps.push({ marker: variant, entries: want });
  }
  for (const st of steps) {
    const n = st.entries.length;
    let i = 0;
    for (const [p, ver, url, integrity] of st.entries) {
      i++;
      const dest = path.join(root, p);
      if (!fs.existsSync(path.join(dest, "package.json"))) {
        const tgz = path.join(root, "_dl", p.replace(/[\\/]/g, "_") + ".tgz");
        await llamaDownload(url, tgz, { integrity, onProgress: (x) => onProgress && onProgress({ stage: st.marker, index: i, total: n, name: p, got: x.got, size: x.total }) });
        llamaExtractTgz(tgz, dest);
        try { fs.rmSync(tgz, { force: true }); } catch (_) { /* */ }
      }
    }
    fs.writeFileSync(path.join(root, st.marker + ".complete"), new Date().toISOString());
  }
  return llamaStatus(ud);
}

// 本地模型（local:true）：不下載。檔案須由使用者放進 llama-models/<id>/<file>，
// 大小與 sha256 都與表內釘選值相符才寫 .complete；缺檔/不符明確報錯並給期望路徑，不靜默退回其他模型。
// entryOverride 只供測試注入小檔規格，產品路徑一律用 LLAMA_MODELS 釘選值。
async function llamaVerifyLocalModel(ud, modelId, entryOverride) {
  const m = entryOverride || LLAMA_MODELS[modelId];
  const dir = path.join(llamaModelsDir(ud), modelId);
  const filePath = path.join(dir, m.file);
  if (!fs.existsSync(filePath)) throw new Error("本地模型檔不存在：請把 " + m.file + " 放到 " + filePath + "（" + m.bytes + " bytes，sha256 " + m.sha256 + "）");
  const size = fs.statSync(filePath).size;
  if (size !== m.bytes) throw new Error("本地模型檔大小不符：" + filePath + " 是 " + size + " bytes，期望 " + m.bytes);
  const crypto = require("crypto");
  const sha256Hex = await new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256"); const rs = fs.createReadStream(filePath);
    rs.on("data", (c) => h.update(c)); rs.on("end", () => resolve(h.digest("hex"))); rs.on("error", reject);
  });
  if (sha256Hex !== m.sha256) throw new Error("本地模型檔 sha256 不符：" + filePath + " 期望 " + m.sha256);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, ".complete"), new Date().toISOString());
  return { ok: true, dir, cached: false, local: true, file: m.file, bytes: m.bytes, sha256: m.sha256 };
}

// 模型：HF tree API 取得檔案大小與 sha256（LFS oid），下載到 llama-models\<id>\，寫 .complete。
// local:true 的模型改走 llamaVerifyLocalModel（驗本地檔，不下載）。
async function llamaEnsureModel(ud, modelId, onProgress) {
  const m = LLAMA_MODELS[modelId];
  if (!m) throw new Error("未知的 llama 模型：" + modelId);
  const dir = path.join(llamaModelsDir(ud), modelId);
  if (fs.existsSync(path.join(dir, ".complete"))) return { ok: true, dir, cached: true };
  if (m.local) return llamaVerifyLocalModel(ud, modelId);
  const treeUrl = "https://huggingface.co/api/models/" + m.repo + "/tree/main?recursive=true";
  const tree = await new Promise((resolve, reject) => {
    https.get(treeUrl, (res) => {
      let b = ""; res.setEncoding("utf8");
      res.on("data", (c) => { b += c; });
      res.on("end", () => { if (res.statusCode !== 200) return reject(new Error("HF tree HTTP " + res.statusCode)); try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on("error", reject);
  });
  const f = (Array.isArray(tree) ? tree : []).find((x) => x.path === m.file);
  if (!f) throw new Error("HF 倉庫沒有檔案：" + m.file);
  const url = "https://huggingface.co/" + m.repo + "/resolve/main/" + m.file;
  const sha256Hex = f.lfs && f.lfs.oid ? String(f.lfs.oid) : undefined;
  await llamaDownload(url, path.join(dir, m.file), { expectSize: f.size, sha256Hex, onProgress });
  fs.writeFileSync(path.join(dir, ".complete"), new Date().toISOString());
  return { ok: true, dir, cached: false };
}

// 載入 node-llama-cpp（共用套件）。variant 決定 getLlama 的 gpu；build:"never" 不在使用者機器編譯。
async function llamaGetLlama(ud, variant) {
  if (_llamaInst[variant]) return _llamaInst[variant];
  if (!fs.existsSync(path.join(llamaRoot(ud), "base.complete"))) throw new Error("llama 執行環境尚未安裝");
  const url = require("url").pathToFileURL(path.join(llamaRoot(ud), "node_modules", "node-llama-cpp", "dist", "index.js")).href;
  const mod = await import(url);
  const llama = await mod.getLlama({ gpu: variant === "cpu" ? false : variant, build: "never", progressLogs: false, logLevel: "error" });
  _llamaInst[variant] = { llama, mod };
  return _llamaInst[variant];
}

// 卸載 keep 以外的已載入路線（dispose context 與 model），之後等 1.5 秒讓 GPU 記憶體與執行緒釋放。
async function llamaUnloadOthers(keep) {
  let any = false;
  for (const [k, e] of Array.from(_llamaLoaded.entries())) {
    if (k === keep) continue;
    try { if (e.ctx) await e.ctx.dispose(); } catch (_) { /* 已釋放 */ }
    try { if (e.model) await e.model.dispose(); } catch (_) { /* 已釋放 */ }
    _llamaLoaded.delete(k); any = true;
  }
  if (any) await new Promise((r) => setTimeout(r, 1500));
}
async function llamaLoadModel(ud, variant, modelId) {
  const key = variant + "|" + modelId;
  if (_llamaLoaded.has(key)) return { ..._llamaLoaded.get(key), initMs: 0 };
  const dir = path.join(llamaModelsDir(ud), modelId);
  if (!fs.existsSync(path.join(dir, ".complete"))) throw new Error("模型尚未下載：" + modelId);
  const t0 = Date.now();
  await llamaUnloadOthers(key);
  const { llama, mod } = await llamaGetLlama(ud, variant);
  const model = await llama.loadModel({ modelPath: path.join(dir, LLAMA_MODELS[modelId].file) });
  const ctx = await model.createContext({ contextSize: 2048 });
  const completion = new mod.LlamaCompletion({ contextSequence: ctx.getSequence() });
  const entry = { completion, initMs: Date.now() - t0, model, ctx };
  _llamaLoaded.set(key, entry);
  return entry;
}

// 串流生成（thinking 關，與 OV 路線同一個 prompt）。onChunk(text) 每段呼叫一次。
// 各模型的提示格式（純字串，不跑 jinja）。qwen3：ChatML＋空 think 區塊（ovRunner.buildQwenPrompt）；
// qwen2.5／smollm2：ChatML（預設 system 與官方模板相同）；granite-4.0：官方模板的無工具分支（預設 system 與官方相同）。
function llamaPrompt(modelId, messages) {
  const msgs = Array.isArray(messages) ? messages : [];
  const id = String(modelId || "");
  if (id.indexOf("qwen3-") === 0) return ovRunner().buildQwenPrompt(msgs);
  const hasSys = !!(msgs[0] && msgs[0].role === "system");
  const sys = hasSys ? String(msgs[0].content || "") : null;
  const rest = hasSys ? msgs.slice(1) : msgs;
  const role = (m) => (m.role === "assistant" ? "assistant" : m.role === "system" ? "system" : "user");
  if (id.indexOf("granite-") === 0) {
    let out = "<|start_of_role|>system<|end_of_role|>" + (sys != null ? sys : "You are a helpful assistant. Please ensure responses are professional, accurate, and safe.") + "<|end_of_text|>\n";
    for (const m of rest) out += "<|start_of_role|>" + role(m) + "<|end_of_role|>" + String(m.content || "") + "<|end_of_text|>\n";
    return out + "<|start_of_role|>assistant<|end_of_role|>";
  }
  const sysDefault = id.indexOf("smollm2-") === 0 ? "You are a helpful AI assistant named SmolLM, trained by Hugging Face" : "You are Qwen, created by Alibaba Cloud. You are a helpful assistant.";
  let out = "<|im_start|>system\n" + (sys != null ? sys : sysDefault) + "<|im_end|>\n";
  for (const m of rest) out += "<|im_start|>" + role(m) + "\n" + String(m.content || "") + "<|im_end|>\n";
  return out + "<|im_start|>assistant\n";
}
// 回合結束標記（各模型的 EOS 文字）：第一次出現就截斷；模型有時把它當成文字輸出。
const LLAMA_STOP_MARKERS = ["<|im_end|>", "<|endoftext|>", "<|end_of_text|>", "<|im_start|>", "<|start_of_role|>", "<|end_of_role|>", "<|tool_call|>"];
function llamaCutStop(text) {
  let t = String(text || "");
  for (const m of LLAMA_STOP_MARKERS) { const i = t.indexOf(m); if (i >= 0) t = t.slice(0, i); }
  return t.replace(/s+$/, "");
}
async function llamaGenerate(ud, { requestId, variant, modelId, messages, maxNewTokens, onChunk }) {
  const entry = await llamaLoadModel(ud, variant, modelId);
  const prompt = llamaPrompt(modelId, messages);
  const ac = new AbortController();
  _llamaAbort.set(String(requestId || ""), ac);
  let first = null, n = 0; const t1 = Date.now();
  try {
    const res = await entry.completion.generateCompletionWithMeta(prompt, {
      maxTokens: Number(maxNewTokens) > 0 ? Number(maxNewTokens) : 256,
      temperature: 0,
      signal: ac.signal,
      stopOnAbortSignal: true,
      onToken: (toks) => { n += toks.length; if (first === null) first = Date.now() - t1; },
      onTextChunk: (t) => { if (onChunk) { try { onChunk(String(t)); } catch (_) { /* 回呼出錯不影響生成 */ } } },
    });
    const genMs = Date.now() - t1;
    const raw = String(res.response || "");
    return { text: llamaCutStop(ovRunner().stripThink(raw)), raw, device: variant, initMs: entry.initMs, firstChunkMs: first, chunks: n, genMs, tokS: genMs > 0 ? +(n / (genMs / 1000)).toFixed(2) : null };
  } finally { _llamaAbort.delete(String(requestId || "")); }
}
function llamaCancel(requestId) { const ac = _llamaAbort.get(String(requestId || "")); if (ac) ac.abort(); }

// GPU 廠商（Electron getGPUInfo）。優先序：NVIDIA > AMD > Intel > other（獨立顯卡優先）。
async function llamaGpuInfo() {
  let devices = [];
  try {
    const { app } = require("electron");
    const info = await app.getGPUInfo("basic");
    devices = ((info && info.gpuDevice) || []).map((d) => ({ vendorId: d.vendorId, deviceId: d.deviceId, active: !!d.active, name: String(d.deviceString || d.vendorString || ""), driverVersion: String(d.driverVersion || "") }));
  } catch (e) { return { ok: false, error: String((e && e.message) || e), vendor: "unknown", devices: [] }; }
  const ids = devices.map((d) => d.vendorId);
  const vendor = ids.includes(0x10de) ? "nvidia" : ids.includes(0x1002) ? "amd" : ids.includes(0x8086) ? "intel" : "other";
  const picked = devices.find((d) => (vendor === "nvidia" ? d.vendorId === 0x10de : vendor === "amd" ? d.vendorId === 0x1002 : d.vendorId === 0x8086));
  return { ok: true, vendor, gpuName: picked ? picked.name : "", devices };
}

// ── CUDA 預檢（nvidia-smi）：通過才允許 llama-cuda，否則直接走 llama-vulkan ──
// 門檻來源（不是 node-llama-cpp 文件裡的數字，請以實機為準）：
// - 驅動下限：NVIDIA CUDA Compatibility 文件（docs.nvidia.com/deploy/cuda-compatibility）的 Windows 小版本相容下限：
//   CUDA 12.x ≥ 527.41，CUDA 13.x ≥ 580。node-llama-cpp 3.22.4 的 win-x64-cuda 預建版是 CUDA 幾版，套件未說明（本機未安裝），故取較嚴的 580。
// - 算力下限：node-llama-cpp 的 llama/CMakeLists.txt 只列 CI 建置目標（50…120a），沒有執行期最低算力。7.5（Turing）是本專案的假設，未經 NVIDIA 實卡驗證。
const CUDA_PRECHECK = { minDriverMajor: 580, minComputeCap: 7.5, timeoutMs: 3000 };

// 純函式（可單元測試）。q＝{ err, stdout }：`--query-gpu=name,driver_version`（舊驅動也支援）；
// c＝{ err, stdout }：`--query-gpu=compute_cap`（舊 nvidia-smi 可能不支援這個欄位；失敗只代表算力未知，不影響前面的判斷）。
// 判斷順序：找不到 nvidia-smi → 執行失敗 → 沒有 NVIDIA 卡 → 驅動太舊 → 算力未知 → 算力太低 → ok。
function cudaVerdictFromSmi(q, c) {
  const base = { ok: false, reason: "", gpuName: "", driver: "", computeCap: null, minDriverMajor: CUDA_PRECHECK.minDriverMajor, minComputeCap: CUDA_PRECHECK.minComputeCap };
  if (!q || q.err) {
    const notFound = !!(q && q.err && q.err.code === "ENOENT");
    return Object.assign(base, { reason: notFound ? "nvidia-smi-not-found" : "nvidia-smi-failed" });
  }
  const rows = String(q.stdout || "").split(/\r?\n/).map((s) => s.trim())
    .filter((l) => l && !/^name\s*,/i.test(l)).map((l) => l.split(",").map((s) => s.trim()));
  const row = rows.find((r) => r.length >= 2 && r[0]);
  if (!row) return Object.assign(base, { reason: "no-nvidia-gpu" });
  const name = row[0], driver = row[1];
  const major = parseInt(driver, 10);
  Object.assign(base, { gpuName: name, driver });
  if (!Number.isFinite(major)) return Object.assign(base, { reason: "driver-unknown" });
  if (major < CUDA_PRECHECK.minDriverMajor) return Object.assign(base, { reason: "driver-too-old" });
  let cc = null;
  if (c && !c.err) {
    const line = String(c.stdout || "").split(/\r?\n/).map((s) => s.trim()).find((l) => /^\d+(\.\d+)?$/.test(l));
    if (line) cc = parseFloat(line);
  }
  Object.assign(base, { computeCap: cc });
  if (cc == null) return Object.assign(base, { reason: "compute-cap-unknown" });
  if (cc < CUDA_PRECHECK.minComputeCap) return Object.assign(base, { reason: "compute-too-low" });
  return Object.assign(base, { ok: true, reason: "ok" });
}

// nvidia-smi 位置：PATH 找不到時，再試 Windows 驅動的標準位置（System32、NVSMI）。
function nvidiaSmiCandidates() {
  const sys = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  return ["nvidia-smi", path.join(sys, "System32", "nvidia-smi.exe"), path.join("C:\\Program Files", "NVIDIA Corporation", "NVSMI", "nvidia-smi.exe")];
}

async function llamaCudaCheck() {
  const { execFile } = require("child_process");
  const run = (exe, args) => new Promise((resolve) => {
    try {
      execFile(exe, args, { timeout: CUDA_PRECHECK.timeoutMs, windowsHide: true }, (err, stdout) => resolve({ err: err || null, stdout: String(stdout || "") }));
    } catch (e) { resolve({ err: e, stdout: "" }); }
  });
  let exe = null, q = null;
  for (const cand of nvidiaSmiCandidates()) {
    q = await run(cand, ["--query-gpu=name,driver_version", "--format=csv"]);
    if (!(q.err && q.err.code === "ENOENT")) { exe = cand; break; }
  }
  if (!exe) return cudaVerdictFromSmi(q, null); // 三個位置都找不到
  const c = q.err ? null : await run(exe, ["--query-gpu=compute_cap", "--format=csv"]);
  return cudaVerdictFromSmi(q, c);
}

// Vulkan 偵測（只看，不安裝）：loader＝系統 vulkan-1.dll 是否存在（Windows 驅動隨附）；devices＝Electron 列出的顯示卡。
// 缺 loader 或沒有顯示卡 → 這條路線「不能用」。Vulkan API 版本要建立 Vulkan 實例才讀得到，本版不做，回報 null。
async function llamaVulkanCheck() {
  const sysRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  const loader = process.platform === "win32" ? fs.existsSync(path.join(sysRoot, "System32", "vulkan-1.dll")) : null;
  const g = await llamaGpuInfo();
  const devs = g.devices || [];
  const pick = devs.find((d) => d.active) || devs[0] || null;
  return {
    ok: loader !== false && devs.length > 0, loader, deviceCount: devs.length, vendor: g.vendor || "unknown",
    deviceName: pick ? pick.name : "", driverVersion: pick ? pick.driverVersion : "",
    apiVersion: null, apiNote: "Vulkan API 版本需建立 Vulkan 實例才讀得到，本版未檢查；能不能真的執行要實測。",
  };
}

// 取得遠端檔案大小：npm registry 的 HEAD 不回 Content-Length，所以用 Range: bytes=0-0 的 GET，
// 從 Content-Range（bytes 0-0/總大小）讀總大小；只讀 header，不下載內容。失敗或不明回 null（畫面寫「大小未知」，不猜）。
function llamaRemoteSize(url, redirects) {
  const hops = redirects || 0;
  return new Promise((resolve) => {
    if (hops > 5) return resolve(null);
    let req;
    try {
      req = https.get(url, { headers: { "User-Agent": "desktop-app", Range: "bytes=0-0" }, timeout: 8000 }, (res) => {
        res.resume();
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) return resolve(llamaRemoteSize(new URL(res.headers.location, url).toString(), hops + 1));
        const cr = /\/(\d+)\s*$/.exec(String(res.headers["content-range"] || ""));
        if (res.statusCode === 206 && cr && Number(cr[1]) > 0) return resolve(Number(cr[1]));
        const n = Number(res.headers["content-length"]);
        resolve(res.statusCode === 200 && Number.isFinite(n) && n > 0 ? n : null);
      });
    } catch (_) { return resolve(null); }
    req.on("timeout", () => { req.destroy(); resolve(null); });
    req.on("error", () => resolve(null));
  });
}

// HF tree API 取得模型檔大小（與 llamaEnsureModel 相同的來源）。
function llamaHfFileSize(repo, file) {
  return new Promise((resolve) => {
    https.get("https://huggingface.co/api/models/" + repo + "/tree/main?recursive=true", (res) => {
      let b = ""; res.setEncoding("utf8");
      res.on("data", (c) => { b += c; });
      res.on("end", () => {
        if (res.statusCode !== 200) return resolve(null);
        try { const f = (JSON.parse(b) || []).find((x) => x.path === file); resolve(f && Number(f.size) > 0 ? Number(f.size) : null); } catch (_) { resolve(null); }
      });
    }).on("error", () => resolve(null));
  });
}

// 安裝計畫（只查大小，不下載）：共用 base（未安裝才列）＋ 指定變體（未安裝才列）＋ 模型（未下載才列）。
// 回傳 { items:[{label,bytes|null}], totalBytes|null }。bytes 為 null 代表查不到大小。
async function llamaInstallPlan(ud, variants, modelId) {
  const root = llamaRoot(ud);
  const items = [];
  const sizeOf = async (entries) => {
    let total = 0, unknown = 0;
    for (let i = 0; i < entries.length; i += 8) {
      const got = await Promise.all(entries.slice(i, i + 8).map((e) => llamaRemoteSize(e[2])));
      for (const n of got) { if (n == null) unknown++; else total += n; }
    }
    return { total, unknown };
  };
  if (!fs.existsSync(path.join(root, "base.complete"))) {
    const e = LLAMA_NLC_LOCK.filter((x) => !x[4]);
    const s = await sizeOf(e);
    items.push({ label: "llama.cpp 共用執行環境（" + e.length + " 個套件）", bytes: s.unknown ? null : s.total });
  }
  for (const v of variants) {
    if (!llamaVariantOk(v) || fs.existsSync(path.join(root, v + ".complete"))) continue;
    const e = LLAMA_NLC_LOCK.filter((x) => x[4] === v);
    const s = await sizeOf(e);
    items.push({ label: "llama.cpp " + v + " 變體（" + e.map((x) => x[0].split("/").pop()).join("、") + "）", bytes: s.unknown ? null : s.total });
  }
  const m = LLAMA_MODELS[modelId];
  if (m && m.local && !fs.existsSync(path.join(llamaModelsDir(ud), modelId, ".complete"))) {
    items.push({ label: "本地模型 " + modelId + "（" + m.file + "，需自行放入 llama-models，不下載）", bytes: 0 });
  } else if (m && !fs.existsSync(path.join(llamaModelsDir(ud), modelId, ".complete"))) {
    items.push({ label: "模型 " + modelId + "（" + m.file + "）", bytes: await llamaHfFileSize(m.repo, m.file) });
  }
  const known = items.every((i) => i.bytes != null);
  return { ok: true, items, totalBytes: known ? items.reduce((a, i) => a + i.bytes, 0) : null };
}

// ── 圖像轉文字（VLM）：llama-server 子行程（官方 llama.cpp Windows Vulkan 預建版，釘選 b13016，sha256 已核對）──
const LLAMA_SERVER_PIN = {
  build: "b13016",
  url: "https://github.com/ggml-org/llama.cpp/releases/download/b13016/llama-b13016-bin-win-vulkan-x64.zip",
  sha256: "7d4874f7936fea638fa044c75ca19b9d70090c5ec58fce507069c9837922cf26",
  size: 38631857,
};
const LLAMA_VLM = {
  "smolvlm-256m": { repo: "ggml-org/SmolVLM-256M-Instruct-GGUF", file: "SmolVLM-256M-Instruct-Q8_0.gguf", mmproj: "mmproj-SmolVLM-256M-Instruct-Q8_0.gguf" },
};
const _vlmProcs = new Map(); // modelId → { proc, base, port, exited }

function vlmServerDir(ud) { return path.join(ud, "llama-server", LLAMA_SERVER_PIN.build); }
function vlmModelDir(ud, id) { return path.join(ud, "vlm-models", id); }

function vlmStatus(ud) {
  const models = {};
  for (const id of Object.keys(LLAMA_VLM)) models[id] = { installed: fs.existsSync(path.join(vlmModelDir(ud, id), ".complete")), running: _vlmProcs.has(id) };
  return { server: { build: LLAMA_SERVER_PIN.build, installed: fs.existsSync(path.join(vlmServerDir(ud), ".complete")) }, models };
}

// 下載並解壓官方 zip（sha256 與大小檢查）；zip 內是扁平檔案，用 Windows 內建 tar.exe 解壓。
async function vlmEnsureServer(ud, onProgress) {
  if (process.platform !== "win32" || process.arch !== "x64") throw new Error("目前只支援 Windows x64（llama-server）");
  const dir = vlmServerDir(ud);
  if (fs.existsSync(path.join(dir, ".complete"))) return { ok: true, cached: true };
  const zip = path.join(dir, "_dl", "server.zip");
  await llamaDownload(LLAMA_SERVER_PIN.url, zip, { sha256Hex: LLAMA_SERVER_PIN.sha256, expectSize: LLAMA_SERVER_PIN.size, onProgress });
  const { execFileSync } = require("child_process");
  const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  execFileSync(tar, ["-xf", zip, "-C", dir], { stdio: "ignore" });
  try { fs.rmSync(path.join(dir, "_dl"), { recursive: true, force: true }); } catch (_) { /* */ }
  if (!fs.existsSync(path.join(dir, "llama-server.exe"))) throw new Error("解壓後找不到 llama-server.exe");
  fs.writeFileSync(path.join(dir, ".complete"), new Date().toISOString());
  return { ok: true, cached: false };
}

function vlmHfTree(repo) {
  return new Promise((resolve, reject) => {
    https.get("https://huggingface.co/api/models/" + repo + "/tree/main?recursive=true", (res) => {
      let b = ""; res.setEncoding("utf8");
      res.on("data", (c) => { b += c; });
      res.on("end", () => { if (res.statusCode !== 200) return reject(new Error("HF tree HTTP " + res.statusCode)); try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on("error", reject);
  });
}

// 模型兩個檔（權重＋mmproj），各自用 HF LFS sha256 驗證。
async function vlmEnsureModel(ud, id, onProgress) {
  const m = LLAMA_VLM[id];
  if (!m) throw new Error("未知的 VLM：" + id);
  const dir = vlmModelDir(ud, id);
  if (fs.existsSync(path.join(dir, ".complete"))) return { ok: true, cached: true };
  const tree = await vlmHfTree(m.repo);
  for (const name of [m.file, m.mmproj]) {
    const f = (Array.isArray(tree) ? tree : []).find((x) => x.path === name);
    if (!f) throw new Error("HF 倉庫沒有檔案：" + name);
    await llamaDownload("https://huggingface.co/" + m.repo + "/resolve/main/" + name, path.join(dir, name), { expectSize: f.size, sha256Hex: f.lfs && f.lfs.oid ? String(f.lfs.oid) : undefined, onProgress });
  }
  fs.writeFileSync(path.join(dir, ".complete"), new Date().toISOString());
  return { ok: true, cached: false };
}

function vlmFreePort() {
  return new Promise((resolve, reject) => {
    const srv = require("net").createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => { const port = srv.address().port; srv.close(() => resolve(port)); });
  });
}

// 每個模型只保留一個 server；綁 127.0.0.1 與隨機埠。
async function vlmStart(ud, id) {
  if (_vlmProcs.has(id)) return _vlmProcs.get(id);
  const m = LLAMA_VLM[id];
  if (!m) throw new Error("未知的 VLM：" + id);
  const dir = vlmModelDir(ud, id);
  if (!fs.existsSync(path.join(dir, ".complete"))) throw new Error("VLM 模型尚未下載：" + id);
  if (!fs.existsSync(path.join(vlmServerDir(ud), ".complete"))) throw new Error("llama-server 尚未安裝");
  const port = await vlmFreePort();
  const { spawn } = require("child_process");
  const exe = path.join(vlmServerDir(ud), "llama-server.exe");
  const proc = spawn(exe, ["-m", path.join(dir, m.file), "--mmproj", path.join(dir, m.mmproj), "--host", "127.0.0.1", "--port", String(port), "-ngl", "99", "-c", "4096"], { windowsHide: true, stdio: "ignore", cwd: vlmServerDir(ud) });
  const rec = { proc, base: "http://127.0.0.1:" + port, port, exited: false };
  proc.on("exit", () => { rec.exited = true; if (_vlmProcs.get(id) === rec) _vlmProcs.delete(id); });
  _vlmProcs.set(id, rec);
  const t0 = Date.now();
  for (;;) {
    if (rec.exited) { _vlmProcs.delete(id); throw new Error("llama-server 結束了（啟動失敗）"); }
    try { const r = await fetch(rec.base + "/health"); if (r.ok) return rec; } catch (_) { /* 還沒就緒 */ }
    if (Date.now() - t0 > 120000) { vlmStop(id); throw new Error("llama-server 啟動逾時"); }
    await new Promise((r) => setTimeout(r, 500));
  }
}
function vlmStop(id) { const rec = _vlmProcs.get(id); if (rec) { try { rec.proc.kill(); } catch (_) { /* */ } _vlmProcs.delete(id); } }
function vlmStopAll() { for (const id of Array.from(_vlmProcs.keys())) vlmStop(id); }
process.on("exit", vlmStopAll);

async function vlmGenerate(ud, body) {
  const id = String(body.modelId || "");
  const rec = await vlmStart(ud, id);
  const t0 = Date.now();
  const r = await fetch(rec.base + "/v1/chat/completions", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: String(body.image || "") } }, { type: "text", text: String(body.prompt || "Describe this image.") }] }],
      max_tokens: Math.max(16, Math.min(1024, Number(body.maxTokens) || 256)), temperature: 0, stream: false,
    }),
  });
  if (!r.ok) throw new Error("llama-server HTTP " + r.status);
  const j = await r.json();
  const text = String((((j.choices || [])[0] || {}).message || {}).content || "").trim();
  return { text, ms: Date.now() - t0 };
}

async function handleVlmRoute(req, res) {
  const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(obj)); };
  const ud = ovRunner().defaultUserData ? ovRunner().defaultUserData() : null;
  const p = req.url.split("?")[0];
  if (!ud) return send(503, { ok: false, error: "沒有 userData" });
  if (req.method === "GET" && p === "/vlm/status") return send(200, Object.assign({ ok: true }, vlmStatus(ud)));
  if (req.method !== "POST") return send(404, { ok: false, error: "unknown vlm route" });
  const body = await readJsonBody(req);
  if (p === "/vlm/install") {
    if (!LLAMA_VLM[String(body.modelId || "")]) { const msg = "未知的 VLM：" + String(body.modelId || ""); return body.stream ? sseRun(res, async () => { throw new Error(msg); }) : send(400, { ok: false, error: msg }); }
    if (body.stream) return sseRun(res, async (op) => { await vlmEnsureServer(ud, op); await vlmEnsureModel(ud, String(body.modelId || ""), op); return vlmStatus(ud); });
    await vlmEnsureServer(ud);
    await vlmEnsureModel(ud, String(body.modelId || ""));
    return send(200, Object.assign({ ok: true }, vlmStatus(ud)));
  }
  if (p === "/vlm/generate") {
    try { return send(200, Object.assign({ ok: true }, await vlmGenerate(ud, body))); }
    catch (e) { return send(200, { ok: false, error: String((e && e.message) || e).slice(0, 300) }); }
  }
  if (p === "/vlm/stop") { vlmStop(String(body.modelId || "")); return send(200, { ok: true }); }
  send(404, { ok: false, error: "unknown vlm route" });
}

// ── 圖片生成：stable-diffusion.cpp 的 sd-server 子行程（官方 Windows Vulkan 預建版，釘選 master-1198-c7e2aaa，sha256 已核對）──
const SD_PIN = {
  build: "master-1198-c7e2aaa",
  url: "https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1198-c7e2aaa/sd-master-c7e2aaa-bin-win-vulkan-x64.zip",
  sha256: "8b31f34fa08a62908a6fc533cbb490cf32d44baf63d07ec40baabce373d4285d",
  size: 32495124,
};
// sd.cpp 直接吃的單檔權重。SDXS 只有 diffusers 資料夾，不在這裡（留在網頁鏈）。
const SD_MODELS = {
  "sd-turbo": { repo: "stabilityai/sd-turbo", file: "sd_turbo.safetensors" },
};
const _sdProcs = new Map(); // modelId → { proc, base, port, exited }

function sdServerDir(ud) { return path.join(ud, "sd-cpp", SD_PIN.build); }
function sdModelDir(ud, id) { return path.join(ud, "sd-models", id); }

function sdStatus(ud) {
  const models = {};
  for (const id of Object.keys(SD_MODELS)) models[id] = { installed: fs.existsSync(path.join(sdModelDir(ud, id), ".complete")), running: _sdProcs.has(id) };
  return { backend: "sd-vulkan", build: SD_PIN.build, server: { installed: fs.existsSync(path.join(sdServerDir(ud), ".complete")) }, models };
}

async function sdEnsureBinary(ud, onProgress) {
  if (process.platform !== "win32" || process.arch !== "x64") throw new Error("目前只支援 Windows x64（sd.cpp）");
  const dir = sdServerDir(ud);
  if (fs.existsSync(path.join(dir, ".complete"))) return { ok: true, cached: true };
  const zip = path.join(dir, "_dl", "sd.zip");
  await llamaDownload(SD_PIN.url, zip, { sha256Hex: SD_PIN.sha256, expectSize: SD_PIN.size, onProgress });
  const { execFileSync } = require("child_process");
  const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  execFileSync(tar, ["-xf", zip, "-C", dir], { stdio: "ignore" });
  try { fs.rmSync(path.join(dir, "_dl"), { recursive: true, force: true }); } catch (_) { /* */ }
  if (!fs.existsSync(path.join(dir, "sd-server.exe"))) throw new Error("解壓後找不到 sd-server.exe");
  fs.writeFileSync(path.join(dir, ".complete"), new Date().toISOString());
  return { ok: true, cached: false };
}

async function sdEnsureModel(ud, id, onProgress) {
  const m = SD_MODELS[id];
  if (!m) throw new Error("未知的 sd.cpp 模型：" + id);
  const dir = sdModelDir(ud, id);
  if (fs.existsSync(path.join(dir, ".complete"))) return { ok: true, cached: true };
  const tree = await vlmHfTree(m.repo);
  const f = (Array.isArray(tree) ? tree : []).find((x) => x.path === m.file);
  if (!f) throw new Error("HF 倉庫沒有檔案：" + m.file);
  await llamaDownload("https://huggingface.co/" + m.repo + "/resolve/main/" + m.file, path.join(dir, m.file), { expectSize: f.size, sha256Hex: f.lfs && f.lfs.oid ? String(f.lfs.oid) : undefined, onProgress });
  fs.writeFileSync(path.join(dir, ".complete"), new Date().toISOString());
  return { ok: true, cached: false };
}

// 每個模型只保留一個 sd-server；綁 127.0.0.1 與隨機埠；載入 5GB 權重可能要一陣子，等 /sdapi/v1/progress 就緒。
async function sdStart(ud, id) {
  if (_sdProcs.has(id)) return _sdProcs.get(id);
  const m = SD_MODELS[id];
  if (!m) throw new Error("未知的 sd.cpp 模型：" + id);
  const dir = sdModelDir(ud, id);
  if (!fs.existsSync(path.join(dir, ".complete"))) throw new Error("sd.cpp 模型尚未下載：" + id);
  if (!fs.existsSync(path.join(sdServerDir(ud), ".complete"))) throw new Error("sd-server 尚未安裝");
  const port = await vlmFreePort();
  const { spawn } = require("child_process");
  const exe = path.join(sdServerDir(ud), "sd-server.exe");
  const proc = spawn(exe, ["-m", path.join(dir, m.file), "--listen-ip", "127.0.0.1", "--listen-port", String(port)], { windowsHide: true, stdio: "ignore", cwd: sdServerDir(ud) });
  const rec = { proc, base: "http://127.0.0.1:" + port, port, exited: false };
  proc.on("exit", () => { rec.exited = true; if (_sdProcs.get(id) === rec) _sdProcs.delete(id); });
  _sdProcs.set(id, rec);
  const t0 = Date.now();
  for (;;) {
    if (rec.exited) { _sdProcs.delete(id); throw new Error("sd-server 結束了（啟動失敗）"); }
    try { const r = await fetch(rec.base + "/sdapi/v1/progress"); if (r.ok) return rec; } catch (_) { /* 還沒就緒 */ }
    if (Date.now() - t0 > 600000) { sdStop(id); throw new Error("sd-server 啟動逾時"); }
    await new Promise((r) => setTimeout(r, 500));
  }
}
function sdStop(id) { const rec = _sdProcs.get(id); if (rec) { try { rec.proc.kill(); } catch (_) { /* */ } _sdProcs.delete(id); } }
function sdStopAll() { for (const id of Array.from(_sdProcs.keys())) sdStop(id); }
process.on("exit", sdStopAll);

// 生圖（SSE）：progress 事件每秒從 /sdapi/v1/progress 取進度；done 事件回傳 PNG data URL、步數與秒數。
async function sdGenerateSse(ud, body, res, rid) {
  const sse = (ev, obj) => { try { res.write("event: " + ev + "\ndata: " + JSON.stringify(obj) + "\n\n"); } catch (_) { /* 連線已關 */ } };
  const id = String(body.modelId || "");
  const steps = Math.max(1, Math.min(50, Number(body.steps) || 1));
  const rec = await sdStart(ud, id);
  sse("progress", { stage: "ready" });
  const t0 = Date.now();
  let done = false;
  const poll = setInterval(async () => {
    if (done) return;
    try { const pr = await fetch(rec.base + "/sdapi/v1/progress"); const pj = await pr.json(); sse("progress", { stage: "sampling", progress: Number(pj.progress || 0), step: pj.state && pj.state.sampling_step, steps: pj.state && pj.state.sampling_steps }); } catch (_) { /* */ }
  }, 1000);
  try {
    const r = await fetch(rec.base + "/sdapi/v1/txt2img", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: String(body.prompt || ""), negative_prompt: "", steps, cfg_scale: Number(body.cfg) || 1.0, width: Number(body.width) || 512, height: Number(body.height) || 512, seed: Number.isFinite(Number(body.seed)) ? Number(body.seed) : 42, sampler_name: "euler_a", batch_size: 1 }),
    });
    if (!r.ok) throw new Error("sd-server HTTP " + r.status);
    const j = await r.json();
    const b64 = (j.images && j.images[0]) || "";
    if (!b64) throw new Error("sd-server 沒有回傳圖片");
    done = true; clearInterval(poll);
    sse("done", { ok: true, requestId: rid, png: "data:image/png;base64," + b64, steps, ms: Date.now() - t0, model: id, backend: "sd-vulkan" });
  } catch (e) {
    done = true; clearInterval(poll);
    sse("error", { ok: false, error: String((e && e.message) || e).slice(0, 300) });
  }
}

async function handleSdRoute(req, res) {
  const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(obj)); };
  const ud = ovRunner().defaultUserData ? ovRunner().defaultUserData() : null;
  const p = req.url.split("?")[0];
  if (!ud) return send(503, { ok: false, error: "沒有 userData" });
  if (req.method === "GET" && p === "/sd/status") return send(200, Object.assign({ ok: true }, sdStatus(ud)));
  if (req.method !== "POST") return send(404, { ok: false, error: "unknown sd route" });
  const body = await readJsonBody(req);
  if (p === "/sd/install") {
    if (!SD_MODELS[String(body.modelId || "")]) { const msg = "未知的 sd.cpp 模型：" + String(body.modelId || ""); return body.stream ? sseRun(res, async () => { throw new Error(msg); }) : send(400, { ok: false, error: msg }); }
    if (body.stream) return sseRun(res, async (op) => { await sdEnsureBinary(ud, op); await sdEnsureModel(ud, String(body.modelId || ""), op); return sdStatus(ud); });
    await sdEnsureBinary(ud);
    await sdEnsureModel(ud, String(body.modelId || ""));
    return send(200, Object.assign({ ok: true }, sdStatus(ud)));
  }
  if (p === "/sd/generate") {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
    const rid = String(body.requestId || "");
    try { await sdGenerateSse(ud, body, res, rid); }
    catch (e) { try { res.write("event: error\ndata: " + JSON.stringify({ ok: false, error: String((e && e.message) || e).slice(0, 300) }) + "\n\n"); } catch (_) { /* */ } }
    res.end();
    return;
  }
  if (p === "/sd/stop") { sdStop(String(body.modelId || "")); return send(200, { ok: true }); }
  send(404, { ok: false, error: "unknown sd route" });
}

let _llamaInstallBusy = false; // 下載卡片的串流安裝：同一時間只允許一個
let _llamaGenCount = 0; // 生成中的請求數（「下載並測試」用來判斷要不要拒絕測量）
// 通用 SSE 安裝串流（body.stream:true）：event progress／done／error；fn(onProgress) 做實際下載。
async function sseRun(res, fn) {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
  const sse = (ev, obj) => { try { res.write("event: " + ev + "\ndata: " + JSON.stringify(obj) + "\n\n"); } catch (_) { /* 連線已關：下載照樣跑完 */ } };
  try { const r = await fn((x) => sse("progress", x)); sse("done", Object.assign({ ok: true }, r || {})); }
  catch (e) { sse("error", { ok: false, error: String((e && e.message) || e) }); }
  res.end();
}
async function handleLlamaRoute(req, res) {
  const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(obj)); };
  const ud = ovRunner().defaultUserData ? ovRunner().defaultUserData() : null;
  const p = req.url.split("?")[0];
  if (!ud) return send(503, { ok: false, error: "沒有 userData" });
  if (req.method === "GET" && p === "/llama/status") return send(200, Object.assign({ ok: true }, llamaStatus(ud)));
  if (req.method === "GET" && p === "/llama/gpu") return send(200, await llamaGpuInfo());
  if (req.method === "GET" && p === "/llama/busy") return send(200, { ok: true, generating: _llamaGenCount > 0, installing: _llamaInstallBusy, cpus: require("os").cpus().length });
  if (req.method === "GET" && p === "/llama/cuda-check") return send(200, await llamaCudaCheck());
  if (req.method === "GET" && p === "/llama/vulkan-check") return send(200, await llamaVulkanCheck());
  if (req.method === "GET" && p === "/llama/plan") {
    const q = new URLSearchParams(req.url.split("?")[1] || "");
    return send(200, await llamaInstallPlan(ud, String(q.get("variants") || "").split(",").filter(Boolean), String(q.get("model") || "")));
  }
  if (req.method !== "POST") return send(404, { ok: false, error: "unknown llama route" });
  const body = await readJsonBody(req);
  // 下載卡片：stream:true 時以 SSE 回報進度（event progress／done／error），畫面端據此顯示位元組與百分比。
  if (body.stream && (p === "/llama/install" || p === "/llama/model")) {
    // 忙碌旗標：畫面端按「停止」後，proxy 仍會把目前的檔案下載完；這段時間不允許第二個安裝（避免同一資料夾被兩邊同時寫）。
    if (_llamaInstallBusy) return send(409, { ok: false, error: "上一個下載還在進行（按了停止後，目前的檔案仍會在本機下載完成），請稍候再按" });
    _llamaInstallBusy = true;
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
    const sse = (ev, obj) => { try { res.write("event: " + ev + "\ndata: " + JSON.stringify(obj) + "\n\n"); } catch (_) { /* 連線已關（畫面端停止）：下載照樣跑完 */ } };
    try {
      if (p === "/llama/install") { const st = await llamaEnsureRuntime(ud, body.variant ? String(body.variant) : "", (x) => sse("progress", x)); sse("done", Object.assign({ ok: true }, st)); }
      else { const r = await llamaEnsureModel(ud, String(body.modelId || ""), (x) => sse("progress", x)); sse("done", Object.assign({ ok: true }, r)); }
    } catch (e) { sse("error", { ok: false, error: String((e && e.message) || e) }); }
    finally { _llamaInstallBusy = false; }
    res.end();
    return;
  }
  if (p === "/llama/install") {
    const st = await llamaEnsureRuntime(ud, body.variant ? String(body.variant) : "");
    return send(200, Object.assign({ ok: true }, st));
  }
  if (p === "/llama/model") return send(200, Object.assign({ ok: true }, await llamaEnsureModel(ud, String(body.modelId || ""))));
  if (p === "/llama/cancel") { llamaCancel(body.requestId); return send(200, { ok: true }); }
  // 觸碰模型檔：循序讀完整個檔（不解碼），讓作業系統的檔案快取是熱的，之後的計時才不受冷讀影響。
  if (p === "/llama/touch") {
    const id = String(body.modelId || "");
    if (!LLAMA_MODELS[id]) return send(400, { ok: false, error: "未知的模型" });
    const file = path.join(llamaModelsDir(ud), id, LLAMA_MODELS[id].file);
    const t0 = Date.now();
    const bytes = await new Promise((resolve, reject) => {
      let n = 0; const rs = fs.createReadStream(file, { highWaterMark: 4 << 20 });
      rs.on("data", (c) => { n += c.length; }); rs.on("end", () => resolve(n)); rs.on("error", reject);
    }).catch((e) => ({ error: String((e && e.message) || e) }));
    if (typeof bytes !== "number") return send(500, { ok: false, error: bytes.error });
    return send(200, { ok: true, bytes, ms: Date.now() - t0 });
  }
  if (p === "/llama/generate") {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
    const rid = String(body.requestId || "");
    res.on("close", () => { if (!res.writableEnded) llamaCancel(rid); });
    const sse = (ev, obj) => { try { res.write("event: " + ev + "\ndata: " + JSON.stringify(obj) + "\n\n"); } catch (_) { /* 連線已關 */ } };
    _llamaGenCount++;
    try {
      const r = await llamaGenerate(ud, { requestId: rid, variant: String(body.variant || "cpu"), modelId: String(body.modelId || ""), messages: Array.isArray(body.messages) ? body.messages : [], maxNewTokens: body.maxNewTokens, onChunk: (t) => sse("chunk", { text: t }) });
      sse("done", Object.assign({ ok: true }, r));
    } catch (e) { sse("error", { ok: false, error: String((e && e.message) || e) }); }
    finally { _llamaGenCount--; }
    res.end();
    return;
  }
  send(404, { ok: false, error: "unknown llama route" });
}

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
  if (p === '/ov/model' && body.stream) return sseRun(res, (op) => R.ensureModel(ud, String(body.modelId || ''), op));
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
    if (req.url.startsWith("/sd/")) {
      setCorsHeaders(res, req);
      handleSdRoute(req, res).catch((err) => { if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err) })); });
      return;
    }
    if (req.url.startsWith("/vlm/")) {
      setCorsHeaders(res, req);
      handleVlmRoute(req, res).catch((err) => { if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err) })); });
      return;
    }
    if (req.url.startsWith("/llama/")) {
      setCorsHeaders(res, req);
      handleLlamaRoute(req, res).catch((err) => { if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err) })); });
      return;
    }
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

module.exports = { startLocalProxy, createInProcessFetchHandler, cudaVerdictFromSmi, CUDA_PRECHECK, LLAMA_MODELS, llamaStatus, llamaEnsureModel, llamaVerifyLocalModel, llamaPrompt, llamaInstallPlan };
