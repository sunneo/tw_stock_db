# build_report.py — 讀 plan.json（由 scripts/video-report.js 產生），輸出 .pptx、.docx，並用 LibreOffice 把 .pptx 轉成 .pdf。
# 用法：python -X utf8 build_report.py <plan.json> <輸出資料夾> <基本檔名> [soffice 路徑]
# plan.json: { title, slides:[{index,start,end,text,image,timeLabel}], transcript:[行...] }
import json, os, subprocess, sys
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.enum.text import MSO_ANCHOR
from docx import Document
from docx.shared import Inches as DInches, Pt as DPt


def build_pptx(plan, out_path):
    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    blank = prs.slide_layouts[6]
    for s in plan["slides"]:
        slide = prs.slides.add_slide(blank)
        # 上方：關鍵影格（等比例縮放到 8.6 吋寬以內，靠左）
        img_w = Inches(8.4)
        slide.shapes.add_picture(s["image"], Inches(0.4), Inches(0.4), width=img_w)
        # 右側：時間段＋逐字稿
        tb = slide.shapes.add_textbox(Inches(9.0), Inches(0.4), Inches(4.0), Inches(6.7))
        tf = tb.text_frame
        tf.word_wrap = True
        tf.vertical_anchor = MSO_ANCHOR.TOP
        p = tf.paragraphs[0]
        p.text = "第 %d 張｜%s – %s" % (s["index"], s["timeLabel"]["start"], s["timeLabel"]["end"])
        p.font.size = Pt(14)
        p.font.bold = True
        p2 = tf.add_paragraph()
        p2.text = s["text"] if s["text"] else "（此段沒有語音）"
        p2.font.size = Pt(16)
    prs.save(out_path)


def build_docx(plan, out_path):
    doc = Document()
    doc.add_heading(plan["title"], level=1)
    doc.add_paragraph("影片長度：%s｜投影片：%d 張" % (plan["durationLabel"], len(plan["slides"])))
    doc.add_heading("投影片與逐字稿", level=2)
    for s in plan["slides"]:
        doc.add_heading("第 %d 張（%s – %s）" % (s["index"], s["timeLabel"]["start"], s["timeLabel"]["end"]), level=3)
        doc.add_picture(s["image"], width=DInches(5.6))
        doc.add_paragraph(s["text"] if s["text"] else "（此段沒有語音）")
    doc.add_heading("逐字稿全文", level=2)
    for line in plan["transcript"]:
        doc.add_paragraph(line)
    doc.save(out_path)


def pptx_to_pdf(pptx_path, out_dir, soffice):
    # LibreOffice 無頭轉檔；輸出檔名與 pptx 同名（.pdf）。
    subprocess.run([soffice, "--headless", "--convert-to", "pdf", "--outdir", out_dir, pptx_path], check=True, timeout=600)
    return os.path.join(out_dir, os.path.splitext(os.path.basename(pptx_path))[0] + ".pdf")


def main():
    # plan.build = {pptx, docx, pdf}（要產哪些）；plan.paths = {pptx, docx, pdfDir}（寫到哪裡）。pdf 一律由 pptx 轉出。
    plan_path, soffice = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else "soffice")
    with open(plan_path, "r", encoding="utf-8") as f:
        plan = json.load(f)
    build, paths = plan["build"], plan["paths"]
    result = {}
    if build.get("pptx"):
        os.makedirs(os.path.dirname(paths["pptx"]), exist_ok=True)
        build_pptx(plan, paths["pptx"])
        result["pptx"] = paths["pptx"]
    if build.get("docx"):
        os.makedirs(os.path.dirname(paths["docx"]), exist_ok=True)
        build_docx(plan, paths["docx"])
        result["docx"] = paths["docx"]
    if build.get("pdf"):
        result["pdf"] = pptx_to_pdf(paths["pptx"], paths["pdfDir"], soffice)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
