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
| 未查到 | 桌面版**沒有** `git merge`、`git rebase`、`git pull`、`git cherry-pick` 的工具入口。這次只接「套用 patch 失敗」這個點；真正的分支合併沒有分岔點可接，列為未接 |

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
- **待辦：分支合併（`git merge`）**：桌面版目前沒有 `git merge`、`rebase`、`pull` 工具，所以三方合併沒有分岔點可接。要做需要先新增工具入口（非這次範圍），列為待辦。
- **真機未驗證**：`main.js` 的 IPC 只在 Electron 主行程內執行，測試沒有開桌面程式；路徑三的 `main.js` 分支只以 `git_merge3.js` 的單元測試覆蓋。
- **分支合併（`git merge`）沒有分岔點**：桌面版沒有對應工具，未接。
- 路徑二的 `merge3Fn` 在測試中以 stub 驗證接線；真實的 `makeLineMerger` 在同行衝突時回傳 `clean:false`（已測）。能走到 `merge` 分支並被真實 `merge3_core` 自動解的 hunk 情境，這次還沒有找到範例。

## 五、測試

- 新測試：`scripts/harness-merge3-wire.test.js`（純 node，不開桌面程式）：共用判斷 5 項、路徑二 3 項、路徑一 4 項、路徑三 4 項，共 16 項（以 `node scripts/harness-merge3-wire.test.js` 執行）。
- 既有測試：`scripts/harness-merge3.test.js`、`scripts/harness-integration.test.js`、`renderer/src/recipe/code_patch.test.js`（64）、`code_patch_repair.test.js`（97）、`code_patch_wire.test.js`（7）全部通過。
