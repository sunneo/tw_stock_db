# HANDOFF：wasm 版類 Wine（worker 接續用）

## 1. 開頭提示

- ROLE: worker
- LEADER: local_337eeb55-a831-4a49-8048-957fb5255f3a
- THRESHOLD: 50%

接手前先讀本文件，再讀 `desktop-app/docs/PLAN.wasm-wine.md`（§0F 的 G4 細節與「G4 進度」段）。不要重做已完成的里程碑。

## 2. 概覽

專案：在瀏覽器（wasm）中跑真正的 Wine，目標是能執行 Windows exe（PE32，之後 64 位元），並有自己掌控的 Wine runtime。

Commit 紀錄（branch `desktop-app`，**全部只在本機、未 push**）：

- G1–G3：已驗收、已推送並發版 v681（desktop-app `c3af60c5`）。
- G4 里程碑 1：`ff94b1d33`（自編 Wine 10.0 純 32 位元，WSL 原生跑通 PE32 hello）。
- G4 步驟 2：`818b5d1a2`（wine 連結到我們的 glibc 2.35）。
- G4 里程碑 3：`e4887bd3c`（wineserver 在 linux_abi 上接受連線）。
- G4 里程碑 4 前段：`aac165454`（PIE 基底）、`6c13e21a7`（readlink /proc/self/exe）、`009787105`（66 3D）、`34dacb78d`（文件）。
- **本次（worker 2026-12-09）：`90f8fb132`**（只含 `linux_abi.js`、`x86_subset.js`、`x86_jit.js`）：
  - mmap2 非固定提示：落在 mmap 區段且空閒就照提示配置；MAP_FIXED_NOREPLACE（0x100000）不可用時回 -EEXIST。
  - FS 段覆寫（前綴 0x64）。狀態區擴成 128 位元組；FS 基底 slot 20、FS 選擇子 slot 21；set_thread_area 的表項目（GDT 6..8）存在 slot 22..24，`mov gs／fs, r16` 時把基底複製進 slot 15／20。CTX 保存 slot 20–24。JIT 遇到 FS 運算元退回直譯。
  - 66 前綴允許 8C／8E（mov r16 ↔ 段暫存器）。
  - mkdir：目標已存在回 -EEXIST。
  - 回歸：`linux_abi_test`、`samples_test`、`samples_fs_test`、`samples_glibc_test`、`samples_glibc_dyn_test`、`samples_pie_test`、`x86_subset_test`、`ops_diff_test`、`ops_shift8_test`、`b2_test`、`b3_test`、`chain_test`、`safety_test`、`workloads_test` 全部 exit 0。

工作區中其他未提交檔案（`features/FEATURES.md`、`judge-core.js`、`video-report-*.js`、`../Floating-AI-Assitant-Chrome-Extension/`）不屬於本工作，不要納入 commit。

## 3. 待辦（依序）

