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

unsigned int wsrv_call( unsigned int req_code, const void *reqbuf, void *replybuf )
{
    if (req_code >= REQ_NB_REQUESTS) return WSRV_STATUS_NOT_IMPLEMENTED;
    req_handlers[req_code]( (const union generic_request *)reqbuf, (union generic_reply *)replybuf );
    return 0;
}
