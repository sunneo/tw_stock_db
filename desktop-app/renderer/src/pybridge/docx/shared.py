# -*- coding: utf-8 -*-
"""docx.shared 墊片：長度單位（EMU）。Inches／Pt 與 python-docx 相同的換算。"""
from pptx.util import Length as _Length, Inches as _Inches, Pt as _Pt

Length = _Length
Inches = _Inches
Pt = _Pt


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise NotImplementedError("尚未支援：docx.shared." + name)
