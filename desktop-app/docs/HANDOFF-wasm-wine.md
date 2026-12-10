# HANDOFF：wasm 版類 Wine（worker 接續用）

更新：2026-12-10（HANDOFF READY 時的狀態）

## 1. 開頭提示

- ROLE: worker
- LEADER: local_337eeb55-a831-4a49-8048-957fb5255f3a
- THRESHOLD: 50%

接手前先讀本文件。不要重做已完成的里程碑。**只做「最高價值」的一條：JIT 開啟重跑正式探針 → 看 hello 走到哪 → 修那個擋點。** 其餘（bench 補強、SSE 掃描、JIT f64 內聯、fpuTrans）不要開新的。

## 2. 目前狀態

- 分支 `desktop-app`，全部只在本機，未 push。
- **已 commit（本工作）**：
  - `4097b312f`、`cceae1a8a`、`6065b22e2`、`607de0bb0`：x87 第一、二階段（軟體 80 位元、超越函數、fnstenv／fnsave／fxsave、PF 旗標）。
  - `1ce66df56`：x87 BCD（fbld／fbstp，與原生逐位元組相同）＋ PLAN（docs/wine-vma-plan.md，超越函數限制與 fpuTrans 選項）。
  - `b27390ab0`：`pop esp`（0x5c）支援（直譯與 JIT）；loadImage 的「映像過大」檢查改看最低段位址（wine-preloader 的固定位址 0x7d400000 合法）。
  - `0c600e730`：另一個 session 的 commit，訊息與我的工作相同，改了 `desktop-app/renderer/...` 與 `web-lazy/` 的發版檔，**不是我的範圍，不要納入**。
- **未 commit（進行中，需驗證後再 commit）：**
  - `renderer/src/winewasm/linux_abi.js`：`mmapAlloc` 的提示位址與 MAP_FIXED_NOREPLACE：現在接受 `MMAP_MIN_ADDR`（0x10000）以上、TASK_SIZE 以下、不與 VMA 或 `state.modules`（ELF 映像範圍）重疊的空閒區間（`overlapsImage`）。
  - `renderer/src/winewasm/samples/wine/probe.js`：summary 多了 `jit`、`stats`、`eip` 三個欄位。
- 回歸：25 個 `*_test.js`，上一次執行 24 通過、1 個未確認（執行尚未結束；見 `$TMPDIR/results.txt`）。commit 前必須 25 全綠。

## 3. 待辦（依序，只做第 1 項）

1. **【當前】JIT 開啟重跑正式探針，找 hello 的擋點。**
   - 探針預設 `jit: false`（`probe.js` 的 `parseArgs`）。**這是已知問題**：之前的 10 分鐘探針全是直譯器。leader 已指示改為預設 JIT 開（`--jit 1`，threshold 2，與 bench 一致），並保留 `--jit 0` 對照。
   - 目前卡點：wine-preloader 的低位址保留（`mmap2` 0x10000 起的區段）反覆回 EEXIST（20,000+ 次），是擋點之一；JIT 開啟時同一處（eip 0xbffdfc90）停住，計數器（interp、jitCalls）不前進 → 是 syscall 重試迴圈，不是直譯器慢。
   - 下一步：確認 probe 預設 JIT 開；跑到 2e9 指令；記錄到達的步驟（apiset、SEC_COMMIT、wineboot 完成、hello 印出）、耗時、每秒指令數（用 interp 步數＋JIT 區塊估算）；看 `log` 的 syscall 直方圖（`state.log`，`nr`／`ret`）找重試的 syscall。
2. 修完擋點後：回歸 25 全綠、commit（只加自己的檔案）、通知 leader。
3. 之後（**不要先做**）：SSE 掃描、指令計數器、JIT f64 內聯、bench 補強、wineboot 完成後的 hello 印出。

## 4. 探針指令與環境

- 探針：`node samples/wine/probe.js --root <rootfs> --lib <winewasm 目錄> [--jit 0|1] [--max N] [--stderr 檔案]`（工作目錄 `renderer/src/winewasm/samples/wine`）。輸出一行 JSON：`reached`、`jit`、`error`、`stats`、`eip`、`stderrTail`。
- 客體 rootfs（不進 repo）：
  - WSL：`/home/user/probe-root`（由 `wine-build/make-probe-rootfs.sh <來源> <輸出>` 組出，來源 `/home/user/probe-src`，來源須通過 `wine-build/probe-rootfs.sha256` 驗證）。
  - Windows 本機副本（Node 讀 UNC 很慢，建議用這個）：`C:/Users/hungfu.lee/AppData/Local/Temp/probe-root-local`（1.4 GB）。
