# HANDOFF：wasm 版類 Wine（worker 接續用）

## 1. 開頭提示

- ROLE: worker
- LEADER: local_337eeb55-a831-4a49-8048-957fb5255f3a
- THRESHOLD: 50%

接手前先讀本文件，再讀 `desktop-app/docs/PLAN.wasm-wine.md`（§G3、§G4 最新狀態；§G4 在檔案後段「G4 細節」）。不要重做已完成的里程碑。

## 2. 概覽

專案：在瀏覽器（wasm）中跑真正的 Wine，目標是能執行 Windows exe（PE32，之後 64 位元），並有自己掌控的 Wine runtime。

Commit 紀錄（branch `desktop-app`，**全部只在本機、未 push**）：

- G1–G3：已驗收、已推送並發版 v681（desktop-app `c3af60c5`）。
- G4 里程碑 1：`ff94b1d33`（自編 Wine 10.0 純 32 位元，WSL 原生跑通 PE32 hello）。
- G4 步驟 2：`818b5d1a2`（wine 連結到我們的 glibc 2.35）。
- G4 里程碑 3：`e4887bd3c`（wineserver 在 linux_abi 上接受連線）。
- **本次（里程碑 4 前段，worker 2026-12-09）：**
  - `aac165454` ET_DYN（PIE）主程式改載到非零基底 `ET_DYN_BASE=0x10000`（linux_abi.js）；新增 `samples/pie/`（樣本、build.sh、expected/）與 `samples_pie_test.js`。
  - `6c13e21a7` readlink 支援 `/proc/self/exe`（linux_abi.js）；其他路徑回 -EINVAL。
  - `009787105` 解譯器補 `66 3D`（cmp/alu ax, imm16）（x86_subset.js）。

工作區中其他未提交檔案（`features/FEATURES.md`、`judge-core.js`、`video-report-*.js`、`../Floating-AI-Assitant-Chrome-Extension/`）不屬於本工作，不要納入 commit。

## 3. 待辦（依序）

1. **退出碼（已解決，里程碑 3 的結論）**：`wine ...; echo $?` 會取到 echo 的 0。正確取法：`wine ...` 放在腳本最後一行，或 `wine ...; rc=$?; echo rc=$rc`。見 PLAN。
2. **里程碑 3（達成，e4887bd3c）**：wineserver 在 linux_abi 上起來並接受連線（`run_wsconnect.js`，PASS）。
3. **里程碑 4：wine 在我們的 ABI 上跑 hello。【進行中】**
   - **已修（aac165454）：** ET_DYN 主程式載在基底 0 → AT_PHDR＝0x34，ld.so 在 `0x1dbf0` 崩潰。現在主程式載到 `ET_DYN_BASE`（0x10000），AT_PHDR／AT_ENTRY 都帶基底。最小 PIE 樣本（`samples/pie/pie_hello.elf`，指標表＋全域變數，結束碼 3）直譯與 JIT 都與 WSL 原生一致。
   - **已修（6c13e21a7）：** wine 的 loader（`loader/main.c`）用 `/proc/self/exe` + `realpath` 找 `../lib/wine/i386-unix/ntdll.so`。readlink 原本一律 ENOENT。
   - **已修（009787105）：** `66 3D 4C 01`（cmp ax, 0x14c）在解譯器不支援。
   - **已知但未修（NSS）：** wine 的 `set_home_dir`（loader.c:425）在 HOME 或 USER 沒設時呼叫 `getpwuid`，觸發 `__nss_lookup` 對 NULL 服務清單解參考（SIGSEGV，addr 0）。探針已設 `USER=user` 避開。**真正的 Linux 環境會設 USER，所以這不是 wine 的 bug；但 glibc 在缺 nsswitch／libnss 時的崩潰值得之後查。** 客體 rootfs 需要：`/lib/libnss_files.so.2`（來源 `$HOME/glibc32-build/install/lib/libnss_files.so.2`）、`/home/user/g2-glibc/lib/libnss_files.so.2`、`/etc/nsswitch.conf`、`/etc/passwd`、`/etc/group`（`add_nss.sh`）。
   - **目前停在（下一個阻礙）：** `wine hello.exe` 不輸出、以 exit 1 靜默結束。syscall log 顯示 wine 在做地址空間探測：`mmap2(hint)` 回 0x71A000、`munmap`，**重複很多次**，最後 exit(1)。原因：wine 的 virtual.c 在 32 位元使用者空間（約 0x110000–0x7fff0000）用 `mmap(hint)` 找空位，若結果不等於 hint 就 munmap 再試。我們的 mmap 忽略非固定 hint，只在 `[MMAP_BASE, MMAP_BASE+cap)`（動態程式是 4 MiB 起、16 MiB 區段）配置，客體記憶體 `DYN_MEM`＝32 MiB。
   - **下一步（按順序）：**
     1. 讓 mmap 在非固定 hint 時於可用區間內優先使用 hint（範圍必須在客體 RAM 內、且不與 ELF／brk／堆疊／已配置的區段重疊）；hint 不可用就照舊配置。先用單元測試（linux_abi_test 風格）鎖住：hint 命中、hint 被佔用時回別處、不跨越 `cacheBase`。
     2. 客體記憶體要放大（wine 需要的位址範圍遠大於 32 MiB；先試 256 MiB，再評估 512 MiB），確認 Node 與瀏覽器（wasm 記憶體上限、ArrayBuffer 配置）都可行；JIT／直譯的 `cacheBase`、`stackFloor` 與 `MMAP_BASE` 佈局要一起調整，並跑完全部既有測試。
     3. 重跑 `wine_probe.js`，看 wine 下一個失敗點（預期：server 連線→`fork`/`exec` wineserver、或 `init_reserved_areas` 讀 `/proc/self/maps`）；每修一個就記錄到 PLAN §G4。
     4. 目標：`hello from wine32` 印出，結束碼 7（hello 的 main 回 7 的版本；原生對照）。
   - **不要：** 把 WINEDEBUG 打開當成主要除錯手段（目前觀察到 +server 等頻道沒有輸出，尚未查原因；先用 syscall log）。

