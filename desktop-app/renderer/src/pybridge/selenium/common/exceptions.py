# -*- coding: utf-8 -*-
class WebDriverException(Exception):
    pass


class NoSuchElementException(WebDriverException):
    pass


class TimeoutException(WebDriverException):
    pass
