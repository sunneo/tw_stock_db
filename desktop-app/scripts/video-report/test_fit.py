# test_fit.py — build_report.py 的文字量估計、字級選擇、分頁（純函式）。執行：python -X utf8 test_fit.py
import os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'renderer', 'video-report'))
import build_report as B


class FitTest(unittest.TestCase):
    def test_short_text_keeps_max_size(self):
        self.assertEqual(B.fit_size(["嗨 大家好"]), B.MAX_SIZE)

    def test_long_text_shrinks_but_not_below_min(self):
        long = ["經營絕世的能力，一對多的辨識能力，以及多因結智的認識。" * 20]
        size = B.fit_size(long)
        self.assertIsNotNone(size)
        self.assertLess(size, B.MAX_SIZE)
        self.assertGreaterEqual(size, B.MIN_SIZE)

    def test_fit_result_really_fits(self):
        long = ["甲乙丙丁戊己庚辛壬癸" * 30]
        size = B.fit_size(long)
        self.assertLessEqual(B.block_height_pt(long, size), B.BOX_H_PT)

    def test_split_pages_no_overflow_and_keeps_all_text(self):
        text = "\n".join(["這是一段很長很長的逐字稿，用來測試分頁是不是會把字全部保留下來。" * 4] * 12)
        pages = B.split_pages(text)
        self.assertGreater(len(pages), 1)
        for size, chunk in pages:
            self.assertLessEqual(B.block_height_pt(chunk.split("\n"), size), B.BOX_H_PT + 0.01)
        self.assertEqual("".join(c for _, c in pages).replace("\n", ""), text.replace("\n", ""))

    def test_short_text_is_one_page(self):
        pages = B.split_pages("嗨 大家好")
        self.assertEqual(len(pages), 1)

    def test_expand_slides_continuation_keeps_image_and_numbers(self):
        plan = {"slides": [
            {"index": 1, "start": 0, "end": 30, "text": "短", "image": "a.jpg", "timeLabel": {"start": "00:00", "end": "00:30"}},
            {"index": 2, "start": 30, "end": 60, "text": "很長的段落。" * 400, "image": "b.jpg", "timeLabel": {"start": "00:30", "end": "01:00"}},
        ]}
        out = B.expand_slides(plan)
        self.assertGreater(len(out), 2)
        self.assertEqual([s["index"] for s in out], list(range(1, len(out) + 1)))
        cont = [s for s in out if s["image"] == "b.jpg"]
        self.assertTrue(all(s["timeLabel"]["start"] == "00:30" for s in cont))
        self.assertEqual([s["cont"] for s in cont], [(i + 1, len(cont)) for i in range(len(cont))])

    def test_font_constants(self):
        self.assertEqual(B.LANG, "zh-TW")
        self.assertAlmostEqual(B.LINE_SPACING, 1.15)
        self.assertIn(B.FONT, [B.PREFERRED_FONT] + B.FALLBACK_FONTS)

    def test_pick_font_fallbacks(self):
        # 有微軟正黑體就用它
        self.assertEqual(B.pick_font(lambda p: True, "win32"), B.PREFERRED_FONT)
        # 沒有時：macOS 用 PingFang TC，Linux（沒有 darwin）用 Noto Sans CJK TC
        self.assertEqual(B.pick_font(lambda p: False, "darwin"), "PingFang TC")
        self.assertEqual(B.pick_font(lambda p: False, "linux"), "Noto Sans CJK TC")


class LoCleanupTest(unittest.TestCase):
    # 轉 pdf 後不能留下 LibreOffice 行程（使用者機器上曾留下 soffice.bin）。
    # 需要本機有 LibreOffice：用 FA_TEST_SOFFICE 指定路徑；沒有就略過。
    SOFFICE = os.environ.get("FA_TEST_SOFFICE", "C:/Program Files/LibreOffice/program/soffice.exe")

    def test_no_soffice_left_after_pdf(self):
        if not os.path.exists(self.SOFFICE):
            self.skipTest("本機沒有 LibreOffice（用 FA_TEST_SOFFICE 指定）")
        import tempfile
        from pptx import Presentation
        d = tempfile.mkdtemp(prefix="fa-lo-test-")
        try:
            prs = Presentation()
            for i in range(2):
                s = prs.slides.add_slide(prs.slide_layouts[5])
                s.shapes.title.text = "測試投影片 %d" % (i + 1)
            pptx = os.path.join(d, "t.pptx")
            prs.save(pptx)
            pdf = B.pptx_to_pdf(pptx, d, self.SOFFICE)
            self.assertTrue(os.path.getsize(pdf) > 0)
            # 本次及之前所有轉檔用的設定檔資料夾名都是 fa-lo-*；找不到任何行程才算乾淨
            self.assertEqual(B._lo_pids("fa-lo-"), [])
        finally:
            import shutil
            shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main(verbosity=1)
