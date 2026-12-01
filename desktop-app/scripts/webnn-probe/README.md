# WebNN 可行性探針（獨立 Electron 小程式，不進安裝包）

- `capability-probe.js`：列出 navigator.ml 是否存在、cpu／gpu／npu 的 createContext 結果。
  用法（在 desktop-app 目錄）：
  `set PROBE_SW=enable-features=WebMachineLearningNeuralNetwork`（PowerShell：`$env:PROBE_SW="..."`）
  `node_modules\electron\dist\electron.exe scripts\webnn-probe\capability-probe.js --no-sandbox --user-data-dir=<暫存資料夾>`
  輸出行以 `PROBE ` 開頭。
- `ops-bench.js`：512×512×512 的 MatMul+ReLU，三種裝置各 30 次（每次都讀回），輸出 `PROBE2 ` 行。
  參數同上。注意：探針需要 http://127.0.0.1 才是安全語境（data: URL 不算），所以用 18770／18771 埠。
