# 翻譯碼與 LLVM 的 wasm 比較

同一份從遊戲錄下的輸入，分別給我們的翻譯碼和 LLVM 編的 wasm 跑；輸出逐位元組相同才比較。結果見 `desktop-app/docs/REPORT.wine-jit-vs-llvm.md`。
Node 要 22 以上（重播用到多記憶體等新功能；沒有就用 Electron 加 `ELECTRON_RUN_AS_NODE=1`）。超過 10 秒的請先拿 `SIM.lock`。

1. 錄一段：`wsnap.sh ft battle 50 呼叫錄製 --after 6`，得到 `calls.wrec`（含遊戲記憶體，不可提交）。看截圖確認錄到的真的是要的場景。
2. 找熱點：`node replay_prof.js calls.wrec 500 out.cpuprofile`。輪數少時量到的是編譯，不是執行。
3. 擷取函式：`node capture.js calls.wrec cases.bin '{"matmul":{"at":5617748,"pick":[1,2,10]}}'`
4. 寫 `.ll`，`python -X utf8 build_ll.py x.ll x.wasm`（需要 `llvmlite`；檔名＝函式名）；在 `compare.js` 的 `DEF` 加上引數與輸出範圍。
5. 比較：`node compare.js cases.bin <wasm 資料夾>`；`matmul_literal` 是不改遊戲寫法的基準（`gen_literal.py` 產生，第三個參數給 `literal`）。
6. 整段重播的用途分佈：`node replay_count.js calls.wrec 90 0x55b854-0x55b912`

`wasm_ops.js`：反組譯、計數改寫、用途分類。「實際工作指令」不含區域變數搬移、常數與結構標記。用途是依寫到哪個區域變數、哪一格狀態判定的，改了 `x86_jit.js` 的區域變數編號要跟著改。
