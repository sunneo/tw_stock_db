'use strict';
/*
 * virtual_media.js — Wine-on-wasm 虛擬媒體最小核心（DESIGN.TODO.virtual-media.md）。
 *
 * 這一層只做可獨立驗證的純 JS/wasm-friendly 工作，不直接改 prefix：
 *   1. BlockDevice 抽象：memory / callback（host ISO、persistentStorage、terminal 內建映像）
 *   2. Copy-on-write overlay：寫入只進 overlay，base 永遠不被改
 *   3. ISO9660 primary volume 唯讀解析：list/stat/read（Joliet/Rock Ridge/UDF 待補）
 *   4. host 資料夾 provider 轉成同一種 volume 介面
 *   5. CD-ROM 描述子：dosdevice、MCI32/Drivers32 registry plan、audio track PCM 統計
 *
 * 所有 I/O 介面刻意同步：Wine unix host 目前是同步 LIBC。非同步來源（FAP/HTTP/
 * persistentStorage）應先由宿主預取/快取成 callback block device，再掛入。
 */

const SECTOR_SIZE = 2048;
const CD_AUDIO_SAMPLE_RATE = 44100;
const CD_AUDIO_CHANNELS = 2;
const CD_AUDIO_BITS = 16;

function asBytes(value, what = 'bytes') {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError(`${what} must be Uint8Array/ArrayBuffer`);
}

function checkBlockSize(blockSize) {
  if (!Number.isInteger(blockSize) || blockSize <= 0 || (blockSize & (blockSize - 1)) !== 0) {
    throw new RangeError(`invalid block size: ${blockSize}`);
  }
  return blockSize;
}

function checkRange(offset, length, size, what = 'range') {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > size) {
    throw new RangeError(`${what} out of bounds: offset=${offset} length=${length} size=${size}`);
  }
}

class MemoryBlockDevice {
  constructor(bytes, { blockSize = SECTOR_SIZE, readOnly = false, name = 'memory' } = {}) {
    this.bytes = asBytes(bytes);
    this.blockSize = checkBlockSize(blockSize);
    this.readOnly = !!readOnly;
    this.name = name;
  }
  get size() { return this.bytes.byteLength; }
  get blockCount() { return Math.ceil(this.size / this.blockSize); }
  read(offset, length) {
    checkRange(offset, length, this.size, 'memory read');
    return this.bytes.slice(offset, offset + length);
  }
  write(offset, data) {
    if (this.readOnly) throw new Error(`${this.name} is read-only`);
    const bytes = asBytes(data, 'write data');
    checkRange(offset, bytes.byteLength, this.size, 'memory write');
    this.bytes.set(bytes, offset);
    return bytes.byteLength;
  }
  readBlock(index) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.blockCount) throw new RangeError(`block out of bounds: ${index}`);
    const offset = index * this.blockSize;
    const out = new Uint8Array(this.blockSize);
    out.set(this.bytes.subarray(offset, Math.min(offset + this.blockSize, this.size)));
    return out;
  }
  writeBlock(index, data) {
    const bytes = asBytes(data, 'block data');
    if (bytes.byteLength !== this.blockSize) throw new RangeError(`block write must be ${this.blockSize} bytes`);
    return this.write(index * this.blockSize, bytes.subarray(0, Math.min(bytes.byteLength, this.size - index * this.blockSize)));
  }
}

/*
 * CallbackBlockDevice 是宿主後端的接點：
 *   read(offset,length)->Uint8Array, write(offset,bytes)->void (optional)
 * host ISO FAP、persistentStorage 映像、terminal 內建映像都以此形狀接入；
 * 真正的權限/持久化由宿主負責，本模組不假裝已取得授權。
 */
