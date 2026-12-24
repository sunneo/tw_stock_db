# Wine 獨立優化層：登錄表介面（定稿 v1，2026-12-24）

上位要求見 `DESIGN.TODO.wine-tier2.md` 第 1 節。本文件是翻譯器線與顯示卡線共用的介面。
核心模組 `renderer/src/winewasm/opt_registry.js`（測試 `opt_registry.test.js`）已實作第 2、3 節；
**已接進 worker**（`m0_run.js` 掛成 `cpu.opt`），第一個移入項目是 `op.search`（線性搜尋迴圈改寫，產生碼不變）；其餘改寫未移。
離線取樣器把帳寫進 `result.json` 的 `opt`；`hits` 只算本次實際翻譯的區塊，翻譯快取命中的不計。

## 1. 三種掛點

| `site` | 在哪裡生效 | 誰呼叫 | 現有例子 |
|---|---|---|---|
| `entry` | 客體函式進入點整個換成替換實作 | 執行器（`cpu.accel.map`） | CRT 函式、`lstrcmpiA`、透明度迴圈 |
| `loop` | 翻譯時認出自我跳躍迴圈，多吐一段整塊版本 | 翻譯器（`x86_jit.js`） | 複製、XOR、掃描線填深度、線性搜尋、填色 |
| `hostcall` | 客體轉接層發 `int 0xfa`，宿主決定走顯示卡批次或回到客體路徑 | `raster_host.js`／轉接層（顯示卡線） | 批次三角形、整面清除 |

辨識只看運算形狀與介面參數，不比對遊戲名稱或固定位址。

## 2. 登錄項目

```js
reg.register({
  id: 'draw.flat_batch',        // 唯一；運算用 'op.*'、繪圖用 'draw.*'
  kind: 'compute' | 'draw',
  site: 'entry' | 'loop' | 'hostcall',
  example: 'patterns/particles', // 成對範例（examples/llc 與 examples/wine 同名）；沒有就不收
  kernel: null,                 // 替換核心來源：'llc/patterns/x.ll#函式名'；手寫 JS／wasm／顯示卡著色器填 null
  defaultOn: true,
});
```

`register` 缺欄位、`id` 重複、`kind`／`site` 不在表內、`id` 前綴與 `kind` 不符時丟例外。

辨識、前提檢查與替換實作**留在各掛點自己的程式裡**（`loop` 要吐 wasm 位元組、`hostcall` 在顯示卡批次裡，簽名無法統一）。
登錄表管三件事：有哪些模式、開不開、命中與退回的帳。掛點的固定寫法：

```js
if (reg.enabled('draw.flat_batch')) {
  const why = precheck(args);             // 回字串＝退回原因，回 null＝可做
  if (why) reg.fallback('draw.flat_batch', why);
  else { run(args); reg.hit('draw.flat_batch', units, ms); }
}
// 沒命中就照原路走
```

規則：
- 前提不成立時**不得有任何可見副作用**，原路照原語意執行（含例外與自我修改偵測）。
- `units` 是該模式自己的工作量（位元組、三角形、像素），單位寫在 `example` 的說明。
- `ms` 只在本來就有計時時傳，熱路徑不要為了統計另外呼叫計時器；沒有就傳 0。
- `loop` 掛點的命中發生在 wasm 裡：只記「翻譯時改寫了幾個區塊」（`hit(id, 1, 0)`），不在產生碼裡加計數。

## 3. 開關與統計

- 環境變數 `WINE_OPT`：逗號分隔，由左到右套用。`-id` 關、`+id` 開、`-all`／`+all`、結尾 `*` 比前綴（`-draw.*`）。
  例：`WINE_OPT=-all,+op.search`。核心用 `createRegistry(env.WINE_OPT)`。
- 開關在翻譯時（`loop`）與每次呼叫時（`entry`、`hostcall`）讀取；`loop` 的開關改變要讓翻譯快取鍵不同
  （併入現有 `jitDisable` 雜湊，移入第一個 `loop` 項目時做）。
- `reg.report()` 回 `[{id, kind, site, on, hits, units, ms, fallbacks: {原因: 次數}}]`。
  離線取樣器寫進 `result.json` 的 `opt`；產品端先不顯示。
- 繪圖錄製（`tools/raster-replay/recorder.js`）與運算錄製以格號對齊；格號由呈現呼叫遞增（`reg.frame()`／`reg.frameNo`）。

