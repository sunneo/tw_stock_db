# -*- coding: utf-8 -*-
"""selenium.webdriver 轉接版：Chrome／Firefox／Edge 都是同一個 browser control 的分頁。"""
import fa_bridge
from selenium.common.exceptions import NoSuchElementException
from selenium.webdriver.common.by import By


def _sel(by, value):
    if by in (By.CSS_SELECTOR, "css selector", By.TAG_NAME, "tag name"):
        return value
    if by == By.ID:
        return "#" + value
    if by == By.NAME:
        return '[name="%s"]' % value
    if by == By.CLASS_NAME:
        return "." + value.replace(" ", ".")
    raise NoSuchElementException("定位方式 %r 尚未接到 browser control（待補清單）" % by)


class Options(object):
    """selenium 的 Options：參數記下來，不影響助理的瀏覽器（它的設定在助理的設定頁）。"""

    def __init__(self):
        self.arguments = []

    def add_argument(self, arg):
        self.arguments.append(arg)


class WebElement(object):
    def __init__(self, driver, by, value, index):
        self._d = driver
        self._sel = _sel(by, value)
        self._i = index

    def _js(self, body):
        return "(function(){var el=document.querySelectorAll(%r)[%d]; if(!el) return null; %s})()" % (self._sel, self._i, body)

    def click(self):
        fa_bridge.call("pw.click", {"tab": self._d._tab, "selector": self._sel, "index": self._i})

    @property
    def text(self):
        return fa_bridge.call("pw.text", {"tab": self._d._tab, "selector": self._sel, "index": self._i}) or ""

    def send_keys(self, *values):
        import json
        txt = "".join(str(v) for v in values)
        fa_bridge.call("pw.eval", {"tab": self._d._tab, "js": self._js(
            "el.focus(); el.value=(el.value||'')+%s; el.dispatchEvent(new Event('input',{bubbles:true})); return true;" % json.dumps(txt))})

    def clear(self):
        fa_bridge.call("pw.eval", {"tab": self._d._tab, "js": self._js("el.value=''; return true;")})

    def get_attribute(self, name):
        import json
        return fa_bridge.call("pw.eval", {"tab": self._d._tab, "js": self._js("return el.getAttribute(%s);" % json.dumps(name))})

    def is_displayed(self):
        return fa_bridge.call("pw.eval", {"tab": self._d._tab, "js": self._js("var r=el.getBoundingClientRect(); return r.width>0&&r.height>0;")}) is True


class WebDriver(object):
    def __init__(self, options=None, service=None, **kw):
        self.options = options
        r = fa_bridge.call("pw.new_page", {})
        self._tab = r.get("tab") if isinstance(r, dict) else None

    def get(self, url):
        r = fa_bridge.call("pw.goto", {"tab": self._tab, "url": url})
        if isinstance(r, dict) and r.get("tab"):
            self._tab = r["tab"]

    @property
    def title(self):
        return fa_bridge.call("pw.eval", {"tab": self._tab, "js": "document.title"}) or ""

    @property
    def current_url(self):
        return fa_bridge.call("pw.url", {"tab": self._tab}) or ""

    @property
    def page_source(self):
        return fa_bridge.call("pw.eval", {"tab": self._tab, "js": "document.documentElement.outerHTML"}) or ""

    def find_elements(self, by="id", value=None):
        sel = _sel(by, value)
        n = int(fa_bridge.call("pw.count", {"tab": self._tab, "selector": sel}) or 0)
        return [WebElement(self, by, value, i) for i in range(n)]

    def find_element(self, by="id", value=None):
        els = self.find_elements(by, value)
        if not els:
            raise NoSuchElementException("找不到元素：%s=%s" % (by, value))
        return els[0]

    def execute_script(self, script, *args):
        return fa_bridge.call("pw.eval", {"tab": self._tab, "js": "(function(){" + script + "})()"})

    def save_screenshot(self, filename):
        fa_bridge.call("pw.screenshot", {"tab": self._tab, "path": filename})
        return True

    def quit(self):
        try:
            fa_bridge.call("pw.close", {"tab": self._tab})
        except fa_bridge.BridgeError:
            pass

    close = quit


class Chrome(WebDriver):
    pass


class Firefox(WebDriver):
    pass


class Edge(WebDriver):
    pass
