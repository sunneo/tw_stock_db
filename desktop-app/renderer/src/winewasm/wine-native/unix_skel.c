/* M0：Unix 側最小骨架（wasm32，freestanding，無 libc）。
 * 只實作 M0 用到的兩個系統呼叫：NtWriteFile（stdout）與 NtTerminateProcess。
 * 由 pe_load.js 的系統呼叫陷阱（int 0x2e）呼叫；資料先由 JS 複製進 wbuf（與客體記憶體不共用，M0 的簡化）。
 * 編譯：clang --target=wasm32 -O1 -nostdlib -ffreestanding -c unix_skel.c（見 m0_run.js）。 */
#include <stdint.h>

#define STATUS_SUCCESS 0x00000000u
#define STATUS_INVALID_HANDLE 0xC0000008u
#define M0_STDOUT_HANDLE 0x1234u

__attribute__((import_module("env"), import_name("host_write")))
extern void host_write(const unsigned char *p, uint32_t n);
__attribute__((import_module("env"), import_name("host_exit")))
extern void host_exit(uint32_t code);

static unsigned char wbuf[65536];

/* JS 把客體的寫入資料複製到這裡再呼叫 nt_write_file */
uint32_t wbuf_ptr(void) { return (uint32_t)(uintptr_t)wbuf; }
uint32_t wbuf_len(void) { return sizeof wbuf; }

uint32_t nt_write_file(uint32_t handle, uint32_t len) {
  if (handle != M0_STDOUT_HANDLE) return STATUS_INVALID_HANDLE;
  if (len > sizeof wbuf) len = sizeof wbuf;
  host_write(wbuf, len);
  return STATUS_SUCCESS;
}

void nt_terminate_process(uint32_t code) { host_exit(code); }
