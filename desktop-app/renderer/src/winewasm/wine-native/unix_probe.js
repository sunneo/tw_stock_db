// M1 批次 B2：用真實的 i386 glibc 標頭當 sysroot，量測「真實 Wine unix 檔案」以 yowasp-clang 編成 wasm32 的缺口（只做語法檢查，不連結）。
// 來源：
//   - Wine 10.0 原始碼樹（WSL：wine-full/wine-10.0）
//   - i386 glibc 2.35 的 usr/include（WSL：glibc32-build/install/usr/include）：與原生編譯時的 libc 宣告相同（經驗對齊）
//   - 核心標頭 linux/、asm/：WSL 主機的 /usr/include（glibc32 install 內沒有；asm 取 x86_64 版，見 PLAN §14）
// 不自造標頭（B1 的空標頭已移除）：缺的標頭直接報錯。
// 用法：node unix_probe.js [檔名...]    （預設：dlls/ntdll/unix 內所有 .c）
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const HERE = __dirname;
const REPO = path.resolve(HERE, '..', '..', '..', '..', '..');
const BUNDLE = process.env.YOWASP_BUNDLE || path.join(REPO, 'ai-temp/clang-toolchain/yowasp-clang/x/package/gen/bundle.js');
const WSL = '//wsl.localhost/Ubuntu-22.04';
const WINE = process.env.WINE_SRC || WSL + '/home/user/wine-full/wine-10.0';
const GLIBC_INC = process.env.GLIBC_INC || WSL + '/home/user/glibc32-build/install/usr/include';
// 核心 UAPI 標頭：WSL 內的 Linux 6.18.18 原始碼樹（uapi 版，依 __i386__ 取 i386 變體；不需安裝任何東西）
const KERNEL_TREE = process.env.KERNEL_TREE || WSL + '/home/user/repo_auto1.ipccli.bakdir/openbmc-meta-intel/local-sources/linux-aspeed';
// linux/：取主機的 /usr/include/linux（與本機原生編譯所用的同一組，見 PLAN §15；6.18 的 uapi 會引入 linux/compiler.h，主機版沒有）
const KERNEL_LINUX = process.env.KERNEL_LINUX || WSL + '/usr/include/linux';
const KERNEL_ASM = process.env.KERNEL_ASM || KERNEL_TREE + '/arch/x86/include/uapi/asm';
const KERNEL_ASM_GENERIC = process.env.KERNEL_ASM_GENERIC || KERNEL_TREE + '/include/uapi/asm-generic';
// Linux i386 建置的 Wine 建置目錄（WSL：wine-build/build32，已編出 dlls/ntdll/unix/*.o）：config.h 與生成標頭的來源
const BUILD_INC = process.env.BUILD_INC || WSL + '/home/user/wine-build/build32/include';

// 不編的檔：硬體／架構專屬（signal_* 由 wasm 墊片取代，見 PLAN），以及與本路徑無關的硬體驅動
const SKIP = new Set(['signal_arm.c', 'signal_arm64.c', 'signal_i386.c', 'signal_x86_64.c', 'tape.c', 'serial.c', 'cdrom.c']);

