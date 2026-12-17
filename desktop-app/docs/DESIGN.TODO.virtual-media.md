# DESIGN.TODO.virtual-media — CD-ROM／loopback 虛擬媒體（未完成）

狀態：最小核心（§2.119）＋資料 CD 掛 D: 全鏈已落地並以 guest probe 驗證（§2.124：ISO 與資料夾、DRIVE_CDROM、label/CDFS、列舉與讀檔）；mcicda/cdaudio PCM 尚未接，不能宣稱 Quake CDAUDIO 已修好。

## 目標

讓 Wine 客體看到真正的虛擬光碟機，而不是只多一個普通資料夾：

1. **身分層**：`dosdevices/d:`、`\DosDevices\D:`、drive type = CD-ROM、volume label/serial、MCI32/Drivers32 registry。
2. **資料層**：host ISO9660 映像或 host 資料夾，以唯讀 volume 暴露給客體檔案 API。
3. **音訊層**：CD audio track 以 44.1 kHz／16-bit／stereo PCM 送到 Web Audio，並以 RMS／非零樣本驗證真的有聲。
4. **loopback 層**：terminal 內建映像、persistentStorage 映像與一般 block device 共用同一抽象；需要可寫時只寫 copy-on-write overlay，不改 base。

## 現況證據

- prefix 目前只有 `c:` 與 `z:`：`unix_host.js setupPrefix()` 建 unix 側 symlink，`wsrv_host.js createDriveLinks()` 建 wineserver 物件名稱；沒有 CD-ROM dosdevice。
- prefix `system.reg` 的 `MCI32` 已有 `CDAudio=mcicda.dll` 等對映，但 `Drivers32` 為空；Quake CDAUDIO 仍回 306（§2.113）。
- `mcicda.dll` 等音訊 DLL 只在本地 manifest，尚未上傳 wspi-wasm-assets；unix 音訊側亦未實作（`DESIGN.TODO.wine-audio.md`）。
- 宿主 Web Audio 入口已存在：`renderer/src/gui/audio_host.js` 的 `stream_open/stream_queue/stream_pause/stream_queued/stream_clear/stream_close`。

## 檔案區塊對照

| 區塊 | 檔案 | 角色 |
|---|---|---|
| 虛擬媒體核心 | `renderer/src/winewasm/wine-native/virtual_media.js` | BlockDevice、COW、ISO9660、FolderVolume、CD-ROM plan、PCM 統計 |
| 核心測試 | `renderer/src/winewasm/wine-native/virtual_media.test.js` | 合成 ISO、COW、資料夾、PCM、registry plan |
| Unix prefix | `renderer/src/winewasm/wine-native/unix_host.js` | 下一步：依 plan 建 `dosdevices/<letter>:` 與 virtual-media mount |
| Wineserver 名稱 | `renderer/src/winewasm/wine-native/wsrv_host.js` | 下一步：`createDriveLinks()` 加入 CD-ROM drive |
| 宿主覆蓋層先例 | `renderer/src/winewasm/wine-native/host_overlay.js` | provider 形狀 `stat/list/read`，FolderVolume 沿用 |
| 音訊出口 | `renderer/src/gui/audio_host.js` | Web Audio PCM 排程；cdaudio 驗證 sink |
| 音訊設計 | `docs/DESIGN.TODO.wine-audio.md` | winmm/dsound/mmdevapi/mcicda 橋接路線 |
| 量測 | `renderer/src/winewasm/wine-native/tools/x86_sampler.js` | 下一步：攔 PCM 存 WAV、算 RMS/非零樣本 |

## 已落地介面（§2.119）

### Block device

同步介面（配合目前同步 LIBC）：

```js
device.size
device.blockSize
device.read(offset, length) -> Uint8Array
device.write(offset, bytes) // read-only 後端丟錯
device.readBlock(index) -> Uint8Array(blockSize)
device.writeBlock(index, bytes)
```

後端：

