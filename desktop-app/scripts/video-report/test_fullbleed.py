# test_fullbleed.py — 滿版版面（layout=fullbleed）的純函式、黃金測資、XML 與讀回檢查。
# 執行：python -X utf8 scripts/video-report/test_fullbleed.py
import json, os, sys, tempfile, unittest
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', '..', 'renderer', 'video-report'))
import build_report as B
from pptx import Presentation
from pptx.oxml.ns import qn

GOLDEN = os.path.join(HERE, 'fullbleed_golden.json')


class GoldenTest(unittest.TestCase):
    # 與 renderer/src/media/video_report_layout_core.test.js 共用同一份測資
    def setUp(self):
        with open(GOLDEN, encoding='utf8') as f:
            self.g = json.load(f)

    def test_band_cases(self):
        for c in self.g['cases']:
            b = B.choose_caption_band(c['density'], c['caption'])
            self.assertEqual({'r0': b['r0'], 'r1': b['r1'], 'zone': b['zone']}, c['expect'], c['name'])

    def test_fit_cases(self):
        for c in self.g['fitCases']:
            got = B.split_pages(c['text'], height_pt=c['heightPt'], width_pt=c['widthPt'])
            self.assertEqual([[s, t] for s, t in got], c['expect'], c['text'][:20])

    def test_edge_density_matches_golden(self):
        e = self.g['edgeDensity']
        got = B.edge_density(e['gray'], e['cols'], e['rows'])
        for r, row in enumerate(e['expect']):
            for c, v in enumerate(row):
                self.assertAlmostEqual(got[r][c], v, places=9)


class DetectionTest(unittest.TestCase):
    def test_flat_bottom_wins(self):
        d = [[0.0] * 16 for _ in range(9)]
        b = B.choose_caption_band(d)
        self.assertEqual((b['r0'], b['r1'], b['zone']), (5, 9, 'bottom'))

    def test_busy_everywhere_falls_back_to_bottom(self):
        d = [[99.0] * 16 for _ in range(9)]
        b = B.choose_caption_band(d)
        self.assertEqual((b['r0'], b['r1'], b['zone']), (5, 9, 'fallback'))

    def test_caption_bottom_ignores_blank_top(self):
        d = [[0.0] * 16 for _ in range(9)]
        for r in range(5, 9):
            d[r] = [99.0] * 16
        b = B.choose_caption_band(d, 'bottom')
        self.assertEqual((b['r0'], b['r1'], b['zone']), (5, 9, 'bottom'))

    def test_empty_grid(self):
        b = B.choose_caption_band([])
        self.assertEqual((b['r0'], b['r1']), (0, 0))

    def test_cover_crop_box_keeps_aspect(self):
        l, t, r, b = B.cover_crop_box(400, 300, 16 / 9)  # 4:3 影格 → 上下裁
        self.assertEqual((l, r), (0, 400))
        self.assertAlmostEqual((b - t) / 400, 9 / 16, places=2)
        f = B.cover_fractions(400, 300)
        self.assertAlmostEqual(f['top'] + f['bottom'], 1 - (9 / 16 * 400) / 300, places=2)

    def test_caption_box_inside_slide(self):
        for r0, r1 in [(0, 4), (5, 9), (3, 6)]:
            x, y, w, h = B.caption_box_inches({'r0': r0, 'r1': r1})
            self.assertTrue(x >= 0 and y >= 0 and x + w <= B.SLIDE_W_IN + 1e-9 and y + h <= B.SLIDE_H_IN + 1e-9)


class LayoutNormalizeTest(unittest.TestCase):
    def test_default_when_missing(self):
        self.assertIsNone(B.normalize_layout(None))
        self.assertIsNone(B.normalize_layout({'mode': 'default'}))

    def test_fullbleed_defaults(self):
        self.assertEqual(B.normalize_layout({'mode': 'fullbleed'}), {'mode': 'fullbleed', 'fit': 'cover', 'caption': 'auto'})
        self.assertEqual(B.normalize_layout({'mode': 'fullbleed', 'fit': 'bogus', 'caption': 'x'}),
                         {'mode': 'fullbleed', 'fit': 'cover', 'caption': 'auto'})


def _solid_png(path, w, h, value):
    from PIL import Image
    Image.new('RGB', (w, h), (value, value, value)).save(path, 'JPEG')


