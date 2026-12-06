# -*- coding: utf-8 -*-
"""
docx（python-docx）的墊片：把腳本的文件呼叫累積成文件模型（區塊），存檔時經 fa_docgen 交給內建產生器（FaDocOffice docx，純內建，不需要 Word 或任何函式庫）。
涵蓋 renderer/video-report/build_report.py 用到的面：Document、styles["Normal"／"Heading n"].element.get_or_add_rPr、
paragraph_format.line_spacing、add_heading、add_paragraph、add_picture、add_table（cell().text）、add_page_break、paragraphs、runs、save。
區塊對應：標題 → {t:'h'}；段落 → {t:'p'}；圖片 → {t:'img'}（寬度英吋）；表格 → {t:'table'}（第一列為表頭）；分頁 → {t:'pb'}。
字級、行距、段落樣式由內建版面決定；字體取 Normal 樣式或文字區段的 rFonts（ascii、eastAsia）。
"""
import fa_docgen as D
from docx.shared import Length, Inches, Pt  # noqa: F401  (匯出給腳本用)

_ALLOWED_STYLES = ("Normal",)


def _face(rpr):
    rf = rpr.find("w:rFonts") if rpr is not None else None
    if rf is None:
        return None, None
    return rf.get("w:ascii"), rf.get("w:eastAsia")


class _RPr(D.Shim):
    _NAME = "docx.rPr"


class _StyleEl(D.Shim):
    _NAME = "docx.style.element"

    def __init__(self):
        self._rpr = None

    def get_or_add_rPr(self):
        if self._rpr is None:
            self._rpr = D.El("w:rPr")
        return self._rpr


class _ParaFormat(D.Shim):
    _NAME = "docx.paragraph_format"
    _ALLOWED = ("line_spacing",)

    def __setattr__(self, name, value):
        if name == "line_spacing":
            D.layout_notice("docx.paragraph_format", "line_spacing")
            object.__setattr__(self, name, value)
            return
        D.Shim.__setattr__(self, name, value)


class Style(D.Shim):
    _NAME = "docx.Style"

    def __init__(self, name):
        object.__setattr__(self, "name", name)
        object.__setattr__(self, "element", _StyleEl())
        object.__setattr__(self, "paragraph_format", _ParaFormat())


class Styles(D.Shim):
    _NAME = "docx.Styles"

    def __init__(self):
        object.__setattr__(self, "_map", {})

    def __getitem__(self, name):
        name = str(name)
        if name not in self._map:
            if name not in _ALLOWED_STYLES and not (name.startswith("Heading ") and name[8:].isdigit()):
                raise D.unsupported("docx.styles[%r]" % name)
            self._map[name] = Style(name)
        return self._map[name]


class _Font(D.Shim):
    _NAME = "docx.Font"
    _ALLOWED = ("size", "bold", "name")

    def __init__(self, run):
        object.__setattr__(self, "_run", run)
        object.__setattr__(self, "size", None)
        object.__setattr__(self, "bold", None)

    def __setattr__(self, name, value):
        if name == "size":
            D.layout_notice("docx.Font", "size")
        if name == "name":
            rpr = self._run._r.get_or_add_rPr()
            rf = rpr.find("w:rFonts")
            if rf is None:
                rf = rpr.makeelement("w:rFonts", {})
                rpr.insert(0, rf)
            for a in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
                rf.set(a, value)
            return
        D.Shim.__setattr__(self, name, value)


class _RunEl(D.Shim):
    _NAME = "docx.run._r"

    def __init__(self):
        self._rpr = None

    def get_or_add_rPr(self):
        if self._rpr is None:
            self._rpr = D.El("w:rPr")
        return self._rpr


class Run(D.Shim):
    _NAME = "docx.Run"
    _ALLOWED = ("text",)

    def __init__(self, text=""):
        object.__setattr__(self, "text", str(text))
        object.__setattr__(self, "_r", _RunEl())
        object.__setattr__(self, "font", _Font(self))


