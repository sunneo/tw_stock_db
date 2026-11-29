# 熱更新（Live Update）設計與維護手冊

這份文件的來源是 2026-11-29 直接讀 `main.js`、`main-ext.js`、`scripts/make-live-patch.js`、`scripts/publish.sh`、`build-assistant.js` 的結果，每一條都附程式位置。**改熱更新相關的任何東西前先讀這份，不要再從程式碼重新推一遍。** 程式改了，請同步改這份。

相關文件：版號與接手步驟見 `DESIGN.release.md`；發布操作與踩過的坑見 `.claude/skills/publish-live-update-patch/SKILL.md`；`README.FloatingAssitant.md` 的「Live Update」一節是**舊版說明（只講四個渲染檔、說不碰主行程與預載腳本），已過時，以本文件為準**。

## 1. 目標與不可違反的規則（使用者規定）

1. 不准要求使用者重新建置或重新安裝。舊版主程式的限制（例如單檔下載上限 8,388,608 位元組）要靠熱更新自己解掉。
2. 大檔用「分檔下載再合併」（manifest 的 `parts`），不是壓縮、不是改建置參數、不是切成兩個 script（過渡版例外，見 6.3）。
3. 版號單調遞增，唯一維護處是 `PATCH_VERSION`。
4. 互換版凍結在 v188（git 標籤 `live-patch-compat`），之後不再動，一律只發新版（`manifest.v2.json`）。
5. 使用者指定做法就照做，做不到先說明、問怎麼辦，不准悄悄換做法。

## 2. 哪些東西能被熱更新

| 類別 | 範圍 | 生效時機 | 位置 |
|---|---|---|---|
| 渲染端 | `renderer/index.html`、`bootstrap.js`、`floating-assistant.js`、`floating-assistant.min.js` | 套用後重新載入視窗（`fa:update:reload`） | `main.js` `LIVE_PATCH_ALLOWED_FILES`（約 1399 行） |
| 主行程模組 | 頂層 `*.js`（`local-proxy.js`、`main-ext.js`、`studio_host` 相關、`computer-use-*.js` 等；名單 = 寫死基礎名單 + `update-manifest.json` 裡所有非 `renderer/` 的 `.js`） | **下次啟動** | `main.js` `LIVE_PATCH_MAIN_FILES`（61–98 行） |
| 預載腳本 | `preload.js` | **下次啟動**（視窗建立時） | `main.js` `resolvePreloadPath`（143 行起） |
| 不能熱更新 | `main.js` 本身、`package.json`、安裝檔 | 只能重新安裝 | — |

重點：`main.js` 是機制入口，改它要重新安裝，所以**新的主行程邏輯一律寫在 `main-ext.js`**（它在熱更新名單內、啟動時由 `main.js` 載入）。因此連主要流程都能靠 patch 改掉。

## 3. 本機狀態與覆蓋方式

- 內建基準清單：`renderer/update-manifest.json`，由 `build-assistant.js` 每次建置產生（`schema`、`baseVersion`＝`package.json` 版本、`files`＝`{路徑: md5}`；主行程模組名單由 `collectMainModules()` 從 require 關係自動找出，約 58 行）。
- 覆蓋目錄：`<userData>/live-patch/`；已套用狀態：`live-patch/state.json` = `{schema, appliedVersion, appliedAt, baselineVersion, files{路徑: md5}}`。
- **採用條件**（`computeEffectiveLocalManifest`，`main.js` 約 1502 行；`main-ext.js` 的 `loadLocal` 同邏輯）：`state.baselineVersion` 必須等於目前安裝的 `baseVersion`（重裝過就捨棄舊覆蓋，下次套用整個重建）；覆蓋目錄每個檔案重算 md5 要與 state 相符，有任何一個不符就視為壞掉、退回內建基準。主行程模組沒被覆蓋過時覆蓋目錄沒有該檔，不算壞。
- md5 同時算「原樣」與「CRLF→LF」兩種（`md5OfFileEither`），因為基準 md5 是 LF 版本，Windows 安裝版的檔案是 CRLF。
- 渲染頁載入路徑：覆蓋有效就載 `live-patch/renderer/index.html`，否則載內建（`resolveIndexHtmlPath`）。

### 主行程模組如何被換成新版
- `main.js` 在 `require()` 之前先掛 `Module._extensions[".js"]` 攔截（121–137 行）：`state.json` 記的 md5 對得上、且與內建不同的模組，用覆蓋版原始碼編譯，`filename` 維持安裝路徑，所以相對 `require`、`__dirname` 與原本完全一樣。覆蓋版丟例外就退回內建版。
- `main-ext.js` 的 `installModuleOverlay`（512 行起）補兩件事：舊安裝的 `main.js` 名單比較短，所以在 `main-ext.js` 載入時再裝一次攔截（名單以 `state.json` 為準）；並攔截 `Module._resolveFilename`，讓「安裝目錄沒有、live-patch 有」的新模組也能被 `require` 找到。範圍：頂層 `*.js`，`main.js`、`preload.js` 除外。

