# DESIGN.TODO.wine-audio — Wine 客體音訊到 Web Audio（未完成）

狀態：診斷完成（HANDOFF §2.113）；PCM 橋接核心已落地（§2.122，`pcm_bridge.js`：格式轉換／capture sink／WAV／MCI cdaudio 播放狀態機），但 waveOut/DirectSound/mcicda 尚未接上，缺客體 PCM 出口。

## 現況（2026-12-18 實測）

- 資產 PE：winmm/dsound 在 manifest 內；mcicda/mciwave/mciseq/midimap/mmdevapi/mciavi32/mciqtz32 已加入本地 manifest（94 檔）後 mmdevapi 可被 dsound 載入，mcicda 仍未載入（MCI_OPEN 先失敗，疑無 CDROM dosdevice）。
- prefix registry：`MCI32` 對映齊全；`Drivers32` 空（wave/midi/mixer/aux 無驅動）→ waveOut 無裝置。
- unix_min.wasm 無音訊 unix 側（無 winepulse/winealsa unix 部分）；PE 側 winepulse.drv/winealsa.drv 在 extra-dlls，但無 unix 對端不可用。
- 宿主：`renderer/src/gui/audio_host.js` stream_open/stream_queue/stream_pause/stream_queued/stream_clear/stream_close（16-bit PCM、AudioBufferSource 排程）；測試 `audio_host.test.js`。

## 檔案區塊對照

| 區塊 | 檔案 | 角色 |
|---|---|---|
| 宿主串流 | `renderer/src/gui/audio_host.js` | Web Audio 排程，PCM 入口（stream_queue 收 base64 s16le） |
| PCM 橋接核心 | `renderer/src/winewasm/wine-native/pcm_bridge.js` | 客體格式（8-bit unsigned／16-bit、mono/stereo、任意取樣率）轉 canonical 44100 stereo s16le；`PcmCaptureSink` 統計 RMS/peak/nonzero、匯出 WAV、base64 drain 餵 stream_queue；`CdAudioPlayer` 是 MCI cdaudio 語意核心（play from/to、pause/resume/stop/seek、pump 拉 PCM），tracks 直接吃 virtual_media 的 audioTracks |
| 客體執行 | `renderer/src/winewasm/wine-native/m0_run.js`、`unix_host.js`、`wsrv_host.js` | 客體/Unix 側宿主，橋接掛點候選 |
| GUI 驅動先例 | `renderer/src/winewasm/wine-native/wasmdrv.c` | unix 側驅動以 host import 送畫面；音訊驅動比照（wasm_audio_* import） |
| 量測 | `renderer/src/winewasm/wine-native/tools/x86_sampler.js` | sampler 攔 PCM 存 WAV、算 RMS/非零樣本 |
| 資產 | `muse-wine-assets/wine/manifest.json`（本地） | 音訊 DLL 清單，待上傳 wspi-wasm-assets |

## 路線（依序）

1. MCI：攔 mciSendCommand 確認 Quake CDAUDIO element；加虛擬 CD dosdevice（virtual_media plan 已備，§2.119），MCI 命令對映 `CdAudioPlayer`、pump PCM 進 `PcmCaptureSink`，目標不再回 306。
2. waveOut：Drivers32 登錄 wave 驅動；最小 host 橋把 waveOutWrite 緩衝經 `PcmCaptureSink` 轉 stream_queue，sampler 存 WAV/RMS 驗證有聲資料。
3. DirectSound：dsound buffer lock/play 轉同一 sink/串流（先 2D 混音，3D 後補）。
4. mmdevapi/WASAPI：unix 側 stub 到同一橋，取樣率轉換與延遲量測。
5. midiOut/MCI sequencer：先 stub 成功回傳，後接 Web Audio 合成。

## 驗證原則

不只看 API 回成功：sampler 側攔 PCM，存 WAV 並統計 RMS 與非零樣本數，數字寫 HANDOFF。
