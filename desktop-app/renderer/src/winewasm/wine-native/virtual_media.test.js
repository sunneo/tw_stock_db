'use strict';
const assert = require('assert');
const {
  SECTOR_SIZE,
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
} = require('./virtual_media.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('ok -', name);
}
function both32(buf, offset, value) {
  buf.writeUInt32LE(value, offset);
  buf.writeUInt32BE(value, offset + 4);
}
function record(extent, size, flags, name) {
  const nameBytes = Buffer.isBuffer(name) ? name : Buffer.from(name, 'ascii');
  const length = 33 + nameBytes.length + (nameBytes.length % 2 === 0 ? 1 : 0);
  const buf = Buffer.alloc(length);
  buf[0] = length;
  both32(buf, 2, extent);
  both32(buf, 10, size);
  buf[25] = flags;
  buf[32] = nameBytes.length;
  nameBytes.copy(buf, 33);
  return buf;
}
function makeIso() {
  const sectors = 26;
  const iso = Buffer.alloc(sectors * SECTOR_SIZE);
  const pvd = 16 * SECTOR_SIZE;
  iso[pvd] = 1;
  iso.write('CD001', pvd + 1, 'ascii');
  iso[pvd + 6] = 1;
  iso.write('FA_TEST_SYSTEM', pvd + 8, 'ascii');
  iso.write('QUAKE_CD', pvd + 40, 'ascii');
  both32(iso, pvd + 80, sectors);
  iso.writeUInt16LE(SECTOR_SIZE, pvd + 128);
  iso.writeUInt16BE(SECTOR_SIZE, pvd + 130);
  record(20, SECTOR_SIZE, 2, Buffer.from([0])).copy(iso, pvd + 156);

  const hello = Buffer.from('hello virtual cdrom\n');
  const big = Buffer.alloc(5000);
  for (let i = 0; i < big.length; i++) big[i] = i % 251;
  hello.copy(iso, 22 * SECTOR_SIZE);
  big.copy(iso, 23 * SECTOR_SIZE); // spans three logical sectors

  const sub = Buffer.concat([
    record(21, SECTOR_SIZE, 2, Buffer.from([0])),
    record(20, SECTOR_SIZE, 2, Buffer.from([1])),
    record(23, big.length, 0, 'BIG.BIN;1'),
  ]);
  sub.copy(iso, 21 * SECTOR_SIZE);

  const root = Buffer.concat([
    record(20, SECTOR_SIZE, 2, Buffer.from([0])),
    record(20, SECTOR_SIZE, 2, Buffer.from([1])),
    record(22, hello.length, 0, 'README.TXT;1'),
    record(21, SECTOR_SIZE, 2, 'DATA'),
  ]);
  root.copy(iso, 20 * SECTOR_SIZE);
  return { iso, hello, big };
}

test('memory and callback block devices enforce bounds/read-only', () => {
  const mem = new MemoryBlockDevice(Buffer.from([1, 2, 3, 4]), { blockSize: 4, readOnly: true });
  assert.deepStrictEqual([...mem.read(1, 2)], [2, 3]);
  assert.throws(() => mem.write(0, Buffer.from([9])), /read-only/);
  assert.throws(() => mem.read(3, 2), /out of bounds/);

  const backing = Buffer.from('abcdef');
  const cb = new CallbackBlockDevice({
    size: backing.length,
    blockSize: 2,
    read: (off, len) => backing.subarray(off, off + len),
    write: (off, bytes) => bytes.forEach((b, i) => { backing[off + i] = b; }),
  });
  cb.write(2, Buffer.from('XY'));
  assert.strictEqual(backing.toString(), 'abXYef');
  assert.deepStrictEqual([...cb.readBlock(1)], [...Buffer.from('XY')]);
});