### 預載腳本的保險
覆蓋版 `preload.js` 載入後，視窗載完會檢查 `window.desktopAPI` 有沒有掛出；沒有就把該版 md5 寫進 `live-patch/preload.bad` 並重啟，之後同一版不再採用，等下一個新 md5 才再試（`guardOverlayPreload`，163 行）。

### 總開關
`FA_DISABLE_MAIN_OVERLAY=1`：整個停用覆蓋，渲染頁也一律用內建。

## 4. 更新流程（使用者按「🔁 檢查更新」）

渲染端按鈕在 `renderer/index.html` 第 56 行，邏輯在 `renderer/bootstrap.js`（約 450–580 行）：啟動時靜默檢查一次（只亮紅點，不自動套用）；按下才顯示更新對話框；套用後若 `requiresRestart` 就呼叫 `update.relaunch`，否則 `update.reload`。

實際處理有**兩套**，後者在 app ready 之後把前者換掉：

1. `main.js` 的 `fa:update:check` / `fa:update:apply`（約 1574、1596 行）：舊版主程式用的版本，讀 `manifest.json`（互換版）。
2. `main-ext.js` 的 `installChunkedUpdater`（568 行起）：`app.whenReady()` 後 `removeHandler` 再註冊新的 `check`/`apply`（734–739 行）。新版機器用這套。

新套件的行為：
- **`refreshBase()`**：每次檢查／套用先用 GitHub API（`/git/ref/heads/desktop-app-patch`）問出最新 commit SHA，之後都用「固定 commit 的網址」下載；API 失敗（無網路、被限流）才退回分支網址。原因：`raw.githubusercontent.com` 的分支網址被各地快取分別保存，實測分支是 187 時 v2 manifest 還回 186。`FA_UPDATE_BASE` 可指向本機供測試。
- **`loadRemote()`**：先讀 `manifest.v2.json`，沒有才讀 `manifest.json`。
- **可更新路徑**（`allowedRel`）：在內建清單內，或符合 `renderer/…` 或頂層 `*.js`（`main.js` 除外）。新增的模組也收得到。
- **差異**：逐檔比 md5，只有不同的才下載。
- **下載**（`fetchFile`）：有 `parts` 就逐段下載，每段最多重試 3 次、各自驗 md5，接回後再驗整檔 md5；沒有 `parts` 就抓單檔（`info.path` 或相對路徑）。逾時只管「連得上」，連上後不計時，所以慢網路下大檔也能下載。每次請求網址都加 `_cb` 防快取。
- **全有或全無**：先全部下載並驗證 md5，主行程模組與 `.js` 另做語法檢查（`vm.Script`），全部通過才寫入；任何失敗中止且不寫任何檔案。
- **覆蓋目錄不可信時整個重建**：`!local.overrideActive` 就清掉 `live-patch/`，再用只用 `readdir/readFile/writeFile` 的遞迴複製把內建 `renderer/` 複製過去，再寫入新檔。**不准用 `fs.cp`／`fs.copyFile`**：它們走作業系統呼叫，繞過 Electron 對 asar 的支援，打包版會 `ENOENT`（開發模式測不出來）。
- **版號跟上**：沒有檔案要換但遠端版號不同時，只更新 `state.json` 的 `appliedVersion`。
- **`requiresRestart`**：只要有任何非 `renderer/` 的檔案被換就是 true。
- **`autoPrompt`**：`main-ext.js` 的 `REV`（目前 `2026-10-26-vendor`）與 `<userData>/main-ext-rev.txt` 不同時，第一次有更新就請畫面自動跳出對話框一次；想讓所有人再補檢查一次，把 `REV` 改成新字串。
- **`healMissingModules`**：舊安裝缺少後來新增的模組（`require` 失敗）時，從遠端 manifest 補下載「安裝目錄沒有、覆蓋也沒有」的頂層模組，驗 md5、語法後寫進 `live-patch` 並登記進 `state.json`，再 `overlay.refresh()`。離線時失敗，下次啟動再試。

## 5. 遠端分支 `desktop-app-patch`（單一 commit、每次強制推）

| 檔案 | 內容 |
|---|---|
| `manifest.json` | 互換版，**凍結在 v188**（標籤 `live-patch-compat`）。舊版主程式（單檔 8 MB 上限、不認得 `parts`）只會停在這份；它內含新的更新處理，套用並重啟後就改走 v2 |
| `manifest.v2.json` | 真正的最新。`files` = `{路徑: {md5, path?, parts?[{path,md5,size}]}}`，另有 `version`、`publishedAt`、`notes` |
| `v2/<路徑>` | 新版內容（沒有大小限制）。與凍結互換版 md5 相同的檔案沿用根目錄那份，不重複放 |
| `v2/parts/<檔名>.NNN` | 大檔的分段，每段 `PART_BYTES` = 4 MiB |

