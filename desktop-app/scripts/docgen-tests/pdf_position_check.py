# 檢查輸出 pdf 的文字實際座標，對照版面操作（layout.json）的元素框。不比對輸入描述。
# 檢查項目：(1) 每個文字在 PDF 裡找得到；(2) 左／中／右對齊的位置落在元素框內（依字型實測字寬）；
# (3) 文字的中心落在圓或方框內時，整個字的外框也要在圓或方框內；(4) 同一頁文字之間沒有重疊。
import json, sys
from pypdf import PdfReader
from fontTools.ttLib import TTFont

# 用法：python -I pdf_position_check.py <輸出.pdf> <layout.json> <NotoSansTC-400.ttf> <NotoSansTC-700.ttf>
# layout.json 由 docgen_vector.layoutPage 產生（每頁一個陣列）；比對的是 pdf 裡文字的實際座標，不是輸入描述。
PDF, LAYOUT, FONT = sys.argv[1], sys.argv[2], sys.argv[3]
A4H = 841.89
TOL = 1.5
TOL_CENTER = 4.0  # pdfmake 的置中字距約差 2 到 5 pt（實測），容許 4 pt；原本的錯誤是 100 pt 以上

FONT_BOLD = sys.argv[4]
font = TTFont(FONT)
cmap = font.getBestCmap()
hmtx = font['hmtx']
upem = font['head'].unitsPerEm
ascent = font['hhea'].ascent / upem
_bf = TTFont(FONT_BOLD)
_bcmap = _bf.getBestCmap(); _bhmtx = _bf['hmtx']

def width_pt(text, size, bold=False):
    # 粗體用粗體字型的字寬（pdfmake 置中時用的就是粗體字寬）
    cm, hm = (_bcmap, _bhmtx) if bold else (cmap, hmtx)
    w = 0
    for ch in text:
        g = cm.get(ord(ch))
        if g is None:
            continue
        w += hm[g][0]
    return w / upem * size

reader = PdfReader(PDF)
layout = json.load(open(LAYOUT, encoding='utf-8'))

problems = []
def bad(page, msg):
    problems.append('第 %d 頁：%s' % (page, msg))

def page_runs(page):
    runs = []
    def visitor(text, cm, tm, fdict, size):
        if not text or not text.strip():
            return
        # 位置 = tm 乘上 cm（頁面座標，原點在左下）
        X = tm[4] * cm[0] + tm[5] * cm[2] + cm[4]
        Y = tm[4] * cm[1] + tm[5] * cm[3] + cm[5]
        runs.append({'text': text, 'x': X, 'base_top': A4H - Y, 'size': size})
    page.extract_text(visitor_text=visitor)
    return runs

