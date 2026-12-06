# -*- coding: utf-8 -*-
"""
fa_docgen — pptx／docx／reportlab 墊片共用的核心（由 Floating AI Assistant 在執行 Python 腳本時提供）。

腳本照原本的寫法 import python-pptx、python-docx、reportlab：
    from pptx import Presentation ； from docx import Document ； from reportlab.platypus import SimpleDocTemplate
墊片不會去讀真的套件，而是把呼叫累積成「文件模型」，存檔時經 fa_bridge 的 docgen.render 交給應用程式的內建產生器
（renderer/src/docgen/docgen_office.js 的 FaDocOffice.render）。所以不需要 python-pptx、python-docx、reportlab，
也不需要 LibreOffice（腳本的 soffice --convert-to pdf 會被攔下，改由同一份投影片模型產生 pdf）。

版面：投影片與文件的座標、字級、續頁、影格比例都由內建版面決定（FaDocOffice）。腳本指定的位置、字級、行距
不會照搬；第一次遇到時在 stderr 印一行「版面參數由內建版面決定」，不會靜默忽略。
沒有涵蓋的呼叫一律丟 NotImplementedError("尚未支援：完整名稱")。
"""
import base64
import os
import re
import subprocess
import sys

import fa_bridge

_LAYOUT_NOTED = set()
_SAVED = {}  # 絕對路徑 → (投影片模型, 字體)：pptx 存檔時登記，之後 soffice --convert-to pdf 依此產生 pdf


def unsupported(name):
    return NotImplementedError("尚未支援：" + name)


def layout_notice(where, what):
    # 版面參數不照搬：每種只提示一次
    key = where + "|" + what
    if key not in _LAYOUT_NOTED:
        _LAYOUT_NOTED.add(key)
        sys.stderr.write("[fa-docgen] %s：版面參數由內建版面決定，已忽略 %s\n" % (where, what))


def image_data_url(data):
    # 只認 PNG 與 JPEG（與 FaDocRender.imgOf 相同）
    raw = bytes(data)
    if raw[:8] == b"\x89PNG\r\n\x1a\n":
        mime = "image/png"
    elif raw[:2] == b"\xff\xd8":
        mime = "image/jpeg"
    else:
        raise unsupported("圖片格式（只認 PNG、JPEG）")
    return "data:%s;base64,%s" % (mime, base64.b64encode(raw).decode("ascii"))


def read_image(src):
    # 路徑字串或具 read() 的物件 → data URL
    if hasattr(src, "read"):
        return image_data_url(src.read())
    with open(os.fspath(src), "rb") as f:
        return image_data_url(f.read())


def render(kind, model, fonts=None, lang="zh-TW"):
    # 交給應用程式的內建產生器，回傳位元組
    res = fa_bridge.call("docgen.render", {"kind": kind, "model": model, "fonts": fonts or {}, "lang": lang}, timeout=900.0)
    return base64.b64decode(res["b64"])


def write_out(kind, model, path, fonts=None):
    data = render(kind, model, fonts)
    with open(os.fspath(path), "wb") as f:
        f.write(data)
    return path


def remember_pptx(path, model, fonts):
    _SAVED[os.path.abspath(os.fspath(path))] = (model, fonts)


def slides_model_for_pdf(model):
    # pdf 用的投影片模型與 pptx 相同（FaDocOffice.pdfBytes 看到 slides 就每張投影片一頁）
    return model


class El(object):
    """極簡的 XML 元素：只提供墊片用到的操作（tag、attrib、set／get、find、append、insert、remove、迭代）。
    python-pptx／python-docx 的 rPr、endParaRPr 等元素用它表示，存檔時讀出字體與字級。"""

    def __init__(self, tag, attrib=None):
        self.tag = tag
        self.attrib = dict(attrib or {})
        self.children = []

    def set(self, key, value):
        self.attrib[key] = str(value)

    def get(self, key, default=None):
        return self.attrib.get(key, default)

    def find(self, tag):
        for c in self.children:
            if c.tag == tag:
                return c
        return None

    def makeelement(self, tag, attrib=None):
        return El(tag, attrib)

    def append(self, child):
        self.children.append(child)

    def insert(self, index, child):
        self.children.insert(index, child)

    def remove(self, child):
        self.children.remove(child)

    def __iter__(self):
        return iter(list(self.children))

    def __len__(self):
        return len(self.children)


class Shim(object):
    """墊片物件的基底：讀不認得的屬性或設定不認得的屬性都丟「尚未支援」，不靜默忽略。"""
    _NAME = "?"
    _ALLOWED = ()

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        raise unsupported("%s.%s" % (self._NAME, name))

    def __setattr__(self, name, value):
        if name.startswith("_") or name in type(self)._ALLOWED:
            object.__setattr__(self, name, value)
            return
        raise unsupported("%s.%s（設定）" % (self._NAME, name))


def strip_markup(text):
    # reportlab 的 <b>、<i> 轉成 Markdown 樣式的 ** 與 *；其餘標記尚未支援
    s = str(text)
    if re.search(r"<(?!/?[bi]>)[^>]+>", s):
        raise unsupported("reportlab 段落標記（只認 <b>、<i>）")
    s = re.sub(r"<b>(.*?)</b>", r"**\1**", s, flags=re.S)
    s = re.sub(r"<i>(.*?)</i>", r"*\1*", s, flags=re.S)
    return s


_SCRIPT_RE = re.compile(r"\bimport\s+(?:pptx|docx|reportlab)\b|\bfrom\s+(?:pptx|docx|reportlab)[\s.]")


def script_needs_docgen_shim(text):
    # 腳本是否 import pptx、docx、reportlab（fa_run 的 gpu_only 模式用來決定要不要插入墊片路徑）
    code = re.sub(r"#[^\n]*", "", str(text or ""))
    return _SCRIPT_RE.search(code) is not None


def install_soffice_redirect():
    """攔截 soffice --convert-to pdf：改用同一份投影片模型經內建產生器產生 pdf，不啟動 LibreOffice。
    只攔有登記的 pptx；其他檔案照原樣交給 subprocess（不改變腳本其他行程的行為）。"""
    if getattr(subprocess, "_fa_docgen_patched", False):
        return
    orig = subprocess.run

    def run(args, *a, **kw):
        cmd = list(args) if isinstance(args, (list, tuple)) else [args]
        if cmd and "soffice" in os.path.basename(str(cmd[0])).lower() and "--convert-to" in cmd:
            fmt = str(cmd[cmd.index("--convert-to") + 1]).split(":")[0]
            if fmt != "pdf":
                raise unsupported("LibreOffice 轉檔格式 " + fmt)
            src = os.path.abspath(str(cmd[-1]))
            if src not in _SAVED:
                raise unsupported("LibreOffice 轉檔（不是橋接產生的 pptx：" + src + "）")
            out_dir = str(cmd[cmd.index("--outdir") + 1])
            model, fonts = _SAVED[src]
            out = os.path.join(out_dir, os.path.splitext(os.path.basename(src))[0] + ".pdf")
            write_out("pdf", slides_model_for_pdf(model), out, fonts)
            return subprocess.CompletedProcess(cmd, 0, b"", b"")
        return orig(args, *a, **kw)

    subprocess.run = run
    subprocess._fa_docgen_patched = True
