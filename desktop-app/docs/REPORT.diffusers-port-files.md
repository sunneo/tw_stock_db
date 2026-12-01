# diffusers 移植：原樣檔案清單與依賴樹（2026-11-30）

來源：`huggingface/diffusers` v0.35.2（安裝於 `E:\Temp\fa-diffusers-env`，授權 Apache-2.0，讀到 LICENSE 原文與安裝包 METADATA）。
讀過的檔案都標明；沒讀過的會明確寫出。

## 1. 第一階段（類別條件，DiTTransformer2DModel）用得到的檔案

| 檔案（diffusers 內路徑） | 行數 | 狀態 | 用途 | 依賴 |
|---|---|---|---|---|
| `models/transformers/dit_transformer_2d.py` | 226 | 已讀全檔 | DiTTransformer2DModel：PatchEmbed → 各層 BasicTransformerBlock → norm_out → proj_out_1／2 → unpatchify | `attention.py`、`embeddings.py`、`modeling_outputs`、`modeling_utils`、`configuration_utils`、`utils` |
| `models/attention.py` | 1732 | 已讀 BasicTransformerBlock 的 ada_norm_zero 路徑與 FeedForward | BasicTransformerBlock（只用 norm1 AdaLayerNormZero、attn1、norm2、ff）、FeedForward | `normalization.py`、`attention_processor.py`、`activations.py`、`embeddings.py`（SinusoidalPositionalEmbedding，只在 ada 以外的路徑用，本路徑不用） |
| `models/normalization.py` | 648 | 已讀 AdaLayerNormZero | AdaLayerNormZero（silu → linear 六段 → LayerNorm 無仿射 eps 1e-6） | `embeddings.py`（CombinedTimestepLabelEmbeddings） |
| `models/embeddings.py` | 2613 | 已讀 PatchEmbed、CombinedTimestepLabelEmbeddings、TimestepEmbedding、LabelEmbedding、Timesteps、get_timestep_embedding | 嵌入：patch 卷積、2D sincos 位置表、時間步、類別 | `get_2d_sincos_pos_embed`（同檔案）、`activations`（SiLU） |
| `models/attention_processor.py` | 5681 | 只讀類別名 | Attention（q、k、v、to_out）與 AttnProcessor2_0（SDPA，非因果） | `utils`、`torch` |
| `models/activations.py` | — | 只讀 ApproximateGELU 與 gelu 分派 | GELU 用 `approximate="tanh"`（由 `attention.py` 的 FeedForward 分派，已確認） | — |
| `schedulers/scheduling_ddpm.py` | 558 | 只讀函式位置（set_timesteps 251、step 398、add_noise 501） | 訓練加噪（add_noise）、DDPM 取樣（step） | `scheduling_utils.py`、`configuration_utils.py` |
| `schedulers/scheduling_ddim.py` | 521 | 只讀函式位置（set_timesteps 297、step 342、add_noise 474） | DDIM 取樣（step，η＝0） | 同上 |
| `training_utils.py`（EMAModel） | — | 未讀 | EMA（decay 0.9999、use_ema_warmup、inv_gamma 1、power 0.75） | — |
| `optimization.py`（get_scheduler） | — | 未讀 | cosine 排程含暖身 | — |

框架檔（ModelMixin、ConfigMixin、register_to_config、SchedulerMixin、BaseOutput）不列入「原樣複製」：它們是 diffusers 的基底類別，要改為直接使用 `pip` 安裝的 diffusers，不複製。

## 2. 第二階段（文字條件，交叉注意力）另外需要

- `models/attention.py` 的 BasicTransformerBlock `attn2` 路徑（`encoder_hidden_states`、`cross_attention_dim`）。
- 文字編碼器：尚未決定（管理者要求用小編碼器或字元層級嵌入加既有 tokenizer）。
- PixArt 轉換器（`models/transformers/pixart_transformer_2d.py`）：未讀，若選它，要另外列清單。

## 3. 不用得到的檔案（明確排除）

