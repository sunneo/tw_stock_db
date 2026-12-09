#!/bin/sh
# G2 樣本：動態連結的 i386 程式（PT_INTERP＋libc.so，靠執行環境的 rootfs 提供）與 dlopen 用的 .so。
# 在 WSL（Ubuntu-22.04）執行：sh build-dyn.sh（於本目錄）。-no-pie 讓程式是 ET_EXEC，位址與靜態版一致（0x10000）。
cd "$(dirname "$0")" || exit 1
CFLAGS="-m32 -O2 -fno-pic -march=i686 -mno-sse -mno-mmx"
for p in hello mem_sort fileio dlo thr_basic; do
  gcc $CFLAGS -no-pie -Wl,-Ttext-segment=0x10000 -o "dyn_$p.elf" "$p.c" -ldl || exit 1
done
gcc $CFLAGS -shared -fPIC -o libplug.so libplug.c || exit 1
# G3-2 信號樣本（同樣是動態連結的 i386 程式）。sig_thread 另外需要 pthread。
for p in sig_basic sig_mask sig_fault sig_ill sig_altstack sig_alarm sig_thread sig_null sig_jitfault fork_pipe fork_status fork_sigchld fork_exec; do
  gcc $CFLAGS -no-pie -Wl,-Ttext-segment=0x10000 -o "dyn_$p.elf" "$p.c" -lpthread || exit 1
done
# G3-3 管道／socketpair／poll 樣本（同樣需要 pthread）
for p in io_pipe io_nonblock io_socketpair io_poll io_events io_unix posix_spawn; do
  gcc $CFLAGS -no-pie -Wl,-Ttext-segment=0x10000 -o "dyn_$p.elf" "$p.c" -lpthread || exit 1
done