1. **里程碑 4：wine 在我們的 ABI 上跑 hello。【進行中，未達成】**
   - **目前失敗點（實測，wine_probe 預設參數）：** wine 印出 `could not exec wineserver` 並 exit 1。位置：`dlls/ntdll/unix/loader.c` 的 `exec_wineserver` → `build_path_and_exec` 用 **posix_spawn**。glibc 的 posix_spawn 走 `clone(CLONE_VM|CLONE_VFORK|SIGCHLD)`；我們的 `doClone`（linux_abi.js，約 1222 行）只處理「沒有 CLONE_VM／CLONE_THREAD＝fork」與「CLONE_VM＋CLONE_THREAD＝執行緒」，其餘回 -ENOSYS。前面三次 execve 候選路徑都 ENOENT（正常），最後的 WINESERVER 候選因 clone 失敗而全部失敗。
   - **設計決定（需要 leader 或使用者定）— posix_spawn 的 clone：** glibc 子行程在 exec 失敗時會把 errno 寫進與父行程共享的記憶體（CLONE_VM）再 _exit(127)。我們的行程各有獨立記憶體（每個行程一個 X86Cpu），所以不能照字面共享。候選：(a) 把 CLONE_VM|CLONE_VFORK 當成 fork（複製記憶體）＋父行程阻塞到子行程 exec／exit；但錯誤回報會丟失，ENOENT 候選會被誤判成功，需要另一個回報機制（例如子行程 exec 失敗時把 errno 寫回父行程的 pipe／共享區）。(b) 在 wine 原始碼給 posix_spawn 的替代（`exec_wineserver` 改用 fork+execve，wine 原始碼小改）。**建議 (b)**：自編 wine，改 loader.c 的 `build_path_and_exec` 為 `fork`＋`execve`（錯誤用 pipe 回報），patch 寫進 repo 並釘死 SHA，與既有 `build-wine32.sh` 一致。這是 wine 源碼改動，需要 leader 同意。
   - **第二個設計決定：KUSER_SHARED_DATA 固定在 0x7ffe0000。** wine 的 ntdll（`dlls/ntdll/unix/virtual.c:180` 與 `dlls/ntdll/thread.c:39`）與 kernel32、kernelbase（`kernel32/process.c:43`、`kernel32/sync.c:44`、`kernelbase/sync.c:43`）、ntoskrnl（`ntoskrnl.exe/instr.c:499`）把它寫死。wine 會對 0x7ffe0000 做 MAP_FIXED／NOREPLACE 對應；我們的客體 RAM 只有 32 MiB，對應失敗就 wine 退出。實驗（不進 repo）：暫時讓該位址回成功，wine 就繼續往下跑（之後才遇到 wineserver 那個失敗點）。要做的選項：(a) 自編 wine 把 KUSD 位址改到客體 RAM 內（上面七處常數＋ `virtual.c` 的對應；建議，寫成 patch 檔）；(b) 把 RAM 放大到 2 GiB 以上（不可行）。**建議 (a)**，需要 leader 同意。
   - **已確認的行為：** (1) wine 的 Linux `reserve_area`（virtual.c:434）用 `MAP_FIXED_NOREPLACE` 提示二分探測，RAM 外的範圍失敗會遞迴到頁大小，實測約 9.7 萬次 mmap，耗時約 2 秒，可接受。(2) 嘗試過「RAM 之上的 PROT_NONE 保留只記錄不配置」：**不可行**，wine 之後會把這些位址當成可用記憶體用，寫入就 SIGSEGV（已還原）。(3) 低於 4 MiB 的提示（0x10000–0x400000）不在 mmap 區段內，會回 -EEXIST（正常）。
   - **下一步（依序）：**
     1. 向 leader 請示上面兩個決定（posix_spawn 方案、KUSD 位址），附上「建議」。若同意 (b) 與 (a)，就改 wine 原始碼（WSL `$HOME/wine-build/wine-10.0`）、補 patch 檔、重建（前景分段，每段 < 10 分鐘），再重新連結（`relink-wine-glibc.sh`）。
     2. RAM 放大：`DYN_MEM` 目前 32 MiB（linux_abi.js）、`DYN_MMAP_CAP` 16 MiB。計畫 256 MiB（mmap 區段約 236 MiB、堆疊 16 MiB）。注意 `stackFloor = MMAP_BASE + mmapCap` 與 `memBytes ≥ MMAP_BASE + mmapCap + 0x20000` 的檢查；確認 Node 與瀏覽器（wasm 記憶體）都可行，跑完全部既有測試。
     3. 補一個 linux_abi 單元測試鎖住新行為：提示命中、提示被佔用時 NOREPLACE 回 -EEXIST、FS 段（mov fs 載入、`fs:[disp]` 讀寫）、8C／8E 66 形式。（**本次尚未補測試**，只靠既有回歸與 wine 探針。）
     4. 重跑 `wine_probe.js`，每修一個就記錄到 PLAN §G4。
     5. 目標：`hello from wine32` 印出，結束碼 7（hello 的 main 回 7）。
   - **未查到／未做：** 探針跑到 wineserver 失敗前，有一段約 3 萬次的 `rt_sigprocmask` 重複呼叫（175）與 `set_thread_area`（243）迴圈，原因未查（可能是 wine 的 signal 或 init 迴圈）。
   - **已知但未修（NSS）：** wine 的 `set_home_dir`（loader.c:425）在 HOME 或 USER 沒設時呼叫 `getpwuid`，觸發 `__nss_lookup` 對 NULL 服務清單解參考（SIGSEGV，addr 0）。探針已設 `USER=user` 避開。
   - **不要：** 把 WINEDEBUG 打開當成主要除錯手段（+server 等頻道沒有輸出，原因未查）；先用 syscall log。
   - **注意 probe 輸出：** `wine_probe.js` 預設只印最後 40 行 syscall（`PROBE_TAIL`），要看完整序列請設 `PROBE_TAIL=100000` 並把輸出寫檔，不要直接印到對話中。

