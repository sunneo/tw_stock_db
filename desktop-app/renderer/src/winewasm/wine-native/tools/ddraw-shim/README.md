# ddraw-shim — DirectDraw host shim (PE32)

Minimal `ddraw.dll` replacement for Wine-on-wasm, placed in the game
directory so `LoadLibraryA("ddraw.dll")` finds it before Wine's
wined3d/opengl32 chain (which fails DllMain because the unix side
`dlopen()`s libGL and the host stub returns 0 — HANDOFF §2.118).

- `ddraw_shim.c` — freestanding (no CRT) IDirectDraw /
  IDirectDrawSurface / IDirectDrawPalette subset for 2D palettized
  games (Diablo): CreateSurface (+back buffer), Lock/Unlock,
  Blt/BltFast (incl. color fill), Flip, palette, GetDC/ReleaseDC
  (DIB section, nearest-palette map-back), present via GDI
  `StretchDIBits`. Every entry point appends to `ddraw-shim.log` in
  the current directory; unimplemented slots log and return DD_OK.
- `build_ddraw_shim.py` — builds PE32 with the x86_64 MinGW toolchain
  (`gcc -m32 -c` + `dlltool -m i386 -f --32` + `ld -mi386pe`); no
  i686 toolchain needed. Output `out/ddraw.dll` (not committed).

Design and route decision: `docs/DESIGN.TODO.ddraw-host.md`.