## 4. 能不能用 `.ll` 當替換核心（已查 `uml/llvm_core.js`，2026-12-24）

下表是補上核心模式之前的盤點（匯入記憶體、基底、匯出、提升四項已補）：

| 缺 | 現況 | 需要 |
|---|---|---|
| 匯入記憶體 | 模組自己宣告並匯出 `memory` | `importMemory` 選項，改吐匯入段；客體記憶體是共享的時候要帶共享旗標與上限 |
| 資料與堆疊位置 | 全域變數固定從位址 1024、堆疊接在後面，實體化時資料段直接寫進去 | 可指定基底（放在客體不用的保留區），或核心禁用全域與堆疊 |
| 匯出多個函式 | 只匯出 `main`／`_start` | 依名稱匯出核心函式 |
| 區域變數提升 | **已補（2026-12-24）**：不取位址的純量 `alloca` 改成 wasm 區域變數，`compileIr(text,{mem2reg:false})` 可關 | 其他 `alloca`（陣列、位址外流）仍在影子堆疊 |
| `phi` | 不支援 | 有上一項就可以繼續用 `alloca` |
| 成批複製／向量 | 沒有 `llvm.memcpy`、沒有 SIMD | 先不需要；量到是瓶頸再加 |

對照組影響（i5-2320，三次交替，毫秒/格，量測時另一線在跑模擬）：立方體 3.10～3.16 → 2.81～2.95；粒子 7.86～8.11 → 6.88～7.00。提升幅度約 7～13%。
與專案 clang `-O2` 編同一份 `.ll` 相比（i5-2320，electron 的 node，三輪，整機占用 38～54%，校驗值全部一致，毫秒/格；腳本在側記夾 `wine-w18-scripts/clangref.mjs`）：

| 範例 | 項目 | 本專案編譯器（提升開） | clang -O2 | 差 |
|---|---|---|---|---|
| 立方體（notext） | 整格 | 3.13～3.23 | 1.43～2.13 | 約 1.5～2.2 倍 |
| 立方體 | 只算頂點 | 0.0025～0.0045 | 0.0018～0.0021 | 約 1.4～2 倍 |
| 粒子 | 整格 | 7.70～8.80 | 3.37～4.57 | 約 2 倍 |
| 粒子 | 只更新 | 0.045～0.046 | 0.014～0.016 | 約 3 倍 |

另一個限制：翻譯器的記憶體存取有頁面保護檢查，`.ll` 核心沒有；掛點呼叫核心前要先在宿主端檢查整段範圍
（超界、唯讀頁、含翻譯碼的頁），不通過就退回。

**核心模式（2026-12-24 補上）**：`compileIr(text, { kernel: { exports: [名稱], shared, max, min, module, name } })` 產生只有
匯入記憶體（預設 `env.memory`，可帶共享旗標與上限）與具名匯出的模組；有全域變數、宿主匯入、燃料計數、取位址或非純量的
`alloca` 就拒絕。呼叫前用 `opt_registry.rangeCheck(cpu, addr, bytes, write)` 檢查整段範圍（超界、頁面保護、寫入可執行頁），
回傳字串就退回原路。範例 `examples/llc/patterns/scan_fill.ll`，測試 `uml/llvm_kernel.test.js`（4000 組與參考逐位元相同；
參考是 `TypedArray.fill` 與 JS 比對迴圈，**還沒有**和翻譯器內嵌的搜尋改寫直接對跑，速度未量）。核心尚未掛進任何掛點。

## 5. 移入順序與驗收

1. `op.search`、`op.copy`、`op.xor`、`op.zspan`、`op.fill`（`x86_jit.js` 現有迴圈改寫）：只加 `enabled`／`hit`，產生碼不變。
2. `op.crt.*`、`op.lstrcmpi`（`entry`）。
3. 繪圖模式由顯示卡線登錄（`draw.*`）。

每移一項：差分測試通過、對照表前後新舊交替各兩次不退步，才算移完。

## 6. 顯示卡線要做的事

- 取得 `reg`：worker 啟動時建一個，傳給 `raster_host` 安裝函式（接線時在 `m0_run.js` 掛成 `cpu.opt`，由翻譯器線做）。
- 照第 2 節寫法在掛點呼叫 `enabled`／`hit`／`fallback`，每個 `draw.*` 配一支成對範例。
- `opt_registry.js` 要進 worker 建置（`tools/build_web_runtime.js`），接線那一批一起做。
