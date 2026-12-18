# dsound-shim — DirectSound host shim (PE32)

Minimal `dsound.dll` replacement for Wine-on-wasm, placed in the game
directory so `LoadLibraryA("dsound.dll")` finds it before Wine's
dsound (which needs a unix audio driver — winepulse/winealsa — that
unix_min.wasm does not have; device open fails and no PCM flows,
HANDOFF §2.166). Diablo and WinQuake both load dsound dynamically and
call `DirectSoundCreate`, so one shim serves both. Enable with
`WINEDLLOVERRIDES=dsound=native` (combine with `ddraw=native` for
Diablo: `ddraw=native;dsound=native`).

- `dsound_shim.c` — freestanding (no CRT) IDirectSound /
  IDirectSoundBuffer subset: CreateSoundBuffer (+primary),
  DuplicateSoundBuffer, Lock/Unlock (wrap split), Play/Stop,
  position advancing with GetTickCount, format/volume/pan/frequency,
  caps, cooperative level, enumeration. Unimplemented COM slots are
  not present beyond the DirectSound8 buffer tail; QueryInterface
  returns the same object.
- PCM exit: buffer contents are written as framed records
  (`WAP1` + rate/channels/bits/length + PCM) to `C:\wasm-audio.pcm`
  via NtCreateFile/NtWriteFile. The host (`wsrv_host.js`) intercepts
  opens of that basename — no file lands on disk — and routes records
  to `worker_entry.js`'s `__faPcmSink`, which normalizes through
  `pcm_bridge.js` to 44100 Hz stereo s16le and posts the existing
  `cd_audio` stream (page `audio_host`, sampler WAV/RMS capture).
  Send policy: `Play()` of a non-looping buffer sends from the
  current position once (one-shot sounds); looping streaming buffers
  emit on `Unlock()` only the segment the play cursor passed since
  the previous Unlock (games paint/unlock the whole ring each frame,
  so the unlock region itself carries no delta). QueryInterface only
  claims IUnknown/IDirectSound(8)/IDirectSoundBuffer(8); anything
  else (e.g. IDirectSoundNotify) gets E_NOINTERFACE so games poll
  instead of calling through the wrong vtable. Mixing/volume/pan
  are stored, not applied — that is a later step.
- `build_dsound_shim.py` — builds PE32 with the x86_64 MinGW
  toolchain (`gcc -m32 -c` + `dlltool -m i386 -f --32` +
  `ld -mi386pe`), same as `tools/ddraw-shim/`. Output `out/dsound.dll`
  (not committed); copy it next to the game exe.

Design and route decision: `docs/DESIGN.TODO.wine-audio.md`.
