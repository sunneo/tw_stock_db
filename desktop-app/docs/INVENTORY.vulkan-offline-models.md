# 離線模型 Vulkan 接線盤點（2026-12-06，webnn-offline-inference）

目的：列出目前離線模型的路線，以及哪些可以接到 llama.cpp（Vulkan，任何 GPU 廠商）或 stable-diffusion.cpp。
本檔只盤點，沒有改程式。未經領導放行，不動 `LLAMA_MODELS` 與 stable-diffusion.cpp。

## 1. 現況

| 模型（id） | 類型 | 桌面版現在 | 網頁版現在 | llama.cpp（Vulkan）可接？ |
|---|---|---|---|---|
| qwen3-0.6b | 文字 LLM | 原生 OpenVINO（Intel）、llama.cpp（Vulkan／CPU，Q8_0） | WebGPU q4f16 → WASM（ONNX） | **已接**（`LLAMA_MODELS`，官方 `Qwen/Qwen3-0.6B-GGUF` Q8_0） |
| qwen3-1.7b | 文字 LLM | 原生 OpenVINO、llama.cpp（Q8_0） | 不可用（瀏覽器記憶體不足，留桌面版） | **已接**（官方 `Qwen/Qwen3-1.7B-GGUF` Q8_0） |
| qwen2.5-0.5b | 文字 LLM | 只在網頁版（ONNX，transformers.js） | 有 | 可接（官方 GGUF，見 §2） |
| qwen2.5-1.5b | 文字 LLM | 只在網頁版（建議 GPU） | 有 | 可接（官方 GGUF，見 §2） |
| smollm2-360m | 文字 LLM（英文為主） | 只在網頁版 | 有 | 可接（官方 GGUF，見 §2） |
| granite-4.0-350m | 文字 LLM（工具呼叫，未驗證） | 只在網頁版 | 有（未驗證） | 可接（官方 GGUF，見 §2） |
| granite-4.0-1b | 文字 LLM（工具呼叫） | 只在網頁版 | 有 | 可接（官方 GGUF，見 §2） |
| florence-2-base-ft、smolvlm-256m、vit-gpt2、llava-interleave-qwen-0.5b | 影像轉文字（VLM） | 網頁版（transformers.js） | 有 | **不可接**（見 §3） |
| depth-anything-v2-small、slimsam-77-uniform、movenet-thunder、whisper-base、multilingual-e5-small | 視覺／語音／嵌入 | 網頁版＋桌面 ONNX | 有 | 不屬於 llama.cpp 範圍 |
| SDXS-512（local_sd.js） | 生圖 | ORT：GPU 版 WebGPU（fp16）、CPU 版 wasm（int8） | 有 | **未接 stable-diffusion.cpp**（等放行） |

## 2. llama.cpp 候選（官方或 ggml-org 的 GGUF；社群轉檔不列）

以 Hugging Face API 實際查到的檔案與大小（2026-12-06）：

| 模型 | 官方倉庫 | 候選檔（大小） | 備註 |
|---|---|---|---|
| Qwen2.5 0.5B Instruct | `Qwen/Qwen2.5-0.5B-Instruct-GGUF` | `qwen2.5-0.5b-instruct-q8_0.gguf`（675,710,816 B）；q4_k_m 491,400,032 B | 官方有多種量化 |
| Qwen2.5 1.5B Instruct | `Qwen/Qwen2.5-1.5B-Instruct-GGUF` | `qwen2.5-1.5b-instruct-q8_0.gguf`（1,894,532,128 B）；q4_k_m 1,117,320,736 B | 同上 |
| SmolLM2 360M Instruct | `HuggingFaceTB/SmolLM2-360M-Instruct-GGUF` | `smollm2-360m-instruct-q8_0.gguf`（386,404,992 B）| 官方只有 Q8_0 |
| Granite 4.0 350M | `ibm-granite/granite-4.0-350m-GGUF` | `granite-4.0-350m-Q8_0.gguf`（378,138,016 B）；Q4_K_M 236,985,760 B | IBM 官方 |
| Granite 4.0 1B | `ibm-granite/granite-4.0-1b-GGUF` | `granite-4.0-1b-Q8_0.gguf`（1,737,791,232 B）；Q4_K_M 1,023,645,440 B | IBM 官方 |