checked = 0
for pi, ops in enumerate(layout):
    page = reader.pages[pi]
    runs = page_runs(page)
    texts = [o for o in ops if o['k'] == 'text']
    shapes = [o for o in ops if o['k'] in ('rect', 'ellipse')]
    used = set()
    for o in texts:
        wt = width_pt(o['text'], o['size'])
        # 找同一段文字、離預期最近的 PDF 執行段
        cands = [(i, r) for i, r in enumerate(runs) if i not in used and r['text'].strip() and r['text'].strip() in o['text'] or o['text'].strip() in r['text']]
        cands = [(i, r) for i, r in cands if i not in used]
        if not cands:
            bad(pi + 1, '找不到文字「%s」' % o['text'])
            continue
        ey = o['y'] + 0.8 * o['size']  # 預期基線（版面約定）
        if o['align'] == 'center':
            exp = o['x'] + o['w'] / 2
            key = lambda ir: abs(ir[1]['x'] + width_pt(ir[1]['text'], ir[1]['size'], o['bold']) / 2 - exp) + abs(ir[1]['base_top'] - ey)
        elif o['align'] == 'right':
            exp = o['x'] + o['w']
            key = lambda ir: abs(ir[1]['x'] + width_pt(ir[1]['text'], ir[1]['size'], o['bold']) - exp) + abs(ir[1]['base_top'] - ey)
        else:
            exp = o['x']
            key = lambda ir: abs(ir[1]['x'] - exp) + abs(ir[1]['base_top'] - ey)
        i, r = min(cands, key=key)
        used.add(i)
        checked += 1
        X = r['x']
        # 基線：PDF 的基線必須等於版面操作的約定（行框頂端 + 0.8 倍字級），容許 1.5 pt
        if abs(r['base_top'] - (o['y'] + 0.8 * o['size'])) > TOL:
            bad(pi + 1, '「%s」基線 %.1f 與版面約定 %.1f 差太多' % (o['text'], r['base_top'], o['y'] + 0.8 * o['size']))
        ra = r['size'] or o['size']
        wr = width_pt(r['text'], ra, o['bold'])
        if o['align'] == 'center':
            c = X + wr / 2
            if abs(c - (o['x'] + o['w'] / 2)) > TOL_CENTER:
                bad(pi + 1, '「%s」中心 %.1f 不在框中心 %.1f' % (o['text'], c, o['x'] + o['w'] / 2))
            if X < o['x'] - TOL_CENTER or X + wr > o['x'] + o['w'] + TOL_CENTER:
                bad(pi + 1, '「%s」超出框 [%.1f, %.1f]，字的範圍 [%.1f, %.1f]' % (o['text'], o['x'], o['x'] + o['w'], X, X + wr))
        elif o['align'] == 'right':
            if abs(X + wr - (o['x'] + o['w'])) > TOL:
                bad(pi + 1, '「%s」右緣 %.1f 不在框右緣 %.1f' % (o['text'], X + wr, o['x'] + o['w']))
        else:
            if abs(X - o['x']) > TOL:
                bad(pi + 1, '「%s」左緣 %.1f 不在框左緣 %.1f' % (o['text'], X, o['x']))
        # 垂直：字的基線頂端要落在框的高度範圍內（容許 TOL）
        if not (o['y'] - TOL <= r['base_top'] <= o['y'] + o['h'] + TOL):
            bad(pi + 1, '「%s」垂直位置 %.1f 不在 [%.1f, %.1f]' % (o['text'], r['base_top'], o['y'], o['y'] + o['h']))
        # 垂直置中：文字中心落在小方框內時，實際行框的中心要和方框中心一致（容許 3 pt）
        cx0 = o['x'] + o['w'] / 2
        if o['align'] == 'center':
            for s0 in shapes:
                if s0['k'] == 'rect' and s0['h'] <= 200 and s0['x'] <= cx0 <= s0['x'] + s0['w'] and s0['y'] <= o['y'] + o['h'] / 2 <= s0['y'] + s0['h']:
                    line_mid = r['base_top'] - 0.33 * ra  # 字身中線（基線上方 0.33 倍字級）
                    if abs(line_mid - (s0['y'] + s0['h'] / 2)) > 3.0:
                        bad(pi + 1, '「%s」字身中線 %.1f 不在方框中心 %.1f' % (o['text'], line_mid, s0['y'] + s0['h'] / 2))
                    break
        # 第 (3)：文字中心落在某個圓／方框內時，字的外框也要在裡面
        cx, cy = X + wr / 2, r['base_top'] - ra * ascent / 2
        inside = []
        for s in shapes:
            if s['k'] == 'rect':
                if s['x'] <= cx <= s['x'] + s['w'] and s['y'] <= cy <= s['y'] + s['h']:
                    inside.append((s['w'] * s['h'], s))
            else:
                if ((cx - s['cx']) / s['rx']) ** 2 + ((cy - s['cy']) / s['ry']) ** 2 <= 1:
                    inside.append((s['rx'] * s['ry'], s))
        if inside:
            s = min(inside, key=lambda t: t[0])[1]
            top = r['base_top'] - 0.72 * ra   # 字身（墨跡）範圍：基線上方約 0.72 倍字級到下方 0.2 倍字級
            bot = r['base_top'] + 0.2 * ra
            corners = [(X, top), (X + wr, top), (X, bot), (X + wr, bot)]
            if s['k'] == 'rect':
                ok = all(s['x'] - TOL <= px <= s['x'] + s['w'] + TOL and s['y'] - TOL <= py <= s['y'] + s['h'] + TOL for px, py in corners)
            else:
                tolc = 0.2 * ra  # 字框四角在圓外一點點是正常的（字框是方的），容許字級的 0.2 倍
                ok = all(((px - s['cx']) / s['rx']) ** 2 + ((py - s['cy']) / s['ry']) ** 2 <= ((1 + tolc / max(s['rx'], s['ry'])) ** 2) for px, py in corners)
            if not ok:
                bad(pi + 1, '「%s」字的外框超出它所在的%s' % (o['text'], '方框' if s['k'] == 'rect' else '圓'))
    # 第 (4)：同一頁文字不能重疊
    boxes = []
    for r in runs:
        w = width_pt(r['text'], r['size'])
        boxes.append((r['text'], r['x'], r['x'] + w, r['base_top'] - r['size'] * ascent, r['base_top'] + r['size'] * (1 - ascent)))
    for a in range(len(boxes)):
        for b in range(a + 1, len(boxes)):
            t1, x1, x2, y1, y2 = boxes[a]
            t2, u1, u2, v1, v2 = boxes[b]
            ov_w = min(x2, u2) - max(x1, u1)
            ov_h = min(y2, v2) - max(y1, v1)
            if ov_w > 1 and ov_h > 1:
                bad(pi + 1, '「%s」與「%s」重疊 %.1f×%.1f pt' % (t1.strip(), t2.strip(), ov_w, ov_h))

print('文字執行段比對：%d 個' % checked)
print('問題數：%d' % len(problems))
for p in problems[:60]:
    print('  ' + p)
sys.exit(1 if problems else 0)
