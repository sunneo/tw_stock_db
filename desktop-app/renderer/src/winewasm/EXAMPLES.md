# 32 位元 Linux 小程式

intcalc、strproc、sort 是整數、字串與排序；filecat（印檔案）、filecopy（複製檔案）、mmapfill（記憶體配置）會讀寫檔案。

這幾支是 gcc 編出來的 i386 Linux 執行檔（靜態、不用 libc），終端機直接執行。原始碼在同一個資料夾。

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
./filecat readme.txt
./filecopy readme.txt copy.txt
./mmapfill
```

目前的限制：只支援檔案（open／read／write／lseek／stat）、記憶體（brk／mmap）、時間與少數資訊類的系統呼叫；程式讀得到的檔案是命令列引數指到的檔案，加上目前資料夾裡的一般檔案（單檔 8 MB、合計 32 MB 內）；用到 libc 的一般程式還跑不起來；Windows 的 .exe 還不支援；只能用 `<`、`>`、`>>`，不能接管線。
