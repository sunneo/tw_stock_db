# -*- coding: utf-8 -*-
"""reportlab.lib.pagesizes 墊片：紙張尺寸（pt）。頁面大小由內建 pdf 版面決定（A4 直式為預設）。"""
A4 = (595.2755905511812, 841.8897637795277)
letter = (612.0, 792.0)


def landscape(size):
    return (size[1], size[0])


def portrait(size):
    return (size[0], size[1])


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise NotImplementedError("尚未支援：reportlab.lib.pagesizes." + name)
