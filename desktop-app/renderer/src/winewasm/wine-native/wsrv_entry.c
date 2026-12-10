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
