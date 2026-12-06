# build_report.py — 讀 plan.json（由 pipeline.js 產生），輸出 .pptx、.docx，並用 LibreOffice 把 .pptx 轉成 .pdf。
# 用法：python -X utf8 build_report.py <plan.json> [soffice 路徑]
# plan.json: { title, durationLabel, slides:[{index,start,end,text,image,timeLabel}], transcript:[行...],
#              build:{pptx,docx,pdf}, paths:{pptx,docx,pdfDir} }
#
# 字體規則（舊檔「蒙特梭利英文教學_對照投影片.pptx」疊字的原因）：中文字的東亞字體（a:ea）被設成 Calibri、charset -122，
# Calibri 沒有中文字，會退到別的字體、行高算錯，文字就疊在一起。這裡一律明確指定中文字體：
# 拉丁、東亞、複合（cs）三個欄位都用同一個字體，語言 zh-TW，不寫負的 charset。
# 文字框：依字數自動縮小字級（最小 MIN_SIZE），還放不下就分頁（續頁沿用同一張關鍵影格）；行距 LINE_SPACING。
import json, os, pathlib, re, shutil, subprocess, sys, tempfile
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.enum.text import MSO_ANCHOR
from pptx.oxml.ns import qn
from docx import Document
from docx.shared import Inches as DInches, Pt as DPt

# 字體：首選微軟正黑體；本機沒有該字型檔時退到 PingFang TC（mac）或 Noto Sans CJK TC。
PREFERRED_FONT = "微軟正黑體"
FALLBACK_FONTS = ["PingFang TC", "Noto Sans CJK TC"]
FONT_FILE_HINT = "C:/Windows/Fonts/msjh.ttc"
LANG = "zh-TW"
LINE_SPACING = 1.15
MAX_SIZE = 18
MIN_SIZE = 12
# 逐字稿文字框的可用尺寸（吋）：右側框 4.0 吋寬、6.7 吋高，扣掉預設內距
BOX_W_PT = (4.0 - 0.2) * 72
BOX_H_PT = (6.7 - 0.2) * 72


def pick_font(exists=os.path.exists, platform=sys.platform):
    # 微軟正黑體檔案在本機就用它；不在就依平台退路：macOS 用 PingFang TC，其他（Linux 等）用 Noto Sans CJK TC
    if exists(FONT_FILE_HINT):
        return PREFERRED_FONT
    return FALLBACK_FONTS[0] if platform == "darwin" else FALLBACK_FONTS[1]


FONT = pick_font()


# ---------- 文字量估計與分頁（純函式，見 test_fit.py） ----------
def text_units(s):
    # CJK 字寬約一個字級；拉丁字母與數字約 0.55 個字級；空白不算
    u = 0.0
    for ch in s:
        if ch.isspace():
            continue
        u += 0.55 if ord(ch) < 0x2E80 else 1.0
    return u