class CallbackBlockDevice {
  constructor({ size, blockSize = SECTOR_SIZE, read, write = null, name = 'callback' }) {
    if (!Number.isSafeInteger(size) || size < 0) throw new RangeError(`invalid device size: ${size}`);
    if (typeof read !== 'function') throw new TypeError('callback device requires read(offset,length)');
    this._size = size;
    this.blockSize = checkBlockSize(blockSize);
    this._read = read;
    this._write = write;
    this.name = name;
  }
  get size() { return this._size; }
  get readOnly() { return !this._write; }
  get blockCount() { return Math.ceil(this.size / this.blockSize); }
  read(offset, length) {
    checkRange(offset, length, this.size, 'callback read');
    const out = asBytes(this._read(offset, length), 'callback read result');
    if (out.byteLength !== length) throw new Error(`callback read returned ${out.byteLength}, expected ${length}`);
    return out.slice();
  }
  write(offset, data) {
    if (!this._write) throw new Error(`${this.name} is read-only`);
    const bytes = asBytes(data, 'write data');
    checkRange(offset, bytes.byteLength, this.size, 'callback write');
    this._write(offset, bytes.slice());
    return bytes.byteLength;
  }
  readBlock(index) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.blockCount) throw new RangeError(`block out of bounds: ${index}`);
    const offset = index * this.blockSize;
    const length = Math.min(this.blockSize, this.size - offset);
    const out = new Uint8Array(this.blockSize);
    out.set(this.read(offset, length));
    return out;
  }
  writeBlock(index, data) {
    const bytes = asBytes(data, 'block data');
    if (bytes.byteLength !== this.blockSize) throw new RangeError(`block write must be ${this.blockSize} bytes`);
    const offset = index * this.blockSize;
    return this.write(offset, bytes.subarray(0, Math.min(bytes.byteLength, this.size - offset)));
  }
}

/*
 * COW overlay：base 只讀；overlay store 可為 Map，或同步 KV 物件
 * {get(key), set(key,bytes), delete(key), keys()}。key 是十進位 block index。
 * partial write 先讀 base block 再覆寫，確保未寫 byte 保持 base 內容。
 */
class CowBlockDevice {
  constructor(base, { store = new Map(), name = 'cow' } = {}) {
    if (!base || typeof base.read !== 'function' || !Number.isSafeInteger(base.size)) throw new TypeError('COW base must be a block device');
    this.base = base;
    this.store = store;
    this.blockSize = checkBlockSize(base.blockSize || SECTOR_SIZE);
    this.name = name;
    this.readOnly = false;
  }
  get size() { return this.base.size; }
  get blockCount() { return Math.ceil(this.size / this.blockSize); }
  _get(index) {
    const value = this.store instanceof Map ? this.store.get(index) : this.store.get(String(index));
    return value === undefined || value === null ? null : asBytes(value, 'overlay block');
  }
  _set(index, bytes) {
    if (this.store instanceof Map) this.store.set(index, bytes.slice());
    else this.store.set(String(index), bytes.slice());
  }
  dirtyBlocks() {
    const keys = this.store instanceof Map ? [...this.store.keys()] : [...this.store.keys()];
    return keys.map(Number).filter(Number.isSafeInteger).sort((a, b) => a - b);
  }
  readBlock(index) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.blockCount) throw new RangeError(`block out of bounds: ${index}`);
    const overlay = this._get(index);
    if (overlay) {
      if (overlay.byteLength !== this.blockSize) throw new Error(`overlay block ${index} has ${overlay.byteLength} bytes`);
      return overlay.slice();
    }
    if (typeof this.base.readBlock === 'function') return this.base.readBlock(index);
    const offset = index * this.blockSize;
    const out = new Uint8Array(this.blockSize);
    out.set(this.base.read(offset, Math.min(this.blockSize, this.size - offset)));
    return out;
  }
  writeBlock(index, data) {
    const bytes = asBytes(data, 'block data');
    if (bytes.byteLength !== this.blockSize) throw new RangeError(`block write must be ${this.blockSize} bytes`);
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.blockCount) throw new RangeError(`block out of bounds: ${index}`);
    this._set(index, bytes);
    return Math.min(this.blockSize, this.size - index * this.blockSize);
  }
  read(offset, length) {
    checkRange(offset, length, this.size, 'cow read');
    const out = new Uint8Array(length);
    let done = 0;
    while (done < length) {
      const pos = offset + done;
      const index = Math.floor(pos / this.blockSize);
      const within = pos - index * this.blockSize;
      const take = Math.min(length - done, this.blockSize - within);
      out.set(this.readBlock(index).subarray(within, within + take), done);
      done += take;
    }
    return out;
  }
  write(offset, data) {
    const bytes = asBytes(data, 'write data');
    checkRange(offset, bytes.byteLength, this.size, 'cow write');
    let done = 0;
    while (done < bytes.byteLength) {
      const pos = offset + done;
      const index = Math.floor(pos / this.blockSize);
      const within = pos - index * this.blockSize;
      const take = Math.min(bytes.byteLength - done, this.blockSize - within);
      const block = this.readBlock(index);
      block.set(bytes.subarray(done, done + take), within);
      this._set(index, block);
      done += take;
    }
    return bytes.byteLength;
  }
  discard() {
    for (const index of this.dirtyBlocks()) {
      if (this.store instanceof Map) this.store.delete(index);
      else this.store.delete(String(index));
    }
  }
}

