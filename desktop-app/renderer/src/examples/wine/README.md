# Windows（wine）範例

32 位元 Windows 程式，在終端機（/run-terminal）用 `wine` 執行（Wine 10 的 wasm 移植；第一次執行會下載資產）。

```sh
cd /work/examples/wine
wine hello.exe          # 印出 hello from wine32，結束碼 7
echo hello > in.txt
wine fio.exe            # 讀 in.txt、寫 out.txt（檔案系統接終端機的虛擬檔案系統）
wine g0.exe             # 視窗程式（GUI 還在開發中，目前不能執行）
```

這些 `.exe` 是用 MinGW 編的（Linux 上）：

```sh
i686-w64-mingw32-gcc -Os -s hello.c -o hello.exe
i686-w64-mingw32-gcc -Os -s fio.c -o fio.exe
i686-w64-mingw32-gcc -Os -s -mwindows g0.c -o g0.exe
```

終端機裡的 clang 目前還不能直接產生 Windows 程式。
