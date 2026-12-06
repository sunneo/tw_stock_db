# -*- coding: utf-8 -*-
"""pptx.enum.text 墊片：只認 MSO_ANCHOR（垂直對齊）。內建版面固定頂端，其餘值由 TextFrame 丟「尚未支援」。"""


class MSO_ANCHOR(object):
    TOP = "top"
    MIDDLE = "middle"
    BOTTOM = "bottom"
    JUSTIFIED = "just"


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise NotImplementedError("尚未支援：pptx.enum.text." + name)