function u32le(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}
function bothEndian32(bytes, offset) {
  const le = u32le(bytes, offset);
  const be = ((bytes[offset + 4] << 24) | (bytes[offset + 5] << 16) | (bytes[offset + 6] << 8) | bytes[offset + 7]) >>> 0;
  if (le !== be) throw new Error(`ISO9660 both-endian mismatch at ${offset}: ${le} != ${be}`);
  return le;
}
function trimIsoText(bytes) {
  return new TextDecoder('ascii').decode(bytes).replace(/\0.*$/s, '').trim();
}
function normalizeIsoName(raw, isDirectory) {
  if (raw.length === 1 && raw[0] === 0) return '.';
  if (raw.length === 1 && raw[0] === 1) return '..';
  let name = new TextDecoder('ascii').decode(raw);
  if (!isDirectory) name = name.replace(/;\d+$/, '');
  if (name.endsWith('.')) name = name.slice(0, -1);
  return name;
}
function splitPath(path) {
  const clean = String(path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!clean) return [];
  const parts = clean.split('/').filter(Boolean);
  if (parts.some((p) => p === '.' || p === '..')) throw new Error(`path traversal is not allowed: ${path}`);
  return parts;
}

class Iso9660Volume {
  constructor(device) {
    if (!device || typeof device.read !== 'function') throw new TypeError('ISO9660 requires a block device');
    this.device = device;
    this.sectorSize = SECTOR_SIZE;
    if (device.size < 17 * SECTOR_SIZE) throw new Error('image too small for ISO9660 primary volume descriptor');
    const pvd = device.read(16 * SECTOR_SIZE, SECTOR_SIZE);
    if (pvd[0] !== 1 || trimIsoText(pvd.subarray(1, 6)) !== 'CD001' || pvd[6] !== 1) {
      throw new Error('not an ISO9660 primary volume descriptor at sector 16');
    }
    this.systemId = trimIsoText(pvd.subarray(8, 40));
    this.volumeId = trimIsoText(pvd.subarray(40, 72));
    this.volumeSpaceSize = bothEndian32(pvd, 80);
    this.logicalBlockSize = pvd[128] | (pvd[129] << 8);
    if (this.logicalBlockSize !== SECTOR_SIZE) throw new Error(`unsupported ISO9660 logical block size: ${this.logicalBlockSize}`);
    this.root = this._parseRecord(pvd, 156);
    if (!this.root || !this.root.isDirectory) throw new Error('ISO9660 root directory record missing');
    this._dirCache = new Map(); // extent:size -> entries；lazy provider 反覆 stat/list 不重讀目錄 sector
  }
  _parseRecord(bytes, offset) {
    const length = bytes[offset];
    if (!length) return null;
    if (length < 34 || offset + length > bytes.byteLength) throw new Error(`invalid ISO9660 directory record at ${offset}`);
    const extent = bothEndian32(bytes, offset + 2);
    const size = bothEndian32(bytes, offset + 10);
    const flags = bytes[offset + 25];
    const nameLength = bytes[offset + 32];
    if (33 + nameLength > length) throw new Error('ISO9660 file identifier overruns directory record');
    const rawName = bytes.subarray(offset + 33, offset + 33 + nameLength);
    const isDirectory = (flags & 2) !== 0;
    return {
      name: normalizeIsoName(rawName, isDirectory),
      rawName: new TextDecoder('ascii').decode(rawName),
      extent,
      size,
      isDirectory,
      flags,
      multiExtent: (flags & 0x80) !== 0,
    };
  }
  _entries(record) {
    if (!record.isDirectory) throw new Error(`${record.name} is not a directory`);
    const cacheKey = record.extent + ':' + record.size;
    const cached = this._dirCache.get(cacheKey);
    if (cached) return cached;
    const data = this.device.read(record.extent * SECTOR_SIZE, record.size);
    const entries = [];
    for (let sector = 0; sector < data.byteLength; sector += SECTOR_SIZE) {
      let offset = sector;
      const end = Math.min(sector + SECTOR_SIZE, data.byteLength);
      while (offset < end) {
        const length = data[offset];
        if (length === 0) break; // records never cross a logical sector
        const entry = this._parseRecord(data, offset);
        if (entry && entry.name !== '.' && entry.name !== '..') entries.push(entry);
        offset += length;
      }
    }
    this._dirCache.set(cacheKey, entries);
    return entries;
  }
  _resolve(path) {
    let record = this.root;
    for (const part of splitPath(path)) {
      if (!record.isDirectory) throw new Error(`${record.name} is not a directory`);
      const wanted = part.toUpperCase();
      const next = this._entries(record).find((entry) => entry.name.toUpperCase() === wanted);
      if (!next) return null;
      record = next;
    }
    return record;
  }
  stat(path = '') {
    const record = this._resolve(path);
    if (!record) return null;
    return { name: record.name, size: record.size, isDirectory: record.isDirectory, extent: record.extent, multiExtent: record.multiExtent };
  }
  list(path = '') {
    const record = this._resolve(path);
    if (!record) return null;
    return this._entries(record).map((entry) => ({
      name: entry.name,
      size: entry.size,
      isDirectory: entry.isDirectory,
      extent: entry.extent,
      multiExtent: entry.multiExtent,
    }));
  }
  read(path, offset = 0, length = null) {
    const record = this._resolve(path);
    if (!record) throw new Error(`ISO9660 file not found: ${path}`);
    if (record.isDirectory) throw new Error(`${path} is a directory`);
    if (record.multiExtent) throw new Error(`ISO9660 multi-extent files are not supported yet: ${path}`);
    const wanted = length === null ? record.size - offset : length;
    checkRange(offset, wanted, record.size, 'ISO9660 file read');
    return this.device.read(record.extent * SECTOR_SIZE + offset, wanted);
  }
}