class Paragraph(D.Shim):
    _NAME = "docx.Paragraph"
    _ALLOWED = ()

    def __init__(self, kind="p", level=0, text=""):
        object.__setattr__(self, "_kind", kind)
        object.__setattr__(self, "_level", level)
        object.__setattr__(self, "_runs", [Run(text)] if text else [])

    @property
    def runs(self):
        return list(self._runs)

    def add_run(self, text=""):
        r = Run(text)
        self._runs.append(r)
        return r

    @property
    def text(self):
        return "".join(r.text for r in self._runs)


class _PicBlock(object):
    def __init__(self, data_url, width_in):
        self.data_url = data_url
        self.width_in = width_in


class _TableObj(D.Shim):
    _NAME = "docx.Table"

    def __init__(self, rows, cols):
        object.__setattr__(self, "_cells", [[_Cell() for _ in range(cols)] for _ in range(rows)])

    def cell(self, r, c):
        return self._cells[r][c]


class _Cell(D.Shim):
    _NAME = "docx.Cell"
    _ALLOWED = ("text",)

    def __init__(self):
        object.__setattr__(self, "text", "")


class _TableBlock(object):
    def __init__(self, rows, cols):
        self.table = _TableObj(rows, cols)


class _PBBlock(object):
    pass


class Document(D.Shim):
    _NAME = "docx.Document"

    def __init__(self, docx=None):
        if docx is not None:
            raise D.unsupported("docx.Document(既有檔案)：只能新建")
        object.__setattr__(self, "styles", Styles())
        object.__setattr__(self, "_body", [])

    @property
    def paragraphs(self):
        return [b for b in self._body if isinstance(b, Paragraph)]

    def add_heading(self, text="", level=1):
        if int(level) < 1 or int(level) > 9:
            raise D.unsupported("docx.add_heading(level=%s)" % level)
        p = Paragraph("h", int(level), str(text))
        self._body.append(p)
        return p

    def add_paragraph(self, text="", style=None):
        if style is not None and style not in _ALLOWED_STYLES:
            raise D.unsupported("docx.add_paragraph(style=%r)" % (style,))
        p = Paragraph("p", 0, str(text))
        self._body.append(p)
        return p

    def add_picture(self, image_path_or_stream, width=None, height=None):
        if height is not None:
            D.layout_notice("docx.add_picture", "height（依寬度等比例）")
        w_in = width.inches if isinstance(width, Length) else None
        self._body.append(_PicBlock(D.read_image(image_path_or_stream), w_in))

    def add_table(self, rows, cols, style=None):
        if style is not None:
            raise D.unsupported("docx.add_table(style=%r)" % (style,))
        t = _TableBlock(int(rows), int(cols))
        self._body.append(t)
        return t.table

    def add_page_break(self):
        self._body.append(_PBBlock())

    def _face(self):
        latin = ea = None
        normal = self.styles["Normal"].element._rpr
        candidates = [normal] + [r._r._rpr for p in self.paragraphs for r in p._runs]
        for rpr in candidates:
            a, e = _face(rpr)
            latin = latin or a
            ea = ea or e
        out = {}
        if latin or ea:
            out = {"latin": latin or ea, "eastAsia": ea or latin}
        return out

    def _model(self):
        blocks = []
        for b in self._body:
            if isinstance(b, Paragraph):
                if b._kind == "h":
                    blocks.append({"t": "h", "l": b._level, "x": b.text})
                else:
                    blocks.append({"t": "p", "x": b.text})
            elif isinstance(b, _PicBlock):
                blk = {"t": "img", "data": b.data_url}
                if b.width_in:
                    blk["w"] = b.width_in
                blocks.append(blk)
            elif isinstance(b, _TableBlock):
                rows = [[c.text for c in row] for row in b.table._cells]
                blocks.append({"t": "table", "head": rows[0] if rows else [], "rows": rows[1:]})
            elif isinstance(b, _PBBlock):
                blocks.append({"t": "pb"})
        return {"blocks": blocks}

    def save(self, file):
        D.write_out("docx", self._model(), file, self._face())


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise D.unsupported("docx." + name)
