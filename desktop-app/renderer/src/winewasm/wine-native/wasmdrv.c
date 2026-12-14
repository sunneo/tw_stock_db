/* wasm 使用者驅動（unix 側，與 win32u 一起靜態連進 unix_min.wasm）。
 * 視窗內容放在 win32u 自己配置的記憶體 DIB（window_surface），flush 時以宿主匯入 wasm_gui_flush 送到畫布；
 * 螢幕大小由宿主匯入 wasm_gui_screen 決定。輸入事件目前未接（pProcessEvents 為空）。 */
#if 0
#endif
#include "config.h"
#include <stdlib.h>
#include <string.h>
#include "ntstatus.h"
#define WIN32_NO_STATUS
#include "windef.h"
#include "winbase.h"
#include "ntgdi.h"
#include "ntuser.h"
#include "wine/gdi_driver.h"
#include "wine/debug.h"

WINE_DEFAULT_DEBUG_CHANNEL(wasmdrv);

extern void wasm_gui_flush( unsigned int hwnd, int x, int y, int w, int h, const void *bits, int surf_w, int surf_h );
extern void wasm_gui_screen( int *w, int *h );
/* 視窗外框（rootless）：頂層視窗的可見矩形（不含標題列與外框）回報給宿主；宿主以外層 @gui 視窗呈現，故 Wine 不畫外框。 */
extern void wasm_gui_window( unsigned int hwnd, int x, int y, int w, int h );

static void surf_set_clip( struct window_surface *s, const RECT *r, UINT n ) {}
static BOOL surf_flush( struct window_surface *s, const RECT *rect, const RECT *dirty, const BITMAPINFO *ci, const void *bits,
                        BOOL shape_changed, const BITMAPINFO *si, const void *sbits )
{
    int sw = rect->right - rect->left, sh = rect->bottom - rect->top;
    wasm_gui_flush( HandleToUlong( s->hwnd ), dirty->left - rect->left, dirty->top - rect->top, dirty->right - dirty->left,
                    dirty->bottom - dirty->top, bits, sw, sh );
    return TRUE;
}
static void surf_destroy( struct window_surface *s ) {}
static const struct window_surface_funcs surf_funcs = { surf_set_clip, surf_flush, surf_destroy };

static BOOL wasm_CreateWindow( HWND hwnd ) { return TRUE; }

/* 去掉標題列與外框的可見矩形：Wine 的 visible_rect 只扣掉這些遮罩對應的非用戶端邊框（選單保留在可見區內）。
 * 與 winex11 的 X11DRV_GetWindowStyleMasks（managed 視窗）相同的遮罩集合。 */
static BOOL wasm_GetWindowStyleMasks( HWND hwnd, UINT style, UINT ex_style, UINT *style_mask, UINT *ex_style_mask )
{
    *style_mask = WS_CAPTION | WS_DLGFRAME | WS_THICKFRAME;
    *ex_style_mask = WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE | WS_EX_STATICEDGE;
    return TRUE;
}

static void wasm_WindowPosChanged( HWND hwnd, HWND insert_after, HWND owner_hint, UINT swp_flags, BOOL fullscreen,
                                   const struct window_rects *new_rects, struct window_surface *surface )
{
    const RECT *v = &new_rects->visible;
    wasm_gui_window( HandleToUlong( hwnd ), v->left, v->top, v->right - v->left, v->bottom - v->top );
}

static BOOL wasm_CreateWindowSurface( HWND hwnd, BOOL layered, const RECT *rect, struct window_surface **surface )
{
    char buffer[FIELD_OFFSET(BITMAPINFO, bmiColors[256])];
    BITMAPINFO *info = (BITMAPINFO *)buffer;
    int w = rect->right - rect->left, h = rect->bottom - rect->top;
    struct window_surface *prev = *surface;
    if (prev && prev->funcs == &surf_funcs && prev->rect.right - prev->rect.left == w && prev->rect.bottom - prev->rect.top == h) return TRUE;
    if (prev) window_surface_release( prev );
    memset( info, 0, sizeof(*info) );
    info->bmiHeader.biSize = sizeof(info->bmiHeader);
    info->bmiHeader.biWidth = w;
    info->bmiHeader.biHeight = -h;   /* top-down */
    info->bmiHeader.biPlanes = 1;
    info->bmiHeader.biBitCount = 32;
    info->bmiHeader.biSizeImage = w * h * 4;
    info->bmiHeader.biCompression = BI_RGB;
    *surface = window_surface_create( sizeof(struct window_surface), &surf_funcs, hwnd, rect, info, 0 );
    return TRUE;
}

static UINT wasm_UpdateDisplayDevices( const struct gdi_device_manager *mgr, void *param )
{
    static const DWORD source_flags = DISPLAY_DEVICE_ATTACHED_TO_DESKTOP | DISPLAY_DEVICE_PRIMARY_DEVICE | DISPLAY_DEVICE_VGA_COMPATIBLE;
    struct pci_id pci_id = {0};
    int sw = 1024, sh = 768;
    DEVMODEW mode, current;
    struct gdi_monitor mon = {0};
    wasm_gui_screen( &sw, &sh );
    SetRect( &mon.rc_monitor, 0, 0, sw, sh ); mon.rc_work = mon.rc_monitor;
    memset( &mode, 0, sizeof(mode) );
    mode.dmSize = sizeof(mode);
    mode.dmFields = DM_DISPLAYORIENTATION | DM_PELSWIDTH | DM_PELSHEIGHT | DM_BITSPERPEL | DM_DISPLAYFLAGS | DM_DISPLAYFREQUENCY;
    mode.dmBitsPerPel = 32; mode.dmPelsWidth = sw; mode.dmPelsHeight = sh; mode.dmDisplayFrequency = 60;
    current = mode; current.dmFields |= DM_POSITION;
    mgr->add_gpu( "Wasm GPU", &pci_id, NULL, param );
    mgr->add_source( "Default", source_flags, 96, param );
    mgr->add_monitor( &mon, param );
    mgr->add_modes( &current, 1, &mode, param );
    return STATUS_SUCCESS;
}

static const struct user_driver_funcs wasm_funcs =
{
    .pUpdateDisplayDevices = wasm_UpdateDisplayDevices,
    .pCreateWindow = wasm_CreateWindow,
    .pCreateWindowSurface = wasm_CreateWindowSurface,
    .pGetWindowStyleMasks = wasm_GetWindowStyleMasks,
    .pWindowPosChanged = wasm_WindowPosChanged,
};

BOOL wasmdrv_init(void)
{
    __wine_set_user_driver( &wasm_funcs, WINE_GDI_DRIVER_VERSION );
    return TRUE;
}