/*
 * host 資料夾 provider 與 host_overlay.js 相同形狀：
 * stat(rel)->{size,isDirectory}|null, list(rel)->names|null, read(rel,off,len)->bytes。
 * 這讓「資料夾當光碟」與 ISO 走同一個 volume 介面；路徑穿越在此拒絕。
 */
class FolderVolume {
  constructor(provider, { volumeId = 'FOLDER' } = {}) {
    if (!provider || typeof provider.stat !== 'function' || typeof provider.list !== 'function' || typeof provider.read !== 'function') {
      throw new TypeError('folder volume requires stat/list/read provider');
    }
    this.provider = provider;
    this.volumeId = volumeId;
  }
  _rel(path) { return splitPath(path).join('/'); }
  stat(path = '') {
    const rel = this._rel(path);
    const st = this.provider.stat(rel);
    if (!st) return null;
    return { name: rel.split('/').pop() || '', size: st.size, isDirectory: !!st.isDirectory };
  }
  list(path = '') {
    const rel = this._rel(path);
    const names = this.provider.list(rel);
    if (!names) return null;
    return names.map((name) => {
      const child = rel ? `${rel}/${name}` : name;
      const st = this.provider.stat(child);
      return { name, size: st ? st.size : 0, isDirectory: !!(st && st.isDirectory) };
    });
  }
  read(path, offset = 0, length = null) {
    const rel = this._rel(path);
    const st = this.provider.stat(rel);
    if (!st) throw new Error(`folder file not found: ${path}`);
    if (st.isDirectory) throw new Error(`${path} is a directory`);
    const wanted = length === null ? st.size - offset : length;
    checkRange(offset, wanted, st.size, 'folder file read');
    return asBytes(this.provider.read(rel, offset, wanted), 'folder read result').slice();
  }
}

