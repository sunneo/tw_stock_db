# -*- coding: utf-8 -*-
"""reportlab.lib.styles 墊片：getSampleStyleSheet()（Normal、Title、Heading1-3、BodyText）與 ParagraphStyle（只記名稱；字級等版面參數由內建版面決定）。"""
import fa_docgen as D


class ParagraphStyle(object):
    def __init__(self, name="", parent=None, **kw):
        self.name = name
        self.parent = parent
        if kw:
            D.layout_notice("reportlab.lib.styles.ParagraphStyle", "、".join(sorted(kw)))


class _Sheet(dict):
    def __missing__(self, key):
        raise D.unsupported("reportlab.lib.styles.getSampleStyleSheet()[%r]" % key)


def getSampleStyleSheet():
    sheet = _Sheet()
    for name in ("Normal", "BodyText", "Title", "Heading1", "Heading2", "Heading3"):
        sheet[name] = ParagraphStyle(name)
    return sheet


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise D.unsupported("reportlab.lib.styles." + name)