- `attention.py` 的 GEGLU、SwiGLU、JointTransformerBlock、LuminaFeedForward、TemporalBasicTransformerBlock、SkipFFTransformerBlock、FreeNoiseTransformerBlock、GatedSelfAttentionDense（本路徑不走）。
- `normalization.py` 的 SD35AdaLayerNormZeroX、LuminaRMSNormZero、CogVideoX、MochiRMSNorm、GlobalResponseNorm 等（本路徑不走）。
- `attention_processor.py` 的其他處理器（除 AttnProcessor2_0 外）。
- 所有 pipelines（DiTPipeline 需要 VAE，本專案用像素空間，不用）。
- 其他模型（UNet、VAE、文字編碼器）。

## 4. js-gpgpu 對應（已實作的部分）

| diffusers 運算 | js-gpgpu 狀態 | 位置 |
|---|---|---|
| LayerNorm 無仿射 | CPU 參考（已對 PyTorch 測試） | `ops/nn_extra.js` `layerNormNoAffineRef` |
| GELU tanh | CPU 參考（已對 PyTorch 測試） | `ops/nn_extra.js` `geluTanhRef` |
| 非因果多頭注意力 | CPU 參考（已對 PyTorch 測試） | `ops/nn_extra.js` `mhaNoncausalRef` |
| 偏置加法 | CPU 參考（已對 PyTorch 測試） | `ops/nn_extra.js` `addBiasRef` |
| 正弦時間步嵌入 | CPU 參考（已對 diffusers 測試，容差 2e-4 因 float32） | `ops/nn_extra.js` `timestepSinRef` |
| 線性層（矩陣乘＋偏置） | 普通 JS 矩陣乘（**不是** js-gpgpu matmul） | `ops/dit_cpu.js` `linear` |
| SiLU | 已存在 GPU 路徑（`ops/nn_ops.js` silu）；本 B 層用 CPU 版 | — |
| Conv2d（patch 嵌入） | 本 B 層用 CPU 直接迴圈；js-gpgpu 有 conv2d（`ops/conv_ops.js`） | `ops/dit_cpu.js` |

## 5. 驗證狀態

- A 層（解析解）：`tests/python/diffusion_layerA_test.py`（studio 倉庫）。舊實作 T4、T5 通過；T1 到 T3 排在量測鎖後。
- B 層（逐層對拍）：`ops/dit_layerB_test.js`（js-gpgpu）。DiT 前向各層與 diffusers 比對，門檻 1e-4，實測最大誤差 4.8e-7；已做突變測試（一個權重放大 1% 會失敗）。目前只比前向，梯度、損失、取樣還沒比。
- 第一階段訓練基準（diffusers 原封不動訓練）：三個種子排在量測鎖後，進行中。

## 6. 產品切換後新增的檔案（2026-12-01，移植自 diffusers v0.35.2）

| 檔案（倉庫） | 對應的 diffusers 來源 | 說明 |
|---|---|---|
| `ops/pixart_init.js`（js-gpgpu 1.8.0） | `embeddings.py` 的 `get_2d_sincos_pos_embed`、`PixArtTransformer2DModel.__init__`（預設初始化、`scale_shift_table`＝randn/√D） | 位置表與初始化；亂數不是 torch 的，驗收為結構與分布（KS 檢定）＋同權重逐元素對拍 |
| `core/diffusion_port_core.js`（studio） | `examples/text_to_image/train_text_to_image.py` 的迴圈結構（依對該範例的了解，本機沒有逐行對照該檔）、`DDPMScheduler.add_noise`／`DDIMScheduler.step`、`EMAModel`、torch AdamW | 產品接線：訓練器、取樣（含無分類器引導，混合模型輸出）、檢查點 v2 |
| `python/diffusion_port_job.py`（studio） | 同上（呼叫 `python/vendor/diffusers_port`） | cpu-py 後端 |
| `python/diffusion_ckpt_v2.py`（studio） | — | 檢查點 v2：鍵名＝diffusers state_dict 鍵名，另有 `text_emb.weight`、`text_null_emb` |
| `tests/python/diffusion_port_oracle_gen.py`（studio） | `python/vendor/diffusers_port`（原樣） | 產生 oracle：以種子初始化、匯出、前向、損失、梯度、一步 AdamW、初始化統計 |

偏離清單：js-gpgpu `CHANGELOG.md` 的 1.8.0 段。
