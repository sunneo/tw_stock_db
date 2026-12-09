# HANDOFF：wasm 版類 Wine（worker 接續用）

## 1. 開頭提示

- ROLE: worker
- LEADER: local_337eeb55-a831-4a49-8048-957fb5255f3a
- THRESHOLD: 50%

接手前先讀本文件，再讀 `desktop-app/docs/PLAN.wasm-wine.md`（§G3、§G4 最新狀態）。不要重做已完成的里程碑。

## 2. 概覽

專案：在瀏覽器（wasm）中跑真正的 Wine，目標是能執行 Windows exe（PE32，之後 64 位元），並有自己掌控的 Wine runtime。

Commit 紀錄（branch `desktop-app`）：

- G1–G2：x86→wasm 的 JIT 與解譯器、Linux i386 ABI 模擬（細節見 PLAN）。
- G3：執行緒、信號、管道與 socket、fork／exec。最後批次 `c3af60c50`（G3 設計文件）；已驗收，已推送並發版 **v681**（desktop-app `c3af60c5`）。
- G4 第一個里程碑：`ff94b1d33`（自編 Wine 10.0 純 32 位元，WSL 原生跑通 PE32 hello）。
- G4 步驟 2：`818b5d1a2`（wine 連結到我們的 glibc 2.35，hello 在我們的 runtime 上跑）。

**本機未 push 的 commit：** `ff94b1d33`、`818b5d1a2`。兩者都只在本機 `desktop-app`，需要由 leader 決定推送與發版。工作區中其他未提交檔案（`features/FEATURES.md`、`judge-core.js`、`video-report-*.js`、`../Floating-AI-Assitant-Chrome-Extension/`）不屬於本工作，不要納入 commit。

已完成的驗證：

- 自編 Wine 10.0（`wine-build/build-wine32.sh`）在 WSL ext4 建置成功，安裝樹 731 MB（WSL `$HOME/wine-install`，副本 `ai-temp/wine-install`，不進 repo）。
- PE32 hello（mingw 編）經自編 wine 印出 `hello from wine32`。
- 連結後 `libc.so.6` 解析到 `$HOME/g2-glibc/lib`（我們的 glibc 2.35）。

## 3. 待辦（依序）

1. **【已解決，2026-12-09，worker 重測】退出碼並沒有遺失，是測試腳本的假象。** 自編 wine 的實際行為：`hello.exe`（main 回 7）→ 退出碼 7；`cmd /c "exit 5"` → 5；mingw 的 `ExitProcess(5)` 測試 exe → 5；`main` 回 7 的 exe → 7；多次重跑一致。原因：凡是「`wine ...; echo $?`」或 `sh` 腳本最後一行是 `echo`，`$?` 取到的是 echo 的 0。正確的取法：`wine ...` 放在腳本最後一行，或在同一行 `wine ...; rc=$?; echo rc=$rc`（不要把 echo 放在 wine 之後而拿外層 `$?`）。relay 也顯示 `msvcrt.exit(7)` → `ExitProcess(7)` 正確。下方舊的觀察（strace 的 exit_group(0)、relay 缺 NtTerminateProcess）作廢，不要再依它追查。里程碑 3 以這個結論為準。
   - 舊紀錄（保留以便對照，已作廢）：現象：`hello.exe` main 回 7，`wine` 回 0；`cmd /c "exit 5"` 也回 0。已知：`WINEDEBUG=+relay` 顯示 `msvcrt.exit(7)` → `KERNEL32.ExitProcess(7)` 確實呼叫，但之後沒有帶 7 的 `NtTerminateProcess`；Unix 側最後的 `exit_group(0)` 來自執行 hello 的行程（strace）。ntdll 的 `abort_process`／`exit_process` 會保留非零值（`get_unix_exit_code`）。下一步：在 WSL 原生用 `WINEDEBUG=+relay,+process` 對照，確認 `ExitProcess` 之後 `RtlExitUserProcess`／`NtTerminateProcess` 實際傳入的值，找出在哪一層被改成 0。
2. **【達成，2026-12-09，commit `e4887bd3c`】里程碑 3：wineserver 在我們的 linux_abi 上起來並接受連線。** 驗證：`node renderer/src/winewasm/samples/wsconnect/run_wsconnect.js <快照目錄>`（launcher fork 出靜態 wineserver -f，client 掃 `/tmp/.wine-0/server-*/socket` 後 connect 成功，結束碼 0，輸出 `wsconnect: PASS`）。快照目錄需含 `home/user/{launcher,client,wineserver-static}`、`home/user/wine-install/share/wine/nls/*.nls`、`home/user/wineprefix/{system.reg,user.reg,userdef.reg}`（不進 repo）。本里程碑的細節與缺口已全部補完，下面的盤點保留作為紀錄。下一步是里程碑 4（wine 在 linux_abi 上跑 hello）。
   - **進度（2026-12-09 worker）：** (a) 已做：靜態化 wineserver（`renderer/src/winewasm/wine-build/link-wineserver-static.sh`，產物 WSL `$HOME/wineserver-static`，靜態 ELF32 非 PIE）。WSL 原生常駐、`WINESERVER=… wine hello.exe` 正確（rc 7）。(b) 已盤點 wineserver 的系統呼叫（`strace -f` 整棵行程樹，原始 log 在 WSL `$HOME/exitprobe/ws_strace.txt`）。linux_abi 的 socketcall 子呼叫（socket、bind、connect、listen、accept、sendmsg、recvmsg、setsockopt、shutdown）、pipe2、epoll_ctl／epoll_wait、futex、clone（執行緒）、execve 已在 G3 實作，**不用再補**。(c) **仍缺（需補，依 wineserver 會用到的程度排序）：** statx 383、faccessat2 439、unlink 10、rename 38、chmod 15、mkdir 39、chdir 12、fchdir 133、umask 60、ftruncate64 194、pwrite64 181、fstatfs64 269、getrandom 355、ugetrlimit 191、sched_setaffinity 241、sched_getaffinity 242、rseq 386、setsid 66、_llseek 140、epoll_create 254、getrusage 77。另需確認：wineserver 以 `clone(CLONE_CHILD_CLEARTID|CLONE_CHILD_SETTID|SIGCHLD)`（fork 語意，無 CLONE_VM）建子行程，linux_abi 的 `doClone` 目前只支援執行緒，這是 G3-4 的 fork；要先確認 fork 路徑能跑。(d) 下一步：把 `ws_strace` 的缺口依序補進 `linux_abi.js` 的 `SYS` 表與 switch，每補一批就用 `wineserver-static` 的客體版跑一次，直到 `wineserver -f` 常駐並接受 socket 連線。
   - 原本的需求仍有效：wineprefix 預先建好放進客體檔案系統；共享記憶體（或替代）。
