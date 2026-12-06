# -*- coding: utf-8 -*-
"""reportlab.pdfgen.canvas 墊片：絕對座標繪圖（drawString、line、drawImage…）尚未支援。
內建 pdf 只有流式文件（見 reportlab/platypus）；絕對座標需要內建產生器新增「頁面座標」模型，列在缺口清單。"""
import fa_docgen as D


class Canvas(object):
    def __init__(self, *a, **kw):
        raise D.unsupported("reportlab.pdfgen.canvas.Canvas（絕對座標繪圖；請改用 reportlab.platypus.SimpleDocTemplate）")


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise D.unsupported("reportlab.pdfgen.canvas." + name)
