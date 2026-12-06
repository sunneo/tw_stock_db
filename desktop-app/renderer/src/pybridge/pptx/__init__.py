# -*- coding: utf-8 -*-
"""
pptx（python-pptx）的墊片：把腳本的投影片呼叫累積成投影片模型，存檔時經 fa_docgen 交給內建產生器（FaDocOffice pptx）。
涵蓋 renderer/video-report/build_report.py 用到的面：Presentation、slide_layouts、slides.add_slide、shapes.add_picture／add_textbox／add_table、
text_frame（word_wrap、paragraphs、add_paragraph）、paragraph（add_run、line_spacing、_p.get_or_add_endParaRPr）、
run（text、font.size／bold、_r.get_or_add_rPr）、notes_slide.notes_text_frame、save。
投影片模型對應：文字框第一段若粗體 → 投影片標題；其餘段落 → 逐段文字（不加項目符號）；圖片 → 影格；表格的第一列 → 表頭。
位置、字級、行距由內建版面決定（見 fa_docgen 的說明）。
"""
import fa_docgen as D
from pptx.util import Length, Inches, Pt  # noqa: F401  (匯出給腳本用)
from pptx.enum.text import MSO_ANCHOR

_W_IN, _H_IN = 13.333, 7.5  # 內建版面固定的 16:9 寬螢幕


def _rpr_face(rpr, tag):
    el = rpr.find(tag) if rpr is not None else None
    return el.get("typeface") if el is not None else None


class _RunEl(D.Shim):
    _NAME = "pptx.run._r"
    _ALLOWED = ()

    def __init__(self):
        self._rpr = None

    def get_or_add_rPr(self):
        if self._rpr is None:
            self._rpr = D.El("a:rPr")
        return self._rpr


class _ParaEl(D.Shim):
    _NAME = "pptx.paragraph._p"

    def __init__(self):
        self._end = None

    def get_or_add_endParaRPr(self):
        if self._end is None:
            self._end = D.El("a:endParaRPr")
        return self._end


class Font(D.Shim):
    _NAME = "pptx.Font"
    _ALLOWED = ("size", "bold", "name")

    def __init__(self, run):
        object.__setattr__(self, "_run", run)
        object.__setattr__(self, "size", None)
        object.__setattr__(self, "bold", None)

    def __setattr__(self, name, value):
        if name == "size":
            D.layout_notice("pptx.Font", "size")
        if name == "name":
            rpr = self._run._r.get_or_add_rPr()
            for tag in ("a:latin", "a:ea", "a:cs"):
                el = rpr.find(tag)
                if el is None:
                    el = rpr.makeelement(tag, {})
                    rpr.append(el)
                el.set("typeface", value)
            return
        D.Shim.__setattr__(self, name, value)


class Run(D.Shim):
    _NAME = "pptx.Run"
    _ALLOWED = ("text",)

    def __init__(self):
        object.__setattr__(self, "text", "")
        object.__setattr__(self, "_r", _RunEl())
        object.__setattr__(self, "font", Font(self))


class Paragraph(D.Shim):
    _NAME = "pptx.Paragraph"
    _ALLOWED = ("line_spacing",)

    def __init__(self):
        object.__setattr__(self, "_runs", [])
        object.__setattr__(self, "_p", _ParaEl())
        object.__setattr__(self, "_line_spacing", None)

    def __setattr__(self, name, value):
        if name == "line_spacing":
            D.layout_notice("pptx.Paragraph", "line_spacing")
            object.__setattr__(self, "_line_spacing", value)
            return
        D.Shim.__setattr__(self, name, value)

    def add_run(self):
        r = Run()
        self._runs.append(r)
        return r

    @property
    def runs(self):
        return list(self._runs)

    @property
    def text(self):
        return "".join(r.text for r in self._runs)

    @text.setter
    def text(self, value):
        self._runs = []
        self.add_run().text = str(value)


class TextFrame(D.Shim):
    _NAME = "pptx.TextFrame"
    _ALLOWED = ("word_wrap", "vertical_anchor", "text")

    def __init__(self):
        object.__setattr__(self, "_paragraphs", [Paragraph()])
        object.__setattr__(self, "word_wrap", True)

    def __setattr__(self, name, value):
        if name == "vertical_anchor":
            if value != MSO_ANCHOR.TOP:
                raise D.unsupported("pptx.TextFrame.vertical_anchor=%s（內建版面固定頂端對齊）" % value)
            object.__setattr__(self, name, value)
            return
        if name == "text":
            self._paragraphs = []
            for part in str(value).split("\n"):
                p = Paragraph()
                p.add_run().text = part
                self._paragraphs.append(p)
            return
        D.Shim.__setattr__(self, name, value)

    @property
    def paragraphs(self):
        return list(self._paragraphs)

    def add_paragraph(self):
        p = Paragraph()
        self._paragraphs.append(p)
        return p

    @property
    def text(self):
        return "\n".join(p.text for p in self._paragraphs)


class _Shape(D.Shim):
    _NAME = "pptx.Shape"


class _Picture(_Shape):
    _NAME = "pptx.Picture"

    def __init__(self, data_url):
        object.__setattr__(self, "data_url", data_url)


class _Textbox(_Shape):
    _NAME = "pptx.Shape(textbox)"

    def __init__(self):
        object.__setattr__(self, "text_frame", TextFrame())


class _TableObj(D.Shim):
    _NAME = "pptx.Table"

    def __init__(self, rows, cols):
        object.__setattr__(self, "_cells", [[_Cell() for _ in range(cols)] for _ in range(rows)])

    def cell(self, r, c):
        return self._cells[r][c]

    def _text_rows(self):
        return [[cell.text for cell in row] for row in self._cells]