def _noisy_jpg(path, w, h):
    # 整張有紋理（忙）：棋盤格
    from PIL import Image
    im = Image.new('RGB', (w, h))
    px = im.load()
    for y in range(h):
        for x in range(w):
            v = 255 if ((x // 4) + (y // 4)) % 2 else 0
            px[x, y] = (v, v, v)
    im.save(path, 'JPEG', quality=95)


class BuildFullbleedTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='fb-test-')
        self.img = os.path.join(self.tmp, 'a.jpg')
        _solid_png(self.img, 1280, 720, 120)
        self.img43 = os.path.join(self.tmp, 'b.jpg')
        _solid_png(self.img43, 800, 600, 120)

    def _slide(self, text, image, index=1):
        return {'index': index, 'start': 0, 'end': 5, 'text': text, 'image': image,
                'timeLabel': {'start': '00:00', 'end': '00:05'}}

    def test_fullbleed_pptx_structure(self):
        slides = [self._slide('大家好，今天談頭肩底。' * 3, self.img)]
        layout = B.normalize_layout({'mode': 'fullbleed', 'fit': 'cover', 'caption': 'auto'})
        out = os.path.join(self.tmp, 'fb.pptx')
        expanded = B.expand_slides({'slides': slides}, layout)
        B.build_pptx(expanded, out, layout)
        prs = Presentation(out)
        self.assertAlmostEqual(prs.slide_width / 914400, B.SLIDE_W_IN, places=2)
        shapes = list(prs.slides[0].shapes)
        pic = [s for s in shapes if s.shape_type == 13][0]
        self.assertEqual((pic.left, pic.top), (0, 0))
        self.assertAlmostEqual(pic.width / 914400, B.SLIDE_W_IN, places=2)
        self.assertAlmostEqual(pic.height / 914400, B.SLIDE_H_IN, places=2)
        tb = [s for s in shapes if s.has_text_frame and s.text_frame.text][0]
        self.assertLessEqual((tb.top + tb.height) / 914400, B.SLIDE_H_IN + 1e-6)
        xml = tb._element.xml
        self.assertIn('<a:alpha val="50000"', xml)          # 半透明底
        self.assertIn('<a:ln w="12700"', xml)                # 亮色外框
        self.assertIn('<a:outerShdw', xml)                   # 暗色陰影
        self.assertIn('val="FFFFFF"', xml)                   # 亮色前景

    def test_contain_keeps_full_frame_inside(self):
        slides = [self._slide('短。', self.img43)]
        layout = B.normalize_layout({'mode': 'fullbleed', 'fit': 'contain', 'caption': 'bottom'})
        out = os.path.join(self.tmp, 'ct.pptx')
        B.build_pptx(B.expand_slides({'slides': slides}, layout), out, layout)
        prs = Presentation(out)
        pic = [s for s in prs.slides[0].shapes if s.shape_type == 13][0]
        self.assertGreaterEqual(pic.left, 0)
        self.assertLessEqual(pic.left + pic.width, prs.slide_width)
        self.assertAlmostEqual(pic.width / pic.height, 800 / 600, places=2)

    def test_long_text_splits_into_continuations_without_overflow(self):
        layout = B.normalize_layout({'mode': 'fullbleed'})
        text = '甲乙丙丁戊己庚辛壬癸' * 400
        slides = B.expand_slides({'slides': [self._slide(text, self.img)]}, layout)
        self.assertGreater(len(slides), 1)
        self.assertTrue(all(s['cont'] for s in slides))
        width_pt, height_pt = B.caption_fit_metrics(slides[0]['band'])
        for s in slides:
            self.assertLessEqual(B.block_height_pt([s['text']], s['size'], width_pt), height_pt + 1e-6)

    def test_baked_pdf_source_is_fullbleed_and_has_text(self):
        font = B.find_cjk_font_file()
        if not font:
            self.skipTest('本機沒有 CJK 字型，略過燒字版')
        from PIL import Image
        layout = B.normalize_layout({'mode': 'fullbleed', 'caption': 'bottom'})
        slides = B.expand_slides({'slides': [self._slide('燒字版測試文字', self.img43)]}, layout)
        out = os.path.join(self.tmp, 'baked.pptx')
        B.build_baked_pdf_source(slides, out, layout, font)
        prs = Presentation(out)
        pic = [s for s in prs.slides[0].shapes if s.shape_type == 13][0]
        self.assertEqual((pic.left, pic.top, pic.width, pic.height), (0, 0, prs.slide_width, prs.slide_height))
        self.assertEqual(len([s for s in prs.slides[0].shapes if s.has_text_frame]), 0)
        # 燒進去的文字帶：底部區域應比上方更亮（淡灰底＋白字）
        png = os.path.join(self.tmp, 'bake.jpg')
        B.bake_fullbleed_image(self.img43, slides[0]['band'], 'cover', '標題', ['燒字版測試文字'], 18, png, font)
        im = Image.open(png).convert('L')
        self.assertEqual(im.size, (B.BAKE_W, B.BAKE_H))
        y0 = int(slides[0]['band']['r0'] / B.GRID_ROWS * B.BAKE_H)
        y1 = int(slides[0]['band']['r1'] / B.GRID_ROWS * B.BAKE_H)
        band_px = [im.getpixel((x, y)) for x in range(40, B.BAKE_W - 40, 6) for y in range(y0 + 10, y1 - 10, 3)]
        self.assertTrue(any(v > 240 for v in band_px), '文字帶內應有亮色文字')

    def test_default_layout_unchanged(self):
        slides = B.expand_slides({'slides': [self._slide('嗨', self.img)]})
        self.assertIsNone(slides[0]['band'])
        out = os.path.join(self.tmp, 'def.pptx')
        B.build_pptx(slides, out)
        prs = Presentation(out)
        pic = [s for s in prs.slides[0].shapes if s.shape_type == 13][0]
        self.assertEqual((pic.left, pic.top), (int(0.4 * 914400), int(0.4 * 914400)))
        self.assertNotIn('outerShdw', prs.slides[0].shapes._spTree.xml)


if __name__ == '__main__':
    unittest.main(verbosity=1)
