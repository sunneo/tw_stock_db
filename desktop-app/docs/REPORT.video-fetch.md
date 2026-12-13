# 影片下載能力現況與設計（REPORT.video-fetch）

日期：2026-12-13　範圍：`desktop-app/`（分支 claude/elastic-rosalind-4568ff 的工作樹）
使用者需求（原話）：「我要我們下載影片的能力，可以跟其他prompt結合，也可以接著後面的任務，例如結合瀏覽器，把facebook video, reels抓下來，藉由cookie擷取」「我要desktop-app也有將影片教材擷取的能力」

所有引用以 `desktop-app/` 為根，格式為 `檔案:行號`。

## 1. 現況

### 1.1 現有 `youtube_download` 只能抓 YouTube

- 註冊：`renderer/src/floating-assistant.js:124419`。
- 網址解析只認 youtube.com／youtu.be／embed／shorts 四種樣式：`renderer/src/floating-assistant.js:156914-156929`（`_youtubeExtractVideoIds`）。其他網站直接回「沒有解析出任何YouTube連結」。
- 下載前有 YouTube 專屬的範圍驗證（YouTube Data API，只允許本人頻道或 CC 授權）：`renderer/src/floating-assistant.js:156931` 起、`_youtubeDownloadBatch` 在 `:157341` 呼叫 `_youtubeCheckLicenseAndOwnership`。這條政策只適用於 YouTube，不能直接套到其他網站（見第 3 節）。
- yt-dlp 腳本內寫死 YouTube 專屬設定：`js_runtimes: deno`、`extractor_args` 的 PO Token、`https://www.youtube.com/watch?v=` 網址、只看 `storyboard` 格式的 YouTube 診斷，見 `renderer/src/floating-assistant.js:157130-157188`。
- 只能下載 progressive 或「分開的影音兩檔」，沒有 ffmpeg，所以不能用 yt-dlp 合併；兩檔用內建 remux 合併：`_remuxVideoAudio` `renderer/src/floating-assistant.js:157275`，呼叫點 `:157369`。
- 結論：**不能直接抓臉書**。網址解析擋掉，YouTube 專屬設定也會影響其他網站。

### 1.2 yt-dlp 執行環境與網路路徑（通用，可重用）

- Pyodide 載入 yt-dlp 的流程（micropip 安裝釘住版本、版本號自檢、失敗還原）：`renderer/src/floating-assistant.js:156670-156706`（`_ensureYtDlpLoaded`）。這段與網站無關，可直接重用。
- yt-dlp 的 HTTP 請求透過 JS 橋接 `_fa_yt_http_bridge`：`renderer/src/floating-assistant.js:156513`（`_ytDlpHttpBridge`），每次請求走 `_ytFetchRetry`（`:156483`，暫時性失敗自動重試，最多 3 次）。
- 底層 HTTP 是 `_terminalHttpFetch`：`renderer/src/floating-assistant.js:155604`。它有 `cookie` 參數（經 `_httpProxyControlHeaders` 送到代理），但是**只有 youtube 網域會走 Chrome 擴充功能**（`:155606-155608`），其他網域走本機代理 `_viaAssetProxy`。
- 媒體檔下載進度版本：`_downloadBinaryWithProgress` `renderer/src/floating-assistant.js:155536`。
- 結論：HTTP 層已支援 cookie 參數，yt-dlp 的 cookiejar 可以在 Pyodide 內部的 Netscape cookie 檔案中依網域自動帶 cookie，不需要改 HTTP 層。**待驗證**：代理是否真的轉送 `Cookie` 標頭（需要真桌面版或代理實測）。

### 1.3 瀏覽器與 cookie 管道

- `browser-control-server.js`（Chrome 擴充功能的本機服務）：只綁 127.0.0.1，需要配對碼（`:12`、`:16-19`），用長輪詢佇列傳指令（`:39-48`、`:171-192`）。**目前沒有任何 cookie 指令**，repo 裡也搜不到 `chrome.cookies`。擴充功能原始碼不在本 repo，無法在這裡加 cookie 權限。
- 桌面版主行程 `main-ext.js`：`session.defaultSession` 只用在下載事件（`main-ext.js:429`），**沒有 cookie 讀取**。但 Electron 的 defaultSession 本身就持有 app 視窗內登入後的 cookie，可以由主行程讀出，這是本 repo 內唯一能用的 cookie 來源。
- `preload.js` 是 `contextBridge` 窄接口（`preload.js:8` 起），沒有通用 invoke 穿透，要新增一個 IPC 頻道必須同時改 `preload.js` 與 `main-ext.js`。兩者都在熱更新白名單（`main.js:95`、`main.js:139` 一帶），所以下次啟動就會套用，不需要重裝。
- 結論：**Chrome 使用者的真實設定檔 cookie 目前拿不到**（要擴充功能端新增 cookies 權限，屬於擴充功能 repo，不在本次範圍）。本次在本 repo 內補的管道是「桌面版 Electron 工作階段的 cookie」。