def block_height_pt(lines_text, size, width_pt=BOX_W_PT):
    # 每段換行後的行數 × 行高（字級 × 1.2 × 行距）
    line_h = size * 1.2 * LINE_SPACING
    per_line = max(1.0, width_pt / size)
    lines = 0
    for para in lines_text:
        u = text_units(para) if para else 0.5
        lines += max(1, int(-(-u // per_line)))
    return lines * line_h


def fit_size(paragraphs, max_size=MAX_SIZE, min_size=MIN_SIZE, height_pt=BOX_H_PT):
    # 最大能放下的字級；都放不下就回傳 None
    for size in range(max_size, min_size - 1, -1):
        if block_height_pt(paragraphs, size) <= height_pt:
            return size
    return None


def split_pages(text, max_size=MAX_SIZE, min_size=MIN_SIZE, height_pt=BOX_H_PT):
    # 回傳 [(字級, 這一頁的文字), ...]；先用最小字級切，每頁盡量塞滿，字級取該頁放得下的最大值
    paragraphs = [p for p in re.split(r"\n+", text.strip()) if p] or [""]
    pages, cur = [], []
    for para in paragraphs:
        # 單段也可能超長：逐字切
        pieces = [para]
        if fit_size([para], max_size, min_size, height_pt) is None:
            pieces, buf = [], ""
            for ch in para:
                if fit_size([buf + ch], max_size, min_size, height_pt) is None:
                    pieces.append(buf)
                    buf = ch
                else:
                    buf += ch
            if buf:
                pieces.append(buf)
        for piece in pieces:
            trial = cur + [piece]
            if fit_size(trial, max_size, min_size, height_pt) is None:
                pages.append(cur)
                cur = [piece]
            else:
                cur = trial
    if cur:
        pages.append(cur)
    out = []
    for pg in pages:
        size = fit_size(pg, max_size, min_size, height_pt) or min_size
        out.append((size, "\n".join(pg)))
    return out


def expand_slides(plan):
    # 每張投影片的文字若放不下（最小字級仍溢出），分成續頁，續頁沿用同一張關鍵影格
    slides = []
    for s in plan["slides"]:
        text = s.get("text") or ""
        if not text.strip():
            slides.append(dict(s, text="", size=MAX_SIZE, cont=None))
            continue
        pages = split_pages(text)
        for k, (size, chunk) in enumerate(pages):
            slides.append(dict(s, text=chunk, size=size, cont=(k + 1, len(pages)) if len(pages) > 1 else None))
    for i, s in enumerate(slides):
        s["index"] = i + 1
    return slides


# ---------- 字體設定 ----------
def set_pptx_run_font(rPr):
    # rPr：a:rPr 元素。三個欄位都指定同一字體；去掉負的 charset
    rPr.set("lang", LANG)
    for tag in ("a:latin", "a:ea", "a:cs"):
        el = rPr.find(qn(tag))
        if el is None:
            el = rPr.makeelement(qn(tag), {})
            rPr.append(el)
        el.set("typeface", FONT)
        if "charset" in el.attrib:
            del el.attrib["charset"]
        if "pitchFamily" in el.attrib:
            del el.attrib["pitchFamily"]
    # 子元素順序：solidFill 等在前，latin／ea／cs 在後（PowerPoint 要求順序）
    order = [qn("a:ln"), qn("a:solidFill"), qn("a:effectLst"), qn("a:highlight"), qn("a:latin"), qn("a:ea"), qn("a:cs"), qn("a:sym"), qn("a:hlinkClick")]
    kids = list(rPr)
    kids.sort(key=lambda k: order.index(k.tag) if k.tag in order else -1)
    for k in list(rPr):
        rPr.remove(k)
    for k in kids:
        rPr.append(k)


def set_pptx_text(tf, paragraphs, size, title=None):
    # 清空後逐段寫入；title 是第一行（時間段），字級固定 14pt
    tf.word_wrap = True
    tf.vertical_anchor = MSO_ANCHOR.TOP
    first = True
    items = ([(title, 14, True)] if title else []) + [(p, size, False) for p in paragraphs]
    for text, sz, bold in items:
        p = tf.paragraphs[0] if first else tf.add_paragraph()
        first = False
        p.line_spacing = LINE_SPACING
        run = p.add_run()
        run.text = text
        run.font.size = Pt(sz)
        run.font.bold = bold
        set_pptx_run_font(run._r.get_or_add_rPr())
        end = p._p.get_or_add_endParaRPr()
        end.set("lang", LANG)
        end.set("sz", str(sz * 100))


def build_pptx(slides, out_path):
    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    blank = prs.slide_layouts[6]
    for s in slides:
        slide = prs.slides.add_slide(blank)
        slide.shapes.add_picture(s["image"], Inches(0.4), Inches(0.4), width=Inches(8.4))
        tb = slide.shapes.add_textbox(Inches(9.0), Inches(0.4), Inches(4.0), Inches(6.7))
        label = "第 %d 張｜%s – %s" % (s["index"], s["timeLabel"]["start"], s["timeLabel"]["end"])
        if s.get("cont"):
            label += "（續 %d/%d）" % s["cont"]
        body = s["text"] if s["text"] else "（此段沒有語音）"
        set_pptx_text(tb.text_frame, body.split("\n"), s.get("size") or MAX_SIZE, title=label)
    prs.save(out_path)


# ---------- docx ----------
def set_docx_run_font(rPr):
    # w:rPr：三個字體欄位（ascii／hAnsi／eastAsia／cs）都指定同一字體，語言 zh-TW
    rFonts = rPr.find(qn("w:rFonts"))
    if rFonts is None:
        rFonts = rPr.makeelement(qn("w:rFonts"), {})
        rPr.insert(0, rFonts)
    for a in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
        rFonts.set(qn(a), FONT)
    for a in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
        if rFonts.get(qn(a)) is not None:
            del rFonts.attrib[qn(a)]
    lang = rPr.find(qn("w:lang"))
    if lang is None:
        lang = rPr.makeelement(qn("w:lang"), {})
        rPr.append(lang)
    lang.set(qn("w:val"), LANG)
    lang.set(qn("w:eastAsia"), LANG)


def build_docx(plan, slides, out_path):
    doc = Document()
    normal = doc.styles["Normal"]
    set_docx_run_font(normal.element.get_or_add_rPr())
    normal.paragraph_format.line_spacing = LINE_SPACING
    for name in ("Heading 1", "Heading 2", "Heading 3"):
        set_docx_run_font(doc.styles[name].element.get_or_add_rPr())
    doc.add_heading(plan["title"], level=1)
    doc.add_paragraph("影片長度：%s｜投影片：%d 張" % (plan["durationLabel"], len(slides)))
    doc.add_heading("投影片與逐字稿", level=2)
    for s in slides:
        head = "第 %d 張（%s – %s）" % (s["index"], s["timeLabel"]["start"], s["timeLabel"]["end"])
        if s.get("cont"):
            head += "（續 %d/%d）" % s["cont"]
        doc.add_heading(head, level=3)
        doc.add_picture(s["image"], width=DInches(5.6))
        doc.add_paragraph(s["text"] if s["text"] else "（此段沒有語音）")
    doc.add_heading("逐字稿全文", level=2)
    for line in plan["transcript"]:
        doc.add_paragraph(line)
    # 段落與執行段的字體也要蓋過預設主題字體
    for p in doc.paragraphs:
        for r in p.runs:
            set_docx_run_font(r._r.get_or_add_rPr())
    doc.save(out_path)


# ---------- pdf ----------
def _lo_pids(marker):
    # 找出命令列含有 marker（本次轉檔專用的 LibreOffice 設定檔資料夾名）的行程。不會碰使用者自己開的 LibreOffice。
    pids = []
    if os.name == "nt":
        ps = "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like ('*' + $env:FA_LO_MARK + '*') } | ForEach-Object { $_.ProcessId }"
        r = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True,
                           env=dict(os.environ, FA_LO_MARK=marker))
        pids = [int(x) for x in r.stdout.split() if x.strip().isdigit()]
    else:
        r = subprocess.run(["ps", "-eo", "pid=,args="], capture_output=True, text=True)
        for line in r.stdout.splitlines():
            parts = line.strip().split(None, 1)
            if len(parts) == 2 and marker in parts[1] and parts[0].isdigit():
                pids.append(int(parts[0]))
    return [p for p in pids if p != os.getpid()]


def _kill_lo(marker):
    # 殺掉本次轉檔留下的 LibreOffice 行程（含 soffice.bin 子行程）；回傳殺掉的數量
    pids = _lo_pids(marker)
    for p in pids:
        if os.name == "nt":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(p)], capture_output=True)
        else:
            try:
                os.kill(p, 9)
            except OSError:
                pass
    return len(pids)