test('COW overlay preserves base and partial writes', () => {
  const baseBytes = Buffer.alloc(4096, 0x11);
  const base = new MemoryBlockDevice(baseBytes, { readOnly: true });
  const cow = new CowBlockDevice(base);
  cow.write(2046, Buffer.from([1, 2, 3, 4, 5]));
  assert.deepStrictEqual(cow.dirtyBlocks(), [0, 1]);
  assert.deepStrictEqual([...cow.read(2044, 8)], [0x11, 0x11, 1, 2, 3, 4, 5, 0x11]);
  assert.strictEqual(baseBytes[2046], 0x11);
  cow.discard();
  assert.deepStrictEqual(cow.dirtyBlocks(), []);
  assert.strictEqual(cow.read(2046, 1)[0], 0x11);
});

test('ISO9660 primary volume lists and reads nested files', () => {
  const { iso, hello, big } = makeIso();
  const volume = new Iso9660Volume(new MemoryBlockDevice(iso, { readOnly: true }));
  assert.strictEqual(volume.volumeId, 'QUAKE_CD');
  assert.deepStrictEqual(volume.list('').map((x) => x.name), ['README.TXT', 'DATA']);
  assert.strictEqual(volume.stat('data').isDirectory, true);
  assert.deepStrictEqual(Buffer.from(volume.read('readme.txt')), hello);
  assert.deepStrictEqual(Buffer.from(volume.read('DATA/BIG.BIN', 4090, 20)), big.subarray(4090, 4110));
  assert.strictEqual(volume.stat('missing.txt'), null);
  assert.throws(() => volume.read('../README.TXT'), /traversal/);
  assert.throws(() => new Iso9660Volume(new MemoryBlockDevice(Buffer.alloc(17 * SECTOR_SIZE))), /not an ISO9660/);
});

test('folder provider exposes the same volume interface', () => {
  const files = new Map([
    ['', { size: 0, isDirectory: true }],
    ['README.TXT', { size: 5, isDirectory: false, data: Buffer.from('hello') }],
    ['DATA', { size: 0, isDirectory: true }],
    ['DATA/TRACK.PCM', { size: 4, isDirectory: false, data: Buffer.from([0, 0, 255, 127]) }],
  ]);
  const provider = {
    stat: (rel) => files.get(rel) || null,
    list: (rel) => rel === '' ? ['README.TXT', 'DATA'] : rel === 'DATA' ? ['TRACK.PCM'] : null,
    read: (rel, off, len) => files.get(rel).data.subarray(off, off + len),
  };
  const volume = new FolderVolume(provider, { volumeId: 'FOLDER_CD' });
  assert.strictEqual(volume.volumeId, 'FOLDER_CD');
  assert.deepStrictEqual(volume.list('DATA').map((x) => x.name), ['TRACK.PCM']);
  assert.strictEqual(Buffer.from(volume.read('README.TXT')).toString(), 'hello');
  assert.throws(() => volume.read('../secret'), /traversal/);
});

test('CD audio PCM analysis reports nonzero/RMS/peak', () => {
  const pcm = Buffer.alloc(44100 * 2 * 2); // one second stereo silence
  for (let frame = 0; frame < 44100; frame++) {
    const value = Math.round(Math.sin(frame / 44100 * Math.PI * 2 * 440) * 16384);
    pcm.writeInt16LE(value, frame * 4);
    pcm.writeInt16LE(value, frame * 4 + 2);
  }
  const stats = analyzePcm16(pcm);
  assert.strictEqual(stats.frames, 44100);
  assert.strictEqual(stats.durationSeconds, 1);
  assert.ok(stats.nonzeroSamples > 80000);
  assert.ok(stats.rms > 0.34 && stats.rms < 0.37, `rms=${stats.rms}`);
  assert.ok(stats.peak > 0.49 && stats.peak < 0.51, `peak=${stats.peak}`);
  assert.strictEqual(analyzePcm16(Buffer.alloc(8)).rms, 0);
});

