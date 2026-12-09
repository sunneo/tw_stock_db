# HANDOFF：wasm 版類 Wine（worker 接續用）

## 1. 開頭提示

- ROLE: worker
- LEADER: local_337eeb55-a831-4a49-8048-957fb5255f3a
- THRESHOLD: 50%

接手前先讀本文件，再讀 `desktop-app/docs/PLAN.wasm-wine.md`（§0F 的 G4 細節與「G4 進度」段）。不要重做已完成的里程碑。

## 2. 概覽

專案：在瀏覽器（wasm）中跑真正的 Wine，目標是能執行 Windows exe（PE32，之後 64 位元），並有自己掌控的 Wine runtime。

Commit 紀錄（branch `desktop-app`，**全部只在本機、未 push**）：

- G1–G3：已驗收、已推送並發版 v681（`c3af60c5`）。
- G4 里程碑 1：`ff94b1d33`（自編 Wine 10.0 純 32 位元，WSL 原生跑通 PE32 hello）。
- G4 步驟 2：`818b5d1a2`（wine 連結到我們的 glibc 2.35）。
- G4 里程碑 3：`e4887bd3c`（wineserver 在 linux_abi 上接受連線）。
- 里程碑 4 前段：`aac165454`、`6c13e21a7`、`009787105`、`34dacb78d`。
- 上一輪（worker）：`90f8fb132`（mmap 提示位址、FS 段＋TLS 表、66 8C／8E、mkdir EEXIST；只含 `linux_abi.js`、`x86_subset.js`、`x86_jit.js`）、`19adbc27a`（交接文件）。
- **本輪（使用者批准補丁後）：`04ee50518`**：wine 源碼補丁檔 `renderer/src/winewasm/wine-build/patches/wine10-linux_abi-m4.patch`（對 wine 10.0，sha256 `1e50c8e290e52aa950ae26d3d0461a2de50bbaf1115d6d5133d13072e2b23c99`）。內容：
  - `dlls/ntdll/unix/loader.c`：`build_path_and_exec` 改 fork＋execve（exec 失敗 errno 經 CLOEXEC 管線回報），取代 posix_spawn。
  - KUSER_SHARED_DATA 位址 `0x7ffe0000` → `0x00f00000`（virtual.c:180、thread.c:39、kernel32 process.c:43／sync.c:44、kernelbase sync.c:43、ntoskrnl instr.c:499）。`virtual.c:515`、`:4517` 未改（preload 與高位址釋放路徑）。
  - 建置腳本尚未自動套用補丁：目前 WSL 的 `$HOME/wine-build/wine-10.0` 已套用（已 make、make install、relink）。之後要在新環境重建時，先套補丁再建。

工作區中其他未提交檔案（`features/FEATURES.md`、`judge-core.js`、`video-report-*.js`、`../Floating-AI-Assitant-Chrome-Extension/`）不屬於本工作，不要納入 commit。

## 3. 待辦（依序）

1. **里程碑 4：wine 在我們的 ABI 上跑 hello。【進行中】**
   - **已通過：** posix_spawn 改 fork＋execve 之後，wine 能 spawn wineserver；wineserver 的 daemon fork（request.c `open_master_socket`）與 sync pipe 也能走通；KUSD 不再崩潰。
   - **目前失敗點（wineserver 前景模式 `-f -d`，見 `ws1.out` 之類的探針輸出）：**
     - `system.reg` 解析錯誤：約 163 行 `Error creating key '[Software\\...\\Country List\\500] 1796822499'` 與 `Value without key`。Key 名稱裡殘留時間戳，疑似 wine 的 reg 解析對 `[key] timestamp` 的切分在我們的 libc/模擬器上有差異（`sscanf`／`strtoul` 或字元判斷）。**未查到根因。**
     - 耗盡指令預算（2e9 units，約 285 秒）時 eip 在 0x9e2f3，之前有一次 mmap 回 `-12`（ENOMEM）。wineserver-static 是靜態程式，mmap 區段只有 2 MiB（`MMAP_CAP`），疑似記憶體不足造成的重試迴圈。
     - `sock_init: shutdown() causes POLLHUP` 警告：socketpair／shutdown 語意與 wine 預期不同，需查（可能無害）。
     - wine 的 `wait` 路徑：parent 在 `waitpid(daemon fork)` 等 sync pipe 1 byte，已正常；daemon 子行程之後在 main loop 中不穩定，見上。
   - **探針 rootfs（scratchpad）已修：** guest fs 需要 `stat`、`isDir`、`mkdir`、`unlink`、`rmdir`（`wine_probe.js` 已加）；`rootfs/tmp/.wine-0` 要預先建立；目錄 mode 用 `0o40700`（wineserver 檢查其他人不可存取）；`rootfs/home/user/wineprefix/{dosdevices,drive_c}` 要存在。
   - **下一步（依序）：**
     1. 把 `DYN_MEM` 放大到 256 MiB（linux_abi.js，`DYN_MMAP_CAP` 同步調整，檢查 `stackFloor` 與 `memBytes` 的限制），並讓 wineserver（靜態）也有足夠的 mmap 區段（目前 `MMAP_CAP` 2 MiB 對 wineserver 太小；`runElf` 的靜態路徑）。確認既有測試全過。
     2. 查 reg 解析錯誤根因（先用一個最小的 `[key] timestamp` 樣本重現，再對 libc 的 `sscanf` 或模擬器的字元處理）。
     3. 查 `sock_init` 的 POLLHUP 警告是否影響 wineserver 的 socket 行為。
     4. 重跑 wine 探針（`node wine_probe.js`，`PROBE_ENV='TMPDIR=/home/user/tmp'` 無效：wineserver 固定使用 `/tmp/.wine-<uid>`，rootfs 內要有 `tmp/.wine-0`）。
     5. 目標：`hello from wine32` 印出，結束碼 7（hello 的 main 回 7）。
   - **未補的測試：** 提示命中、NOREPLACE、FS 段、8C／8E 66 形式的 linux_abi 單元測試（只靠既有回歸）。
   - **已知但未修（NSS）：** wine 的 `set_home_dir`（loader.c:425）在 HOME 或 USER 沒設時呼叫 `getpwuid`，觸發 `__nss_lookup` 的 SIGSEGV。探針已設 `USER=user`。
   - **注意 probe 輸出：** `wine_probe.js` 預設只印最後 40 行 syscall（`PROBE_TAIL`）；完整序列請設 `PROBE_TAIL=100000` 並寫檔，不要直接印到對話中。`PROBE_TAIL=0` 只看錯誤。