### 1.4 檔案參照（串接要用的格式）

- 下載的檔案交付方式：`generateAndDeliverFile`（`renderer/src/floating-assistant.js:143806`）→ `fileCache.put` 回傳 `id`，並在對話顯示下載卡片。
- 後續工具用 `file_id` 或檔名解析：`_resolveUploadedFileRecord`（`:137882`）。`transcribe_media`（`:124866`，接受 `file` 參數）與 `video_report`（`:123230`，接受 `fap:` 路徑或已上傳檔）都是這條路。
- 所以下載工具只要輸出 `file_id`（同 `youtube_download` 的做法），就能直接接 `transcribe_media`，不需要新格式。

### 1.5 批次通知與詢問

- 批次通知卡片：`renderer/src/notify/notify_batch.js`（`FaNotifyBatch.run`，檔頭說明 API）。
- 需要使用者同意時用既有的 `requestUserForm({title, description})`（`renderer/src/floating-assistant.js:143843`，回傳 `{confirmed}`）。

### 1.6 工具註冊與權限分類

- 工具群組清單：`renderer/src/floating-assistant.js:1783`（`toolNames`）。
- 權限分類（net／fs.write）：`renderer/src/floating-assistant.js:41846`（嵌入副本）與 `renderer/src/catalog/catalog_core.js:82`（來源）。
- 嵌入機制：`scripts/embed-code-ui.js:503` 的清單，以及 `scripts/embed-notify.js` 的單模組範例；標記區塊在 `renderer/src/floating-assistant.js:80666-80805`（`YTNET`）。

### 1.7 yt-dlp 臉書解析需要什麼（依 yt-dlp 的 Facebook 擷取器，**未在本機實測**）

- 公開影片：一般網頁可取得 `video` 與 `reels` 的 `ytInitialData` 類資料，yt-dlp 的 facebook 擷取器可以解析公開影片。
- 需要登入的內容：yt-dlp 會回「login required」或「This content isn't available」一類錯誤；需要已登入的 cookie（`c_user`、`xs` 等）才看得到。
- 不支援的網址格式會回「Unsupported URL」。
- 本機沒有 yt-dlp（`which` 找不到），也不能裝到全域。因此「公開臉書影片真下載」**未驗證**，列在第 4 節。

## 2. 設計（本次實作）

1. 新通用模組 `renderer/src/media/video_fetch_core.js`（純函式、UMD）：網址分類（臉書／一般網址；YouTube 一律導回 `youtube_download`；擋本機與內網位址）、cookie 篩選與 Netscape 格式輸出（只留目標網域、略過過期、不記錄值）、yt-dlp 腳本產生（網址用 JSON 字串嵌入）、結果解析與具體錯誤分類、批次流程（同意、cookie、重試、下載、合併、交付檔案）。依賴全部由呼叫端注入，所以 node 測試可以用假下載器與假 cookie 來源。
2. 主行程：`main-ext.js` 新增 `fa:cookies:forDomain`（只允許白名單網域：facebook.com、fb.com、fb.watch，回傳 cookie 的 name／value／domain／path／secure／expirationDate；不寫日誌）；`preload.js` 新增 `desktopAPI.cookies.forDomain(domain)`。
3. 工具 `download_video`（`renderer/src/floating-assistant.js` 最少接線：註冊、`toolNames`、權限分類、嵌入標記）。參數：`text`（含網址的文字）或 `urls`；可選 `cookies`（預設 `auto`，只對臉書網域且已同意時使用，`none` 則不用）。輸出 `{ok, results:[{url, site, title, file_id, filename, size_bytes, cookies_used, error, hint}], skipped, failed, note}`，`file_id` 可直接給 `transcribe_media` 的 `file`。
4. cookie 同意：第一次遇到臉書網域時用 `requestUserForm` 詢問；答「是」才會取 cookie，答「否」或取消就不帶 cookie，並記在 `localStorage`（`fa_video_fetch_consent_v1`，`{domain: 'yes'|'no'}`）。之後可在工具參數 `cookies:"none"` 關閉。cookie 只在這次下載的 Pyodide 記憶體中的 Netscape 檔案存在，`finally` 會刪除檔案並清空陣列。
5. 批次：`FaNotifyBatch.run`，每個網址一項；進度與結果走通知卡片，不走狀態列。
6. 重試：yt-dlp 解析遇到暫時性錯誤（沿用 `classifyYtDlpError` 同樣的規則，自己在核心內實作一份，不依賴 YouTube 模組）最多 3 次，退避 600／1800／4000 ms。
7. 失敗訊息：含網址、步驟、yt-dlp 原始錯誤（截斷 160 字）、分類、中文提示（登入、不支援、影片不可用），不寫 cookie 值。

