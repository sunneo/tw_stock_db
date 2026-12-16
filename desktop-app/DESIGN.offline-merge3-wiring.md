# 三方合併接線：盤點與接法（2026-12-17）

> 使用者要求：「三方合併很重要，用在所有的程式修改，例如對於現有的程式生成修改內容，或者讓它合併一個外部 patch，或者讓它處理 git 合併」。
> 本文件先盤點桌面版三條路徑現況，再記錄接上 `merge3_core.js` 的位置。`merge3_core.js` 與 `port_core.js` 不在這次範圍內，沒有改動。

## 一、盤點：三條路徑現在怎麼做

### 路徑一：對現有程式套用 AI 生成的修改

| 項目 | 現況 |
|---|---|
| 檔案與函式 | `coding-workspace.js`：`openWorkspace`（把專案複製到系統暫存區、寫 `ws-manifest.json` 記每個檔的 sha1）、`deployWorkspace`（轉移回原資料夾） |
| AI 修改落點 | 暫存區（`coding-edit.js`、`coding-tools.js` 的 `coding_edit`、`coding_patch_tool`，以及 `apply_git_patch`，都在暫存區執行） |
| 衝突處理 | **檔案層級**：`curHash !== baseHash && !force` 就列為 conflict，不覆蓋；`force:true` 直接覆蓋（備份在 `原資料夾/.floating-assistant/backups/deploy-…`） |
| 缺口 | 沒有基準內容（manifest 只存 hash），無法做行層級三方合併；同一檔兩邊各改不同行也會整檔衝突 |

### 路徑二：合併外部 patch（unified diff）

| 項目 | 現況 |
|---|---|
| 檔案與函式 | `renderer/src/recipe/code_patch_core.js`：`applyPatch`（策略鏈，每個 hunk 獨立）、`applyPatchFiles`（多檔全或全不） |
| 產品入口 | `merge_patch` 工具與 `_codePatch`（`floating-assistant.js`，嵌入自 `code_patch_core.js`，由 `scripts/embed-code-ui.js` 第 463 行讀入） |
| 衝突處理 | hunk 落在「函式內錨點」時用內建 diff3 `merge3`；`!m.clean` 之後進衝突階梯（縮小衝突、詞元層級、兩順序；需要判題器）；仍解不開就**整份回滾** |
| 缺口 | 衝突階梯只有在有判題器時才啟用；沒有 import 聯集、版本雙升、append 整塊定序這類安全規則 |

### 路徑三：git 合併與衝突

| 項目 | 現況 |
|---|---|
| 檔案與函式 | `main.js`：`fa:git:applyPatch`（`git apply --check -pN` 乾跑，通過才 `git apply`）、`fa:git:inspect`（status／diff／log／restore＝`git checkout -- path`） |
| 衝突處理 | `git apply --check` 失敗就直接回報 `stage:"check"`，不套用；沒有 `--3way` |
| `ci_core.js` | 只把 git 衝突訊息分類、列出 `git merge --abort` 等建議指令給使用者看，不自己解 |
| **更正（2026-12-17）** | 上一版寫「沒有 git merge 分岔點」是錯的。floating-assistant 網頁版早就有 Git 版本控制（設定→檔案存取→Git版本控制），用 jsgit（isomorphic-git）實作：`git_pull` → `_gitPull` → `window.git.pull`（內含合併）。見下節「網頁版 jsgit 合併路徑」。 |

## 二、接線（全部預設關閉，既有預設行為不變）

| 路徑 | 接在哪一行 | 怎麼開 | 新增檔案 |
|---|---|---|---|
| 一 | `coding-workspace.js` `deployWorkspace`：衝突分支（`curHash !== baseHash && !force`）先試 `tryMerge3` | IPC `fa:codingws:deploy` 參數 `merge3: true` | 基準快照：`openWorkspace` 另存 `.floating-assistant/base/<rel>`（只存 2MB 以下、無 NUL 的檔） |
| 二 | `code_patch_core.js` `runHunks0` 的 `plan.kind === 'merge'` 分支：`!m.clean` 時先呼叫 `o.merge3Fn`，只有 `clean:true` 才採用（`resolvedBy:'merge3'`），否則照舊進衝突階梯 | `applyPatch` 的 `opts.merge3Fn`（由呼叫端注入；預設 `undefined`） | `renderer/src/harness/merge3_wire_core.js`（`safeMerge`、`makeLineMerger`） |
| 三 | `main.js` `fa:git:applyPatch`：`git apply --check` 失敗後、`merge3 && p === 1` 時改走三方合併退路；`checkOnly` 時 `write:false` 只驗證 | IPC 參數 `merge3: true` | `git_merge3.js`（`mergePatchWithMerge3`） |