function analyzePcm16(bytes, { channels = CD_AUDIO_CHANNELS, sampleRate = CD_AUDIO_SAMPLE_RATE } = {}) {
  const pcm = asBytes(bytes, 'PCM bytes');
  if (pcm.byteLength % 2 !== 0) throw new RangeError('PCM16 byte length must be even');
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let sumSquares = 0;
  let nonzero = 0;
  let peak = 0;
  const samples = pcm.byteLength / 2;
  for (let i = 0; i < samples; i++) {
    const sample = view.getInt16(i * 2, true);
    const normalized = sample / 32768;
    sumSquares += normalized * normalized;
    if (sample !== 0) nonzero++;
    peak = Math.max(peak, Math.abs(normalized));
  }
  return {
    bytes: pcm.byteLength,
    samples,
    frames: channels ? Math.floor(samples / channels) : samples,
    channels,
    sampleRate,
    durationSeconds: channels && sampleRate ? samples / channels / sampleRate : 0,
    nonzeroSamples: nonzero,
    rms: samples ? Math.sqrt(sumSquares / samples) : 0,
    peak,
  };
}

function normalizeDriveLetter(letter = 'D') {
  const normalized = String(letter).toUpperCase().replace(/:$/, '');
  if (!/^[A-Z]$/.test(normalized)) throw new RangeError(`invalid drive letter: ${letter}`);
  if (normalized === 'C' || normalized === 'Z') throw new RangeError(`drive ${normalized}: is already used by the Wine prefix`);
  return normalized;
}

/*
 * 只回傳「應該套用什麼」的 plan，不假裝 registry/dosdevice 已寫入。
 * 下一步整合點：unix_host.setupPrefix() 建 dosdevices/<letter>:，
 * wsrv_host.createDriveLinks() 建 \\DosDevices\\<LETTER>:，prefix registry seed
 * 寫入 MCI32/Drivers32。mcicda 本體與音訊 unix 側仍是 DESIGN.TODO.wine-audio。
 */
function cdromMountPlan({ letter = 'D', volumeId = '', audioTrackCount = 0 } = {}) {
  const drive = normalizeDriveLetter(letter);
  return {
    drive: `${drive}:`,
    driveType: 'cdrom',
    volumeId,
    dosdevice: {
      unixPath: `/wineprefix/dosdevices/${drive.toLowerCase()}:`,
      unixTarget: `/wineprefix/virtual-media/${drive.toLowerCase()}`,
      ntName: `\\DosDevices\\${drive}:`,
      ntTarget: `\\??\\unix\\wineprefix\\virtual-media\\${drive.toLowerCase()}`,
    },
    registry: [
      { key: 'HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows NT\\CurrentVersion\\MCI32', name: 'CDAudio', value: 'mcicda.dll' },
      // 目前 prefix 的 Drivers32 為空；正確驅動檔名取決於尚未實作的 unix 音訊側，
      // 因此只列出必須補齊的名稱，不捏造 value（見 DESIGN.TODO.wine-audio.md）。
      { key: 'HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Drivers32', name: 'wave', value: null, status: 'requires-audio-driver' },
      { key: 'HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Drivers32', name: 'midi', value: null, status: 'requires-audio-driver' },
      { key: 'HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Drivers32', name: 'mixer', value: null, status: 'requires-audio-driver' },
      { key: 'HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Drivers32', name: 'aux', value: null, status: 'requires-audio-driver' },
    ],
    audio: {
      trackCount: audioTrackCount,
      format: { sampleRate: CD_AUDIO_SAMPLE_RATE, channels: CD_AUDIO_CHANNELS, bitsPerSample: CD_AUDIO_BITS, encoding: 'pcm_s16le' },
      hostSink: 'renderer/src/gui/audio_host.js stream_open/stream_queue',
    },
  };
}

/*
 * 把 volume 遞迴展開成 overlay 用的 {相對路徑: bytes} 樹（HANDOFF 2.124）。
 * 這是目前同步 LIBC 下的最小接線：ISO／資料夾先 materialize 再掛 overlay；
 * 大映像的 block/range lazy read 仍是後續工作，超過上限明確丟錯不截斷。
 */
