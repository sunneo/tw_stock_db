# build_report.py — 讀 plan.json（由 pipeline.js 產生），輸出 .pptx、.docx，並用 LibreOffice 把 .pptx 轉成 .pdf。
# 用法：python -X utf8 build_report.py <plan.json> [soffice 路徑]
# plan.json: { title, durationLabel, slides:[{index,start,end,text,image,timeLabel}], transcript:[行...],
#              build:{pptx,docx,pdf}, paths:{pptx,docx,pdfDir} }
#
# 字體規則（舊檔「蒙特梭利英文教學_對照投影片.pptx」疊字的原因）：中文字的東亞字體（a:ea）被設成 Calibri、charset -122，
# Calibri 沒有中文字，會退到別的字體、行高算錯，文字就疊在一起。這裡一律明確指定中文字體：
# 拉丁、東亞、複合（cs）三個欄位都用同一個字體，語言 zh-TW，不寫負的 charset。
# 文字框：依字數自動縮小字級（最小 MIN_SIZE），還放不下就分頁（續頁沿用同一張關鍵影格）；行距 LINE_SPACING。
# 滿版（plan.layout = {mode:'fullbleed', fit:'cover'|'contain', caption:'auto'|'bottom'}）：整張影格填滿投影片，
#   逐字稿疊在空白區域（下方優先，見 choose_caption_band）；淡灰半透明底、亮字、亮外框、暗陰影；pdf 走燒字版（bake_fullbleed_image）。
#   plan.layout 缺省時照舊版面（左圖右字）輸出。
import json, os, pathlib, re, shutil, subprocess, sys, tempfile
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.enum.text import MSO_ANCHOR
from pptx.dml.color import RGBColor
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


def fit_size(paragraphs, max_size=MAX_SIZE, min_size=MIN_SIZE, height_pt=BOX_H_PT, width_pt=BOX_W_PT):
    # 最大能放下的字級；都放不下就回傳 None
    for size in range(max_size, min_size - 1, -1):
        if block_height_pt(paragraphs, size, width_pt) <= height_pt:
            return size
    return None


def split_pages(text, max_size=MAX_SIZE, min_size=MIN_SIZE, height_pt=BOX_H_PT, width_pt=BOX_W_PT):
    # 回傳 [(字級, 這一頁的文字), ...]；先用最小字級切，每頁盡量塞滿，字級取該頁放得下的最大值
    paragraphs = [p for p in re.split(r"\n+", text.strip()) if p] or [""]
    pages, cur = [], []
    for para in paragraphs:
        # 單段也可能超長：逐字切
        pieces = [para]
        if fit_size([para], max_size, min_size, height_pt, width_pt) is None:
            pieces, buf = [], ""
            for ch in para:
                if fit_size([buf + ch], max_size, min_size, height_pt, width_pt) is None:
                    pieces.append(buf)
                    buf = ch
                else:
                    buf += ch
            if buf:
                pieces.append(buf)
        for piece in pieces:
            trial = cur + [piece]
            if fit_size(trial, max_size, min_size, height_pt, width_pt) is None:
                pages.append(cur)
                cur = [piece]
            else:
                cur = trial
    if cur:
        pages.append(cur)
    out = []
    for pg in pages:
        size = fit_size(pg, max_size, min_size, height_pt, width_pt) or min_size
        out.append((size, "\n".join(pg)))
    return out