test('virtual CD-ROM descriptor includes dosdevice and honest registry plan', () => {
  const { iso } = makeIso();
  const pcm = Buffer.from([0, 0, 0, 64, 0, 192, 0, 0]);
  const cd = createVirtualCdrom({
    device: new MemoryBlockDevice(iso, { readOnly: true }),
    letter: 'd',
    audioTracks: [{ title: 'track 2', pcm }],
  });
  assert.strictEqual(cd.volume.volumeId, 'QUAKE_CD');
  assert.strictEqual(cd.plan.drive, 'D:');
  assert.strictEqual(cd.plan.driveType, 'cdrom');
  assert.strictEqual(cd.plan.dosdevice.unixPath, '/wineprefix/dosdevices/d:');
  assert.strictEqual(cd.plan.dosdevice.ntName, '\\DosDevices\\D:');
  assert.strictEqual(cd.plan.registry[0].value, 'mcicda.dll');
  assert.ok(cd.plan.registry.slice(1).every((entry) => entry.value === null && entry.status === 'requires-audio-driver'));
  assert.deepStrictEqual([...cd.readAudioTrack(1)], [...pcm]);
  assert.throws(() => cdromMountPlan({ letter: 'C' }), /already used/);
});

test('materializeVolume expands ISO tree for overlay mount (2.124)', () => {
  const { iso } = makeIso();
  const cd = createVirtualCdrom({ device: new MemoryBlockDevice(iso, { readOnly: true }) });
  const files = materializeVolume(cd.volume);
  const keys = Object.keys(files).sort();
  assert.ok(keys.includes('README.TXT'), keys.join(','));
  assert.strictEqual(Buffer.from(files['README.TXT']).toString(), 'hello virtual cdrom\n');
  assert.ok(keys.some((k) => k.endsWith('BIG.BIN')), keys.join(','));
  assert.throws(() => materializeVolume(cd.volume, { maxBytes: 10 }), /more than/);
  assert.throws(() => materializeVolume(cd.volume, { maxFiles: 1 }), /more than/);
});

test('VolumeProvider lazy-reads ISO tree identical to materializeVolume (no size cap)', () => {
  const { iso, big } = makeIso();
  const cd = createVirtualCdrom({ device: new MemoryBlockDevice(iso, { readOnly: true }) });
  const label = new TextEncoder().encode('QUAKE_CD\n');
  const provider = new VolumeProvider(cd.volume, { extra: { '.windows-label': label } });
  // differential: every materialized file reads back byte-identical through the lazy provider
  const files = materializeVolume(cd.volume);
  for (const [rel, bytes] of Object.entries(files)) {
    const st = provider.stat(rel);
    assert.ok(st && !st.isDirectory && st.size === bytes.byteLength, rel);
    assert.deepStrictEqual(Buffer.from(provider.read(rel, 0, st.size)), Buffer.from(bytes), rel);
  }
  assert.deepStrictEqual(provider.list('').sort(), ['.windows-label', 'DATA', 'README.TXT']);
  assert.deepStrictEqual(provider.list('DATA'), ['BIG.BIN']);
  assert.strictEqual(provider.stat('').isDirectory, true);
  assert.strictEqual(provider.stat('data').isDirectory, true);
  assert.strictEqual(provider.stat('missing.txt'), null);
  assert.strictEqual(provider.list('README.TXT'), null);
  // partial + clamped reads (overlay read shape), extra overlay file
  assert.deepStrictEqual(Buffer.from(provider.read('DATA/BIG.BIN', 4090, 20)), big.subarray(4090, 4110));
  assert.strictEqual(provider.read('DATA/BIG.BIN', big.length - 5, 100).byteLength, 5);
  assert.strictEqual(provider.read('DATA/BIG.BIN', big.length, 100).byteLength, 0);
  assert.strictEqual(Buffer.from(provider.read('.windows-label', 0, 100)).toString(), 'QUAKE_CD\n');
  assert.ok(provider.stats.reads > 0 && provider.stats.bytes > 0);
});
console.log(`virtual_media.test: ${passed} passed`);
