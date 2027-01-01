# 完整編輯器（shared documents）與執行器資產包

桌面版用獨立視窗跑 WebServices 的 `shared-documents-desktop`：149 種格式的編輯器，以及專案的編輯、編譯、執行。程式碼不複製進這個 repo。

## 組成
- `docs-editors.js`（主行程）：在 127.0.0.1 開原本的 `server.js`，一個資料夾一個伺服器，視窗全關就停。所有伺服器共用一把金鑰，因為 cookie 不分埠。
- `docs-packs.js`：資產包的打包、下載、合併、核對、解開。`docs-packs-list.js`：可下載的包與釘住的 sha256（產生的，不手改）。
- `scripts/docs-pack-build.js <輸出> [包名]`：從 WebServices 做包。每一包都要掃描通過才會打包。
- 渲染端：`open_in_editor` 工具、`/editor`、檔案卡片與附件的「✏️ 完整編輯器」按鈕（`_docs*` 方法）。

## 程式從哪來（依序）
1. 環境變數 `FA_DOCS_EDITORS_ROOT`（WebServices 資料夾）
2. `userData/docs-editors/root`（解開的資產包）
3. 隔壁的 `../../WebServices` 原始碼

都沒有時，第一次打開會從 `wspi-wasm-assets/docs-runtimes/` 下載編輯器本體（約 40 MB）；Java 8／11／17 類別庫、.NET、C/C++ 標頭在專案第一次用到才下載。清單裡的 sha256 變了就更新，連不上就先用舊的。

## 公開前的清理（`scripts/docs-editors-clean.js`）
資產庫是公開的。打包 `editors` 時：只留編輯器用得到的模組；拿掉連建置機的功能（桌面版本來就沒有它的伺服器端）、公司表單、公司圖片；改掉公司名稱與內網位址；最後逐檔掃描，zip／jar／gzip／內嵌 base64 都拆開看，有一處就不打包。只改打包出去的內容，不動 WebServices 原始碼。圖片裡的字掃不到，加新圖片時要用眼睛看。

## 資產包格式
`manifest.json`（`fa-docs-pack` v1）依序列出切片，每片 ≤20 MB，各有大小與 sha256。依序接起來是一個 gzip：4 位元組 big-endian 索引長度＋索引 JSON `[[路徑, 起點, 長度]…]`＋內容。全部核對過才寫檔，完成標記最後寫。

## 行為
- 開電腦上的檔案：直接編輯原檔；版本與編輯紀錄存在同資料夾的 `.spe/`。
- 開對話裡的檔案：複本放在 `userData/docs-editors/documents/`；關窗時內容有變，新檔案以卡片回到對話。
- 視窗裡的 AI：請求送到渲染端，由目前設定的模型代答。
- 網頁版沒有本機伺服器，不支援；沿用 `/view`、`/edit-file`。

測試：`node scripts/docs-packs.test.js`；真 Electron：`xvfb-run -a node scripts/eval/real_electron.run.js docs_editor`。