# ---------- 滿版（layout=fullbleed）：純函式 ----------
# 整張影格填滿投影片；逐字稿疊在畫面的空白區域（候選帶：下方 > 上方 > 中間），找不到就放下方。
# 空白程度 = 網格每格的平均邊緣強度（相鄰像素灰階差的絕對值和，0–255 尺度）；低於 CAPTION_EDGE_MAX 才算空白。
# 這組數字與 renderer/src/media/video_report_layout_core.js 必須一致（共用黃金測資 scripts/video-report/fullbleed_golden.json）。
GRID_COLS = 16
GRID_ROWS = 9
BAND_ROWS = (4, 3)          # 候選帶高（格數），先試 4 格再試 3 格
DEFAULT_BAND_ROWS = 4       # 找不到空白區域時的下方預設帶
CAPTION_EDGE_MAX = 12.0     # 平均邊緣強度上限
SAMPLE_W, SAMPLE_H = 160, 90  # 偵測用的縮圖尺寸（與投影片同比例）
FB_MARGIN_IN = 0.4          # 文字帶左右留白（吋）
FB_PAD_IN = 0.15            # 文字帶上下留白（吋）
FB_INSET_LR_IN = 0.15       # 文字框左右內距
FB_INSET_TB_IN = 0.08       # 文字框上下內距
FB_TITLE_PT = 14            # 每張標題行（時間段）字級
FB_BG_RGB = "A6A6A6"        # 淡灰底
FB_BG_ALPHA_PCT = 50        # 底色不透明度（%）
FB_TEXT_RGB = "FFFFFF"      # 亮色前景
FB_OUTLINE_RGB = "FFFFFF"   # 亮色外框
FB_OUTLINE_PT = 1.0
FB_SHADOW_RGB = "000000"    # 暗色陰影
FB_SHADOW_ALPHA_PCT = 75
SLIDE_W_IN = 13.333
SLIDE_H_IN = 7.5


def normalize_layout(d):
    # plan.layout：None 或 {mode:'fullbleed', fit:'cover'|'contain', caption:'auto'|'bottom'}；其餘一律當預設版面
    if not isinstance(d, dict) or d.get("mode") != "fullbleed":
        return None
    fit = d.get("fit") if d.get("fit") in ("cover", "contain") else "cover"
    caption = d.get("caption") if d.get("caption") in ("auto", "bottom") else "auto"
    return {"mode": "fullbleed", "fit": fit, "caption": caption}


def cover_crop_box(w, h, ar):
    # 把 w×h 的影格裁成寬高比 ar（投影片比例）的中央區塊，回傳 (left, top, right, bottom) 像素
    if w / h > ar:
        nw = max(1, round(h * ar))
        left = (w - nw) // 2
        return (left, 0, left + nw, h)
    nh = max(1, round(w / ar))
    top = (h - nh) // 2
    return (0, top, w, top + nh)