## 3. 政策決定（寫下來，不再問）

- **YouTube 不走新工具**：保留既有 `youtube_download`（含範圍驗證）。新工具遇到 YouTube 網址會回「請用 youtube_download」，不偷偷放寬既有限制。
- **臉書下載沒有「只能本人或 CC」的範圍驗證**：那是 YouTube Data API 的政策，臉書沒有對應 API。因此臉書走「使用者同意」作為門檻，回傳 `verification_skipped: true`，並在回覆中說明。這是需要使用者確認的政策差異，列為待決事項。
- **cookie 來源只用 Electron 工作階段**：Chrome 真實設定檔的 cookie 需要擴充功能端支援，不在本 repo，列為後續。
- **不做登入繞過、不做 CAPTCHA 繞過**：需要登入的內容只在使用者已在桌面版登入且同意時才帶 cookie。
- **不自動安裝 yt-dlp 到全域**：沿用既有 Pyodide 內的 yt-dlp。

## 4. 驗證狀態

- node 單元測試：`renderer/src/media/video_fetch_core.test.js`，67 項全過（假下載器、假 cookie 來源、假同意、假存檔）；已加入 `scripts/run-core-tests.js`。
- 公開影片真下載＋ffprobe：真網路下載公開影片 `sintel_trailer-480p.mp4`（Blender 官方、CC 授權，4,372,373 位元組）經 `runFetch` 存檔；ffprobe 顯示 h264 854×480＋aac 音訊，時長 52.2 秒。**注意**：yt-dlp 解析這一步是假的（直接回傳公開網址），真 yt-dlp 在 Pyodide 裡的解析沒有在 node 跑過；下載檔在 scratchpad，做完刪除。
- 串接「下載 → 轉逐字稿」：以假 `transcribe_media` 驗證 `file_id` 串接；真轉錄未跑。
- 嵌入：`scripts/embed-video-fetch.js` 把核心嵌進 `floating-assistant.js` 的 VFETCH 標記；在沙箱中載入嵌入區塊確認 `FaVideoFetch` 可用。
- 建置：`node build-assistant.js` 需要 terser 與 js-yaml，worktree 沒有 node_modules；為了不在工作樹安裝，把兩者裝在 scratchpad 的獨立資料夾，用 `NODE_PATH` 指過去。建置產物（`renderer/floating-assistant.js`、`*.min.js`、`web-lazy/` 等）不提交。
- **未驗證**：Pyodide 內真的 yt-dlp 解析臉書；代理是否轉送 Cookie 標頭；`_downloadBinaryWithProgress` 不收 headers，yt-dlp 給的 headers 沒有傳進去；桌面版實機（未開桌面版，未佔用控制埠，未取量測鎖）。
- **未驗證**：Pyodide 內真的 yt-dlp 解析臉書（需桌面版實機）；代理是否轉送 Cookie 標頭；公開臉書影片真下載。
- **待使用者實測（需要使用者本人登入）**：（1）在桌面版 Electron 視窗登入 facebook.com；（2）對話輸入「下載這支臉書影片 https://www.facebook.com/...」；（3）同意 cookie 提示；（4）確認卡片出現並可下載；（5）再說「對這個檔案做逐字稿」。不要用別人的帳號測試。

## 5. 待決事項（給使用者）

1. 臉書下載是否要求「只能下載本人內容」？目前沒有 API 可以判斷，只能靠同意提示。
2. Chrome 真實設定檔的 cookie：要不要請擴充功能端加 cookies 權限（另一個 repo）？

## 6. 2026-12-13 收斂方向（領導轉達使用者原話）

