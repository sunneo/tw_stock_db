# -*- coding: utf-8 -*-
"""
reportlab.platypus（流式文件）的墊片：SimpleDocTemplate(path).build(story) 把 story 轉成文件模型，
經 fa_docgen 交給內建產生器（FaDocOffice pdf，pdfmake＋CJK 字型，不需要 reportlab、不需要 LibreOffice）。
涵蓋：SimpleDocTemplate、Paragraph（樣式 Title／Heading1-3 → 標題，其餘 → 段落；內文只認 <b>、<i>）、Spacer（忽略，版面由內建決定）、
PageBreak（分頁）、Table（第一列為表頭；不認 style）、Image（PNG／JPEG）。
不涵蓋（丟「尚未支援」）：reportlab.pdfgen.canvas（絕對座標繪圖）、其餘 platypus 元件（Frame、KeepTogether、TableStyle…）。
"""
import fa_docgen as D
from reportlab.lib.styles import ParagraphStyle  # noqa: F401  (匯出)

_HEADING = {"Title": 1, "Heading1": 1, "Heading2": 2, "Heading3": 3}


class _Flow(object):
    block = None


class Paragraph(_Flow):
    def __init__(self, text, style=None, bulletText=None, frags=None, caseSensitive=1, encoding="utf8"):
        if bulletText is not None:
            raise D.unsupported("reportlab.platypus.Paragraph(bulletText=)")
        name = getattr(style, "name", None) or "Normal"
        s = D.strip_markup(text)
        if name in _HEADING:
            self.block = {"t": "h", "l": _HEADING[name], "x": s}
        else:
            self.block = {"t": "p", "x": s}


class Spacer(_Flow):
    def __init__(self, width, height, isGlue=False):
        D.layout_notice("reportlab.platypus.Spacer", "間距（內建版面決定段落間距）")


class PageBreak(_Flow):
    def __init__(self):
        self.block = {"t": "pb"}


class Table(_Flow):
    def __init__(self, data, colWidths=None, rowHeights=None, style=None, splitByRow=1, repeatRows=0, **kw):
        if style:
            raise D.unsupported("reportlab.platypus.Table(style=)")
        if colWidths is not None or rowHeights is not None:
            D.layout_notice("reportlab.platypus.Table", "欄寬或列高（內建版面決定）")
        if kw:
            raise D.unsupported("reportlab.platypus.Table(%s=)" % sorted(kw)[0])
        rows = [[("" if c is None else str(c)) for c in row] for row in data]
        self.block = {"t": "table", "head": rows[0] if rows else [], "rows": rows[1:]}


class Image(_Flow):
    def __init__(self, filename, width=None, height=None, **kw):
        if height is not None:
            D.layout_notice("reportlab.platypus.Image", "height（依寬度等比例）")
        if kw:
            raise D.unsupported("reportlab.platypus.Image(%s=)" % sorted(kw)[0])
        blk = {"t": "img", "data": D.read_image(filename)}
        if width is not None:
            blk["w"] = float(width) / 72.0  # reportlab 單位是 pt；內建 docx／pdf 區塊寬度用英吋
        self.block = blk


class SimpleDocTemplate(object):
    def __init__(self, filename, pagesize=None, **kw):
        if pagesize is not None:
            D.layout_notice("reportlab.platypus.SimpleDocTemplate", "pagesize（內建版面決定）")
        if kw:
            raise D.unsupported("reportlab.platypus.SimpleDocTemplate(%s=)" % sorted(kw)[0])
        self.filename = filename

    def build(self, flowables, **kw):
        if kw:
            raise D.unsupported("reportlab.platypus.SimpleDocTemplate.build(%s=)" % sorted(kw)[0])
        blocks = []
        for f in flowables:
            if not isinstance(f, _Flow):
                raise D.unsupported("reportlab.platypus 元件 " + type(f).__name__)
            if f.block is not None:
                blocks.append(f.block)
        D.write_out("pdf", {"blocks": blocks}, self.filename)


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise D.unsupported("reportlab.platypus." + name)
