/* M1 B3：wineserver 獨立 wasm 模組的進入點（見 PLAN §16）。
 *
 * 做法：unity build，直接 #include Wine 的 server/request.c，以取得它的 static 分派表 req_handlers。
 * 不修改 Wine 原始碼；request.c 只在這裡編入，建置時不另外連結 request.o（避免符號重複）。
 *
 * 宿主呼叫 wsrv_call(req, reqbuf, replybuf)：reqbuf／replybuf 為本模組線性記憶體內的 generic_request／generic_reply（固定大小）。
 * 變長資料與 current（執行緒）的設定由宿主層負責（§16 的傳輸墊片），本檔只做分派。 */
#include "config.h"
#include "request.c"

#define WSRV_STATUS_NOT_IMPLEMENTED 0xC0000002u

/* 處理一個請求（與 request.c 的 call_req_handler 相同的步驟，但不寫回 fd；回覆由宿主讀取）。
 * reqbuf：固定大小的 generic_request（其 request_header.request_size 為變長資料長度）；
 * vardata：變長資料（宿主配置於本模組記憶體）。回傳 current->error（0 表示成功）。 */
unsigned int wsrv_call( unsigned int req_code, const void *reqbuf, const void *vardata, void *replybuf )
{
    if (req_code >= REQ_NB_REQUESTS) return WSRV_STATUS_NOT_IMPLEMENTED;
    if (!current) return 0xC0000001u;   /* STATUS_UNSUCCESSFUL：尚未引導 */
    memcpy( &current->req, reqbuf, sizeof(current->req) );
    current->req_data = (void *)vardata;
    current->reply_size = 0;
    clear_error();
    memset( replybuf, 0, sizeof(union generic_reply) );
    req_handlers[req_code]( &current->req, (union generic_reply *)replybuf );
    current->req_data = NULL;
    return current->error;
}

/* 宿主登記一個「隨請求傳來的 fd」：client 為用戶端的 fd 代號，server 為本模組內的 fd 代號。
 * 對應 thread_get_inflight_fd 會查的 inflight 表；登記後不必經由 recvmsg（模組間只傳代號）。
 * 回傳 1 表示登記成功，0 表示表已滿。 */
unsigned int wsrv_add_inflight( int client, int server )
{
    int i;
    if (!current) return 0;
    for (i = 0; i < MAX_INFLIGHT_FDS; i++)
    {
        if (current->inflight[i].client == -1)
        {
            current->inflight[i].client = client;
            current->inflight[i].server = server;
            return 1;
        }
    }
    return 0;
}

/* 回覆的變長資料（set_reply_data 的結果）：宿主讀取 */
const void *wsrv_reply_data_ptr( void ) { return current ? current->reply_data : NULL; }
unsigned int wsrv_reply_data_size( void ) { return current ? current->reply_size : 0; }

/* 宿主傳輸用：固定大小（與 Wine 的 request_max_size 相同） */
unsigned int wsrv_request_size( void ) { return sizeof(union generic_request); }
unsigned int wsrv_reply_size( void ) { return sizeof(union generic_reply); }

/* 宿主引導（對應 client 連線後的 create_process＋create_thread）：fd 為宿主的假 fd 代號。
 * 成功回 1，並設定 current 為第一個執行緒（handler 的 current 前提）。 */
/* 伺服端啟動時的登錄初始化（對應 main.c 的 init_registry；設定 prefix_type 與 supported_machines）。
 * 必須在 wsrv_boot 前呼叫，否則 init_first_thread 的回覆沒有 supported_machines（見 PLAN §18）。 */
struct fd *load_intl_file( void );   /* unicode.c */
void init_memory( void );            /* mapping.c：設定 page_mask（sysconf(_SC_PAGESIZE)-1）與伺服端位址範圍 */
unsigned int wsrv_init( void )
{
    /* 與 main.c 相同順序：init_memory（page_mask 與位址範圍；缺它 map_view 的頁取整檢查會誤判，見 PLAN §18）→
     * init_directories（根目錄與符號連結）→ init_registry（登錄）。
     * intl 檔由 load_intl_file（unicode.c）載入，與 main.c 相同；宿主於 /usr/share/wine/nls 提供 l_intl.nls。 */
    init_memory();
    init_directories( load_intl_file() );
    init_registry();
    return 1;
}

/* 「前綴已啟動（wineboot 已完成）」的伺服端狀態：原生 wineboot --init 完成後，\KernelObjects\__wineboot_event 是
 * 已觸發的通知事件，且由常駐行程持有，之後的行程（run_wineboot，env.c）建立同名事件得 STATUS_OBJECT_NAME_EXISTS，
 * 只等這個事件（不再 new_process 一個 wineboot）。我們的前綴由宿主預先備好（真前綴的 reg 檔），不跑 wineboot，所以由這裡
 * 提供同樣的伺服端狀態：以 OBJ_PERMANENT 建立已觸發的通知事件（永久物件，由伺服端自身持有，不依賴任何行程的 handle）。
 * 必須在 wsrv_init（init_directories）之後呼叫。成功回 1。 */
unsigned int wsrv_prefix_booted( void )
{
    static const WCHAR name[] = { '\\','K','e','r','n','e','l','O','b','j','e','c','t','s','\\',
        '_','_','w','i','n','e','b','o','o','t','_','e','v','e','n','t' };
    struct unicode_str str = { name, sizeof(name) };
    struct event *event = create_event( NULL, &str, OBJ_PERMANENT | OBJ_OPENIF, 1, 1, NULL );
    if (!event) return 0;
    release_object( event );
    return 1;
}

/* 設定設定目錄的 fd（request.c 的 config_dir_fd；對應 create_server_dir 中的 open(".")）。
 * 登錄初始化的 fchdir(config_dir_fd) 需要它；由宿主在 wsrv_init 前開啟設定目錄後呼叫。 */
void wsrv_set_config_dir_fd( int fd )
{
    config_dir_fd = fd;
}

unsigned int wsrv_boot( int process_fd, int thread_fd )
{
    struct process *p = create_process( process_fd, NULL, 0, NULL, NULL, NULL, 0, NULL );
    struct thread *t;
    if (!p) return 0;
    t = create_thread( thread_fd, p, NULL );
    if (!t) return 0;
    current = t;
    return 1;
}

/* 設定伺服端目錄的 fd（request.c 的 server_dir_fd；對應 create_server_dir 中的 open(".")）。
 * 登錄初始化的 fchdir(server_dir_fd) 需要它；宿主於連線時傳入 unix 側目前的目錄（即 server-<dev>-<ino>）。 */
void wsrv_set_server_dir_fd( int fd )
{
    server_dir_fd = fd;
}

/* 推進伺服端時間並執行到期的計時器（原 main loop 的 epoll_wait 前後）。回傳距離下一個計時器的毫秒數（-1＝沒有）。 */
int get_next_timeout( void );
void set_current_time( void );
int wsrv_poll( void )
{
    set_current_time();
    return get_next_timeout();
}