2. **G5：GUI**（之後才做）。

## 4. 工作風格

- 繁體中文回報；結果在前；最後一行 `WALLS:`。
- 不 push。commit 只加自己改的檔案（`git add -- <路徑>`），不 stash、不 reset、不切分支。
- 不安裝、不下載任何東西。缺套件時把套件名稱列給 leader，由使用者決定。
- WSL ext4 建置，不在 `/mnt/*` 建置。
- 每個可驗證進展就 commit。
- 不動 CRLF 檔案的換行（`x86_subset.js`、`linux_abi.js`、`x86_jit.js` 目前是 LF，維持 LF）。
- wsl 呼叫：`MSYS_NO_PATHCONV=1 wsl -- sh <腳本檔>`；腳本寫成檔案，不要在 `sh -c` 裡放單引號巢狀。

## 5. 使用者原話（leader 轉述，以此為準）

- 「wine要可以跑得動windows exe，要有wine的runtime」
- 「我們自己編，一樣放wasm assets那邊」
- 「因為我們要的就是認真的，自己可以掌控的環境」
- 「Boxedwine 只是效能／功能對照」
- 「獨立 repo：wine on web、python-bridge、webgl 要設計得夠獨立、接出來的變成可活動的接線」
- 後續用例：notepad++、Quake 共享版、Diablo 共享版、LINE；counter strike 不用。

## 6. 交接程序

當 context 接近 50% 門檻時：

1. 把未提交的自己的工作 commit（只加自己的檔案）。
2. 重寫本文件（覆蓋），更新 commit hash 與待辦。
3. 把 `HANDOFF READY` 寄給 leader，然後停手，等新工作階段接續。

## 7. 陷阱與捷徑

- **探針與客體 rootfs（不進 repo）：** session scratchpad（本輪為 `C:\Users\hungfu.lee\AppData\Local\Temp\claude\s\955247383266\scratchpad`，新 session 會換）。重建說明見 `side-session-notes/local_337eeb55-a831-4a49-8048-957fb5255f3a/worker-m4-tools/rootfs_setup_note.txt`。wine 子集用 `snap_wine.sh`（記得 `MSYS_NO_PATHCONV=1`）。
- **wine 重建與重連（WSL）：** 
  - `make -j8` 在 `$HOME/wine-build/build32`，之後 `make install`（→ `$HOME/wine-install`）。
  - `make` 會把 loader 以系統 glibc 連結，必須再跑 `relink-wine-glibc.sh`：`G2_LIB=/mnt/c/.../ai-temp/g2-rootfs/lib WINE_BUILD=$HOME/wine-build/build32 sh <repo>/renderer/src/winewasm/wine-build/relink-wine-glibc.sh`（**G2_LIB 不要指到 `$HOME/g2-glibc/lib`**，那是 DST，會 cp 自己）；然後再 `make install`。
  - 然後用 `snap_wine.sh` 把新的 wine、dlls 複製進 rootfs。
- **wine 原始碼：** WSL `$HOME/wine-build/wine-10.0/`。原版（pristine）在 `$HOME/wine-pristine/wine-10.0/`（只抽出 7 個被改的檔案）。`loader.c` 的 `build_path_and_exec` 在 346 行附近；`exec_wineserver` 在 607 行；`start_server` 的 `waitpid` 在 651 行附近；`request.c` `open_master_socket` 約 845–895 行（daemon fork）。
- **地址對照：** ld.so 的 mmap2 回傳值依序是各段的實際位址。libc 的範例：PT_LOAD vaddr 0x24000 → mmap 回 0x45D000 → 基底 0x439000。
- **`sh -c` 字串裡寫 `$var`、或單引號巢狀會失真。** 一律寫成腳本檔（heredoc 用 `<<'EOF'`）再用 `wsl -- sh <檔>` 執行。
- **glibc 連結在 drvfs（/mnt）上會失敗：** 建置與 runtime 必須在 WSL ext4（`$HOME`）。
- **WSL 會殺背景程序：** 長建置要前景分段，每段 < 10 分鐘，make 是增量建置。
- **既有回歸（全部必須 exit 0）：** `linux_abi_test`、`samples_test`、`samples_fs_test`、`samples_glibc_test`、`samples_glibc_dyn_test`（需要 `ai-temp/g2-rootfs-dev`）、`samples_pie_test`、`x86_subset_test`、`ops_diff_test`、`ops_shift8_test`、`b2_test`、`b3_test`、`chain_test`、`safety_test`、`workloads_test`。
- **CRLF：** 目前 `linux_abi.js`、`x86_subset.js`、`x86_jit.js` 與補丁檔都是 LF；git 會有 LF→CRLF 警告，無害。
- **samples/files 測試暫存檔：** 要刪除才能發版（G3 的既有規則）。
