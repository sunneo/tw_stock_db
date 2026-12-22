# d3d8-shim — Direct3D 8 host shim (PE32)

Freestanding `d3d8.dll` replacement, software framebuffer via GDI
`StretchDIBits` (same route as ddraw/opengl shims). Step 1:
`Direct3DCreate8`, IDirect3D8 adapter queries + CreateDevice,
IDirect3DDevice8 Clear/Present/GetBackBuffer/Reset + state storage,
IDirect3DSurface8 LockRect. DrawPrimitive family stubbed until the
rasterizer step. Build: `python build_d3d8_shim.py [out_dir]`.
