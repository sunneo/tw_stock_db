# -*- coding: utf-8 -*-
"""pptx.util 墊片：長度單位（EMU）。Inches／Pt 回傳 Length（int，EMU），與 python-pptx 相同的換算。"""


class Length(int):
    @property
    def inches(self):
        return self / 914400.0

    @property
    def pt(self):
        return self / 12700.0


def Inches(value):
    return Length(int(round(float(value) * 914400)))


def Pt(value):
    return Length(int(round(float(value) * 12700)))


def Emu(value):
    return Length(int(value))


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise NotImplementedError("尚未支援：pptx.util." + name)
