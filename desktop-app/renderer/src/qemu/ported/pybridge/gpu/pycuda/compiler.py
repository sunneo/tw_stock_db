# -*- coding: utf-8 -*-
"""pycuda.compiler 墊片：第一階段不編譯 CUDA C。"""

try:
    from fa_gpu import _t   # page / desktop: zh or en by the page language (fa_gpu._t)
except Exception:   # used on its own (tests, tools): zh, as before
    def _t(zh, en):
        return zh


class CompileUnsupported(RuntimeError):
    pass


class SourceModule(object):
    def __init__(self, source, *a, **k):
        raise CompileUnsupported(
            _t("尚不支援 CUDA C 原始碼（SourceModule），第一階段不會編譯 C。"
            "請改用 numba.cuda 的 @cuda.jit 寫法（同樣的 grid、shared、atomic 概念），GPU 相容層會把它轉給瀏覽器執行。", "CUDA C source (SourceModule) is not supported yet; stage 1 does not compile C. Use the @cuda.jit form of numba.cuda instead (the same grid, shared and atomic ideas); the GPU compatibility layer runs it in the browser.")
        )
