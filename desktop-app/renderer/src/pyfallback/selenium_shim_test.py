# -*- coding: utf-8 -*-
"""selenium 轉接版的單元測試（替身 fa_bridge，不需要瀏覽器）。
執行：python -I renderer/src/pyfallback/selenium_shim_test.py  （在 desktop-app 下）
驗證：每個 selenium 動作都變成 fa_bridge.call("pw.*") 呼叫（同一個 browser control），沒有其他行程。"""
import sys, types, os, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PYBRIDGE = os.path.normpath(os.path.join(HERE, '..', 'pybridge'))
sys.path.insert(0, PYBRIDGE)

CALLS = []
class BridgeError(RuntimeError):
    pass

def fake_call(op, args=None, timeout=240.0):
    CALLS.append((op, dict(args or {})))
    if op == "pw.new_page": return {"tab": 7}
    if op == "pw.count": return 2
    if op == "pw.text": return "hello"
    if op == "pw.url": return "https://example.test/"
    if op == "pw.eval":
        js = args.get("js", "")
        if "document.title" in js: return "Title"
        if "getBoundingClientRect" in js: return True
        return None
    return None

fb = types.ModuleType("fa_bridge"); fb.call = fake_call; fb.BridgeError = BridgeError
sys.modules["fa_bridge"] = fb

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.common.exceptions import NoSuchElementException

class T(unittest.TestCase):
    def setUp(self):
        del CALLS[:]
        fb.call = fake_call

    def test_open_goes_through_browser_control(self):
        d = webdriver.Chrome(options=webdriver.Options())
        self.assertEqual(CALLS[0][0], "pw.new_page")
        d.get("https://example.test/a")
        self.assertEqual(CALLS[-1], ("pw.goto", {"tab": 7, "url": "https://example.test/a"}))

    def test_find_click_text(self):
        d = webdriver.Firefox()
        el = d.find_element(By.CSS_SELECTOR, "#btn")
        el.click()
        self.assertIn(("pw.click", {"tab": 7, "selector": "#btn", "index": 0}), CALLS)
        self.assertEqual(el.text, "hello")

    def test_find_elements_count(self):
        d = webdriver.Edge()
        self.assertEqual(len(d.find_elements(By.NAME, "q")), 2)
        self.assertIn(("pw.count", {"tab": 7, "selector": '[name="q"]'}), CALLS)

    def test_send_keys_uses_eval(self):
        d = webdriver.Chrome()
        d.find_element(By.ID, "q").send_keys("abc", "d")
        ops = [c[0] for c in CALLS]
        self.assertIn("pw.eval", ops)

    def test_title_url_and_screenshot(self):
        d = webdriver.Chrome()
        self.assertEqual(d.title, "Title")
        self.assertEqual(d.current_url, "https://example.test/")
        d.save_screenshot("x.png")
        self.assertIn("pw.screenshot", [c[0] for c in CALLS])

    def test_missing_element_raises(self):
        d = webdriver.Chrome()
        del CALLS[:]
        fb.call = lambda op, args=None, timeout=240.0: 0
        with self.assertRaises(NoSuchElementException):
            d.find_element(By.CSS_SELECTOR, "#nope")

    def test_quit_closes_tab(self):
        d = webdriver.Chrome(); d.quit()
        self.assertEqual(CALLS[-1], ("pw.close", {"tab": 7}))

    def test_unsupported_locator_is_a_named_gap(self):
        d = webdriver.Chrome()
        fb.call = fake_call
        with self.assertRaises(NoSuchElementException) as cm:
            d.find_element(By.XPATH, "//div")
        self.assertIn("待補清單", str(cm.exception))

if __name__ == "__main__":
    unittest.main(verbosity=1)
