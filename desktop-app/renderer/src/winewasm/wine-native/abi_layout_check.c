/* ABI 佈局守衛（abi_layout_test.js 使用）：
 * 同一份 C 以兩個編譯器編譯，各自輸出每個結構的 sizeof 與欄位 offsetof 為具名常數：
 *   - 參考（PE 側）：i686-w64-mingw32-gcc -m32 -S  → 組合語言中的 .long
 *   - 受測（Unix 側）：clang --target=wasm32 -S -emit-llvm → LLVM IR 中的 i32 常數
 * 兩邊不一致的項目即為 ABI 風險（例如 long long 在 i386 為 4 位元組對齊、wasm32 為 8）。
 * 名稱規則：abi_sz_<T> 為 sizeof；abi_of_<T>_<F> 為 offsetof。 */
#include <stddef.h>
#include <stdarg.h>
#include <winternl.h>
#include <winnt.h>
#include <windef.h>
#include <winbase.h>
#include <winuser.h>
#include <wine/server_protocol.h>

#define ABI_SZ(T)      const unsigned long abi_sz_##T = sizeof(T);
#define ABI_OF(T, F)   const unsigned long abi_of_##T##_##F = offsetof(T, F);
/* struct 標籤版本（名稱為標籤本身） */
#define ABI_SZS(X)     const unsigned long abi_sz_##X = sizeof(struct X);
#define ABI_OFS(X, F)  const unsigned long abi_of_##X##_##F = offsetof(struct X, F);

/* 自我測試（probe）：int 之後接 64 位元欄位。i386 的 offsetof(b) 為 4，wasm32 為 8。
 * abi_layout_test.js 要求兩側「必須不同」，證明守衛確實能抓到此類對齊差異（守衛本身不失效）。 */
struct abi_probe { int a; unsigned long long b; };
ABI_SZS(abi_probe)
ABI_OFS(abi_probe, b)

/* NT 公開結構 */
ABI_SZ(IO_STATUS_BLOCK)
ABI_OF(IO_STATUS_BLOCK, Information)
ABI_SZ(UNICODE_STRING)
ABI_OF(UNICODE_STRING, Length)
ABI_OF(UNICODE_STRING, MaximumLength)
ABI_OF(UNICODE_STRING, Buffer)
ABI_SZ(OBJECT_ATTRIBUTES)
ABI_OF(OBJECT_ATTRIBUTES, RootDirectory)
ABI_OF(OBJECT_ATTRIBUTES, ObjectName)
ABI_OF(OBJECT_ATTRIBUTES, Attributes)
ABI_OF(OBJECT_ATTRIBUTES, SecurityDescriptor)
ABI_SZ(FILE_BASIC_INFORMATION)
ABI_OF(FILE_BASIC_INFORMATION, FileAttributes)
ABI_SZ(FILE_STANDARD_INFORMATION)
ABI_OF(FILE_STANDARD_INFORMATION, AllocationSize)
ABI_OF(FILE_STANDARD_INFORMATION, EndOfFile)
ABI_OF(FILE_STANDARD_INFORMATION, NumberOfLinks)
ABI_SZ(FILE_POSITION_INFORMATION)
ABI_OF(FILE_POSITION_INFORMATION, CurrentByteOffset)
ABI_SZ(PROCESS_BASIC_INFORMATION)
ABI_OF(PROCESS_BASIC_INFORMATION, PebBaseAddress)
ABI_OF(PROCESS_BASIC_INFORMATION, UniqueProcessId)
ABI_SZ(THREAD_BASIC_INFORMATION)
ABI_OF(THREAD_BASIC_INFORMATION, TebBaseAddress)
ABI_OF(THREAD_BASIC_INFORMATION, ClientId)
ABI_SZ(CLIENT_ID)
ABI_OF(CLIENT_ID, UniqueThread)
ABI_SZ(LIST_ENTRY)
ABI_OF(LIST_ENTRY, Blink)
ABI_SZ(PEB)
ABI_OF(PEB, ImageBaseAddress)
ABI_OF(PEB, LdrData)
ABI_OF(PEB, ProcessParameters)
ABI_SZ(CONTEXT)
ABI_OF(CONTEXT, ContextFlags)
ABI_OF(CONTEXT, Edi)
ABI_OF(CONTEXT, Eip)
ABI_OF(CONTEXT, Esp)

/* 伺服端協定結構（server_protocol.h；PE 與 Unix 側共用同一份定義） */
ABI_SZS(request_header)
ABI_OFS(request_header, request_size)
ABI_SZS(reply_header)
ABI_OFS(reply_header, reply_size)
ABI_SZS(async_data)
ABI_OFS(async_data, iosb)
ABI_OFS(async_data, apc_context)
ABI_SZS(object_attributes)
ABI_OFS(object_attributes, name_len)
ABI_SZS(init_first_thread_request)
ABI_OFS(init_first_thread_request, reply_fd)
ABI_SZS(init_first_thread_reply)
ABI_OFS(init_first_thread_reply, server_start)
ABI_SZS(create_file_request)
ABI_OFS(create_file_request, options)
ABI_SZS(write_request)
ABI_OFS(write_request, pos)
ABI_SZS(terminate_process_request)
ABI_OFS(terminate_process_request, exit_code)
ABI_SZS(close_handle_request)
ABI_SZS(init_process_done_request)
ABI_OFS(init_process_done_request, ldt_copy)