- 下載本體直接用 yt-dlp（不自寫網站解析）。要補的是 cookie：browser control 取出目標網域的 cookie，轉成 Netscape 格式，用 yt-dlp 的 `cookiefile`（等同 `--cookies`）餵入。
- cookie 取得方式比照「Get cookies.txt LOCALLY」：擴充功能用 `chrome.cookies.getAll({domain})`（含 httpOnly），在本機轉成 Netscape 檔，只交給本機下載程式，不送任何外部伺服器。
- ~~擴充功能原始碼不在 repo~~（已更正，見第 7 節：原始碼在 repo 的 `web/browser-control-extension/`）。
- `cookies_getall` 的限制：網域白名單只有 facebook.com；只接受桌面版入口（配對碼），網頁入口一律回 NOT_ALLOWED；擴充功能不把 cookie 送到任何地方。
- 桌面版：`renderer/src/media/video_fetch_core.js` 的 `makeHostDeps().getCookies` 先走 `desktopAPI.browserControl.call('cookies_getall')`（既有 IPC `fa:bc:call`，不需新增頻道）；失敗才退回 Electron 工作階段（`fa:cookies:forDomain`）。
- Netscape 格式：定位字元分隔、網域欄帶前導點（網域 cookie）或不帶（host-only，旗標 FALSE）、httpOnly 加 `#HttpOnly_` 前綴、session cookie 到期填 0。純函式，node 測試覆蓋。
- 命名：工具 `video_download`、斜線指令 `/media-download-video`；`/media-youtube-download` 不動。
- 未做：Chrome 的 `--cookies-from-browser chrome` 原生路徑（Pyodide 內跑不了，且新版 Windows 的應用程式綁定加密會解密失敗）。
- **未驗證**：擴充功能實機（載入 1.1.0、桌面版配對後 cookies_getall 真的回傳 facebook.com cookie）；臉書實際下載。這兩項需要使用者本人操作，步驟：(1) chrome://extensions 載入 `desktop-app/browser-extension/` 並更新；(2) 在瀏覽器登入 facebook.com；(3) 桌面版執行 `/media-download-video <臉書影片網址>` 並同意 cookie 提示。

## 7. 更正與第二輪（2026-12-13，領導轉達）

- **更正**：擴充功能原始碼在 repo 的 `web/browser-control-extension/`（使用者指出的路徑 `D:\Downloads\videos-嗨投資-desktop-app\web\browser-control-extension` 對應到的就是它）。先前以為不在 repo，是沒有查清楚；`D:\Downloads\Floating-AI-Assitant-Chrome-Extension.zip` 是 1.0.0 的舊版，不再使用，沒有改動。
- 先前誤放的 `desktop-app/browser-extension/` 已在這次提交中刪除。
- **擴充功能 1.4.0**（`web/browser-control-extension/`）：`manifest.json` 加 `cookies` 權限、版本 1.4.0；`background.js` 新增 `cookies_getall`（沿用既有的 `exec` 指令分派），參數 `{url}`，回傳 `chrome.cookies.getAll({url: 那個網站的 origin + "/"})` 的結果（含 httpOnly），再以網域欄位濾一次，只留請求的那個網域。網頁入口（`content-bridge`）直接回 NOT_ALLOWED，只有桌面版（配對碼）可用。`ping` 的 capabilities 多列 `cookies_getall`（只新增，不改既有行為）。
- **打包**：`files.json` 列出的檔案沒有增減（沒有新檔），所以不用改；桌面版是依 `files.json` 從 `browser-control-extension/` 把檔案下載到使用者的擴充功能資料夾，升級後要在 `chrome://extensions` 重新載入。`README.md` 已加 1.4.0 說明與升級步驟。
- **同意**：每個網域第一次的同意由桌面版 app 詢問（使用者在 app 裡按是），擴充功能只回答桌面版的請求，不自己決定。
- **能不能重用 http_fetch（1.3.0 既有的網路請求）？不能直接用**：它的主機只允許 YouTube 相關網域（`HTTP_FETCH_HOSTS`），而且用 `credentials: "omit"`、不帶 cookie，又把整個檔案包成 base64 一次回傳，不適合下載影片本體。要改成可用就要改它的安全邊界，這會改到既有行為，所以沒有改。cookie 的取得則是沿用同一套指令分派（`exec`），不另寫一套。
- **舊版擴充功能**：1.3.0 以前不認得 `cookies_getall`，桌面版會回報「瀏覽器控制擴充功能版本太舊」並說明要重新載入。
- **待決（更新）**：(1) 臉書是否只允許本人內容（目前只有同意提示，沒有 API 可以判斷）；(2) 一般網站也會詢問同意，要不要改成只有臉書需要。