function materializeVolume(volume, { maxFiles = 4096, maxBytes = 256 * 1024 * 1024 } = {}) {
  const files = {}; let total = 0;
  const walk = (rel) => {
    const entries = volume.list(rel);
    if (!entries) throw new Error(`virtual media: cannot list ${rel || '/'}`);
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory) { walk(child); continue; }
      if (Object.keys(files).length >= maxFiles) throw new RangeError(`virtual media: more than ${maxFiles} files`);
      const bytes = volume.read(child);
      total += bytes.byteLength;
      if (total > maxBytes) throw new RangeError(`virtual media: more than ${maxBytes} bytes materialized`);
      files[child] = bytes;
    }
  };
  walk('');
  return files;
}

/*
 * Lazy volume provider：把 Iso9660Volume/FolderVolume 轉成 overlay provider 介面
 * （stat/list/read，與 mount_provider.js MountProvider 同形狀），檔案內容按需
 * 以 offset/length 讀 sector，不整棵 materialize——482MB/662MB ISO 不再撞
 * materializeVolume 的 256MB/4096 檔上限，記憶體只留映像本身一份。
 * extra＝疊在根目錄的 {相對路徑: bytes}（.windows-label/.windows-serial），
 * 與 MountProvider.extra 同語意；換片＝換一個 provider 重新掛。
 */
class VolumeProvider {
  constructor(volume, { extra = {} } = {}) {
    if (!volume || typeof volume.stat !== 'function' || typeof volume.list !== 'function' || typeof volume.read !== 'function') {
      throw new TypeError('volume provider requires stat/list/read volume');
    }
    this.volume = volume;
    this.extra = extra || {};
    this.stats = { stat: 0, list: 0, reads: 0, bytes: 0 };
  }
  stat(rel) {
    if (this.extra[rel]) return { size: this.extra[rel].length, isDirectory: false };
    if (rel === '') return { size: 0, isDirectory: true };
    this.stats.stat++;
    const st = this.volume.stat(rel);
    return st ? { size: st.isDirectory ? 0 : st.size, isDirectory: !!st.isDirectory } : null;
  }
  list(rel) {
    const st = this.stat(rel);
    if (!st || !st.isDirectory) return null;
    this.stats.list++;
    const entries = this.volume.list(rel);
    if (!entries) return null;
    const out = new Set(entries.map((e) => e.name));
    const pre = rel ? rel + '/' : '';
    for (const k of Object.keys(this.extra)) if (k.startsWith(pre)) out.add(k.slice(pre.length).split('/')[0]);
    return [...out];
  }
  read(rel, off, len) {
    const x = this.extra[rel];
    if (x) return x.subarray(off, Math.min(off + len, x.length));
    const st = this.volume.stat(rel);
    if (!st || st.isDirectory) throw new Error(`virtual media: cannot read ${rel}`);
    const n = Math.max(0, Math.min(len, st.size - off));
    this.stats.reads++;
    this.stats.bytes += n;
    return n ? this.volume.read(rel, off, n) : new Uint8Array(0);
  }
}
function createVirtualCdrom({ device = null, folderProvider = null, letter = 'D', audioTracks = [] } = {}) {
  if (!!device === !!folderProvider) throw new TypeError('provide exactly one of device or folderProvider');
  const volume = device ? new Iso9660Volume(device) : new FolderVolume(folderProvider);
  const tracks = audioTracks.map((track, index) => {
    const pcm = asBytes(track.pcm || track.bytes || track, `audio track ${index + 1}`);
    return {
      number: index + 1,
      title: track.title || '',
      pcm,
      stats: analyzePcm16(pcm),
    };
  });
  return {
    device,
    volume,
    audioTracks: tracks,
    plan: cdromMountPlan({ letter, volumeId: volume.volumeId || '', audioTrackCount: tracks.length }),
    readAudioTrack(number) {
      const track = tracks[number - 1];
      if (!track) throw new RangeError(`audio track out of bounds: ${number}`);
      return track.pcm.slice();
    },
  };
}

module.exports = {
  SECTOR_SIZE,
  CD_AUDIO_SAMPLE_RATE,
  CD_AUDIO_CHANNELS,
  CD_AUDIO_BITS,
  MemoryBlockDevice,
  CallbackBlockDevice,
  CowBlockDevice,
  Iso9660Volume,
  FolderVolume,
  analyzePcm16,
  cdromMountPlan,
  materializeVolume,
  VolumeProvider,
  createVirtualCdrom,
};
