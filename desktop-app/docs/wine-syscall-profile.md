# wine hello.exe 的 syscall 輪廓（WSL 原生基準）

來源：WSL 原生 `wine hello.exe`（預置 prefix `$HOME/native-prefix`），`strace -f -ttt -yy -s 256`，日誌 `~/strace_out/hello.strace`（371,837 行，exit 7，印出 `hello from wine32`）。只做了 hello 一份；wineboot、notepad 未追蹤。

## 1. syscall 次數（前 25）

| syscall | 次數 | 備註 |
|---|---|---|
| read | 59,088 | 多為 wineserver 讀 socket／檔案 |
| rt_sigprocmask | 51,892 | |
| write | 24,932 | 大量 4096 位元組寫入（登錄檔存檔） |
| epoll_wait | 17,370 | 多為 16 ms 逾時 |
| writev | 14,804 | |
| statx | 7,573 | |
| close | 6,275 | |
| mmap2 | 5,752 | |
| openat | 5,226 | |
| mprotect | 4,597 | |
| readlink | 4,557 | wine 逐段 realpath |
| pread64 | 1,253 | |
| recvmsg / sendmsg | 710 / 704 | 全部 SCM_RIGHTS（1408）或 SCM_CREDENTIALS（10） |
| fcntl64 | 662 | |
| getrusage | 602 | |
| futex | 593 | FUTEX_WAKE_PRIVATE 328、FUTEX_WAIT_PRIVATE 264 |
| dup | 315 | |
| sched_yield | 301 | |
| pselect6 | 300 | |

其餘（<300）包括 pipe2 171、getdents64 166、ioctl 151、epoll_ctl 145（ADD 71／DEL 71／MOD 3）、getxattr 115、clone 24／clone3 44、set_thread_area 76、rseq 58、sysinfo 16、symlink 8、socketpair 10、socket 10、connect 3、bind 3、accept 1、fdatasync 13 等。

## 2. 旗標與路徑

- **openat 熱點路徑**：`/home/user/native-prefix/dosdevices/c:/windows/system32`（62）、`.`（51）、`…/tzres.dll`（40）、`/sys/devices/system/cpu/online`（20）、`/etc/ld.so.cache`（14）、`/home/user/g2-glibc/lib/tls/…/libc.so.6`（各 12）、`/etc/localtime`、`/usr/share/locale/…`、`/usr/lib/locale/…`。
- **readlink**：`/home/user`、`/home`、`…/native-prefix`、`…/dosdevices`、`…/dosdevices/c:`（276，c: 是符號連結）、`…/drive_c`、`…/drive_c/windows`、`…/wine-install`、`…/lib/wine` 等，大部分回 EINVAL（不是連結）。
- **mmap2 旗標**（前 3）：`PROT_READ|PROT_WRITE` + `MAP_PRIVATE|MAP_FIXED`（2587）、`PROT_NONE` + `MAP_PRIVATE|MAP_ANONYMOUS|MAP_NORESERVE|MAP_FIXED_NOREPLACE`（1726）、`PROT_READ|PROT_WRITE` + `MAP_PRIVATE|MAP_FIXED|MAP_ANONYMOUS`（232）。另有 `PROT_*|PROT_EXEC` 組合。
- **mprotect**：`PROT_READ`（669）、`PROT_READ|PROT_WRITE`（595）、`PROT_READ|PROT_EXEC`（54）、`PROT_NONE`（44）。
- **ioctl 請求碼**：`VFAT_IOCTL_READDIR_BOTH`（77）、`FS_IOC32_GETFLAGS`（46）、`TCGETS`（21）、`SIOCGIFMTU`／`SIOCGIFHWADDR`／`SIOCGIFFLAGS`（各 2）、`SIOCGIWNAME`（1）。
- **futex**：`FUTEX_WAKE_PRIVATE`、`FUTEX_WAIT_PRIVATE`、`FUTEX_WAIT_BITSET|FUTEX_CLOCK_REALTIME`（1）。
- **epoll_ctl**：ADD/DEL/MOD（見上）。
- **clone 旗標**：`CLONE_CHILD_CLEARTID|CLONE_CHILD_SETTID|SIGCHLD`（wineserver fork）；clone3 44 次（glibc 會 fallback）。
- **socket**：`socketpair(AF_UNIX, SOCK_STREAM, 0)`（10）、`socket(AF_INET, SOCK_DGRAM, IPPROTO_IP)`（4，wine 探測網路介面）。
- **SCM_RIGHTS** 1408 次（fd 傳遞）；**SCM_CREDENTIALS** 10 次。

## 3. /proc、/dev、/sys

- `/proc`（33）、`/proc/self`（23）：wine 讀 `/proc/self/exe` 等。
- `/sys/devices/system/cpu/online`（20）、`/sys/devices/system/cpu/present`、`…/cpuN/topology/*`、`…/cache/index3/*`、`/sys/devices/system/node/node0/cpumap`：wine 讀 CPU 拓撲，失敗時會退回預設值。
- `/dev`：未見特殊裝置存取（只有 TCGETS 等 ioctl）。

## 4. 缺口（linux_abi.js 目前無分派 case，以 name 比對）

在原生 hello 中出現、但 linux_abi.js 沒有 `case SYS.<name>` 的 syscall：

- **完全沒有**（回 ENOSYS）：`arch_prctl`、`prctl`、`newfstatat`、`rseq`、`sysinfo`、`symlink`、`getxattr`、`fgetxattr`、`clone3`、`clock_getres_time64`。
- **名稱存在但分派未確認**：`_llseek`、`pread64`（字串只出現一次，需實際確認）。
- **socket 系列**（`socket`、`socketpair`、`bind`、`connect`、`accept`、`listen`、`getsockname`、`sendto`、`recv`、`sendmsg`、`recvmsg`、`setsockopt`、`shutdown`）：經 `socketcall` 多工實作，其中 socketpair／send／recv／sendto／recvfrom 有；其餘子命令需逐一確認。

本輪**未**完成：逐一確認 socketcall 子命令、ioctl 實作、/proc／/dev／/sys 的虛擬檔案（linux_abi 目前只有 /proc/self/exe）、以及語意差異（例如 readlink 回傳值、O_* 旗標）。這些要靠實際執行與對照才能定案。

## 5. 差異追蹤

尚未實作。下一步：把 linux_abi 的逐筆日誌（名稱、回傳值）與本檔的 strace 逐筆對齊，找出第一個分歧點。