### 三方合併的判斷（`merge3_wire_core.safeMerge`）

- `isGenerated(path, content)` 為真（manifest、`.min.js`、`bundle`、`@generated` 等）→ `generated-regenerate`，不合併，回報「請用產生器重新產生」。
- `verifyStable(base, ours, theirs)`：有 conflicts → `conflict`，不寫入，附標記文字供回報；`idempotent` 與 `symmetric` 任一不成立 → `conflict`（不穩定，不採用）。
- 全部通過 → `merged`，換行沿用 ours 的格式（CRLF 保留），結尾換行沿用 ours／theirs。
- 只有 `merge3_core` 判定安全的規則（空白、import 聯集、版本雙升、append 整塊定序、區塊搬移、insert 子序列、delete vs 空白）會自動解；delete-vs-modify、both-modified、both-insert 等語意衝突一律留給使用者。

### 各路徑的 base／ours／theirs

- 路徑一：base＝開工作區時的快照；ours＝原資料夾現在的內容；theirs＝暫存區（AI 修改後）的內容。
- 路徑二：base＝hunk 的舊側（或 `runHunks` 取出的基準區）；ours＝目前檔案那一區；theirs＝hunk 的新側（已依基準縮排重新對齊）。
- 路徑三：base＝`git show HEAD:path`；ours＝工作區檔案；theirs＝HEAD 套上 patch 的結果（`applyPatch` 純 JS 計算，不依賴 `git apply`）。

## 三、風險與限制

1. **路徑一的快照會佔磁碟**：每個 2MB 以下的文字檔多存一份，最多約等於工作區文字檔的總量（工作區本身上限 300MB）。舊版工作區（開工前沒有快照）會回報 `no-base`，行為與以前相同。
2. **路徑一寫回時會改暫存區的檔**：合併成功後，暫存區的同一檔會被換成合併結果，manifest 也更新，之後的 `status` 才會與原資料夾一致。
3. **路徑二只在有 `merge3Fn` 時生效**。產品端的 `merge_patch` 入口目前**沒有**傳 `merge3Fn`，所以產品上仍是關閉的（見第四節）。
4. **路徑三只支援 `-p1` 且只支援修改**：新增、刪除、改名的檔案會回報 `unsupported`，整批不寫入。base 假設是 HEAD；patch 若基於更舊的提交，會回報 `patch-not-on-base`。
5. **合併結果仍要過驗證**：路徑二仍經過語法與判題；路徑一與路徑三目前只做結構上的檢查（讀回比對、整批全或全不），沒有跑語法或測試。
6. `merge3_core` 的 `splitLines` 與本檔的切行在特殊控制字元上略有不同；`merge3_wire_core.split` 只依 `\n` 切行並去掉 `\r`，兩者在一般文字上結果相同。

## 四、未完成（誠實列出）

- **產品開關（2026-12-17 已接上）**：「離線模型開關」面板新增「三方合併」勾選框（`data-om-switch="merge3"`，預設關，設定鍵 `offlineMerge3`）。開著時：`merge_patch`（`_codePatch`）傳 `merge3Fn`（由嵌入的 `FaMergeWire.makeLineMerger()` 提供）；`coding_workspace` deploy 帶 `merge3`；`apply_git_patch` 帶 `merge3`（`renderer/bootstrap.js` 兩處讀同一個設定）。`merge3_core` 與 `merge3_wire_core` 以 `MERGE3-BEGIN／END` 標記嵌入 `floating-assistant.js`（`scripts/embed-code-ui.js` 的 `embedMerge3`）。
- **分支合併**：更正見下方「網頁版 jsgit 合併路徑」。桌面版（Electron）的 `git pull`／`git merge` 由 bootstrap 走真的 git 指令；這次沒有接桌面版的 pull 合併（桌面版 git 工具沒有 merge 入口）。