組檔邏輯在 `scripts/make-live-patch.js`：有 `live-patch-compat` 標籤就走「凍結互換版 + 只寫 v2」的路徑（現在的正常情況）。沒有標籤時（第一次）才走舊流程：把超過 7 MB 的 `floating-assistant.js` 切成兩份放進 `floating-assistant.js` 與 `.min.js`，並在 `index.html` 依序載入兩個 `<script>`（`LIVE_PATCH_NO_SPLIT=1` 可關閉）——這是過渡做法，**不要在現在的流程重新啟用**。

信任模型：`desktop-app-patch` 分支內容會在主行程（完整 Node 權限）執行，等同信任這個 repo 分支不被竄改；md5 只防傳輸損壞與 manifest 手誤，不防帳號被入侵，沒有程式碼簽章。

## 6. 發布流程（只用 `scripts/publish.sh`，不要手工組 patch）

```
scripts/publish.sh -m "這次改了什麼" [--dry-run] [--no-web] [--version N] [--skip-build] [--commit-msg ...]
```

步驟（`scripts/publish.sh`）：
0. **來源必須全部提交**：發布只提交建置產物（`renderer/floating-assistant.js`、`.min.js`、`update-manifest.json`、`web-lazy/*`、`renderer/src/floating-assistant.js`）。工作樹有未提交的來源（`renderer scripts skills *.js *.json`，扣掉產物）就拒絕，因為會被嵌入建置（2026-11-14 v403／v404 掃進半成品的教訓）。
1. 建置：`embed-code-ui.js` → `build-assistant.js`；`node --check`；`web-lazy-check.js`。
2. 版號：`release-version.js next`（取 `PATCH_VERSION` 與遠端三處的最大值 + 1），`claim` 後把 `PATCH_VERSION` 放進同一個提交；提交並推 `desktop-app`（推的是固定的 `HEAD_SHA`，不是推完才讀 HEAD）。
3. 組 patch：`publish-manifest.js` → `make-live-patch.js`；用 git plumbing 在暫存索引組出單一新 commit，`git push --force` 到 `desktop-app-patch`；推送失敗一定中止，並用 `ls-remote` 核對遠端 SHA。
4. 驗證：遠端 `manifest` 內每個檔案的 md5 與組出的一致。
5. 網頁版：把 `web/index.html`、`web/aiweb/index.html` 釘住的 SHA 換成新 `HEAD_SHA`，產生 GUI 入口頁，提交推到網頁版 repo 的 `main`；`web-lazy-check.js --remote <SHA>` 驗每個區塊網址 HTTP 200。
6. 結尾：清殘留行程；jsDelivr 預熱（失敗只警告，不擋發布，也不影響已生效的發布）。

「已發布」的判準：遠端檔案全部 HTTP 200 且檢查碼一致、遠端 SHA 一致。`jsDelivr 預熱失敗` 的警告不算失敗。

## 7. 踩過的坑（都有證據）

- CDN 快取：force push 後一小段時間仍回舊內容。手動驗證時 URL 要加時間戳，客戶端已內建 `_cb` 與 GitHub API 取 SHA。
- asar 內不能 `fs.cp`（見 4）。
- CRLF：基準 md5 是 LF，工作目錄 CRLF 要兩種都算。
- 工作樹有別的工作階段未提交的來源會被建置進發布內容，所以 `publish.sh` 拒絕；多個工作階段要先約好發布窗口。
- 本機（Windows）：`bash` 在 PATH 上是 WSL，不能用；Git 的 bash 在 `J:\Program Files\Git\bin\bash.exe`。在終端機分頁裡跑 `publish.sh` 曾在建置步驟失敗（`AssignProcessToJobObject`），改由 Bash 工具背景執行成功；原因未查。
- 發布期間 GPU 量測鎖與建置會互相擠（建置吃處理器），發布前先取量測鎖。

## 8. 還沒驗證／已知缺口

- `README.FloatingAssitant.md` 的 Live Update 章節過時（見開頭）。
- `bootstrap.js` 更新對話框的完整行為（顯示哪些欄位、重啟提示的文字）本文件只列了呼叫流程，沒有逐行核對。
- 舊版主程式（只有 `main.js` 那套處理）套用互換版後重啟、再檢查更新才改走 v2；這條升級路徑的端到端實測沒有在這次重讀中重做。
- `healMissingModules` 的觸發點（`register()`）本文件沒有展開。