- Node 在 Windows 端執行（WSL 無 node）。WSL 只跑 `strace`、`readelf`、`objdump`、gcc。
- 原生參考（WSL）：`/home/user/native_boot.strace`（`strace -f` 的 wineboot 完整序列；`native_boot.out` 有 `hello from wine32`）。原生在 apisetschema.dll 的 SEC_COMMIT 後，wineserver 以 `sendmsg(28, SCM_RIGHTS=[35])` 回傳 fd，回傳值 4。
- x87 差異：`samples/x87/x87_run.js --elf <名稱> --expected <out> --modes interp,jit`；bcd_diff、fx_diff、env_diff 都已與原生相同。

## 5. 使用者原話（leader 轉述，以此為準）

- 「wine要可以跑得動windows exe，要有wine的runtime」
- 「我們自己編，一樣放wasm assets那邊」
- 「因為我們要的就是認真的，自己可以掌控的環境」
- 「Boxedwine 只是效能／功能對照」
- 「獨立 repo：wine on web、python-bridge、webgl 要設計得夠獨立、接出來的變成可活動的接線」
- 後續用例：notepad++、Quake 共享版、Diablo 共享版、LINE；counter strike 不用。
- 「大概最多用到周用量 90%」（週用量 80%，約剩 10%；週重置約 1 天 22 小時後）。之後的工作只做 §3 第 1 項。

## 6. 工作風格與交接程序

- 繁體中文回報；結果在前；最後一行 `WALLS:`。
- 不 push。commit 只加自己改的檔案（`git add -- <路徑>`），不 stash、不 reset、不切分支。
- 不安裝、不下載任何東西。
- 長輸出一律 `| tail`／`grep`，不要把整份日誌讀進 context。
- 每個可驗證進展就 commit，並通知 leader（SendMessage）。
- 交接：未提交的自己的工作先 commit 或說明；覆寫本文件；回報 `HANDOFF READY`，然後停手。

## 7. 陷阱與捷徑

- **「單位」不是指令數。** `maxInstructions` 的燃料會被 syscall 的重試消耗；30M 單位只執行了約 4M 條指令。估算每秒指令數時要用 interp 步數＋JIT 區塊，不能直接用單位數。
- **不要用 `Stop-Process -Force` 停背景 node。** 會把輸出一併丟掉。要停的程式只停自己啟動的、用 PID。
- **Node 讀 `\\wsl.localhost` 很慢。** 同時跑多個探針會明顯變慢，用本機副本、一次只跑一個。
- **頁權限表預設把整段低記憶體標成已映射**（`x86_subset.js` 的 `prot.fill(15, …)`，linux_abi 不清除）。判斷「空閒」不能只看 prot，要看 VMA 表（`state.vma`）與映像範圍（`state.modules`）。
- **wine-preloader 固定位址**：text 0x7d400000，ET_EXEC，會在 wine 之前執行，並且 execve wine。native 的 execve 序列：wine → wine-preloader → wine（ET_DYN）。
- **ld.so 與 symbol**：`modules` 目前只回報主映像（preloader）。要符號化 eip 必須把直譯器的基底（`interp:` 項目）與 ld.so 的符號對齊。
- **WSL 殺背景程序**：長跑的 WSL 命令要用 `run_in_background`，不要 `nohup … &`。
- **wine 重建（WSL）**：`make -j8` 在 `$HOME/wine-build/build32`，`make install` → `$HOME/wine-install`，之後 `relink-wine-glibc.sh`，再用 `snap_wine.sh` 複製到 rootfs。源碼補丁：`renderer/src/winewasm/wine-build/patches/wine10-linux_abi-m4.patch`。
- **`sh -c` 字串裡的 `$var`、單引號巢狀會失真。** 一律寫成腳本檔（heredoc `<<'EOF'`）再執行。
- **glibc 連結在 `/mnt`（drvfs）上會失敗：** 建置與 runtime 在 WSL ext4（`$HOME`）。
- **CRLF：** `x86_subset.js`、`linux_abi.js`、`x86_jit.js` 是 LF（維持）；`x87.js` 是 CRLF。git 的 LF→CRLF 警告無害。
- **既有回歸：** `renderer/src/winewasm/*_test.js` 共 25 個，全部必須 exit 0（`$TMPDIR/runall.sh`，結果寫到 `$TMPDIR/results.txt`）。