## 六、網頁版 jsgit 合併路徑與程式領域三個動作（2026-12-17 補充）

使用者更正：floating-assistant 早就有 Git 版本控制（設定→檔案存取→Git版本控制，純 JS 的 isomorphic-git，即 jsgit）；merge、patch 讀取（patch reader）是為了寫程式（programming）用的。

### 盤點

| 能力 | 網頁版位置 | 現況 |
|---|---|---|
| 合併（merge） | `git_pull` 工具 → `_gitPull` → `window.git.pull`（isomorphic-git 內含合併） | 合併衝突時 isomorphic-git 中止並丟 `MergeConflictError`，原本直接失敗 |
| 套用 patch（apply） | `apply_git_patch` 網頁版 → `_codingApplyPatch` → `_faApplyHunksToLines` | 內容對不上就整批拒絕 |
| 讀 patch（patch reader） | 沒有獨立工具；`parseDiff` 只在套用時內部用 | 模型看不到「能不能套」的結果 |
| 解合併衝突 | 沒有工具；系統提示只寫「手動合成」 | 模型要自己讀標記、自己改 |

### 接線（全部在同一個開關之後，預設關）

| 動作 | 接在哪 | 行為 |
|---|---|---|
| 套用 patch 退路 | `_codingApplyPatch`：`_faApplyHunksToLines` 失敗且開關開著 → `FaMergeWire.portHunks`（port_core，只接受唯一且已驗證的結果）→ 再失敗才 `FaCodePatch.applyPatch` 整檔三方合併（merge3 判定安全才採用） | 都不行才照舊拒絕 |
| 合併衝突（git） | `_gitPull` 的 catch：`MergeConflictError` 且開關開著 → `_gitMergeConflictFallback`：base＝merge base、ours＝HEAD、theirs＝`refs/remotes/origin/<分支>` | 安全的檔寫入並加入暫存；全部安全才用兩個 parent 完成合併 commit；有語意衝突的檔寫成含標記的文字、回報位置與雙方內容，不 commit |
| 讀 patch | 新工具 `read_patch`（不受開關限制，唯讀）：列出每檔 hunk 數與增刪行數；有給 source 就乾跑套用，回報每個 hunk 能不能乾淨套用（不寫入） | |
| 套用 merge | 既有 `merge_patch`（開關開著才傳 merge3Fn）；`apply_git_patch` 退路如上 | |
| 解衝突 | 新工具 `resolve_merge_conflict`（開關沒開就拒絕）：安全的自動解；語意衝突不猜，回傳 `choices`（序號、行號、ours、theirs、base）與選擇題；再用 `picks:{"序號":"ours|theirs|both"}` 呼叫一次 | |

### 解衝突規則（`merge3_wire_core.resolveConflicts`）

- 兩邊相同 → 自動取一份（same）；一邊只有空白 → 取另一邊（blank-side）。
- 有 diff3 的 base（`|||||||`）→ 用 merge3_core 的 `verifyStable`，安全才自動解（three-way）。
- 其餘同一段兩邊都改 → 語意衝突，保留標記，回報（both-modified／both-modified-diff3）。
- 標記不完整（缺 `>>>>>>>`）→ 不處理，回報 incomplete-markers。

### 登記（意圖與工具對照）

- 程式領域（coding）的工具清單：`read_patch`、`resolve_merge_conflict` 已加入意圖表（`FA_TASK_EXPECT` 的 coding 條目）與 coding domain 的 `toolNames`；`merge_patch` 本來就在。
- 沒有新增獨立的 intent 正規式：模型透過既有的 coding 意圖（寫／修改程式）拿到這些工具。若要「說到合併衝突就直接導向」需另加意圖，列為待辦。

### 未驗證與限制

- **網頁版 git 合併的 I/O（`_gitMergeConflictFallback`）只能在真的網頁版＋ File Access Point 裡跑，node 測試只覆蓋到純函式與接線的靜態檢查。** 用到的 isomorphic-git API：`resolveRef`、`findMergeBase`、`readBlob`、`add`、`commit({parent})`、`currentBranch`；`fs.promises.writeFile` 假設 File Access Point 的 fs 介面有實作。未在瀏覽器實跑。
- 桌面版（Electron）的 `apply_git_patch` 仍是真的 `git apply`，退路在 `main.js`／`git_merge3.js`（見第二節）；網頁版與桌面版的退路互不影響。
- `port_core` 的 `unique-removed` 方法比嚴格套用寬鬆；它只在唯一位置生效，沒有唯一時拒絕。
- 離線 harness 的「意圖表」只加了工具，沒有新增獨立意圖；參考 ar-app 的 DESIGN.harness.md 第 9、10 節（唯讀）尚未逐條對照，列為待辦。