4. **G5：GUI**（之後才做）。

## 4. 工作風格

- 繁體中文回報；結果在前；最後一行 `WALLS:`。
- 不 push。commit 只加自己改的檔案（`git add -- <路徑>`），不 stash、不 reset、不切分支。
- 不安裝、不下載任何東西。缺套件時把套件名稱列給 leader，由使用者決定。
- WSL ext4 建置，不在 `/mnt/*` 建置。
- 每個可驗證進展就 commit。
- 不動 CRLF 檔案的換行（`x86_subset.js` 與 `linux_abi.js` 目前是 LF，維持 LF）。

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

- **探針與客體 rootfs（不進 repo）：** 在 `ai-temp`（tw_stock_db 根目錄下）與 session scratchpad。新 session 若 scratchpad 已清，用 `side-session-notes/local_337eeb55-a831-4a49-8048-957fb5255f3a/worker-m4-tools/` 的腳本重建：
  - `snap_wine.sh <scratchpad 的 WSL 路徑>`：複製 wine 子集（bin/wine、i386-unix/*.so、五個 PE DLL、nls、wine.inf、prefix 的 reg、hello.exe、wineserver-static）到 `rootfs/home/user/`。
  - `add_nss.sh`：NSS 模組與 passwd 設定（見上）。
  - `g2-glibc` 的 ld-linux／libc／libm 要放在 `rootfs/home/user/g2-glibc/lib/`（與 `rootfs/lib/`）。
  - `wine_probe.js`：`node wine_probe.js`（預設 wine 路徑、argv0 絕對路徑、`USER=user`）；環境變數 `PROBE_DEBUG`、`PROBE_TAIL`、`PROBE_ARGS`、`PROBE_ENV`。它讀 scratchpad 的 `rootfs`，腳本內寫死 `C:/Users/hungfu.lee/Downloads/...` 路徑。
  - `eipcheck.sh <lib> <基底> <eip>`：列出 eip 所在指令與函式（基底要用 PT_LOAD 與 mmap 回傳值對得起來，不要用 nm 最近符號猜）。
- **地址對照：** ld.so 的 mmap2 回傳值依序是各段的實際位址。libc 的範例：PT_LOAD vaddr 0x24000 → mmap 回 0x45D000 → 基底 0x439000。
- **glibc 連結在 drvfs（/mnt）上會失敗：** 建置與 runtime 必須在 WSL ext4（`$HOME`）。
- **WSL 會殺背景程序：** 長建置要前景分段，每段 < 10 分鐘，make 是增量建置。
- **`sh -c` 字串裡寫 `$var` 會失真（WSL 呼叫）：** 一律寫成腳本檔再用 `wsl -- sh <檔案>` 執行。
- **`relink-wine-glibc.sh` 用法：** `G2_LIB=... WINE_BUILD=$HOME/wine-build/build32 sh wine-build/relink-wine-glibc.sh`，之後 `make install`。它只重連 `loader/wine`、`loader/wine-preloader`、`server/wineserver`。
- **wine 原始碼：** WSL `$HOME/wine-build/wine-10.0/`（loader 在 `loader/main.c`，ntdll 的 unix 端在 `dlls/ntdll/unix/`，`loader.c` 有 `start_server`、`set_home_dir`）。
- **既有回歸（全部必須 exit 0）：** `linux_abi_test.js`、`samples_test.js`、`samples_fs_test.js`、`samples_glibc_test.js`、`samples_glibc_dyn_test.js`（需要 `ai-temp/g2-rootfs-dev`，在 tw_stock_db 根目錄下）、`samples_pie_test.js`、`x86_subset_test.js`、`ops_diff_test.js`、`ops_shift8_test.js`，以及其他既有的 winewasm 測試。
- **CRLF：** 目前 `linux_abi.js` 與 `x86_subset.js` 都是 LF；git 會有 LF→CRLF 警告，無害。
- **samples/files 測試暫存檔：** 要刪除才能發版（G3 的既有規則）。
