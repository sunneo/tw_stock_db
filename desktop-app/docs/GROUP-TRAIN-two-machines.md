# 群組平行訓練：兩台機器操作說明（G2）

工具：`renderer/src/group_train/run_group.js`（需要 Python＋PyTorch；工作者為 `renderer/src/studio-lib/python/hetero_cpu_grad.py`）。
本說明假設兩台機器都已能跑 `python -c "import torch"`，且兩邊都有同一份 desktop-app 程式碼。

## 角色

- **協調端（機器 A）**：監聽一個埠、驗證節點、自己也算一份批次、合併、更新參數、輸出 JSON。
- **節點（機器 B）**：連上協調端、接受工作、算梯度（或區域訓練）後把結果送回。

兩台都會算。`--batch` 是**每台**的批次：兩台時每步總批次是 2×`--batch`，兩台各算一份（`run_group.js` 的 `B = batch * (peers + 1)`）。

## 先決定 token 與 IP

- `--token`：至少 16 字元，兩台必須**完全相同**。節點連線時做一次 HMAC 挑戰；錯誤的 token 會被協調端拒絕（已在 loopback 測過）。
- 機器 A 的區網 IP（下例以 `192.168.1.20` 表示，請換成實際位址）。
- 跨機監聽一定要明確寫 `--host`；沒寫 `--host` 時只綁 `127.0.0.1`，另一台連不上。
- Windows 防火牆可能擋住埠；請允許 `node` 在私網的入站連線，或使用你選的埠（下例 `7777`）。

**注意**：token 不加密傳輸（HMAC 只證明持有者，不保護後續內容）。只在你信任的區網使用。

## 步驟 0：兩台各跑單機基準（用來比「到同一損失的牆鐘時間」）

在機器 A：

```powershell
node renderer/src/group_train/run_group.js single --steps 120 --batch 8 --out single-A.json
```

在機器 B：

```powershell
node renderer/src/group_train/run_group.js single --steps 120 --batch 8 --out single-B.json
```

`--batch 8` 是每台的批次。兩台都跑，才能知道「最快的那台單機」是哪台。

## 步驟 1：啟動節點（機器 B）

先在 B 打開節點，等它顯示「等待工作」：

```powershell
node renderer/src/group_train/run_group.js node --connect 192.168.1.20:7777 --token YOUR_TOKEN_16_CHARS_MIN
```

## 步驟 2：啟動協調端（機器 A）

```powershell
node renderer/src/group_train/run_group.js coord --host 192.168.1.20 --port 7777 --token YOUR_TOKEN_16_CHARS_MIN --peers 1 --steps 120 --batch 8 --sync 1 --out group-k1.json
```

- `--sync 1`：每步同步（梯度模式，與單機整批等價）。
- `--sync 4`：每 4 步同步一次（區域 SGD，參數平均）；通訊量約為 1/4。請另跑一次並存成 `group-k4.json`。

協調端會先等 B 驗證（看到「節點 1/1 已驗證」），再開始計時。計時不含暖機（子行程載入 torch 的時間）。

## 步驟 3：比較

在機器 A（需要有 `single-A.json`、`single-B.json`、`group-k1.json`，把檔案都拿到同一台）：

```powershell
node renderer/src/group_train/run_group.js compare single-A.json group-k1.json group-k4.json
```

第一個檔案是基準。目標損失＝基準最後 5 步的平均損失；每條曲線用同樣的 5 步平均判斷「到達」。
若群組到目標的牆鐘 ≥ 基準，會印「這個群組不會更快」。

## 其他參數

| 參數 | 預設 | 說明 |
|---|---|---|
| `--size` | `large` | `small`／`medium`／`large`。large＝2,427,648 參數，約 9.7 MB（f32）每方向每次同步 |
| `--lr` | `0.003` | AdamW 學習率 |
| `--python` | `python`（或環境變數 `FA_PYTHON`） | Python 路徑，兩台可以不同 |
| `--steps` | 50 | 總步數 |
| `--timeout` | 600 | 協調端等待節點的秒數 |

## 本機煙霧測試（只在一台機器上）

```powershell
node renderer/src/group_train/run_group.js bench --steps 50 --batch 4 --sync 4 --out-dir ai-temp/group-train-g2
```

會開子行程當節點（loopback），跑單機基準、單機 2b（軌跡對照）、群組 K=1 與 K=4，然後印軌跡比對與比較表。
**loopback 兩個行程共用同一台機器的 CPU，速度數字不代表兩台真機**，只能驗證協定與正確性。

## 限制

- 邊算邊傳只做到「整個節點算完後一次送出各層」。逐層在反向傳播中送出需要改訓練實作，這裡沒有做。
- 語料是合成的 bigram 馬可夫鏈（256 個詞元），用來比較訓練軌跡與速度，不代表任何真實語言模型的品質。
- 區域 SGD（K>1）每 K 步內各台參數會漂移，不再等於單機；報告中會標出。
- 只有兩台（協調端＋1 節點）。`--peers` 可以更大，但沒有實測。