def edge_density(gray, cols=GRID_COLS, rows=GRID_ROWS):
    # gray：二維 list（列×欄，灰階 0–255）。回傳 rows×cols 的平均邊緣強度（右邊與下方像素差的絕對值和）
    H = len(gray)
    W = len(gray[0]) if H else 0
    sums = [[0.0] * cols for _ in range(rows)]
    cnts = [[0] * cols for _ in range(rows)]
    for y in range(H):
        row = gray[y]
        gy = min(rows - 1, y * rows // H)
        for x in range(W):
            dx = abs(row[x + 1] - row[x]) if x + 1 < W else 0
            dy = abs(gray[y + 1][x] - row[x]) if y + 1 < H else 0
            gx = min(cols - 1, x * cols // W)
            sums[gy][gx] += dx + dy
            cnts[gy][gx] += 1
    return [[(sums[r][c] / cnts[r][c]) if cnts[r][c] else 0.0 for c in range(cols)] for r in range(rows)]


def choose_caption_band(density, caption="auto", edge_max=CAPTION_EDGE_MAX):
    # 回傳 {r0, r1, zone, score}（格的列範圍，半開區間）。
    # auto：所有候選帶（全寬，高 4 或 3 格）中，平均邊緣強度 ≤ edge_max 的；優先序 下方(zone 0) > 上方(1) > 其他(2)，
    #       同區內取強度最低、再取較高的帶。都不合格就退到下方預設帶（zone 'fallback'）。
    # bottom：直接用下方預設帶。
    rows = len(density)
    if rows == 0:
        return {"r0": 0, "r1": 0, "zone": "fallback", "score": None}
    bottom_default = {"r0": rows - DEFAULT_BAND_ROWS, "r1": rows, "zone": "fallback", "score": None}
    if caption == "bottom":
        return dict(bottom_default, zone="bottom")
    best = None
    for h in BAND_ROWS:
        for r0 in range(0, rows - h + 1):
            r1 = r0 + h
            cells = [v for r in range(r0, r1) for v in density[r]]
            score = sum(cells) / len(cells) if cells else 0.0
            if score > edge_max:
                continue
            zone = 0 if r1 == rows else (1 if r0 == 0 else 2)
            key = (zone, score, -h, -r0)
            if best is None or key < best[0]:
                best = (key, {"r0": r0, "r1": r1, "zone": ("bottom", "top", "other")[zone], "score": round(score, 3)})
    return best[1] if best else bottom_default


def slide_gray(img_path, fit, w=SAMPLE_W, h=SAMPLE_H):
    # 把影格排成投影片的樣子（cover：中央裁切；contain：等比放進、四周黑邊），轉成 h×w 灰階 list
    from PIL import Image
    im = Image.open(img_path).convert("L")
    if fit == "contain":
        canvas = Image.new("L", (w, h), 0)
        sc = min(w / im.width, h / im.height)
        nw, nh = max(1, round(im.width * sc)), max(1, round(im.height * sc))
        canvas.paste(im.resize((nw, nh)), ((w - nw) // 2, (h - nh) // 2))
        im = canvas
    else:
        im = im.crop(cover_crop_box(im.width, im.height, w / h)).resize((w, h))
    data = im.tobytes()
    return [list(data[y * w:(y + 1) * w]) for y in range(h)]


def caption_box_inches(band, fit_unused=None):
    # 文字帶的位置（吋）：x, y, w, h（整條全寬，列範圍對應的高度，上下留白 FB_PAD_IN）
    row_h = SLIDE_H_IN / GRID_ROWS
    y = band["r0"] * row_h + FB_PAD_IN
    h = (band["r1"] - band["r0"]) * row_h - 2 * FB_PAD_IN
    return FB_MARGIN_IN, y, SLIDE_W_IN - 2 * FB_MARGIN_IN, h


def caption_fit_metrics(band):
    # 文字框可放的寬高（pt）：扣掉內距與標題行
    _, _, w_in, h_in = caption_box_inches(band)
    width_pt = (w_in - 2 * FB_INSET_LR_IN) * 72
    height_pt = (h_in - 2 * FB_INSET_TB_IN) * 72 - FB_TITLE_PT * 1.2 * LINE_SPACING
    return width_pt, height_pt


def cover_fractions(img_w, img_h):
    # cover 裁切比例（左、上、右、下），投影片比例 = SLIDE_W_IN / SLIDE_H_IN
    l, t, r, b = cover_crop_box(img_w, img_h, SLIDE_W_IN / SLIDE_H_IN)
    return {"left": l / img_w, "top": t / img_h, "right": (img_w - r) / img_w, "bottom": (img_h - b) / img_h}


def expand_slides(plan, layout=None):
    # 每張投影片的文字若放不下（最小字級仍溢出），分成續頁，續頁沿用同一張關鍵影格
    # layout 為滿版時：先偵測該張影格的空白文字帶（s["band"]），文字框尺寸依該帶計算
    slides = []
    for s in plan["slides"]:
        text = s.get("text") or ""
        band = None
        width_pt, height_pt = BOX_W_PT, BOX_H_PT
        if layout:
            band = choose_caption_band(edge_density(slide_gray(s["image"], layout["fit"])), layout["caption"])
            width_pt, height_pt = caption_fit_metrics(band)
        if not text.strip():
            slides.append(dict(s, text="", size=MAX_SIZE, cont=None, band=band))
            continue
        pages = split_pages(text, height_pt=height_pt, width_pt=width_pt)
        for k, (size, chunk) in enumerate(pages):
            slides.append(dict(s, text=chunk, size=size, cont=(k + 1, len(pages)) if len(pages) > 1 else None, band=band))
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


def _run_effects(rPr, outline_rgb, outline_pt, shadow_rgb, shadow_alpha_pct):
    # 文字外框（a:ln）與陰影（a:effectLst/a:outerShdw）；子元素順序由 set_pptx_run_font 統一排序
    for old in ("a:ln", "a:effectLst"):
        el = rPr.find(qn(old))
        if el is not None:
            rPr.remove(el)
    ln = rPr.makeelement(qn("a:ln"), {"w": str(int(round(outline_pt * 12700)))})
    sf = ln.makeelement(qn("a:solidFill"), {})
    sf.append(sf.makeelement(qn("a:srgbClr"), {"val": outline_rgb}))
    ln.append(sf)
    rPr.append(ln)
    eff = rPr.makeelement(qn("a:effectLst"), {})
    sh = eff.makeelement(qn("a:outerShdw"), {"blurRad": "38100", "dist": "38100", "dir": "2700000", "algn": "tl", "rotWithShape": "0"})
    clr = sh.makeelement(qn("a:srgbClr"), {"val": shadow_rgb})
    clr.append(clr.makeelement(qn("a:alpha"), {"val": str(int(shadow_alpha_pct * 1000))}))
    sh.append(clr)
    eff.append(sh)
    rPr.append(eff)


def _set_alpha_fill(shape, rgb, alpha_pct):
    # 形狀的純色填滿＋透明度（a:alpha 寫在 a:srgbClr 底下）
    shape.fill.solid()
    shape.fill.fore_color.rgb = RGBColor.from_string(rgb)
    clr = shape._element.spPr.find(qn("a:solidFill")).find(qn("a:srgbClr"))
    clr.append(clr.makeelement(qn("a:alpha"), {"val": str(int(alpha_pct * 1000))}))


def set_pptx_text(tf, paragraphs, size, title=None, style=None):
    # 清空後逐段寫入；title 是第一行（時間段），字級固定 14pt
    # style == "fullbleed"：亮色前景、亮色外框、暗色陰影（見 FB_* 常數）
    tf.word_wrap = True
    tf.vertical_anchor = MSO_ANCHOR.TOP
    if style == "fullbleed":
        tf.margin_left = tf.margin_right = Inches(FB_INSET_LR_IN)
        tf.margin_top = tf.margin_bottom = Inches(FB_INSET_TB_IN)
    first = True
    items = ([(title, FB_TITLE_PT if style == "fullbleed" else 14, True)] if title else []) + [(p, size, False) for p in paragraphs]
    for text, sz, bold in items:
        p = tf.paragraphs[0] if first else tf.add_paragraph()
        first = False
        p.line_spacing = LINE_SPACING
        run = p.add_run()
        run.text = text
        run.font.size = Pt(sz)
        run.font.bold = bold
        rPr = run._r.get_or_add_rPr()
        if style == "fullbleed":
            run.font.color.rgb = RGBColor.from_string(FB_TEXT_RGB)
            _run_effects(rPr, FB_OUTLINE_RGB, FB_OUTLINE_PT, FB_SHADOW_RGB, FB_SHADOW_ALPHA_PCT)
        set_pptx_run_font(rPr)
        end = p._p.get_or_add_endParaRPr()
        end.set("lang", LANG)
        end.set("sz", str(sz * 100))


def add_fullbleed_picture(slide, img_path, fit):
    # 整張影格填滿投影片：cover＝等比填滿後中央裁切（不變形、不留白）；contain＝等比完整放進，四周黑邊（背景已設黑）
    from PIL import Image
    with Image.open(img_path) as im:
        iw, ih = im.size
    if fit == "contain":
        w_in = min(SLIDE_W_IN, SLIDE_H_IN * iw / ih)
        h_in = w_in * ih / iw
        slide.background.fill.solid()
        slide.background.fill.fore_color.rgb = RGBColor(0, 0, 0)
        return slide.shapes.add_picture(img_path, Inches((SLIDE_W_IN - w_in) / 2), Inches((SLIDE_H_IN - h_in) / 2),
                                        width=Inches(w_in), height=Inches(h_in))
    pic = slide.shapes.add_picture(img_path, 0, 0, width=Inches(SLIDE_W_IN), height=Inches(SLIDE_H_IN))
    f = cover_fractions(iw, ih)
    pic.crop_left, pic.crop_top, pic.crop_right, pic.crop_bottom = f["left"], f["top"], f["right"], f["bottom"]
    return pic


# ---------- 滿版的 pdf 備援（LibreOffice 不呈現文字的外框與陰影，也不保證半透明底） ----------
# 做法：把整張（影格＋淡灰底＋亮字＋亮外框＋暗陰影）預先用 PIL 畫進影格圖，再由這份「燒字版」pptx 轉 pdf。
# 只給 pdf 用；可編輯的 pptx 仍保留原生文字效果。找不到 CJK 字型時不燒字，改回傳 note。
BAKE_W, BAKE_H = 1920, 1080
PX_PER_IN = BAKE_W / SLIDE_W_IN


def find_cjk_font_file():
    cands = [FONT_FILE_HINT, "/System/Library/Fonts/PingFang.ttc",
             "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc"]
    for p in cands:
        if os.path.exists(p):
            return p
    return None


def _wrap_px(text, font, width_px):
    # 逐字換行（與 block_height_pt 的估計相近：CJK 逐字、拉丁以空白斷）
    lines, cur = [], ""
    for ch in text:
        if font.getlength(cur + ch) > width_px and cur:
            lines.append(cur)
            cur = ch
        else:
            cur += ch
    lines.append(cur)
    return lines


def bake_fullbleed_image(img_path, band, fit, title, paragraphs, size, out_path, font_file):
    from PIL import Image, ImageDraw, ImageFilter, ImageFont
    base = Image.open(img_path).convert("RGB")
    if fit == "contain":
        canvas = Image.new("RGB", (BAKE_W, BAKE_H), (0, 0, 0))
        sc = min(BAKE_W / base.width, BAKE_H / base.height)
        nw, nh = round(base.width * sc), round(base.height * sc)
        canvas.paste(base.resize((nw, nh)), ((BAKE_W - nw) // 2, (BAKE_H - nh) // 2))
        im = canvas
    else:
        im = base.crop(cover_crop_box(base.width, base.height, BAKE_W / BAKE_H)).resize((BAKE_W, BAKE_H))
    im = im.convert("RGBA")
    x_in, y_in, w_in, h_in = caption_box_inches(band)
    x, y, w, h = [round(v * PX_PER_IN) for v in (x_in, y_in, w_in, h_in)]
    # 1. 淡灰半透明底
    overlay = Image.new("RGBA", im.size, (0, 0, 0, 0))
    ImageDraw.Draw(overlay).rectangle([x, y, x + w, y + h], fill=tuple(int(FB_BG_RGB[i:i + 2], 16) for i in (0, 2, 4)) + (int(255 * FB_BG_ALPHA_PCT / 100),))
    im = Image.alpha_composite(im, overlay)
    # 2. 文字：暗色陰影（模糊的黑字層）＋亮色外框（PIL stroke）＋亮色前景
    pt2px = PX_PER_IN / 72.0
    tx = x + round(FB_INSET_LR_IN * PX_PER_IN)
    ty = y + round(FB_INSET_TB_IN * PX_PER_IN)
    text_w = w - 2 * round(FB_INSET_LR_IN * PX_PER_IN)
    items = ([(title, FB_TITLE_PT)] if title else []) + [(p, size) for p in paragraphs]
    shadow = Image.new("RGBA", im.size, (0, 0, 0, 0))
    layer = Image.new("RGBA", im.size, (0, 0, 0, 0))
    sd, ld = ImageDraw.Draw(shadow), ImageDraw.Draw(layer)
    cy = ty
    fonts = {}
    for text, sz in items:
        font = fonts.get(sz) or ImageFont.truetype(font_file, round(sz * pt2px))
        fonts[sz] = font
        lh = sz * pt2px * 1.2 * LINE_SPACING
        for line in _wrap_px(text, font, text_w):
            sd.text((tx + 3, cy + 3), line, font=font, fill=(0, 0, 0, int(255 * FB_SHADOW_ALPHA_PCT / 100)))
            cy += lh
    shadow = shadow.filter(ImageFilter.GaussianBlur(2))
    im = Image.alpha_composite(im, shadow)
    cy = ty
    stroke = max(1, round(FB_OUTLINE_PT * pt2px / 2))
    for text, sz in items:
        font = fonts[sz]
        lh = sz * pt2px * 1.2 * LINE_SPACING
        for line in _wrap_px(text, font, text_w):
            ld.text((tx, cy), line, font=font, fill=(255, 255, 255, 255), stroke_width=stroke, stroke_fill=(255, 255, 255, 255))
            cy += lh
    im = Image.alpha_composite(im, layer).convert("RGB")
    im.save(out_path, "JPEG", quality=92)
    return out_path


def build_baked_pdf_source(slides, out_path, layout, font_file):
    # 燒字版 pptx：每張一張整圖（不含文字框），只給 pdf 轉檔用
    prs = Presentation()
    prs.slide_width = Inches(SLIDE_W_IN)
    prs.slide_height = Inches(SLIDE_H_IN)
    blank = prs.slide_layouts[6]
    work = tempfile.mkdtemp(prefix="fb-baked-")
    for s in slides:
        label = "第 %d 張　%s – %s" % (s["index"], s["timeLabel"]["start"], s["timeLabel"]["end"])
        if s.get("cont"):
            label += "（續 %d/%d）" % s["cont"]
        body = s["text"].split("\n") if s["text"] else ["（此段沒有語音）"]
        baked = os.path.join(work, "slide-%03d.jpg" % s["index"])
        bake_fullbleed_image(s["image"], s["band"], layout["fit"], label, body, s.get("size") or MAX_SIZE, baked, font_file)
        slide = prs.slides.add_slide(blank)
        slide.shapes.add_picture(baked, 0, 0, width=Inches(SLIDE_W_IN), height=Inches(SLIDE_H_IN))
    prs.save(out_path)
    shutil.rmtree(work, ignore_errors=True)
    return out_path


def build_pptx(slides, out_path, layout=None):
    prs = Presentation()
    prs.slide_width = Inches(SLIDE_W_IN)
    prs.slide_height = Inches(SLIDE_H_IN)
    blank = prs.slide_layouts[6]
    for s in slides:
        slide = prs.slides.add_slide(blank)
        label = "第 %d 張　%s – %s" % (s["index"], s["timeLabel"]["start"], s["timeLabel"]["end"])
        if s.get("cont"):
            label += "（續 %d/%d）" % s["cont"]
        body = s["text"] if s["text"] else "（此段沒有語音）"
        if layout:
            # 滿版：整張影格當底，文字帶疊在空白區域（s["band"]）
            add_fullbleed_picture(slide, s["image"], layout["fit"])
            x, y, w, h = caption_box_inches(s["band"])
            tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
            _set_alpha_fill(tb, FB_BG_RGB, FB_BG_ALPHA_PCT)
            set_pptx_text(tb.text_frame, body.split("\n"), s.get("size") or MAX_SIZE, title=label, style="fullbleed")
            continue
        slide.shapes.add_picture(s["image"], Inches(0.4), Inches(0.4), width=Inches(8.4))
        tb = slide.shapes.add_textbox(Inches(9.0), Inches(0.4), Inches(4.0), Inches(6.7))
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
        head = "第 %d 張　%s – %s" % (s["index"], s["timeLabel"]["start"], s["timeLabel"]["end"])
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
    # plan.layout 缺省或非滿版 → 預設版面（與舊行為完全相同）
    layout = normalize_layout(plan.get("layout"))
    slides = expand_slides(plan, layout)
    result = {"slides": len(slides), "font": FONT, "layout": layout["mode"] if layout else "default"}
    if build.get("pptx"):
        os.makedirs(os.path.dirname(paths["pptx"]), exist_ok=True)
        build_pptx(slides, paths["pptx"], layout)
        result["pptx"] = paths["pptx"]
    if build.get("docx"):
        os.makedirs(os.path.dirname(paths["docx"]), exist_ok=True)
        build_docx(plan, slides, paths["docx"])
        result["docx"] = paths["docx"]
    if build.get("pdf"):
        src, tmpd = paths["pptx"], None
        if layout:
            # 滿版：LibreOffice 不呈現文字外框與陰影，pdf 改由「燒字版」pptx 轉出（見 bake_fullbleed_image）
            font_file = find_cjk_font_file()
            if font_file:
                tmpd = tempfile.mkdtemp(prefix="fb-pdf-")
                src = build_baked_pdf_source(slides, os.path.join(tmpd, os.path.basename(paths["pptx"])), layout, font_file)
                result["pdfMode"] = "baked"
            else:
                result["pdfMode"] = "soffice"
                result["pdfNote"] = "找不到 CJK 字型，pdf 由 LibreOffice 直接轉出，文字外框與陰影可能不呈現"
        try:
            result["pdf"] = pptx_to_pdf(src, paths["pdfDir"], soffice)
        finally:
            if tmpd:
                shutil.rmtree(tmpd, ignore_errors=True)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
