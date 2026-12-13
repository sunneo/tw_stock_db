# Floating AI Assitant(Chrome Extension)

讓 Floating AI Assistant（網頁版或桌面版）控制 Chrome：建立分頁群組與分頁、捲動、截圖、
滑鼠與鍵盤輸入、讀取頁面文字。

## 安裝（Chrome / Edge / Brave 等 Chromium 瀏覽器）

1. 解壓縮下載的 zip，得到一個資料夾（裡面有 `manifest.json`）。
2. 網址列輸入 `chrome://extensions`，右上角打開「開發人員模式」。
3. 按「載入未封裝項目」，選剛剛解壓縮的資料夾。
4. （建議）按工具列的拼圖圖示，把「Floating AI Assitant」釘選起來。

## 連線

- **網頁版**：開啟 Floating AI Assistant 的網頁，點擴充功能圖示，按「允許目前網站」。
- **桌面版**：在桌面版「設定 → 瀏覽器控制」分頁複製配對碼，貼到擴充功能彈出視窗的「配對碼」並儲存。

到設定的「瀏覽器控制」分頁按「測試連線」確認。

## 安全

- 只能操作**助理自己建立的分頁**，不能讀取或控制你原本開著的其他分頁。
- 網頁版只有你「允許」的網站可以下指令；桌面版需要配對碼。
- 滑鼠/鍵盤/截圖使用 Chrome 的偵錯功能，操作期間瀏覽器會顯示「正在偵錯此瀏覽器」提示列，這是正常的。
- 只接受 http(s) 網址。
- **cookie（1.1.0 起）**：桌面版可以取出 facebook.com 的 cookie（給影片下載用），只有桌面版入口能用，網頁入口一律拒絕；網域白名單寫在 background.js 的 `COOKIE_ALLOWED_DOMAINS`。cookie 不會傳到任何外部伺服器，桌面版在本機轉成 Netscape 格式。