## 七、測試

- `scripts/harness-merge3-coding.test.js`：24 項（解衝突 12、檔案合併 3、讀 patch 與 port 退路 4、嵌入環境 1、接線靜態檢查 5）。
- **真機未驗證**：`main.js` 的 IPC 只在 Electron 主行程內執行，測試沒有開桌面程式；路徑三的 `main.js` 分支只以 `git_merge3.js` 的單元測試覆蓋。
- **分支合併（`git merge`）沒有分岔點**：桌面版沒有對應工具，未接。
- 路徑二的 `merge3Fn` 在測試中以 stub 驗證接線；真實的 `makeLineMerger` 在同行衝突時回傳 `clean:false`（已測）。能走到 `merge` 分支並被真實 `merge3_core` 自動解的 hunk 情境，這次還沒有找到範例。

## 五、測試

- 新測試：`scripts/harness-merge3-wire.test.js`（純 node，不開桌面程式）：共用判斷 5 項、路徑二 3 項、路徑一 4 項、路徑三 4 項，共 16 項（以 `node scripts/harness-merge3-wire.test.js` 執行）。
- 既有測試：`scripts/harness-merge3.test.js`、`scripts/harness-integration.test.js`、`renderer/src/recipe/code_patch.test.js`（64）、`code_patch_repair.test.js`（97）、`code_patch_wire.test.js`（7）全部通過。

## 八、參考資料夾逐段移植（2026-12-17，領導轉使用者原話：可以照抄原始碼）

參考（唯讀）：`D:\Downloads\ar-app\.llama-qwen` 的 `merge3.py`、`port.py`、`codetpl.py`。

| 參考檔 | 移植位置 | 狀態 |
|---|---|---|
| `merge3.py` | `renderer/src/harness/merge3_core.js`（FaMerge3） | 既有（83／83 practice）；函式對應：align、classify_conflict、merge3、verify_stable、is_generated、merge_file |
| `port.py` | `renderer/src/harness/port_core.js`（FaPort） | 既有（另一位 worker 移植）；函式對應：translate_patch、apply_patch、port、port_sequence、版本工具 |
| `codetpl.py` | `renderer/src/harness/codetpl_core.js`（FaCodeTpl） | **本次新增**，逐段對應：behavior、parse_nodes、token_nodes、parse_nodes_degraded（L0／L1／L2）、to_template、diff_nodes（patch AST 化）、match_patch、apply_template_patch、practice |
| 既有 Git 版本控制（jsgit） | `floating-assistant` 的 `_gitPull`、`_codingApplyPatch` | 不是參考資料夾的程式，是本專案既有的；本次只在它的失敗點接上三方合併（見第六節） |

**codetpl 與參考版的差異（誠實標註）：**
- 參考版用 Python `ast` 取節點；瀏覽器沒有 `ast`。預設剖析器 `parseNodesPy` 是「頂層縮排切分」加文字規則的行為描述（calls、return、for／while、if／elif）。可以用 `opts.parse` 注入真正的剖析器；注入的剖析器丟 `SyntaxError` 時，會自動退到 L1／L2。
- 節點 id 與 template_id 用 FNV-1a，不是 sha1。signature 字串與參考版逐字相同。
- 行為描述的 calls 會排除 def／class 標頭（參考版的 ast.walk 也不把標頭算成 Call）。
- 產品接線：工具 `code_template_port`（開關開著才動作），登記進程式領域的工具清單。

**practice 結果：** `FaCodeTpl.practice()` 與參考版相同案例通過（load 以名稱對到，API 翻回舊名，import sys 與 helper 保留）。

`scripts/harness-codetpl.test.js`：14 項（practice 2、節點與行為 3、退化階梯 3、patch AST 與 matching 4、嵌入與接線 2）。
