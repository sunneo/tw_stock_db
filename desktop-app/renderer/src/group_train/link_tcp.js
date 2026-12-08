'use strict';
// 真傳輸（Node TCP，只綁 127.0.0.1）：同一台機器兩個行程之間的連線。
// 實作 link_mux.js 的傳輸介面：write 在 socket.write 的回呼（資料已交給作業系統）時解析，帶真正的背壓。
// 這個檔只在 Node 裡跑；瀏覽器端之後換成資料通道的傳輸，不動 link_mux.js。
const net = require('net');

const LOOPBACK = '127.0.0.1';

function tcpTransport(socket) {
    socket.setNoDelay(true);
    return {
        socket,
        write(u8) {
            return new Promise((res, rej) => {
                socket.write(u8, (err) => (err ? rej(err) : res()));
            });
        },
        onData(cb) { socket.on('data', (buf) => cb(new Uint8Array(buf.buffer, buf.byteOffset, buf.length))); },
        close() { socket.destroy(); },
    };
}

// 監聽；預設 127.0.0.1（只給同機）。跨機一定要由呼叫端明確傳 host（run_group.js 會檢查 token）。
// port=0 由系統指定。onConn(transport) 每個新連線呼叫一次。
function listenLoopback(onConn, port, host) {
    return new Promise((resolve, reject) => {
        const server = net.createServer((socket) => onConn(tcpTransport(socket)));
        server.once('error', reject);
        server.listen(port || 0, host || LOOPBACK, () => resolve({ server, port: server.address().port }));
    });
}

function connectLoopback(port, host) {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection({ host: host || LOOPBACK, port }, () => resolve(tcpTransport(socket)));
        socket.once('error', reject);
    });
}

module.exports = { tcpTransport, listenLoopback, connectLoopback, LOOPBACK };