// 虛擬檔案表是巢狀物件（yowasp 的 directoryFromTree）：把 "a/b/c.h" 放成 {a:{b:{"c.h":buf}}}
function setPath(tree, rel, buf) {
  const parts = rel.split('/');
  let node = tree;
  for (const p of parts.slice(0, -1)) { if (!node[p]) node[p] = {}; node = node[p]; }
  node[parts[parts.length - 1]] = buf;
}
// 內嵌組合語言與 x86 專屬屬性的「替代」：只在放進虛擬 FS 時改寫，磁碟上的原始檔不動；每一筆都記入報告（見 PLAN §14）
// 格式：{ match: 檔名結尾, from: 原文（字串，必須出現且只出現一次）, to: 替代, why: 理由 }
const PATCHES = [
  ...(process.env.DBGMAP ? [
    { match: 'ntdll/unix/virtual.c', from: '    unsigned int flags = MAP_FIXED | ((vprot & VPROT_WRITECOPY) ? MAP_PRIVATE : MAP_SHARED);',
      to: '    unsigned int flags = MAP_FIXED | ((vprot & VPROT_WRITECOPY) ? MAP_PRIVATE : MAP_SHARED);\n    fprintf( (FILE *)2, "DBGMAP mfv fd=%d flags=%x size=%lx off=%llx\\n", fd, flags, (unsigned long)size, (unsigned long long)offset );',
      why: 'DBGMAP 診斷' },
  ] : []),
  // DBGRED=1（診斷用，不進正式建置）：伺服端 set_window_pos／redraw_window 印出子視窗的矩形與暴露區
  ...(process.env.DBGRED ? [
    { match: 'server/window.c', from: '    if (exposed_rgn)\n        redraw_window( win, exposed_rgn, 1, RDW_INVALIDATE | RDW_ERASE | RDW_FRAME | RDW_ALLCHILDREN );',
      to: '    { struct rectangle ee = {0,0,0,0}; if (exposed_rgn) get_region_extents( exposed_rgn, &ee );\n      fprintf( (FILE *)2, "DBGRED setpos win=%x exposed=%d ext=(%d,%d,%d,%d) wr=(%d,%d,%d,%d) cr=(%d,%d,%d,%d) vr=(%d,%d,%d,%d) fc=%d cc=%d\\n", (unsigned)win->handle, exposed_rgn != NULL, ee.left, ee.top, ee.right, ee.bottom, win->window_rect.left, win->window_rect.top, win->window_rect.right, win->window_rect.bottom, win->client_rect.left, win->client_rect.top, win->client_rect.right, win->client_rect.bottom, win->visible_rect.left, win->visible_rect.top, win->visible_rect.right, win->visible_rect.bottom, frame_changed, client_changed ); }\n    if (exposed_rgn)\n        redraw_window( win, exposed_rgn, 1, RDW_INVALIDATE | RDW_ERASE | RDW_FRAME | RDW_ALLCHILDREN );',
      why: 'DBGRED 診斷' },
    { match: 'server/window.c', from: '            if (rect_in_region( child_rgn, &child->window_rect ))\n            {',
      to: '            { struct rectangle ce = {0,0,0,0}; get_region_extents( child_rgn, &ce );\n              fprintf( (FILE *)2, "DBGRED redraw win=%x flags=%x child=%x vis=%d crgn=(%d,%d,%d,%d) cwr=(%d,%d,%d,%d) in=%d\\n", (unsigned)win->handle, flags, (unsigned)child->handle, (child->style & WS_VISIBLE) != 0, ce.left, ce.top, ce.right, ce.bottom, child->window_rect.left, child->window_rect.top, child->window_rect.right, child->window_rect.bottom, rect_in_region( child_rgn, &child->window_rect ) ); }\n            if (rect_in_region( child_rgn, &child->window_rect ))\n            {',
      why: 'DBGRED 診斷' },
  ] : []),
  // 伺服端自己建桌面視窗需要本行程已登記桌面視窗類別（#32769）。原生由 explorer 行程登記；這裡在 get_desktop_window 前先登記（register_desktop_class 改成只做一次）
  { match: 'win32u/class.c', from: 'void register_desktop_class(void)\n{\n', to: 'void register_desktop_class(void)\n{\n    static BOOL done;\n    if (done) return;\n    done = TRUE;\n', why: 'wasm：get_desktop_window 提早登記桌面類別，init_user 之後不再重複登記' },
  // win32u：第一次用到桌面時原生會另外啟動 explorer.exe /desktop（NtCreateUserProcess）。wasm 沒有行程，改成請伺服端自己建桌面視窗（與「服務視窗站」相同的路徑：force＝1）
  // 登錄不寫回前綴：wasm 的前綴是唯讀的快照（網頁版是記憶體檔案系統），宿主推進計時器時不能讓定期存檔改掉開發用的前綴檔
  { match: 'server/registry.c', from: 'static void periodic_save( void *arg )\n{\n    int i;\n', to: 'static void periodic_save( void *arg )\n{\n    save_timeout_user = NULL; set_periodic_save_timer(); return;\n    {\n    int i;\n', why: 'wasm 登錄不定期存檔' },
  { match: 'server/registry.c', from: '    if (fchdir( server_dir_fd ) == -1) fatal_error( "chdir to server dir: %s\\n", strerror( errno ));\n    set_periodic_save_timer();\n}', to: '    if (fchdir( server_dir_fd ) == -1) fatal_error( "chdir to server dir: %s\\n", strerror( errno ));\n    set_periodic_save_timer();\n    }\n}', why: 'wasm 登錄不定期存檔（補括號）' },
  // 伺服端的計時器：get_next_timeout 原為 fd.c 的 static，主迴圈（epoll_wait）才會呼叫；宿主在客體的 read 等不到回覆時代為「推進時間」（wsrv_entry.c 的 wsrv_poll）
  { match: 'server/fd.c', from: 'static int get_next_timeout(void);', to: 'int get_next_timeout(void);', why: 'wsrv_poll 要呼叫' },
  { match: 'server/fd.c', from: 'static int get_next_timeout(void)\n{', to: 'int get_next_timeout(void)\n{', why: 'wsrv_poll 要呼叫' },
  // win32u：使用者驅動改用 wasmdrv.c（記憶體 DIB 視窗表面＋宿主畫布），不經登錄值 GraphicsDriver／NtUserLoadDriver 回呼
  { match: 'win32u/driver.c', from: 'static BOOL load_desktop_driver( HWND hwnd )\n{\n', to: 'extern BOOL wasmdrv_init(void);\nstatic BOOL load_desktop_driver( HWND hwnd )\n{\n    if (wasmdrv_init()) return TRUE;\n', why: 'wasm 使用者驅動' },
  { match: 'win32u/winstation.c', from: '    else\n        is_service = FALSE;\n\n    SERVER_START_REQ( get_desktop_window )', to: '    else\n        is_service = TRUE;   /* wasm：不啟動 explorer.exe，由伺服端建桌面視窗 */\n\n    SERVER_START_REQ( get_desktop_window )', why: 'wasm 沒有行程可啟動 explorer.exe；force＝1 讓伺服端自己建立桌面視窗' },
  // 內建 PE dll 的 Unix 側（unixlib）：wasm 沒有 dlopen。靜態連進來的 win32u 直接提供它的 __wine_unix_call_funcs（unix_path 以 win32u.so 結尾者）
  { match: 'wine/unix/virtual.c', from: '        if (builtin->unix_path && !builtin->unix_handle)\n        {\n            builtin->unix_handle = dlopen( builtin->unix_path, RTLD_NOW );',
    to: '        { size_t pl = builtin->unix_path ? strlen( builtin->unix_path ) : 0;\n          if (!wow && pl >= 9 && !strcmp( builtin->unix_path + pl - 9, "win32u.so" )) { *funcs = __wine_unix_call_funcs; status = STATUS_SUCCESS; break; } }\n        if (builtin->unix_path && !builtin->unix_handle)\n        {\n            builtin->unix_handle = dlopen( builtin->unix_path, RTLD_NOW );',
    why: 'wasm 沒有 dlopen；win32u 的 Unix 側是靜態連進 unix_min.wasm 的（符號 __wine_unix_call_funcs）' },
  { match: 'include/winnt.h', from: '__asm__ __volatile__( "rep; nop" : : : "memory" );', to: '__asm__ __volatile__( "" : : : "memory" ); /* wasm32 無 pause 指令 */', why: 'YieldProcessor 的 x86 pause（rep; nop）在 wasm32 無法編；改為純記憶體屏障' },
  // win32u／dibdrv：x86 內嵌組合語言（rep stos／movs 等）在 wasm32 無法編；全部改走檔案內已有的純 C 分支（#else）
  { match: 'dibdrv/primitives.c', all: true, from: '#if defined(__GNUC__) && (defined(__i386__) || defined(__x86_64__))', to: '#if 0 /* wasm32：無 x86 內嵌組合語言 */', why: 'wasm32 無 x86 內嵌組合語言（rep stos 等）；走原本的 C 迴圈' },
  { match: 'bits/pthreadtypes-arch.h', from: '# define __cleanup_fct_attribute __attribute__ ((__regparm__ (1)))', to: '# define __cleanup_fct_attribute',
    why: 'glibc 以 #ifndef __x86_64__ 啟用 regparm（x86 專屬屬性）；wasm32 不支援，改為空定義（清理函式的呼叫慣例只影響 x86 寄存器傳參）' },
  { match: 'wine/unix/system.c', from: '__asm__ __volatile__( "fxsave %0" : "=m" (*state) : "m" (*state) );', to: '/* fxsave 已替代：緩衝區已清零，MxCsr_Mask 為 0，結果等同「不支援 DAZ」 */',
    why: 'have_sse_daz_mode 以 fxsave 讀 x86 的 MxCsr_Mask（主機 CPU 特性）；wasm32 沒有 x86 寄存器，替代為零值（不支援 DAZ），是保守結果' },
  // CPUID 三個 x86 組合語言函式（__ASM_GLOBAL_FUNC，328–393 行）：整段替代為「無 CPU 特性」的 C 版本。
  // 結果：have_cpuid() 回 0，檢測流程在 448 行早退（與「沒有 cpuid 指令」的老 CPU 相同路徑）。
  { match: 'wine/unix/system.c', lines: [328, 393], check: /^extern void do_cpuid/, to: [
    'extern void do_cpuid( unsigned int ax, unsigned int cx, unsigned int *p )   /* wasm32 替代：不執行 cpuid */',
    '{ (void)ax; (void)cx; p[0] = p[1] = p[2] = p[3] = 0; }',
    'extern UINT64 do_xgetbv( unsigned int cx )   /* wasm32 替代：不執行 xgetbv */',
    '{ (void)cx; return 0; }',
    'static int have_cpuid(void)   /* wasm32 替代：回 0 */',
    '{ return 0; }',
  ].join('\n'), why: 'do_cpuid／do_xgetbv／have_cpuid 為 x86 組合語言（cpuid、xgetbv）；wasm32 不能執行，替代為「無特性」，對應 Wine 在沒有 cpuid 的 CPU 上的早退路徑' },
  { match: 'wine/include/winnt.h', from: 'for (;;) __asm__ __volatile__( "int $0x29" :: "c" ((ULONG_PTR)code) : "memory" );', to: 'for (;;) __builtin_trap();',
    why: '__fastfail 的 int $0x29 內嵌組合語言（x86 專屬）；替代為陷阱（行程終止），對應 Wine 的 fastfail 語意（不返回）' },
  // [wasm 過渡，PLAN §18，須於 M2 前改為 NtCreateSection＋NtMapViewOfSection(SEC_IMAGE)]：
  // 把已存在於共用記憶體中的區段（ntdll、exe、堆疊、TEB／PEB 等）登錄為 view 樹的 view，不重新映射、不清零內容。
  // 與 create_view 相同的 view 樹操作（alloc_view／set_page_vprot／register_view），略過 alloc_pages_vprot。
  { match: 'wine/unix/virtual.c', from: 'static BOOL set_vprot( struct file_view *view, void *base, size_t size, BYTE vprot )', to: [
    '/* wasm 過渡：登錄既有區段為 view（見 PLAN §18）；不映射、不清零 */',
    'static void *alloc_virtual_heap( SIZE_T size );   /* 定義於下方（virtual_init 用）；此處前置宣告 */',
    'NTSTATUS virtual_adopt_guest_view( void *base, size_t size, unsigned int vprot )',
    '{',
    '    struct file_view *view;',
    '    static BOOL tree_ready;',
    '    if (!tree_ready) {',
    '        /* 模擬器不呼叫 virtual_init：與 virtual_init 相同地配置 view 區塊（view 區、自由範圍、32 位元 pages_vprot 平坦表），',
    '           全部在配置區（ALLOC_BASE..ARENA_END）內；pages_vprot 未配置時 set_page_vprot 會寫到空指標（原先的缺陷） */',
    '        size_t hsz;',
    '        address_space_start = (void *)0x00400000;   /* EXE_IMAGE_BASE：主程式區起點（exe 偏好基址 0x400000） */',
    '        user_space_limit = (void *)0x7ffe0000;       /* KUSER_SHARED_DATA（0x7ffe0000）之下；wasm 記憶體 0x80400000，見 m0_run.js MEM_BYTES */',
    '        host_addr_space_limit = (void *)0x7ffe0000;',
    '        mmap_add_reserved_area( (void *)0x00400000, 0x00c00000 );   /* 主程式區 0x400000..0x1000000 */',
    '        mmap_add_reserved_area( (void *)0x01400000, 0x00bd0000 );',
    '        mmap_add_reserved_area( (void *)0x10000000, 0x10000000 );   /* 內建 dll 的偏好基址 0x10000000（原生先試偏好基址；位於區外會得 STATUS_IMAGE_NOT_AT_BASE 而重定位，與原生軌跡不符） */',
    '        mmap_add_reserved_area( (void *)0x20000000, 0x40000000 );   /* native DLL base area (diabloui 0x20000000, smackw32 0x21500000, HANDOFF 2.123): free_ranges must cover it or register_view corrupts free ranges -> virtual.c:1416 assert */',
    '        mmap_add_reserved_area( (void *)0x60000000, 0x1c000000 );   /* DLL 映射區：伺服端 init_memory 的 free_map_addr(0x60000000, 0x1c000000)（get_image_map_address 由此配置） */',
    '        mmap_add_reserved_area( (void *)0x7c000000, 0x03fe0000 );   /* 最高的保留區：alloc_virtual_heap 取最高保留區的頂端放 view 區塊與 pages_vprot（原生也在 DLL 映射區之上）；不列入自由範圍 */',
    '        hsz = 2 * view_block_size + (1U << (32 - page_shift));',
    '        view_block_start = alloc_virtual_heap( hsz );',
    '        assert( view_block_start != MAP_FAILED );',
    '        view_block_end = view_block_start + view_block_size / sizeof(*view_block_start);',
    '        free_ranges = (void *)((char *)view_block_start + view_block_size);',
    '        pages_vprot = (void *)((char *)view_block_start + 2 * view_block_size);',
    '        wine_rb_init( &views_tree, compare_view );',
    '        free_ranges[0].base = (void *)0x00400000;   /* 主程式區（至 NTDLL_BASE 0x01000000） */',
    '        free_ranges[0].end = (void *)0x01000000;',
    '        free_ranges[1].base = (void *)0x01400000;   /* 配置區 */',
    '        free_ranges[1].end = (void *)0x01FD0000;',
    '        free_ranges[2].base = (void *)0x10000000;   /* 偏好基址 0x10000000 區 */',
    '        free_ranges[2].end = (void *)0x20000000;',
    '        free_ranges[3].base = (void *)0x20000000;   /* native DLL base area (HANDOFF 2.123) */',
    '        free_ranges[3].end = (void *)0x60000000;',
    '        free_ranges[4].base = (void *)0x60000000;   /* DLL 映射區（與伺服端 map_addr 範圍相同） */',
    '        free_ranges[4].end = (void *)0x7c000000;',
    '        free_ranges_end = free_ranges + 5;',
    '        tree_ready = TRUE;',
    '    }',
    '    if ((UINT_PTR)base & page_mask || size & page_mask) return STATUS_INVALID_PARAMETER;',
    '    if (find_view_range( base, size )) return STATUS_CONFLICTING_ADDRESSES;',
    '    if (!(view = alloc_view())) return STATUS_NO_MEMORY;',
    '    view->base    = base;',
    '    view->size    = size;',
    '    view->protect = vprot;',
    '    set_page_vprot( base, size, vprot );',
    '    register_view( view );',
    '    return STATUS_SUCCESS;',
    '}',
    '',
    'static BOOL set_vprot( struct file_view *view, void *base, size_t size, BYTE vprot )',
  ].join('\n'), why: 'M1 過渡：模擬器把映像與堆疊等直接放在共用記憶體；Unix 側 virtual.c 的 view 樹需知道它們（NtQueryVirtualMemory 的 AllocationBase）。正途是 NtCreateSection＋NtMapViewOfSection(SEC_IMAGE)，見 PLAN §18' },
  // 映像／堆疊等 adopt 的區域必須自自由範圍移除：原生 register_view 只在位於保留區時才更新自由範圍，
  // 模擬器未建立保留區，導致配置器把已占用的位址再分配（NtFsControlFile 之後 NLS 映射時觸發 virtual.c:1610 斷言）
  { match: 'wine/unix/virtual.c', from: '    register_view( view );\n    return STATUS_SUCCESS;', to: [
    '    wine_rb_put( &views_tree, view->base, &view->entry );',
    '    if ((char *)view->base + view->size > (char *)0x01400000 && (char *)view->base < (char *)0x01FD0000)',
    '        free_ranges_insert_view( view );   /* 與配置區（ALLOC_BASE..ARENA_END）重疊者才自自由範圍扣除；映像區位於其下 */',
    '    return STATUS_SUCCESS;'].join('\n'),
    why: 'M2 過渡：與配置區重疊的 adopt view 必須佔用自由範圍，否則後續 NtMapViewOfSection 會選到已占用位址。' },
  // 模擬器的配置區：自由範圍限定於 wasm 線性記憶體中的 mmap 區（ALLOC_BASE..ARENA_END，見 m0_run.js），
  // 不得分配到 unix 模組的資料段（0x80000 起）或客體映像區。
  { match: 'wine/unix/virtual.c', from: '    free_ranges[0].base = (void *)0;\n    free_ranges[0].end = (void *)~0;\n    free_ranges_end = free_ranges + 1;', to: [
    '    /* 兩段：主程式區 0x00400000..0x01000000（exe 的偏好基址 0x400000；ntdll 在其後 0x01000000，由 adopt 登記）與配置區 */',
    '    free_ranges[0].base = (void *)0x00400000;   /* EXE_IMAGE_BASE */',
    '    free_ranges[0].end = (void *)0x01000000;    /* NTDLL_BASE */',
    '    free_ranges[1].base = (void *)0x01400000;   /* ALLOC_BASE */',
    '    free_ranges[1].end = (void *)0x01FD0000;    /* ARENA_END（須低於 cacheBase） */',
    '    free_ranges_end = free_ranges + 2;',
    '    mmap_add_reserved_area( (void *)0x00400000, 0x00c00000 );   /* 保留區：主程式區 */',
    '    mmap_add_reserved_area( (void *)0x01400000, 0x00bd0000 );   /* 保留區：使配置區內的 view 增刪時同步自由範圍 */'].join('\n'),
    why: 'M2 過渡：配置器只使用 wasm 記憶體內的 mmap 區；取代原生以保留區推導的全位址空間。' },
  // 前綴「已啟動」狀態：原生 wineboot 事先建立的 NLS 區段（\NLS\NlsSection*，OBJ_PERMANENT）。原生行程只是 open_mapping 它們；
  // 模擬器的伺服端是全新的，沒有 wineboot，由宿主在啟動時呼叫 wasm_prepare_nls 建立（內容與 NtGetNlsSectionPtr 的建立分支相同，但不映射）。
  { match: 'wine/unix/env.c', from: 'NTSTATUS WINAPI NtGetNlsSectionPtr( ULONG type, ULONG id, void *unknown, void **ptr, SIZE_T *size )\n', to: [
    'NTSTATUS wasm_prepare_nls( ULONG type, ULONG id )',
    '{',
    '    static const WCHAR sortdirW[] = {\'\\\\\',\'?\',\'?\',\'\\\\\',\'C\',\':\',\'\\\\\',\'w\',\'i\',\'n\',\'d\',\'o\',\'w\',\'s\',\'\\\\\',',
    '                                     \'g\',\'l\',\'o\',\'b\',\'a\',\'l\',\'i\',\'z\',\'a\',\'t\',\'i\',\'o\',\'n\',\'\\\\\',',
    '                                     \'s\',\'o\',\'r\',\'t\',\'i\',\'n\',\'g\',\'\\\\\',0};',
    '    UNICODE_STRING nameW; OBJECT_ATTRIBUTES attr; WCHAR name[32]; HANDLE handle, file; NTSTATUS status; char *path;',
    '    if ((status = get_nls_section_name( type, id, name ))) return status;',
    '    init_unicode_string( &nameW, name );',
    '    InitializeObjectAttributes( &attr, &nameW, 0, 0, NULL );',
    '    if (!(status = NtOpenSection( &handle, SECTION_MAP_READ, &attr ))) { NtClose( handle ); return status; }',
    '    if (!(path = get_nls_file_path( type, id ))) return STATUS_OBJECT_NAME_NOT_FOUND;',
    '    status = open_nls_data_file( path, type == NLS_SECTION_SORTKEYS ? sortdirW : system_dir, &file );',
    '    free( path );',
    '    if (status) return status;',
    '    attr.Attributes = OBJ_OPENIF | OBJ_PERMANENT;',
    '    status = NtCreateSection( &handle, SECTION_MAP_READ, &attr, NULL, PAGE_READONLY, SEC_COMMIT, file );',
    '    NtClose( file );',
    '    if (!status || status == STATUS_OBJECT_NAME_EXISTS) { NtClose( handle ); status = STATUS_SUCCESS; }',
    '    return status;',
    '}',
    '',
    'NTSTATUS WINAPI NtGetNlsSectionPtr( ULONG type, ULONG id, void *unknown, void **ptr, SIZE_T *size )\n'].join('\n'),
    why: '前綴已啟動狀態：原生 wineboot 事先建立的 NLS 區段；模擬器的全新伺服端需由宿主補上' },
  // 前綴「已啟動」狀態：原生 wineboot --init 在伺服端留下的易失登錄鍵（不存進 system.reg／user.reg，例如 ActiveComputerName）。
  // 由 tools/make_boot_volatile.js 以原生 wine 匯出，存成前綴目錄的 boot_volatile_machine.reg／boot_volatile_user.reg（wine 登錄格式）；
  // 這裡在 init_registry 載入 system.reg／user.reg 之後，用同一個 load_keys 讀入（不登記存檔分支，故不會被寫回）。檔案不存在時什麼都不做。
  { match: 'wine/server/registry.c', from: '    load_init_registry_from_file( "user.reg", hkcu );\n', to: [
    '    load_init_registry_from_file( "user.reg", hkcu );',
    '    { FILE *bv;',
    '      if ((bv = fopen( "boot_volatile_machine.reg", "r" ))) { load_keys( hklm, "boot_volatile_machine.reg", bv, 0 ); fclose( bv ); }',
    '      if ((bv = fopen( "boot_volatile_user.reg", "r" ))) { load_keys( hkcu, "boot_volatile_user.reg", bv, 0 ); fclose( bv ); } }',
    ''].join('\n'),
    why: '前綴已啟動：載入 wineboot 留下的易失登錄鍵（宿主以原生 wine 匯出的快照；非 Wine 原始行為，原生由 wineboot 行程在執行期建立）' },
  // start_main_thread（loader.c，static）的後半段拆成可由宿主依序呼叫的步驟（順序與原函式相同；每步仍是真函式，宿主負責排序與對齊）。
  { match: 'wine/unix/loader.c', from: 'static void start_main_thread(void)\n{', to: [
    '/* wasm 宿主入口：start_main_thread 後半（init_startup_info 之後）的各步，原順序：',
    '   tail_a → load_ntdll → load_apiset（含 load_wow64_ntdll）→ server_init_process_done（已匯出） */',
    'void wasm_tail_a( TEB *teb )',
    '{',
    '    *(ULONG_PTR *)&peb->CloudFileFlags = get_image_address();',
    '    set_load_order_app_name( main_wargv[0] );',
    '    init_thread_stack( teb, 0, 0, 0 );',
    '    NtCreateKeyedEvent( &keyed_event, GENERIC_READ | GENERIC_WRITE, NULL, 0 );',
    '}',
    'void wasm_set_dll_dir( const char *d ) { static const char *paths[2]; dll_dir = d; paths[0] = d; paths[1] = NULL; dll_paths = paths; dll_path_maxlen = strlen(d); }   /* init_paths 的結果：內建 PE dll 的根目錄（<dll_dir>/i386-windows/） */',
    'void wasm_load_ntdll( void ) { load_ntdll(); }',
    'void wasm_load_apiset( void ) { load_wow64_ntdll( main_image_info.Machine ); load_apiset_dll(); }',
    '',
    'static void start_main_thread(void)',
    '{'].join('\n'),
    why: 'start_main_thread 是 static，模擬器不能直接呼叫；把它的後半拆成非 static 的步驟函式，內容與順序和原函式相同，供宿主逐步對齊原生軌跡' },
];
// FreeType（HANDOFF §2.12）：win32u/freetype.c 原本用 dlopen／dlsym 載入 libfreetype，wasm 沒有 dlopen，改成靜態連結（同一批物件，見 tools/build_freetype.js）。
// 行為與原生相同：FreeType 初始化失敗仍回 FALSE；fontconfig 在原生未安裝時也是「TRACE 後 return」，這裡直接走那條路徑。
const FT_PATCHES = [
  { match: 'build/include/config.h', from: '/* #undef HAVE_FREETYPE */', to: '#define HAVE_FREETYPE 1\n#define HAVE_FT2BUILD_H 1\n#define HAVE_FT_TRUETYPEENGINETYPE 1', why: 'wasm：開啟 Wine 的 FreeType 字型後端（原生 configure 在 FreeType 2.13.3 上會定義這三個：freetype、ft2build.h、FT_TrueTypeEngineType 已存在）' },
  { match: 'win32u/freetype.c', from: '    ft_handle = dlopen(SONAME_LIBFREETYPE, RTLD_NOW);', to: '    ft_handle = (void *)1;   /* wasm：FreeType 靜態連結（ftext/ftsystem_wasm.c），無 dlopen */', why: 'wasm：無 dlopen；FreeType 靜態連結' },
  { match: 'win32u/freetype.c', from: String.raw`#define LOAD_FUNCPTR(f) if((p##f = dlsym(ft_handle, #f)) == NULL){WARN("Can't find symbol %s\n", #f); goto sym_not_found;}`, to: String.raw`#define LOAD_FUNCPTR(f) if((p##f = f) == NULL){WARN("Can't find symbol %s\n", #f); goto sym_not_found;}`, why: 'wasm：函式指標改為直接取靜態連結的位址（缺符號仍會在連結時報錯，不默默略過）' },
  { match: 'win32u/freetype.c', from: 'dlclose(ft_handle);', to: '/* wasm：靜態連結，無 dlclose */', all: true, why: 'wasm：無 dlclose（原檔有兩處：sym_not_found 與初始化失敗）' },
  { match: 'win32u/freetype.c', from: 'dlsym(ft_handle, "FT_Outline_Embolden")', to: 'FT_Outline_Embolden', why: 'wasm：可選符號改為直接取位址' },
  { match: 'win32u/freetype.c', from: 'dlsym(ft_handle, "FT_Get_TrueType_Engine_Type")', to: 'FT_Get_TrueType_Engine_Type', why: 'wasm：可選符號改為直接取位址' },
  { match: 'win32u/freetype.c', from: 'dlsym(ft_handle, "FT_Library_SetLcdFilter")', to: 'FT_Library_SetLcdFilter', why: 'wasm：可選符號改為直接取位址' },
  { match: 'win32u/freetype.c', from: 'dlsym(ft_handle, "FT_Property_Set")', to: 'FT_Property_Set', why: 'wasm：可選符號改為直接取位址' },
  { match: 'win32u/freetype.c', from: '    ReadFontDir("/system/fonts", TRUE);\n#endif', to: '    ReadFontDir("/system/fonts", TRUE);\n#else\n    /* wasm32 移植：沒有 fontconfig 時字型由宿主覆蓋層提供於 /usr/share/fonts（與 Android 的 /system/fonts 相同機制）。\n       目錄不存在時 ReadFontDir 只 WARN 並回 FALSE，與原生「沒有字型」時相同 */\n    ReadFontDir("/usr/share/fonts", TRUE);\n#endif', why: 'wasm：沒有 fontconfig 時掃宿主字型目錄 /usr/share/fonts（原生此建置在這個分支什麼都不掃，等同無字型）' },
  { match: 'win32u/freetype.c', from: '#ifdef __ANDROID__\nstatic BOOL ReadFontDir(', to: '#if 1   /* wasm：ReadFontDir 原本只在 Android 編入；無 fontconfig 的字型目錄掃描（見 freetype_load_fonts）也用它 */\nstatic BOOL ReadFontDir(', why: 'wasm：ReadFontDir 在這個建置中原本不被編入（只有 Android 分支會用），改為編入' },
  { match: 'win32u/freetype.c', from: 'void *fc_handle = dlopen(SONAME_LIBFONTCONFIG, RTLD_NOW);', to: 'void *fc_handle = NULL;   /* wasm：無 dlopen；視同未安裝 fontconfig（與原生無 fontconfig 時相同：TRACE 後 return） */', why: 'wasm：無 dlopen；fontconfig 不存在' },
  { match: 'win32u/freetype.c', from: String.raw`#define LOAD_FUNCPTR(f) if((p##f = dlsym(fc_handle, #f)) == NULL){WARN("Can't find symbol %s\n", #f); return;}`, to: '#define LOAD_FUNCPTR(f) do{}while(0)   /* fc_handle 為 NULL 時上面已 return，這裡不會執行 */', why: 'wasm：fontconfig 不會載入，取消其符號解析（不會執行）' },
];
PATCHES.push(...FT_PATCHES);
// Diablo tail freeze 修復（2026-12-21）：三處 wow64 假設把 GdiBatchCount 當 TEB64 指標解參照。
// wasm 是純 32-bit guest、沒有 TEB64，GdiBatchCount 是 GDI batch 計數器；非零即讀垃圾指標
// -> thread_info 損壞 -> present GetDC 路徑 OOB（NtUserGetThreadInfo<-get_desktop_window<-NtUserGetDCEx）。
// 把三處的 GdiBatchCount 讀取改為 0，等同 _WIN64 分支（NtCurrentTeb64 回 NULL）的行為。
PATCHES.push(
  { match: 'include/ntuser.h', all: true, from: 'NtCurrentTeb()->GdiBatchCount', to: '0 /* wasm: no TEB64 */', why: 'wasm 無 TEB64；GdiBatchCount 是計數器不是指標，解參照會損壞 thread_info' },
  { match: 'win32u/gdiobj.c', all: true, from: 'NtCurrentTeb()->GdiBatchCount', to: '0 /* wasm: no TEB64 */', why: 'wasm 無 TEB64；GdiBatchCount 是計數器不是指標' },
  { match: 'win32u/winstation.c', all: true, from: 'NtCurrentTeb()->GdiBatchCount', to: '0 /* wasm: no TEB64 */', why: 'wasm 無 TEB64；NtCurrentTeb64 應回 NULL' },
  { match: 'unix/server.c', from: 'NtCurrentTeb()->GdiBatchCount = PtrToUlong( (char *)NtCurrentTeb() - teb_offset );', to: 'NtCurrentTeb()->GdiBatchCount = 0; /* wasm: no TEB64, do not store teb pointer in GdiBatchCount */', why: 'wasm 無 wow64 TEB64；寫入 teb 指標會被 PE/unix 側 NtUserGetThreadInfo 當 TEB64 解參照損壞 thread_info' },
);
const patchLog = [];
function applyPatches(rel, buf) {
  let s = buf.toString('utf8'), changed = false;
  for (const p of PATCHES) {
    if (!rel.endsWith(p.match)) continue;
    if (p.lines) {   // 行區間替代：起訖行（1 起算，含頭尾）的第一行必須符合 check
      const L = s.split('\n');
      const [a, b] = p.lines;
      if (!p.check.test(L[a - 1])) throw new Error('補丁 ' + p.match + ' 第 ' + a + ' 行不符：' + L[a - 1]);
      L.splice(a - 1, b - a + 1, p.to);
      s = L.join('\n'); changed = true;
    } else {
      const n = s.split(p.from).length - 1;
      if (p.all) { if (n < 1) throw new Error('補丁 ' + p.match + ' 找不到原文'); s = s.split(p.from).join(p.to); changed = true; patchLog.push({ file: rel, why: p.why }); continue; }
      if (n !== 1) throw new Error('補丁 ' + p.match + ' 的原文出現 ' + n + ' 次（應為 1）');
      s = s.replace(p.from, p.to); changed = true;
    }
    patchLog.push({ file: rel, why: p.why });
  }
  return changed ? Buffer.from(s, 'utf8') : buf;
}
// 把主機目錄 absDir（遞迴）中符合 re 的檔案放進虛擬檔案表的 dest 之下（必要時套用補丁）
function stageAbs(files, absDir, dest, re) {
  for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
    const a = absDir + '/' + ent.name, d = dest + '/' + ent.name;
    if (ent.isDirectory()) stageAbs(files, a, d, re);
    else if (re.test(ent.name)) setPath(files, d, applyPatches(d, fs.readFileSync(a)));
  }
}

