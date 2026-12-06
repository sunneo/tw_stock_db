// video_report_docgen_host.js — 嵌入用一行：統一入口 FaDocOffice 的工廠從 root.FaDocRender 取文件輸出層；
// 頁面裡 FaDocRender 是 const（不掛在 window 上），這裡把它掛上去，FaDocOffice 才拿得到。只在嵌入區塊載入，node 測試不載入。
if (typeof self !== 'undefined' && !self.FaDocRender) self.FaDocRender = FaDocRender;