- `MemoryBlockDevice`：terminal 內建映像、測試映像；可唯讀。
- `CallbackBlockDevice`：host ISO FAP、persistentStorage、HTTP 預取快取的接點。非同步來源必須先由宿主預取/快取；核心不假裝同步等待網路。
- `CowBlockDevice`：base 永遠不改，partial write 先讀 base block 再寫 overlay；overlay 可用 `Map` 或同步 KV `{get,set,delete,keys}`，供 persistentStorage adapter 使用。

### Volume

- `Iso9660Volume`：解析 sector 16 primary volume descriptor、root record、目錄 record；`list/stat/read`，大小寫不敏感，去除 `;1` version suffix，拒絕 `..`。
- `FolderVolume`：host 資料夾 provider 轉成相同 `list/stat/read`。
- 尚未支援：Joliet、Rock Ridge、UDF、multi-extent、El Torito、混合 mode2/raw sector、CD-Text。遇到 multi-extent 明確丟錯，不回傳截斷資料冒充成功。

### CD-ROM plan

`createVirtualCdrom({device|folderProvider, letter, audioTracks})` 回傳 volume、audio tracks 與 plan。plan 明確列出：

- unix dosdevice：`/wineprefix/dosdevices/d:` → `/wineprefix/virtual-media/d`
- NT 名稱：`\DosDevices\D:` → `\??\unix\wineprefix\virtual-media\d`
- MCI32：`CDAudio=mcicda.dll`（已在現有 prefix 驗證）
- Drivers32：`wave/midi/mixer/aux` 必須補齊，但 value 標為 `null + requires-audio-driver`；正確驅動取決於尚未完成的 unix 音訊側，不捏造檔名。
- audio format：44.1 kHz、stereo、PCM s16le；`analyzePcm16()` 回傳 frames、duration、nonzeroSamples、RMS、peak。

## 接線順序

1. **只掛資料 CD（已完成 §2.124）**：sampler/host 接受 ISO 或資料夾，`unix_host.setupPrefix()` 依 plan 建 dosdevice，`wsrv_host.createDriveLinks()` 加 D:；驗證 `GetLogicalDrives`、`GetDriveType(D:)=DRIVE_CDROM`、volume label、目錄與檔案讀取。
2. **registry seed**：把 MCI32/Drivers32 plan 寫入 prefix 產生流程；Drivers32 value 等音訊 unix 側定案後才填，不先寫假驅動。
3. **mcicda**：補齊 manifest 資產並追 MCI_OPEN element；目標是 CDAUDIO 不再回 306，且能列 track、play/pause/stop/seek。
4. **cdaudio PCM**：track PCM 進 `audio_host.stream_queue`；sampler 同步攔截 WAV，HANDOFF 記錄 RMS、非零樣本、peak、duration。靜音 track 必須明確顯示 RMS=0，不算驗證通過。
5. **loopback 可寫映像**：terminal 內建映像以 `MemoryBlockDevice(readOnly=true)` 為 base，外加 `CowBlockDevice`；persistentStorage adapter 實作同步 KV 或預取快取，overlay 可清除/匯出。
6. **格式擴充**：Joliet 長檔名優先，其次 Rock Ridge、UDF、multi-extent；每種格式用合成映像或公開測試映像附回歸。

## 安全與邊界

- host 路徑只經使用者授權的 provider/FAP 進入；核心拒絕 volume path traversal。
- ISO/資料夾預設唯讀；可寫需求走 COW，不直接改使用者 ISO 或資料夾。
- 大映像不可整檔載入 renderer：正式 host adapter 應以 block/range read 與快取接入；`MemoryBlockDevice` 只適合內建小映像與測試。
- 不讀、不提交 `builtin-secrets.json`；虛擬媒體 plan 不包含任何 credential。

## 驗證原則

- 單元測試先證明 ISO 解析、COW 不改 base、資料夾 volume、PCM 統計與 plan。
- 整合測試再證明客體 API：drive type、volume、檔案內容 hash、MCI track 狀態。
- 音訊最後證明 PCM：WAV + RMS/非零樣本/peak；API 回成功但 RMS=0 視為未通。
