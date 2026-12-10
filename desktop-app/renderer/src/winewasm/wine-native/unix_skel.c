/* M1：Unix 側骨架（wasm32，freestanding，無 libc）。
 * PE 側（x86 客體）與這個模組共用同一塊線性記憶體（wasm 的 memory 由 JS 建立、匯入），
 * 所以客體指標就是 wasm 的位址，不再複製進 wbuf。
 * 只實作系統呼叫表中已接線的函式：NtWriteFile（stdout）與 NtTerminateProcess。
 * 編譯：clang --target=wasm32 -O1 -nostdlib -ffreestanding -c unix_skel.c；連結時 --import-memory（見 m0_run.js）。 */
#include <stdint.h>

#define STATUS_SUCCESS 0x00000000u
#define STATUS_INVALID_HANDLE 0xC0000008u
#define M0_STDOUT_HANDLE 0x1234u

__attribute__((import_module("env"), import_name("host_write")))
extern void host_write(const unsigned char *p, uint32_t n);
__attribute__((import_module("env"), import_name("host_exit")))
extern void host_exit(uint32_t code);

/* buf 是客體位址（== 共用線性記憶體的偏移）；呼叫端保證範圍有效（JS 端會檢查）。 */
uint32_t nt_write_file(uint32_t handle, uint32_t buf, uint32_t len) {
  if (handle != M0_STDOUT_HANDLE) return STATUS_INVALID_HANDLE;
  host_write((const unsigned char *)(uintptr_t)buf, len);
  return STATUS_SUCCESS;
}

void nt_terminate_process(uint32_t code) { host_exit(code); }