3. **里程碑 4：wine 在我們的 ABI 上跑 hello。【進行中，卡在動態 PIE 的載入，2026-12-09】**
   - 現況：自編 wine（`bin/wine`，動態、PIE，interp＝`/home/user/g2-glibc/lib/ld-linux.so.2`）在 linux_abi 上 brk 一次後就 SIGSEGV（eip 0x41dbf0、addr 0x34）。
   - 隔離實驗：**最小 PIE 動態 hello**（`pie_hello`，只有 puts）同樣在 ld.so 崩潰（同一 eip、同一 addr）。**ET_EXEC 的動態樣本（samples_glibc_dyn_test）正常**，所以問題是 linux_abi 對 **ET_DYN 主程式**的處理，不是 wine 本身。
   - 已排除：`AT_PHDR`（0x34，PT_LOAD 從 vaddr 0 起，計算正確）；直譯器的載入位址 0x400000。崩潰點是 ld.so 的 dynamic 段掃描迴圈（`mov (%eax),%ecx`，ld.so 內部偏移 0x1dbf0）。
   - 下一步（按順序）：(a) 查 ld.so 在 0x1dbf0 的迴圈是讀哪個指標（往前看 disassembly，找 `l_ld`／`_DYNAMIC` 的來源）；候選：PT_DYNAMIC 位址、`_DYNAMIC` 的 GOT 重定位，或 auxv 缺項（AT_RANDOM 25 目前沒給，但 ET_EXEC 樣本也沒給，需比較）；(b) 修好後跑 `pie_hello`，再跑 wine。
   - 探針（scratchpad，不進 repo）：`scratchpad/wine_probe.js`（環境變數 `BIN=/home/user/pie_hello` 或預設 wine；需 `MSYS_NO_PATHCONV=1`）；快照 `scratchpad/guest_wine/`（由 `make_wine_snapshot.sh` 產生，含 g2-glibc、wine 本體、ntdll 與 kernel32／kernelbase／msvcrt 的 PE、hello.exe、nls、wineprefix 最小集）。
   - 旁注（待查，與 hello 無關）：WSL 原生 `pie_hello`（main 回 3）用系統 libc 與 g2-glibc 的 $? 都是 0。mingw 的 exe 退出碼是正確的，所以這個疑點限於 Linux 的 PIE 小程式，需要另外查，不要當成 wine 的退出碼問題。
4. **G5：GUI**（之後才做）。

每個里程碑完成都回報 leader：結果在前，最後一行 `WALLS:`。

## 4. 工作風格

- 繁體中文回報；結果在前；最後一行 `WALLS:`。
- 不 push。commit 只加自己改的檔案（`git add -- <路徑>`），不 stash、不 reset、不切分支。
- 不安裝、不下載任何東西。缺套件時把套件名稱列給 leader，由使用者決定。
- WSL ext4 建置，不在 `/mnt/*` 建置。
- 每個可驗證進展就 commit。
- 不動 CRLF 檔案的換行。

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

- **glibc 連結失敗在 drvfs（/mnt）上：** 必須在 WSL ext4（`$HOME`）建置與放 runtime。`g2-glibc` 已在 `$HOME/g2-glibc/lib`。
- **WSL 會殺背景程序：** WSL 呼叫結束時 make 會收到 SIGHUP，detached 的 `setsid nohup` 也會在呼叫結束後消失。長建置要前景分段，每段 < 10 分鐘，make 是增量建置，可續跑。
- **`relink-wine-glibc.sh` 用法：** `G2_LIB=/mnt/c/.../ai-temp/g2-rootfs/lib WINE_BUILD=$HOME/wine-build/build32 sh wine-build/relink-wine-glibc.sh`，之後 `make install`。它只重連 `loader/wine`、`loader/wine-preloader`、`server/wineserver`。不能用外部 `ld-linux` 直接跑 wine（會 `could not exec the wine loader`）。
- **測試指令：** `MSYS_NO_PATHCONV=1 timeout N wsl -d Ubuntu-22.04 -- sh <script>`；腳本用檔案（`sh /mnt/c/.../x.sh`），不要在 `sh -c` 字串裡寫 `$var`。
- **hello 驗證：** `export WINEPREFIX=$HOME/wineprefix WINEDEBUG=-all; $HOME/wine-install/bin/wine hello.exe`，應印出 `hello from wine32`。
- **既有回歸：** 13 個測試套件 `scratchpad/regress.sh` 必須全部 exit 0（見 PLAN 與 G3 段）。
- **CRLF 檔案不要動換行；** git 的 CRLF 警告無害。
- **samples/files 測試暫存檔：** 要刪除才能發版（G3 的既有規則）。
- Git 身分與 attribution：commit 訊息結尾加 `Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>`。
