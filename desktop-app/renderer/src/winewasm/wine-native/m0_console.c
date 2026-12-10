/* M0 測試程式：只靠 ntdll 的 PE console 程式（i686，-nostdlib）。
 * stdout 的 handle 走原生 Wine 的路徑：PEB->ProcessParameters->StandardOutput（fs:0x30 → +0x10 → +0x1c）。
 * 編譯：i686-w64-mingw32-gcc -O1 -nostdlib -ffreestanding -Wl,-e,_start -o m0.exe m0_console.c libntdll_imp.a（見 m0_run.js）。 */
typedef long NTSTATUS;
__attribute__((dllimport, stdcall)) NTSTATUS NtWriteFile(void *, void *, void *, void *, void *, const void *, unsigned long, void *, void *);
__attribute__((dllimport, stdcall)) NTSTATUS NtTerminateProcess(void *, NTSTATUS);

static const char msg[] = "M0: hello from PE ntdll via the wasm unix side\n";
static unsigned char iosb[8];

static void *stdout_handle(void) {
  void *peb, *params;
  __asm__ volatile("movl %%fs:0x30, %0" : "=r"(peb));
  params = *(void **)((char *)peb + 0x10);
  return *(void **)((char *)params + 0x1c);
}

void start(void) {
  NtWriteFile(stdout_handle(), 0, 0, 0, iosb, msg, sizeof msg - 1, 0, 0);
  NtTerminateProcess((void *)-1, 0);
}
