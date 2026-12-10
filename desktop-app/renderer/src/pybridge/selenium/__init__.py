# -*- coding: utf-8 -*-
"""selenium 的「轉接版」：和 playwright 轉接層一樣，所有瀏覽器動作都走 fa_bridge.call("pw.*")，
也就是助理自己的 browser control（同一套分頁），不另外啟動瀏覽器行程、不需要 chromedriver。
支援常用子集：webdriver.Chrome/Firefox/Edge(options)、get、title、current_url、page_source、
find_element(s)(By.CSS_SELECTOR, …)、execute_script、save_screenshot、quit/close，
WebElement 的 click、send_keys、text、clear、is_displayed、get_attribute。
尚未支援（待補清單）：By.XPATH／By.ID 以外的定位方式（host 的 pw.* 只收 CSS 選擇器）、ActionChains、等待條件（WebDriverWait）。
"""
