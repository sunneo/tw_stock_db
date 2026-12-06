# -*- coding: utf-8 -*-
"""reportlab.lib.units 墊片：與 reportlab 相同的換算（1 吋 = 72 pt）。"""
inch = 72.0
cm = 72.0 / 2.54
mm = 72.0 / 25.4
pica = 12.0


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise NotImplementedError("尚未支援：reportlab.lib.units." + name)
