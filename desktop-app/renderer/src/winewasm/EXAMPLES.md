# 32 位元 Linux 小程式

這三支是 gcc 編出來的 i386 Linux 執行檔（靜態、不用 libc），終端機直接執行。原始碼在同一個資料夾。

自己在 Linux 編的話要把載入位址放低（gcc 預設的位址這裡載不進來）：

```sh
gcc -m32 -static -nostdlib -ffreestanding -O2 -fno-pic -march=i686 -mno-sse -mno-mmx -fno-stack-protector -fno-builtin -Wl,-Ttext-segment=0x10000 -o intcalc intcalc.c -lgcc
```

```sh
chmod +x intcalc strproc sort
./intcalc 1000
echo 'hello world' > in.txt
./strproc < in.txt
echo '5 3 9 1' > nums.txt
./sort < nums.txt > sorted.txt
echo $?
```

目前的限制：只支援 `read`、`write`、`exit`、`brk` 這幾個系統呼叫；用到 libc 的一般程式還跑不起來；Windows 的 .exe 還不支援；只能用 `<`、`>`、`>>`，不能接管線。
