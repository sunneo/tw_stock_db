# -*- coding: utf-8 -*-
"""
python -X utf8 scripts/docgen-tests/pybridge_docgen_test.py  [輸出資料夾]

驗證 Python 墊片（renderer/src/pybridge/{pptx,docx,reportlab,fa_docgen.py}）：
  1. 把 renderer/video-report/build_report.py 原封不動在墊片環境執行（不需要 python-pptx、python-docx、LibreOffice），
     bridge 的 docgen.render 改由 docgen_host_cli.js（與宿主 _pyBridgeDocgen 同一套邏輯）處理。
  2. 墊片送出的文件模型 == 以同一份資料直接組的模型（即「內建後端直接產出」的輸入）。
  3. pptx 的投影片 XML 與直接產出一致；pdf 是 %PDF；docx 含標題與段落。
  4. reportlab platypus 與未涵蓋的 API 會丟「尚未支援：完整名稱」。
"""
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
import runpy
import zipfile
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, "..", ".."))
PYB = os.path.join(ROOT, "renderer", "src", "pybridge")
BUILD = os.path.join(ROOT, "renderer", "video-report", "build_report.py")
CLI = os.path.join(HERE, "docgen_host_cli.js")
OUT = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="docgen-bridge-")
os.makedirs(OUT, exist_ok=True)

sys.path.insert(0, PYB)
import fa_bridge  # noqa: E402

CALLS = []
FAILS = []


def fake_call(op, args=None, timeout=240.0):
    # 宿主的 docgen.render：把請求交給 docgen_host_cli.js（同一套 FaDocOffice）
    if op != "docgen.render":
        raise fa_bridge.BridgeError("測試環境只接 docgen.render：" + op)
    CALLS.append(args)
    p = subprocess.run(["node", CLI], input=json.dumps(args, ensure_ascii=False).encode("utf-8"), capture_output=True)
    if p.returncode != 0:
        raise fa_bridge.BridgeError(p.stderr.decode("utf-8", "replace"))
    return json.loads(p.stdout.decode("utf-8"))


fa_bridge.call = fake_call


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        FAILS.append(msg)


