# 前一代理（Muse）的立方體改寫對照與量測腳本

從未進版控的 `ai-temp/` 撈出（2026-12-22）。`cube_d3d_opt.ll` 是改寫版；量測腳本內含寫死的
本機絕對路徑（`D:/Downloads/muse-wine-worker`），換目錄要改。這次未重跑，檔內與交接寫的毫秒數未驗證。
產生物 `cube_backend.eval.js` 不收，由 `gen_cube_eval.js` 重新產生。