2. **G5：GUI**（之後才做）。

## 4. 工作風格

- 繁體中文回報；結果在前；最後一行 `WALLS:`。
- 不 push。commit 只加自己改的檔案（`git add -- <路徑>`），不 stash、不 reset、不切分支。
- 不安裝、不下載任何東西。缺套件時把套件名稱列給 leader，由使用者決定。
- WSL ext4 建置，不在 `/mnt/*` 建置。
- 每個可驗證進展就 commit。
- 不動 CRLF 檔案的換行（`x86_subset.js`、`linux_abi.js`、`x86_jit.js` 目前是 LF，維持 LF）。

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
4. 新工作階段開頭先讀本文件與 PLAN，不要重做已完成步驟。

## 7. 陷阱與捷徑

- **探針與客體 rootfs（不進 repo）：** 在 session scratchpad（本次為 `C:\Users\hungfu.lee\AppData\Local\Temp\claude\s\955247383266\scratchpad`，新 session 會換）。重建方式見 `side-session-notes/local_337eeb55-a831-4a49-8048-957fb5255f3a/worker-m4-tools/rootfs_setup_note.txt`：
  - `snap_wine.sh <scratchpad 的 WSL 路徑>`：複製 wine 子集到 `rootfs/home/user/`。**呼叫 wsl 時要設 `MSYS_NO_PATHCONV=1`**，否則 Git Bash 會改寫 `/mnt/c` 路徑。
  - 之後放 g2-glibc 的 ld-linux／libc／libm 到 `rootfs/lib/` 與 `rootfs/home/user/g2-glibc/lib/`；`libnss_files.so.2`、`/etc/nsswitch.conf`、`/etc/passwd`、`/etc/group`（見 `add_nss.sh`）。
  - 手動建 `rootfs/home/user/wineprefix/dosdevices` 與 `drive_c`（wine 需要目錄存在）。
  - `wine_probe.js`：`node wine_probe.js`，它讀 scratchpad 的 `rootfs`，腳本內寫死 `C:/Users/hungfu.lee/Downloads/...` 路徑。guest fs 已加 `stat`、`isDir`；probe 的 fs 沒有 `mkdir`、symlink，所以 wine 會看到 `c:` 等符號連結不存在（未處理）。
- **地址對照：** ld.so 的 mmap2 回傳值依序是各段的實際位址。libc 的範例：PT_LOAD vaddr 0x24000 → mmap 回 0x45D000 → 基底 0x439000。
- **`sh -c` 字串裡寫 `$var` 會失真（WSL 呼叫）；bash 單引號 `node -e '...'` 裡面不能再放單引號。** 一律寫成腳本檔（heredoc 用 `<<'EOF'`）再執行。
- **glibc 連結在 drvfs（/mnt）上會失敗：** 建置與 runtime 必須在 WSL ext4（`$HOME`）。
- **WSL 會殺背景程序：** 長建置要前景分段，每段 < 10 分鐘，make 是增量建置。
- **`relink-wine-glibc.sh` 用法：** `G2_LIB=... WINE_BUILD=$HOME/wine-build/build32 sh wine-build/relink-wine-glibc.sh`，之後 `make install`。它只重連 `loader/wine`、`loader/wine-preloader`、`server/wineserver`。
- **wine 原始碼：** WSL `$HOME/wine-build/wine-10.0/`（loader 在 `loader/main.c`，ntdll 的 unix 端在 `dlls/ntdll/unix/`，`loader.c` 有 `exec_wineserver`、`build_path_and_exec`（346 行，posix_spawn）、`start_server`，`virtual.c` 有 `reserve_area`（434 行）與 KUSD 位址）。
- **既有回歸（全部必須 exit 0）：** 見 §2 的清單。`samples_glibc_dyn_test.js` 需要 `ai-temp/g2-rootfs-dev`（在 tw_stock_db 根目錄下）。
- **CRLF：** 目前 `linux_abi.js`、`x86_subset.js`、`x86_jit.js` 都是 LF；git 會有 LF→CRLF 警告，無害。
- **samples/files 測試暫存檔：** 要刪除才能發版（G3 的既有規則）。