class _Cell(D.Shim):
    _NAME = "pptx.Cell"
    _ALLOWED = ("text",)

    def __init__(self):
        object.__setattr__(self, "text", "")


class _TableShape(_Shape):
    _NAME = "pptx.Shape(table)"

    def __init__(self, rows, cols):
        object.__setattr__(self, "table", _TableObj(rows, cols))


class Shapes(D.Shim):
    _NAME = "pptx.Shapes"

    def __init__(self):
        object.__setattr__(self, "_list", [])

    def add_picture(self, image_file, left=None, top=None, width=None, height=None):
        if left is not None or top is not None or width is not None or height is not None:
            D.layout_notice("pptx.Shapes.add_picture", "位置或大小")
        pic = _Picture(D.read_image(image_file))
        self._list.append(pic)
        return pic

    def add_textbox(self, left=None, top=None, width=None, height=None):
        if left is not None or top is not None or width is not None or height is not None:
            D.layout_notice("pptx.Shapes.add_textbox", "文字框位置或大小")
        tb = _Textbox()
        self._list.append(tb)
        return tb

    def add_table(self, rows, cols, left=None, top=None, width=None, height=None):
        if left is not None or top is not None or width is not None or height is not None:
            D.layout_notice("pptx.Shapes.add_table", "表格位置或大小")
        tb = _TableShape(int(rows), int(cols))
        self._list.append(tb)
        return tb

    def __iter__(self):
        return iter(list(self._list))


class NotesTextFrame(TextFrame):
    _NAME = "pptx.notes_text_frame"


class NotesSlide(D.Shim):
    _NAME = "pptx.NotesSlide"

    def __init__(self):
        object.__setattr__(self, "notes_text_frame", NotesTextFrame())


class Slide(D.Shim):
    _NAME = "pptx.Slide"

    def __init__(self):
        object.__setattr__(self, "shapes", Shapes())
        object.__setattr__(self, "_notes", None)

    @property
    def notes_slide(self):
        if self._notes is None:
            object.__setattr__(self, "_notes", NotesSlide())
        return self._notes

    def _to_model(self):
        title, body, image, table = None, [], None, None
        for sh in self.shapes:
            if isinstance(sh, _Picture):
                if image is not None:
                    raise D.unsupported("pptx 同一張投影片的多張圖片（內建版面一張投影片一張影格）")
                image = {"data": sh.data_url}
            elif isinstance(sh, _TableShape):
                if table is not None:
                    raise D.unsupported("pptx 同一張投影片的多個表格")
                rows = sh.table._text_rows()
                table = {"head": rows[0] if rows else [], "rows": rows[1:]}
            elif isinstance(sh, _Textbox):
                for p in sh.text_frame.paragraphs:
                    if title is None and p._runs and p._runs[0].font.bold:
                        title = p.text
                    else:
                        body.append(p.text)
        out = {"title": title or ""}
        texts = [t for t in body if t.strip()]
        if texts:
            out["transcript"] = "\n".join(texts)
        if image is not None:
            out["image"] = image
        if table is not None and (table["head"] or table["rows"]):
            out["table"] = table
        if self._notes is not None:
            notes = self._notes.notes_text_frame.text
            if notes.strip():
                out["notes"] = notes
        return out


class Slides(D.Shim):
    _NAME = "pptx.Slides"

    def __init__(self, prs):
        object.__setattr__(self, "_prs", prs)
        object.__setattr__(self, "_list", [])

    def add_slide(self, layout=None):
        s = Slide()
        self._list.append(s)
        return s

    def __iter__(self):
        return iter(list(self._list))

    def __len__(self):
        return len(self._list)


class Layout(object):
    def __init__(self, index):
        self.index = index


class Presentation(D.Shim):
    _NAME = "pptx.Presentation"
    _ALLOWED = ("slide_width", "slide_height")

    def __init__(self, pptx=None):
        if pptx is not None:
            raise D.unsupported("pptx.Presentation(既有檔案)：只能新建")
        D.install_soffice_redirect()
        object.__setattr__(self, "_slides", Slides(self))
        object.__setattr__(self, "slide_layouts", [Layout(i) for i in range(11)])
        object.__setattr__(self, "slide_width", Inches(_W_IN))
        object.__setattr__(self, "slide_height", Inches(_H_IN))

    def __setattr__(self, name, value):
        if name in ("slide_width", "slide_height"):
            want = Inches(_W_IN) if name == "slide_width" else Inches(_H_IN)
            if int(value) != int(want):
                D.layout_notice("pptx.Presentation", name + "（投影片尺寸固定 16:9）")
            object.__setattr__(self, name, value)
            return
        D.Shim.__setattr__(self, name, value)

    @property
    def slides(self):
        return self._slides

    def _model(self):
        return {"title": "", "slides": [s._to_model() for s in self._slides]}

    def _fonts(self):
        # 字體：取第一個有指定 typeface 的文字（東亞優先）；沒有就用內建預設
        latin = ea = None
        for s in self._slides:
            for sh in s.shapes:
                if not isinstance(sh, _Textbox):
                    continue
                for p in sh.text_frame.paragraphs:
                    for r in p._runs:
                        rpr = r._r._rpr
                        latin = latin or _rpr_face(rpr, "a:latin")
                        ea = ea or _rpr_face(rpr, "a:ea")
        fonts = {}
        if latin or ea:
            fonts = {"latin": latin or ea, "eastAsia": ea or latin}
        return fonts

    def save(self, file):
        model = self._model()
        fonts = self._fonts()
        D.write_out("pptx", model, file, fonts)
        D.remember_pptx(file, model, fonts)


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise D.unsupported("pptx." + name)


__all__ = ["Presentation", "Length", "Inches", "Pt", "MSO_ANCHOR"]
