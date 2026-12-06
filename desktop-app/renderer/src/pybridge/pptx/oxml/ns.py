# -*- coding: utf-8 -*-
"""pptx.oxml.ns 墊片：qn() 只是原樣回傳帶前綴的標籤（墊片的 El 用同樣的字串當標籤）。"""


def qn(tag):
    return str(tag)


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise NotImplementedError("尚未支援：pptx.oxml.ns." + name)