def pptx_to_pdf(pptx_path, out_dir, soffice):
    # LibreOffice 無頭轉檔；輸出檔名與 pptx 同名（.pdf）。
    # 用獨立的設定檔資料夾（-env:UserInstallation），結束後只清掉這個設定檔的行程，不碰使用者自己的 LibreOffice。
    profile_dir = tempfile.mkdtemp(prefix="fa-lo-")
    marker = os.path.basename(profile_dir)
    try:
        cmd = [soffice, "-env:UserInstallation=" + pathlib.Path(profile_dir).as_uri(), "--headless", "--norestore",
               "--convert-to", "pdf", "--outdir", out_dir, pptx_path]
        subprocess.run(cmd, check=True, timeout=600, stdin=subprocess.DEVNULL, capture_output=True)
    finally:
        _kill_lo(marker)
        shutil.rmtree(profile_dir, ignore_errors=True)
    return os.path.join(out_dir, os.path.splitext(os.path.basename(pptx_path))[0] + ".pdf")


def main():
    plan_path = sys.argv[1]
    soffice = sys.argv[2] if len(sys.argv) > 2 else "soffice"
    with open(plan_path, "r", encoding="utf-8") as f:
        plan = json.load(f)
    build, paths = plan["build"], plan["paths"]
    slides = expand_slides(plan)
    result = {"slides": len(slides), "font": FONT}
    if build.get("pptx"):
        os.makedirs(os.path.dirname(paths["pptx"]), exist_ok=True)
        build_pptx(slides, paths["pptx"])
        result["pptx"] = paths["pptx"]
    if build.get("docx"):
        os.makedirs(os.path.dirname(paths["docx"]), exist_ok=True)
        build_docx(plan, slides, paths["docx"])
        result["docx"] = paths["docx"]
    if build.get("pdf"):
        result["pdf"] = pptx_to_pdf(paths["pptx"], paths["pdfDir"], soffice)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
