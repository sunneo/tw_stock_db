# opengl32 shim

Software OpenGL 1.x shim (wgl + fixed-function gl) for Wine-on-wasm: matrix transform, depth/stencil/scissor, texture sampling, alpha blend/test, fog. Renders into a software framebuffer and presents via StretchDIBits. Guest-verified with gltest programs (clear/triangle, transform, depth, texture, alpha, stencil, fog). Known limits: software rasterization is slow, no lighting/display lists yet, mipmap level0 only.

Build: `python build_opengl_shim.py` (MinGW pe-i386, same recipe as ddraw-shim). Then `python ../embed_host_shims.py` to embed into host_shims.js.
