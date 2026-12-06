# -*- coding: utf-8 -*-
"""reportlab 墊片（見 reportlab/platypus、reportlab/lib）。未涵蓋的子模組一律丟「尚未支援」。"""


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise NotImplementedError("尚未支援：reportlab." + name)
