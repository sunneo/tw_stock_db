# Wine 10 指令覆蓋掃描（ISA coverage）

狀態：第一次掃描完成（只解碼，不執行）。工具：`renderer/src/winewasm/wine-build/isa-scan.js`。
輸入：`probe-root-local`（WSL 原生 Wine 的安裝樹）內所有 ELF 與 PE 檔，共 837 個二進位（wine、wineserver、`*.so`、libc、libm、ld.so、`*.dll`、`*.exe`）。
方法：`objdump -d`（PE 用 `-b pei-i386 -m i386`）取得每條指令的位元組，交給 `x86_subset.js` 的 `decode()` 解碼（只解碼）；以 objdump 的助記詞加上「有無記憶體運算元」去重。

## 1. 總數

| 項目 | 數值 |
|---|---:|
| 掃描的二進位檔 | 837 |
| 指令實例總數（線性反組譯） | 17,792,497 |
| 去重後的指令形式 | 460 |
| 解碼失敗（不支援）的形式 | 122 |
| 解碼失敗的指令實例 | 3,394,753（約 19%，見注意事項） |
| 長度不符的實例（`(bad)`） | 4,694（資料，非指令） |

**注意**：線性反組譯會把 `.text` 內的資料與填充當成指令。因此「實例數」與「依次數排序」會被資料放大（例如 `push %ds`／`pop %ds` 的 1.46M 次幾乎都來自資料），**應以去重後的形式清單為準**，次數只作參考。

## 2. 不支援的形式（分類）

以形式數與代表樣本歸類（代表位元組來自 `forms.json`）：

| 類別 | 形式數 | 代表樣本 | 處置 |
|---|---:|---|---|
| 16 位元運算元（`66` 前綴）：mov、test、imul、push、pop 等 | 55 | `66 a3 00 b5 43 00  mov %ax,0x43b500`；`66 a9 e0 0f  test $0xfe0,%ax`；`66 69 c0 29 5c  imul $0x5c29,%ax,%ax` | **補**：解碼器目前對多數 `o16` 形式直接拒絕（見 `x86_subset.js` 的 `unsupported`） |
| 段暫存器 push／pop（`1e`、`1f`） | 2 | `1e  push %ds`；`1f  pop %ds` | **補**（直譯器與 JIT 都要做，DS 寫入為空操作，與 wineserver 之外的 ES／DS 語意一致） |
| x87 帶 `fwait`（`9b`）前綴：fstp、fstpl、fldl、frndint、fwait | 10 | `9b dd d8  fstp %st(0)`；`9b d9 fc  frndint`；`9b  fwait` | **補**：`9b` 前綴後接 x87（或單獨 `fwait`）；目前 `9b` 直接拒絕 |
| SSE／SSE2（`0f` 前綴）：movdqa、movaps、movdqu、pcmpeqb、pmovmskb、pxor、pminub、palignr 等 | 17 | `66 0f 7f 07  movdqa %xmm0,(%edi)`；`66 0f d7 d0  pmovmskb %xmm0,%edx` | **以 cpuid 避開**：glibc 依 cpuid 選 ifunc（SSE2 字串函式）；我們的 cpuid 若宣告無 SSE／SSE2，libc 會走 i386 版本。不需要實作 SSE（需驗證 cpuid 的宣告是否與解碼器一致） |
| 8／16 位元 mul、div（`f6`、`f7` 的 8／16 位元形式） | 2 | `f6 e2  mul %dl`；`66 f7 f7  div %di` | **補**（解碼器註解已標明目前只支援 32 位元） |
| `int3`（`cc`）、`ud2`（`0f 0b`） | 2 | `cc  int3`；`0f 0b  ud2` | **不是解碼缺口**：應該產生 SIGTRAP／SIGILL，目前拋出的 SIGILL 也可接受（需確認兩者語意） |
| 非指令資料（`(bad)`） | 2 | `ff  (bad)` | 不處理（資料） |
| 其他 | 32 | 見 `forms.json` | 逐一檢查（多為上列類別的變體） |

合計：122 個不支援形式。其中可以直接補的約 90 個形式；SSE 類的 17 個依 cpuid 策略避開；`int3`／`ud2`／`(bad)` 不需要補。

## 3. 與 JIT 的對照（第 4 步）

- 2e9 單位的探針（提交 `18757067c`）中，JIT 逃脫總數為 **30**（先前是 2388 萬次，已由 `movseg` 寫入翻譯消除）。
- 直譯器可以執行的範圍仍小於靜態清單：上表的 122 個形式在直譯器與 JIT 都會拋出。所以「JIT 覆蓋與直譯器一致」的條件目前成立（兩者都不支援同一批形式），但兩者都要補。
- 逃脫清單與此清單的對照需要在補完一批之後再做（指令要先能解碼，JIT 才有東西可以翻譯）。

## 4. 下一步

1. 補解碼器與直譯器：`66` 前綴的 mov／test／imul／push／pop、`1e`／`1f`、`9b` 前綴、8／16 位元 mul／div。每批附與 WSL 原生逐位元組比對的差異測試（gcc 內嵌組語產生）。
2. 確認 cpuid 宣告：glibc 不應走到 SSE 路徑（`_dl_platform`／ifunc 選擇）；若必須，再實作 SSE 子集。
3. 補完後重跑掃描，並把 JIT 的逃脫清單與本表對照，寫入本文件的第 3 節。
4. 掃描結果中的 `(bad)` 與資料區段可以用 `objdump` 的區段資訊過濾（只掃 `.text` 的可執行區段），下次改進。

## 5. 重現

```
node renderer/src/winewasm/wine-build/isa-scan.js
```
（需要 WSL 的 `Ubuntu-22.04`、`objdump`，以及 `probe-root-local` 安裝樹；輸出寫到系統暫存目錄的 `wine-isa-forms.json`，可用環境變數 `ISA_OUT` 改路徑，不進版控。）

## 6. 第一批補齊的結果

- 補齊：66 前綴的 moffs16（a1／a3）、test ax,imm16（a9）、imul r16（69／6b）；8／16 位元 mul／imul／div／idiv（f6／f7）；fwait（9B）前綴；push／pop es、ss、ds（06 07 16 17 1e 1f）與 push cs、ds（0e、1e 系列，32 位元 push 只寫低 16 位元）；CS 覆寫（2e）只接受讀取記憶體的形式。
- 掃描結果（同一組 17.8M 實例、460 形式）：不支援的形式 122 → 105；不支援的實例 3,394,753 → 1,988,812。
- 剩餘主要項目（依實例數）：`2e` 以外的 `fs` 段 `pop %fs`（0f a1，678,679，需要與 8E 寫入 fs 同樣的語意）、`int3`（15,605，屬陷阱而非解碼）、`(bad)`（資料）、SSE／SSE2（movdqa、movaps、movdqu、pmovmskb、pcmpeqb、pxor、pminub、palignr 等）。
- 差分測試：`renderer/src/winewasm/isa_native_diff_test.js`，樣本程式 `samples/isa/native_exec.c`（WSL 原生 Linux i386 執行），每類 300 個案例，直譯器與 JIT 都要與原生相同（暫存器、有定義的旗標、資料區、錯誤訊號）。mul／div 的 109 個除錯案例兩邊都是 SIGFPE。
- 既有回歸：28／28 通過。
