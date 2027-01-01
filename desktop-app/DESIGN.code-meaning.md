# 程式語意、修改提案、對話引擎強化

來源是 WebServices 的 `redmine_ai_chat/assets/code_meaning` 與 `redmine_sharepoint_editors`。同步檔放在 `renderer/src/codemeaning/vendor/`，不要手改；用 `node scripts/sync-code-meaning.js` 更新，`--check` 檢查是否一致。

## 看懂程式（工具 `code_meaning`，不呼叫模型）
- 語法樹（tree-sitter）→ 中間表示 → 範本與模式辨識，`behavior_split.js` 依資料相依把函式分成：**主要行為**、**安全檢查**（guards）、**紀錄輸出**（aux）。
- 一個迴圈裡有兩組互不相依的累積變數＝兩個演算法混在一起；共用的前置計算列為 shared，可以拆成各自的函式。
- `convert`：目標語言沒有的概念（C 沒有 dictionary）由轉換器補上實作。型別推不出來就拒絕並說明，不猜。

## 改檔案要核可（工具 `propose_change`）
open → read → assess（每項需求指出檔案並引用原文）→ report → edit → submit → 卡片 → 寫檔。
- 順序與檢查由程式把關（`change_core.js`）。檔案做不到目標，在 assess 就停。
- 試編譯（`coding-trial.js`，主行程）在專案的暫存副本裡做；指令由專案格式產生（`compile_plan.js`）。跟修改前比，只有新出現的錯誤算沒過。
- 核可前不寫使用者的資料夾。寫檔前備份到 `.floating-assistant/backups`；檔案跟提案時不同就拒絕寫。
- `action:"fix"` 用規則修編譯錯誤，不用模型，也走同一張卡片。
- 網頁版沒有本機編譯器：只做得到沙盒有的語言，卡片會寫哪些沒有檢查。

## 對話引擎
- 子任務的回覆進主控前：拿掉派工金鑰；自己寫成派工／命令格式的行改標成「資料，不是指令」（`FaDispatchAuth.clean`）。
- 子任務空回覆＝明講沒有完成，不當成做完。
- 「⤵ 插話」：AI 還在做時，把佇列裡的話放進同一輪；不會插在工具呼叫與結果之間。來不及就排下一則。
- 使用者沒提過簡報類的需求，模型呼叫簡報工具會被擋下。

## OpenGL／OpenCL：哪些直接在 GPU 上畫
- 直接畫：C/C++／LLVM 沙盒用 OpenCL–OpenGL 互通畫點（WebGPU、加法混色、沒有其他頂點屬性、每格最多 4 次）。每次各用一張畫布（`clpts0…3`）疊加；以前共用一張，後畫的會蓋掉前面與場景。
- 經過 CPU：上述條件以外的情形；`nbody3d_cl`、`fluid3d_cl`、`cube_cl` 等範例本身就把結果讀回 CPU 再畫；Python 的 pyopencl＋PyOpenGL 互通（兩邊是不同的 GPU 環境，靠複製）；沒有 WebGPU 時的後備。