// wasm32 的 config.h：ILP32（long=4、指標=4、size_t=4），小端。功能旗標依缺口逐步補（B2 先最小）。
const CONFIG_H = [
  '/* wasm32 的 config.h（ILP32、小端）；功能旗標依缺口逐步補。 */',
  '#define SIZEOF_LONG 4',
  '#define SIZEOF_VOID_P 4',
  '#define WORDS_BIGENDIAN 0',
  '#define HAVE_STDINT_H 1',
  '#define HAVE_STDARG_H 1',
  '',
].join('\n');

async function main() {
  const { runClang } = await import(pathToFileURL(BUNDLE).href);
  const files = {};
  stageAbs(files, WINE + '/include', 'wine/include', /\.(h|rh)$/);      // Wine 的標頭（.rh 為 widl 之外的 Wine 產物）
  stageAbs(files, WINE + '/dlls/ntdll/unix', 'wine/unix', /\.(h|c)$/);
  stageAbs(files, WINE + '/server', 'wine/server', /\.(h|c)$/);     // in-process wineserver 的來源（B3）
  stageAbs(files, WINE + '/dlls/win32u', 'wine/win32u', /\.(h|c|inc)$/);   // win32u 的 Unix 側（GUI；SRC_SUB=win32u 編成 w32u_*.o，連進 unix_min.wasm）
  require('./freetype/stage.js').stageFreetypeHeaders(files);             // FreeType 的 include（ftinc）與覆寫的模組清單（ftcfg）：freetype.c 需要（HANDOFF §2.12）
  setPath(files, 'wine/win32u/wasmdrv.c', fs.readFileSync(path.join(__dirname, 'wasmdrv.c')));   // wasm 使用者驅動（視窗表面→@gui 畫布）
  stageAbs(files, WINE + '/dlls/ntdll', 'wine/ntdll', /\.h$/);
  stageAbs(files, BUILD_INC, 'wine/build/include', /\.(h|rh)$/);      // WSL 建置目錄的 include（含 config.h）：與原生建置相同的來源
  stageAbs(files, GLIBC_INC, 'sysroot/glibc', /\.h$/);
  stageAbs(files, KERNEL_LINUX, 'sysroot/kernel/linux', /\.h$/);
  stageAbs(files, KERNEL_ASM, 'sysroot/kernel/asm', /\.h$/);
  stageAbs(files, KERNEL_ASM_GENERIC, 'sysroot/kernel/asm-generic', /\.h$/);
  // 核心的 generic-y 規則：x86 樹沒有覆寫的 asm/X.h，由 asm-generic/X.h 包裝（原始碼樹中這些包裝是建置時產生的，這裡依同一規則產生）
  let wrappers = 0;
  for (const f of fs.readdirSync(KERNEL_ASM_GENERIC)) {
    if (!f.endsWith('.h')) continue;
    const have = files.sysroot && files.sysroot.kernel && files.sysroot.kernel.asm && files.sysroot.kernel.asm[f];
    if (have) continue;
    setPath(files, 'sysroot/kernel/asm/' + f, Buffer.from('#include <asm-generic/' + f + '>\n'));
    wrappers++;
  }
  // unistd_32.h：核心建置時由 syscall_32.tbl 產生（scripts/syscalltbl.sh 的規則：abi 為 i386 或 common 的每行 → #define __NR_<name> <num>）
  // Linux 主機：linux-libc-dev 已提供 asm/unistd_32.h（KERNEL_ASM 內），不需 syscall_32.tbl；有 tbl 時仍走原規則
  const tblPath = KERNEL_TREE + '/arch/x86/entry/syscalls/syscall_32.tbl';
  const haveUnistd = files.sysroot && files.sysroot.kernel && files.sysroot.kernel.asm && files.sysroot.kernel.asm['unistd_32.h'];
  const tbl = fs.existsSync(tblPath) || !haveUnistd ? fs.readFileSync(tblPath, 'utf8') : '';
  const nr = [];
  for (const line of tbl.split('\n')) {
    const m = line.match(/^(\d+)\s+(\S+)\s+(\S+)/);
    if (m && (m[2] === 'i386' || m[2] === 'common')) nr.push('#define __NR_' + m[3] + ' ' + m[1]);
  }
  if (nr.length) setPath(files, 'sysroot/kernel/asm/unistd_32.h', Buffer.from(nr.join('\n') + '\n'));
  patchLog.push({ file: 'sysroot/kernel/asm/unistd_32.h', why: '核心建置產物：由 arch/x86/entry/syscalls/syscall_32.tbl 產生（' + nr.length + ' 個 __NR_ 定義）' });
  patchLog.push({ file: 'sysroot/kernel/asm/*', why:'核心建置時產生的 asm/X.h 包裝（#include <asm-generic/X.h>）：原始碼樹未含產生結果，依 generic-y 規則產生 ' + wrappers + ' 個' });
  // ABI=1：受測側（clang wasm32）輸出 abi_layout_check.c 的 LLVM IR，供 abi_layout_test.js 與 PE 側比對（見 PLAN §17.4）
  if (process.env.ABI) {
    const sb = (c) => { if (c && typeof c === 'object') process.stderr.write(Buffer.from(Object.values(c)).toString('utf8')); };
    const shimDir = process.env.ABI_SHIM;   // 協定標頭的替代（去掉內部 ntuser.h，見 abi_layout_test.js）
    const cfile = path.join(HERE, 'abi_layout_check.c');
    setPath(files, 'abi/abi_layout_check.c', fs.readFileSync(cfile));
    setPath(files, 'abishim/wine/server_protocol.h', fs.readFileSync(path.join(shimDir, 'wine/server_protocol.h')));
    const ir = await runClang(['clang', '--target=wasm32', '-S', '-emit-llvm', '-O0', '-o', 'abi.ll', '-D__i386__',
      '-Iabishim', '-Iwine/include', '-Iwine/build/include', '-isystem', 'sysroot/glibc', '-w', 'abi/abi_layout_check.c'], files, { stderr: sb, stdout: sb });
    fs.writeFileSync(path.join(os.tmpdir(), 'abi_wasm.ll'), Buffer.from(ir['abi.ll']));
    process.stdout.write('ABI wasm IR -> ' + path.join(os.tmpdir(), 'abi_wasm.ll') + '\n');
    return;
  }
  // OFFS=1：量測 wasm32 版的結構佈局（同一 sysroot 與 clang），讀回 offs.c 中 export 的數值（見 PLAN §17）
  if (process.env.OFFS) {
    const { runLLVM } = await import(pathToFileURL(BUNDLE).href);
    const src = fs.readFileSync(path.join(HERE, 'offs.c'));
    setPath(files, 'wine/offs/offs.c', src);
    const sb = (c) => { if (c && typeof c === 'object') process.stderr.write(Buffer.from(Object.values(c)).toString('utf8')); };
    const oo = await runClang(['clang', '--target=wasm32', '-c', '-o', 'offs.o', '-D__i386__', '-D_FILE_OFFSET_BITS=64', '-D_TIME_BITS=64', '-D_GNU_SOURCE',
      '-Iwine/server', '-Iwine/include', '-Iwine/build/include', '-isystem', 'sysroot/glibc', '-isystem', 'sysroot/kernel', '-w', 'wine/offs/offs.c'], files, { stderr: sb, stdout: sb });
    const lk = await runLLVM(['wasm-ld', '--no-entry', '--export-all', '--allow-undefined', 'offs.o', '-o', 'offs.wasm'], { 'offs.o': oo['offs.o'] }, { stderr: sb, stdout: sb });
    const { instance } = await WebAssembly.instantiate(lk['offs.wasm'], {});
    const out = {};
    for (const [k, v] of Object.entries(instance.exports)) if (typeof v === 'function' && v.length === 0) out[k] = v();
    process.stdout.write(JSON.stringify(out, null, 1) + '\n');
    return;
  }
  // WSRV=1：建置 wineserver 獨立模組（B3）：wsrv_entry.c（unity 包含 request.c）＋ server/*.c（不含 request.o），連結為 wsrv.wasm
  if (process.env.WSRV) {
    const { runLLVM } = await import(pathToFileURL(BUNDLE).href);
    const fsrc = fs.readFileSync(path.join(HERE, 'wsrv_entry.c'));
    setPath(files, 'wine/wsrv/wsrv_entry.c', fsrc);
    const sargs = ['-Iwine/server', '-Iwine/build/include', '-Iwine/include', '-Iwine/wsrv', '-isystem', 'sysroot/glibc', '-isystem', 'sysroot/kernel',
      '-D__WINESRC__', '-D_NTSYSTEM_', '-D_ACRTIMP=', '-DWINBASEAPI=', '-fvisibility=hidden', '-D__i386__', '-D__GNUC_MINOR__=7',
      '-DBINDIR="/home/user/wine-install/bin"', '-DLIBDIR="/home/user/wine-install/lib"', '-DDATADIR="/home/user/wine-install/share"',
      '-DSYSTEMDLLPATH="/home/user/wine-install/lib/wine/i386-windows"', '-fno-strict-aliasing', '-std=gnu11', '-w', '-ferror-limit=0'];
    const objs = {};
    const srvFiles = fs.readdirSync(WINE + '/server').filter((n) => /\.c$/.test(n) && n !== 'request.c').sort();
    const all = ['wsrv_entry.c', ...srvFiles];
    for (const name of all) {
      const key = name === 'wsrv_entry.c' ? 'wine/wsrv/wsrv_entry.c' : 'wine/server/' + name;
      const obj = name.replace(/\.c$/, '.o');
      let t = '';
      const sk = (c) => { if (c && typeof c === 'object') t += Buffer.from(Object.values(c)).toString('utf8'); };
      try {
        const r = await runClang(['clang', '--target=wasm32', '-c', '-o', obj, ...sargs, '-Iwine/server', key], files, { stderr: sk, stdout: sk });
        objs[obj] = r[obj];
      } catch (e) {
        throw new Error('wsrv 編譯失敗 ' + name + '：' + t.split('\n').filter((l) => /error:/.test(l)).slice(0, 3).join(' | '));
      }
    }
    const lt = [];
    const lk = (c) => { if (c && typeof c === 'object') lt.push(Buffer.from(Object.values(c)).toString('utf8')); };
    const res = await runLLVM(['wasm-ld', '--no-entry', '--export=wsrv_set_server_dir_fd', '--export=wsrv_call', '--export=wsrv_poll', '--export=prefix_type', '--export=supported_machines_count', '--export=wsrv_init', '--export=wsrv_set_config_dir_fd','--export=wsrv_boot', '--export=wsrv_prefix_booted', '--export=wsrv_add_inflight', '--export=wsrv_request_size', '--export=wsrv_reply_size', '--export=wsrv_reply_data_ptr', '--export=wsrv_reply_data_size', '--export=memory', '--allow-undefined', ...Object.keys(objs), '-o', 'wsrv.wasm'], objs, { stderr: lk, stdout: lk });
    const m = new WebAssembly.Module(res['wsrv.wasm']);
    const imps = WebAssembly.Module.imports(m);
    fs.writeFileSync(path.join(os.tmpdir(), 'wsrv.wasm'), Buffer.from(res['wsrv.wasm']));
    fs.writeFileSync(path.join(os.tmpdir(), 'wsrv_imports.txt'), imps.map((i) => i.module + '.' + i.name + ' ' + i.kind).join('\n'));
    process.stdout.write('wsrv objects ' + Object.keys(objs).length + ', imports ' + imps.length + ' -> ' + path.join(os.tmpdir(), 'wsrv.wasm') + '\n');
    return;
  }
  const want = process.argv.slice(2);
  // SRC_SUB=server：編 server/*.c（同樣的 sysroot 與旗標；server 另加 -Iwine/server）
  const W32U = process.env.SRC_SUB === 'win32u';
  const SUB = process.env.SRC_SUB === 'server' ? 'server' : W32U ? 'dlls/win32u' : 'dlls/ntdll/unix';
  const SUBKEY = SUB === 'server' ? 'wine/server' : W32U ? 'wine/win32u' : 'wine/unix';
  let srcs = want.length ? want : fs.readdirSync(WINE + '/' + SUB).filter((n) => /\.c$/.test(n)).sort();
  if (W32U && !want.length) srcs = [...srcs, ...fs.readdirSync(WINE + '/dlls/win32u/dibdrv').filter((n) => /\.c$/.test(n)).sort().map((n) => 'dibdrv/' + n)];
  const report = {};
  for (const name of srcs) {
    if (W32U && name === 'main.c') { report[name] = 'skipped（PE 側：DllMain 與系統呼叫轉接，不在 win32u.so）'; continue; }
    if (SUB !== 'server' && SKIP.has(name)) { report[name] = 'skipped（硬體／架構專屬）'; continue; }
    const key = SUBKEY + '/' + name;
    const obj = (W32U ? 'w32u_' + name.replace('/', '_') : name).replace(/\.c$/, '.o');
    // 旗標與 WSL 內 Wine 的 compile_commands.json 中 dlls/ntdll/unix/*.c 的旗標一致（gcc -m32 → clang wasm32）。
    // 差異：-D__i386__（gcc -m32 會隱含定義；wasm32 不會，Wine 標頭需要它選 i386 佈局）、-isystem 指向 i386 glibc（同原生 /usr/include）。
    // PP=1：只做預處理（-E），把展開後的原始碼寫到 TMPDIR（用於定位內嵌組合語言等來源）
    const mode = process.env.PP ? ['-E', '-o', name + '.i'] : ['-c', '-o', obj];
    const args = ['clang', '--target=wasm32', ...mode, '-fno-strict-aliasing', '-std=gnu11', '-w',
      ...(W32U ? ['-Iwine/win32u', '-D_WIN32U_', '-Iftcfg', '-Iftinc'] : []),'-Iwine/unix', '-Iwine/ntdll', '-Iwine/server', '-Iwine/build/include', '-Iwine/include', '-isystem', 'sysroot/glibc', '-isystem', 'sysroot/kernel',
      '-D__WINESRC__', '-D_NTSYSTEM_', '-D_ACRTIMP=', '-DWINBASEAPI=', '-DWINE_UNIX_LIB', '-fvisibility=hidden', '-D__i386__',
      // 安裝路徑（compile_commands 中是未展開的 ${bindir} 等）：取 WSL 原生安裝 prefix（/home/user/wine-install），只是字串，見 PLAN §14
      ...(W32U ? [] : ['-DBINDIR="/home/user/wine-install/bin"', '-DLIBDIR="/home/user/wine-install/lib"', '-DDATADIR="/home/user/wine-install/share"',
      '-DSYSTEMDLLPATH="/home/user/wine-install/lib/wine/i386-windows"']),
      '-D__GNUC_MINOR__=7',   // clang 自報 GCC 4.2；winnt.h 在 4.7 以下改走 i386 內嵌組合語言（xchgl），wasm32 不能編。clang 支援 __atomic 內建，改報 4.7 讓 Wine 走內建路徑（見 PLAN §14）
      // FFS=1：每個函式／資料各自成段，讓 wasm-ld --gc-sections 能只保留可達者（見 PLAN §18）
      ...(process.env.FFS ? ['-ffunction-sections', '-fdata-sections'] : []),
      // UNIX_ATOMICS=1：shared 版 unix_min（unix_link.js UNIX_SHARED_MEMORY=1）需要的物件 feature
      ...(process.env.UNIX_ATOMICS ? ['-matomics', '-mbulk-memory'] : []),
      '-ferror-limit=0', key];
    // 執行器回傳的是位元組區塊（物件，key 為索引）與 null（區塊結束）；依序拼成文字再依換行切行
    let text = '';
    const sink = (chunk) => { if (chunk && typeof chunk === 'object') text += Buffer.from(Object.values(chunk)).toString('utf8'); };
    let errs = [];
    try {
      const r = await runClang(args, files, { stderr: sink, stdout: sink });
      if (r && r[obj]) fs.writeFileSync(path.join(os.tmpdir(), SUB === 'server' ? 'wine_server_obj' : 'wine_unix_obj', obj), Buffer.from(r[obj]));
      if (process.env.PP && r && r[name + '.i']) fs.writeFileSync(path.join(os.tmpdir(), name + '.i'), Buffer.from(r[name + '.i']));
    } catch (e) {
      errs = text.split('\n').filter((l) => /error:/.test(l));
    }
    report[name] = { errors: errs.length, first: errs };
    process.stderr.write(name + ': ' + (errs.length ? errs.length + ' errors' : 'OK') + '\n');
  }
  report._patches = patchLog;
  const out = path.join(process.env.TMPDIR || os.tmpdir(), 'unix_probe.json');
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  process.stdout.write(out + '\n');
}

main().catch((e) => { console.error(e); process.exit(1); });