def make_png(path, w=640, h=360, seed=0):
    # 產生一張漸層 PNG（不需要 PIL）
    rows = []
    for y in range(h):
        row = bytearray([0])
        for x in range(w):
            row += bytes(((x * 255 // w + seed) & 255, (y * 255 // h) & 255, 160))
        rows.append(bytes(row))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(b"".join(rows))) + chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)


def sample_plan(base):
    img1, img2 = os.path.join(base, "frame1.png"), os.path.join(base, "frame2.png")
    make_png(img1, seed=10)
    make_png(img2, seed=90)
    long_text = "這是一段很長的逐字稿，用來確認續頁與字級自動縮小在墊片與內建產生器之間是一致的。" * 60
    slides = [
        {"index": 1, "start": 0, "end": 42, "text": "第一張的語音內容。大家好，今天我們來談談 Python 的橋接。", "image": img1,
         "timeLabel": {"start": "00:00", "end": "00:42"}},
        {"index": 2, "start": 42, "end": 95, "text": long_text, "image": img2,
         "timeLabel": {"start": "00:42", "end": "01:35"}},
        {"index": 3, "start": 95, "end": 120, "text": "", "image": img1,
         "timeLabel": {"start": "01:35", "end": "02:00"}},
    ]
    plan = {
        "title": "橋接測試報告", "durationLabel": "2 分鐘", "slides": slides,
        "transcript": ["00:00 大家好，今天我們來談談 Python 的橋接。", "00:42 這是一段很長的逐字稿。"],
        "build": {"pptx": True, "docx": True, "pdf": True},
        "paths": {"pptx": os.path.join(base, "out", "bridge.pptx"), "docx": os.path.join(base, "out", "bridge.docx"),
                  "pdfDir": os.path.join(base, "out")},
    }
    p = os.path.join(base, "plan.json")
    with open(p, "w", encoding="utf-8") as f:
        json.dump(plan, f, ensure_ascii=False)
    return p, plan


def data_url(path):
    import base64
    with open(path, "rb") as f:
        return "data:image/png;base64," + base64.b64encode(f.read()).decode("ascii")


def slide_xml(zpath):
    with zipfile.ZipFile(zpath) as z:
        names = sorted(n for n in z.namelist() if re.match(r"ppt/slides/slide\d+\.xml$", n))
        return {n: z.read(n) for n in names}


def main():
    plan_path, plan = sample_plan(OUT)
    # 1) 原封不動執行 build_report.py（墊片環境）
    sys.argv = [BUILD, plan_path, "soffice"]
    import io
    buf = io.StringIO()
    real_stdout = sys.stdout
    sys.stdout = buf
    try:
        runpy.run_path(BUILD, run_name="__main__")
    finally:
        sys.stdout = real_stdout
    result = json.loads(buf.getvalue().strip().splitlines()[-1])
    print("build_report 結果：", result)
    check(os.path.exists(plan["paths"]["pptx"]), "pptx 已產出")
    check(os.path.exists(plan["paths"]["docx"]), "docx 已產出")
    check(os.path.exists(os.path.join(OUT, "out", "bridge.pdf")), "pdf 已產出（攔下 soffice，未啟動 LibreOffice）")

    # 2) 模型：墊片送出的 pptx 模型 == 直接組的模型
    pptx_call = next(c for c in CALLS if c["kind"] == "pptx")
    m = pptx_call["model"]
    check(len(m["slides"]) == result["slides"], "投影片張數 %d（續頁後）" % len(m["slides"]))
    check(m["slides"][0]["title"].startswith("第 1 張"), "標題：" + m["slides"][0]["title"])
    check(any("（續 " in s["title"] for s in m["slides"]), "續頁標題（續 i/n）出現")
    check("data:image/png;base64," in m["slides"][0]["image"]["data"], "影格以 PNG data URL 送出")
    check(pptx_call["fonts"].get("eastAsia") == result["font"], "東亞字體 = 腳本的 FONT（%s）" % result["font"])

    # 第 3 張沒有語音：腳本送「（此段沒有語音）」，墊片轉成逐字稿段落（不是空字串）
    check("（此段沒有語音）" in m["slides"][-1].get("transcript", ""), "第 3 張沒有語音的占位文字照樣進模型")

    # 3) 直接以內建產生器產出（同一模型）與墊片產出比對投影片 XML
    direct_path = os.path.join(OUT, "direct.pptx")
    p = subprocess.run(["node", CLI], input=json.dumps({"kind": "pptx", "model": m, "fonts": pptx_call["fonts"], "lang": "zh-TW"}, ensure_ascii=False).encode("utf-8"), capture_output=True)
    if p.returncode != 0:
        raise RuntimeError(p.stderr.decode("utf-8", "replace"))
    import base64
    with open(direct_path, "wb") as f:
        f.write(base64.b64decode(json.loads(p.stdout.decode("utf-8"))["b64"]))
    a, b = slide_xml(plan["paths"]["pptx"]), slide_xml(direct_path)
    check(list(a.keys()) == list(b.keys()) and len(a) == len(m["slides"]), "投影片檔數一致（%d）" % len(a))
    check(all(a[k] == b[k] for k in a), "投影片 XML 與直接產出逐位元組相同")

    # 4) docx 與 pdf
    with zipfile.ZipFile(plan["paths"]["docx"]) as z:
        doc = z.read("word/document.xml").decode("utf-8")
    check("橋接測試報告" in doc and "投影片與逐字稿" in doc, "docx 含標題與章節")
    check("第一張的語音內容" in doc, "docx 含段落文字")
    pdf_path = os.path.join(OUT, "out", "bridge.pdf")
    with open(pdf_path, "rb") as f:
        pdf = f.read()
    check(pdf.startswith(b"%PDF"), "pdf 檔頭 %%PDF（%d 位元組）" % len(pdf))
    pages = len(re.findall(rb"/Type\s*/Page[^s]", pdf))
    check(pages == len(m["slides"]), "pdf 頁數 %d = 投影片張數 %d（一張一頁）" % (pages, len(m["slides"])))

    # 5) reportlab platypus（流式）與未涵蓋 API
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, PageBreak
    from reportlab.lib.styles import getSampleStyleSheet
    ss = getSampleStyleSheet()
    rl_path = os.path.join(OUT, "rl.pdf")
    story = [Paragraph("報告標題", ss["Title"]), Paragraph("內文 <b>粗體</b> 段落", ss["Normal"]), Spacer(1, 12),
             Table([["欄A", "欄B"], ["甲", "乙"]]), PageBreak(), Paragraph("第二頁", ss["Heading1"])]
    SimpleDocTemplate(rl_path).build(story)
    rl_call = CALLS[-1]
    check(rl_call["kind"] == "pdf" and [b["t"] for b in rl_call["model"]["blocks"]] == ["h", "p", "table", "pb", "h"], "reportlab story → 文件模型區塊順序")
    check(os.path.getsize(rl_path) > 0, "reportlab pdf 已產出")
    for label, fn in [("reportlab.pdfgen.canvas.Canvas", lambda: __import__("reportlab.pdfgen.canvas", fromlist=["Canvas"]).Canvas(rl_path)),
                      ("pptx.Presentation().slides[0].shapes.add_chart", lambda: __import__("pptx", fromlist=["Presentation"]).Presentation().slides.add_slide(None).shapes.add_chart())]:
        try:
            fn()
            check(False, label + " 應丟尚未支援")
        except NotImplementedError as e:
            check("尚未支援" in str(e), "未涵蓋 API 丟尚未支援：" + str(e))

    print("\n%d 項失敗" % len(FAILS))
    print("輸出：" + OUT)
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