與現有 `LLAMA_MODELS` 一致的規則：只用 Q8_0（或官方可用的量化），不接社群轉檔。

## 3. VLM（影像轉文字）經 llama.cpp mtmd：目前不可行

- `ggml-org/SmolVLM-256M-Instruct-GGUF` 官方（ggml-org）有 `SmolVLM-256M-Instruct-Q8_0.gguf`（175,054,528 B）與 `mmproj-SmolVLM-256M-Instruct-Q8_0.gguf`（103,769,856 B）。
- 但 `node-llama-cpp` **3.22.4** 的型別定義（`dist/**/*.d.ts`，本機 runtime `ai-temp\webnn-gui\app-ud\llama-runtime`）沒有 mtmd／多模態影像輸入的 API（搜尋 `mtmd`、`LlamaImage`、`loadImage`、`ImageEmbedding` 皆無）。
- 因此 VLM 不能直接走 node-llama-cpp。要做只有兩條路：(a) 改用 llama.cpp 自己的 `llama-server`（帶 `--mmproj`）子行程，需要另外打包 server 二進位與 Vulkan 版本；(b) 等 node-llama-cpp 支援 mtmd。兩條都超出目前任務的範圍，需要領導決定。

## 4. stable-diffusion.cpp

- 目前生圖是 `renderer/src/imagegen/local_sd.js`（SDXS-512，ORT：GPU 版用 WebGPU、CPU 版用 wasm）。沒有 stable-diffusion.cpp 的程式碼，也沒有 Vulkan 路線。
- 依領導指示，這一項等 go 才開始。

## 5. 建議順序（等放行後）

1. 文字 LLM：加 Qwen2.5 0.5B／1.5B、SmolLM2 360M、Granite 4.0 350M／1B 到 `LLAMA_MODELS`（官方 Q8_0），每個做 L1（正確答案、首 token、tok/s、WALLS）。
2. VLM：先決定 §3 的 (a) 或 (b)，再做。
3. stable-diffusion.cpp：等 go。

## 6. 留在網頁版（不接 llama.cpp，也不接 stable-diffusion.cpp）

| 功能 | 模型／程式 | 現在的路線 | 原因 |
|---|---|---|---|
| 語音合成（英文） | Kokoro TTS（ONNX，`renderer/src/tts/…`） | 網頁版（瀏覽器，ORT） | 不是 LLM，不在 llama.cpp 範圍 |
| 語音合成（多語） | MOSS-TTS-Nano（`FaMossTts`，ONNX） | 網頁版與桌面 ONNX | 同上 |
| 圖像轉 3D 的深度與分割 | Depth Anything V2 Small、SlimSAM 77 | 網頁版與桌面 ONNX（`/image-to-3d`） | 視覺模型，ONNX 路線 |
| 圖像轉 3D 的姿態 | MoveNet Thunder | 網頁版與桌面 ONNX | 同上 |
| MIDI（播放、轉 mp3、作曲、audio_to_midi） | 音樂工具（`toolNames: midi_*`，`audio_to_midi`） | 本機工具，不是推論模型 | 不屬於 LLM 或生圖，沒有 llama.cpp 候選 |
| 語音轉文字 | Whisper base（ONNX，`transcribe_media`） | 網頁版與桌面 ONNX | 音訊模型，不在 llama.cpp 範圍 |
| 嵌入 | multilingual-e5-small（ONNX） | 網頁版 | 嵌入模型，不在 llama.cpp 範圍 |
