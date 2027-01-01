// Code read back into templates. A function (of any language the converters read) is reduced to its shape: the kinds of statements, comparisons and operations,
// without names. The template with the nearest shape is offered in the function's place, with the function's own names. Nothing is trusted on likeness alone:
// the caller runs the person's test on every candidate.
// The library grows: a function corrected and accepted that no template is near is kept as one more (in this browser only).
//   SpeTemplates(convert: SpeConvert instance, store?) -> { match(ir func) -> [{ id, score, ir }], adapt(template func, own func) -> func,
//     learn(before | null, after, lang) -> [names kept], programs(words) -> [{ id, code }],
//     recognize(source, lang) -> [{ name, line, algorithm, concepts }] }   store: { get() -> [], set([]) }
(function (root, factory) { var f = factory(root); if (typeof module === 'object' && module.exports) { module.exports = f; } else { root.SpeTemplates = f; } })(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';
  var L = {
    total: 'def total(a: list[int]) -> int:\n    s = 0\n    for x in a:\n        s += x\n    return s\n',
    product: 'def product(a: list[int]) -> int:\n    p = 1\n    for x in a:\n        p *= x\n    return p\n',
    largest: 'def largest(a: list[int]) -> int:\n    best = a[0]\n    for x in a:\n        if x > best:\n            best = x\n    return best\n',
    smallest: 'def smallest(a: list[int]) -> int:\n    best = a[0]\n    for x in a:\n        if x < best:\n            best = x\n    return best\n',
    second_largest: 'def second_largest(a: list[int]) -> int:\n    best = a[0]\n    second = -1000000000\n    for i in range(1, len(a)):\n        if a[i] > best:\n            second = best\n            best = a[i]\n        elif a[i] > second and a[i] < best:\n            second = a[i]\n    return second\n',
    count_of: 'def count_of(a: list[int], value: int) -> int:\n    n = 0\n    for x in a:\n        if x == value:\n            n += 1\n    return n\n',
    count_even: 'def count_even(a: list[int]) -> int:\n    n = 0\n    for x in a:\n        if x % 2 == 0:\n            n += 1\n    return n\n',
    index_of: 'def index_of(a: list[int], value: int) -> int:\n    for i in range(len(a)):\n        if a[i] == value:\n            return i\n    return -1\n',
    binary_search: 'def binary_search(a: list[int], value: int) -> int:\n    low = 0\n    high = len(a) - 1\n    while low <= high:\n        mid = (low + high) // 2\n        if a[mid] == value:\n            return mid\n        if a[mid] < value:\n            low = mid + 1\n        else:\n            high = mid - 1\n    return -1\n',
    is_sorted: 'def is_sorted(a: list[int]) -> bool:\n    for i in range(1, len(a)):\n        if a[i - 1] > a[i]:\n            return False\n    return True\n',
    bubble_sort: 'def bubble_sort(a: list[int]) -> list[int]:\n    n = len(a)\n    for i in range(n):\n        for j in range(n - 1 - i):\n            if a[j] > a[j + 1]:\n                t = a[j]\n                a[j] = a[j + 1]\n                a[j + 1] = t\n    return a\n',
    selection_sort: 'def selection_sort(a: list[int]) -> list[int]:\n    n = len(a)\n    for i in range(n):\n        low = i\n        for j in range(i + 1, n):\n            if a[j] < a[low]:\n                low = j\n        t = a[i]\n        a[i] = a[low]\n        a[low] = t\n    return a\n',
    insertion_sort: 'def insertion_sort(a: list[int]) -> list[int]:\n    for i in range(1, len(a)):\n        key = a[i]\n        j = i - 1\n        while j >= 0 and a[j] > key:\n            a[j + 1] = a[j]\n            j -= 1\n        a[j + 1] = key\n    return a\n',
    reverse: 'def reverse(a: list[int]) -> list[int]:\n    i = 0\n    j = len(a) - 1\n    while i < j:\n        t = a[i]\n        a[i] = a[j]\n        a[j] = t\n        i += 1\n        j -= 1\n    return a\n',
    prefix_sum: 'def prefix_sum(a: list[int]) -> list[int]:\n    for i in range(1, len(a)):\n        a[i] += a[i - 1]\n    return a\n',
    gcd: 'def gcd(a: int, b: int) -> int:\n    while b != 0:\n        t = a % b\n        a = b\n        b = t\n    return a\n',
    lcm: 'def lcm(a: int, b: int) -> int:\n    x = a\n    y = b\n    while y != 0:\n        t = x % y\n        x = y\n        y = t\n    return a // x * b\n',
    is_prime: 'def is_prime(n: int) -> bool:\n    if n < 2:\n        return False\n    d = 2\n    while d * d <= n:\n        if n % d == 0:\n            return False\n        d += 1\n    return True\n',
    factorial: 'def factorial(n: int) -> int:\n    r = 1\n    for i in range(2, n + 1):\n        r *= i\n    return r\n',
    fibonacci: 'def fibonacci(n: int) -> int:\n    a = 0\n    b = 1\n    for i in range(n):\n        t = a + b\n        a = b\n        b = t\n    return a\n',
    power: 'def power(base: int, exp: int) -> int:\n    r = 1\n    while exp > 0:\n        if exp % 2 == 1:\n            r *= base\n        base *= base\n        exp //= 2\n    return r\n',
    sum_digits: 'def sum_digits(n: int) -> int:\n    s = 0\n    while n > 0:\n        s += n % 10\n        n //= 10\n    return s\n',
    reverse_number: 'def reverse_number(n: int) -> int:\n    r = 0\n    while n > 0:\n        r = r * 10 + n % 10\n        n //= 10\n    return r\n',
    is_palindrome: 'def is_palindrome(s: str) -> bool:\n    i = 0\n    j = len(s) - 1\n    while i < j:\n        if s[i] != s[j]:\n            return False\n        i += 1\n        j -= 1\n    return True\n',
    clamp: 'def clamp(x: int, low: int, high: int) -> int:\n    if x < low:\n        return low\n    if x > high:\n        return high\n    return x\n',
    sum_even: 'def sum_even(a: list[int]) -> int:\n    s = 0\n    for x in a:\n        if x % 2 == 0:\n            s += x\n    return s\n',
    count_greater: 'def count_greater(a: list[int], limit: int) -> int:\n    n = 0\n    for x in a:\n        if x > limit:\n            n += 1\n    return n\n',
    average: 'def average(a: list[int]) -> int:\n    s = 0\n    for x in a:\n        s += x\n    return s // len(a)\n',
    max_index: 'def max_index(a: list[int]) -> int:\n    best = 0\n    for i in range(1, len(a)):\n        if a[i] > a[best]:\n            best = i\n    return best\n',
    min_index: 'def min_index(a: list[int]) -> int:\n    best = 0\n    for i in range(1, len(a)):\n        if a[i] < a[best]:\n            best = i\n    return best\n',
    last_index_of: 'def last_index_of(a: list[int], value: int) -> int:\n    for i in range(len(a) - 1, -1, -1):\n        if a[i] == value:\n            return i\n    return -1\n',
    contains: 'def contains(a: list[int], value: int) -> bool:\n    for x in a:\n        if x == value:\n            return True\n    return False\n',
    all_positive: 'def all_positive(a: list[int]) -> bool:\n    for x in a:\n        if x <= 0:\n            return False\n    return True\n',
    evens: 'def evens(a: list[int]) -> list[int]:\n    r: list[int] = []\n    for x in a:\n        if x % 2 == 0:\n            r.append(x)\n    return r\n',
    squares: 'def squares(a: list[int]) -> list[int]:\n    r: list[int] = []\n    for x in a:\n        r.append(x * x)\n    return r\n',
    unique: 'def unique(a: list[int]) -> list[int]:\n    r: list[int] = []\n    for x in a:\n        if x not in r:\n            r.append(x)\n    return r\n',
    merge_sorted: 'def merge_sorted(a: list[int], b: list[int]) -> list[int]:\n    r: list[int] = []\n    i = 0\n    j = 0\n    while i < len(a) and j < len(b):\n        if a[i] <= b[j]:\n            r.append(a[i])\n            i += 1\n        else:\n            r.append(b[j])\n            j += 1\n    while i < len(a):\n        r.append(a[i])\n        i += 1\n    while j < len(b):\n        r.append(b[j])\n        j += 1\n    return r\n',
    rotate_left: 'def rotate_left(a: list[int], k: int) -> list[int]:\n    r: list[int] = []\n    n = len(a)\n    for i in range(n):\n        r.append(a[(i + k) % n])\n    return r\n',
    two_sum: 'def two_sum(a: list[int], target: int) -> list[int]:\n    for i in range(len(a)):\n        for j in range(i + 1, len(a)):\n            if a[i] + a[j] == target:\n                return [i, j]\n    return [-1, -1]\n',
    lower_bound: 'def lower_bound(a: list[int], value: int) -> int:\n    low = 0\n    high = len(a)\n    while low < high:\n        mid = (low + high) // 2\n        if a[mid] < value:\n            low = mid + 1\n        else:\n            high = mid\n    return low\n',
    upper_bound: 'def upper_bound(a: list[int], value: int) -> int:\n    low = 0\n    high = len(a)\n    while low < high:\n        mid = (low + high) // 2\n        if a[mid] <= value:\n            low = mid + 1\n        else:\n            high = mid\n    return low\n',
    max_subarray: 'def max_subarray(a: list[int]) -> int:\n    best = a[0]\n    here = a[0]\n    for i in range(1, len(a)):\n        here = max(a[i], here + a[i])\n        best = max(best, here)\n    return best\n',
    longest_run: 'def longest_run(a: list[int]) -> int:\n    best = 0\n    run = 0\n    for i in range(len(a)):\n        if i > 0 and a[i] == a[i - 1]:\n            run += 1\n        else:\n            run = 1\n        best = max(best, run)\n    return best\n',
    max_profit: 'def max_profit(prices: list[int]) -> int:\n    low = prices[0]\n    best = 0\n    for p in prices:\n        low = min(low, p)\n        best = max(best, p - low)\n    return best\n',
    climb_ways: 'def climb_ways(n: int) -> int:\n    a = 1\n    b = 1\n    for i in range(n - 1):\n        t = a + b\n        a = b\n        b = t\n    return b\n',
    coin_change: 'def coin_change(coins: list[int], amount: int) -> int:\n    best: list[int] = []\n    for i in range(amount + 1):\n        best.append(amount + 1)\n    best[0] = 0\n    for v in range(1, amount + 1):\n        for c in coins:\n            if c <= v and best[v - c] + 1 < best[v]:\n                best[v] = best[v - c] + 1\n    if best[amount] > amount:\n        return -1\n    return best[amount]\n',
    knapsack: 'def knapsack(weights: list[int], values: list[int], room: int) -> int:\n    best: list[int] = []\n    for i in range(room + 1):\n        best.append(0)\n    for i in range(len(weights)):\n        for w in range(room, weights[i] - 1, -1):\n            best[w] = max(best[w], best[w - weights[i]] + values[i])\n    return best[room]\n',
    count_primes: 'def count_primes(n: int) -> int:\n    composite: list[bool] = []\n    for i in range(n + 1):\n        composite.append(False)\n    count = 0\n    for i in range(2, n + 1):\n        if not composite[i]:\n            count += 1\n            for j in range(i * i, n + 1, i):\n                composite[j] = True\n    return count\n',
    is_leap: 'def is_leap(year: int) -> bool:\n    return year % 4 == 0 and year % 100 != 0 or year % 400 == 0\n',
    collatz_steps: 'def collatz_steps(n: int) -> int:\n    steps = 0\n    while n != 1:\n        if n % 2 == 0:\n            n //= 2\n        else:\n            n = 3 * n + 1\n        steps += 1\n    return steps\n',
    to_binary: 'def to_binary(n: int) -> str:\n    if n == 0:\n        return "0"\n    s = ""\n    while n > 0:\n        s = str(n % 2) + s\n        n //= 2\n    return s\n',
    reverse_text: 'def reverse_text(s: str) -> str:\n    r = ""\n    for ch in s:\n        r = ch + r\n    return r\n',
    count_char: 'def count_char(s: str, c: str) -> int:\n    n = 0\n    for ch in s:\n        if ch == c:\n            n += 1\n    return n\n',
    count_vowels: 'def count_vowels(s: str) -> int:\n    n = 0\n    for ch in s:\n        if ch in "aeiouAEIOU":\n            n += 1\n    return n\n',
    balanced: 'def balanced(s: str) -> bool:\n    depth = 0\n    for ch in s:\n        if ch == "(":\n            depth += 1\n        elif ch == ")":\n            depth -= 1\n            if depth < 0:\n                return False\n    return depth == 0\n',
    matrix_sum: 'def matrix_sum(m: list[list[int]]) -> int:\n    s = 0\n    for row in m:\n        for x in row:\n            s += x\n    return s\n',
    transpose: 'def transpose(m: list[list[int]]) -> list[list[int]]:\n    r: list[list[int]] = []\n    for j in range(len(m[0])):\n        row: list[int] = []\n        for i in range(len(m)):\n            row.append(m[i][j])\n        r.append(row)\n    return r\n',
    matrix_multiply: 'def matrix_multiply(a: list[list[int]], b: list[list[int]]) -> list[list[int]]:\n    r: list[list[int]] = []\n    for i in range(len(a)):\n        row: list[int] = []\n        for j in range(len(b[0])):\n            s = 0\n            for k in range(len(b)):\n                s += a[i][k] * b[k][j]\n            row.append(s)\n        r.append(row)\n    return r\n',
    quick_sort: 'def quick_sort(a: list[int]) -> list[int]:\n    if len(a) <= 1:\n        return a\n    pivot = a[0]\n    less: list[int] = []\n    more: list[int] = []\n    for i in range(1, len(a)):\n        if a[i] < pivot:\n            less.append(a[i])\n        else:\n            more.append(a[i])\n    r = quick_sort(less)\n    r.append(pivot)\n    for x in quick_sort(more):\n        r.append(x)\n    return r\n',
    binary_gap: 'def binary_gap(n: int) -> int:\n    best = 0\n    last = -1\n    i = 0\n    while n > 0:\n        if n % 2 == 1:\n            if last >= 0:\n                best = max(best, i - last)\n            last = i\n        n //= 2\n        i += 1\n    return best\n'
  };
  // the levels above the operations (library work, algorithms, whole programs) are in spe_templates_lib.js
  var EXTRA = root.SpeTemplatesLib || (typeof require === 'function' ? require('./spe_templates_lib.js') : null) || { functions: [], programs: [] };
  EXTRA.functions.forEach(function (f) { L[f.id] = f.code; });
  var SAME = 0.85, KEPT = 300, LONG = 6000;
  function walk(node, see) { if (Array.isArray(node)) { node.forEach(function (x) { walk(x, see); }); return; } if (!node || typeof node !== 'object') { return; } see(node); Object.keys(node).forEach(function (k) { walk(node[k], see); }); }
  // Only a function that stands alone can be used elsewhere: every name is its own, every call is a common operation or itself, nothing is kept as text.
  function alone(f) {
    var own = new Set(f.params.map(function (p) { return p.name; })), ok = true;
    walk(f.body, function (n) { if (n.k === 'assign' && n.to && n.to.k === 'name') { own.add(n.to.v); } if (n.k === 'forrange' || n.k === 'foreach') { own.add(n.var); } });
    walk(f.body, function (n) { if (n.k === 'native' || n.k === 'func' || n.k === 'class') { ok = false; } if (n.k === 'name' && !own.has(n.v) && n.v !== f.name) { ok = false; } if (n.k === 'call' && !n.op && n.fn !== f.name) { ok = false; } });
    return ok;
  }
  function browserStore() {
    var KEY = 'spe-templates';
    return { get: function () { try { return JSON.parse(root.localStorage.getItem(KEY)) || []; } catch (e) { return []; } }, set: function (l) { try { root.localStorage.setItem(KEY, JSON.stringify(l)); } catch (e) { /* full or not allowed */ } } };
  }
  var Meaning = root.SpeSemantics || (typeof require === 'function' ? require('./spe_semantics.js') : null);
  var KIDS = ['body', 'then', 'else'];
  function shape(g) {
    var out = [], f = Meaning ? Meaning.normalize(g) : g; // one form for the different ways of writing the same
    function ex(e) { if (!e || typeof e !== 'object') { return; } if (Array.isArray(e)) { e.forEach(ex); return; } if (e.k && e.k !== 'name') { out.push(e.k === 'lit' ? 'lit' : e.k + (e.op ? ':' + e.op : '')); } Object.keys(e).forEach(function (k) { if (k !== 'pos' && k !== 'c' && k !== 'ty') { if (e[k] && typeof e[k] === 'object') { ex(e[k]); } } }); }
    (function st(l) { (l || []).forEach(function (s) { if (s.k === 'comment') { return; } out.push(s.k + (s.op ? ':' + s.op : '')); ['to', 'val', 'cond', 'from', 'step', 'iter', 'e'].forEach(function (k) { ex(s[k]); }); KIDS.forEach(function (k) { if (Array.isArray(s[k])) { st(s[k]); } }); if (s.k === 'if' || s.k === 'while' || s.k === 'forrange' || s.k === 'foreach') { out.push('end'); } }); })(f.body);
    var grams = new Map(); out.forEach(function (t, i) { [t, t + '>' + (out[i + 1] || '')].forEach(function (g) { grams.set(g, (grams.get(g) || 0) + 1); }); }); return grams;
  }
  function likeness(a, b) { var both = 0, all = 0; new Set(Array.from(a.keys()).concat(Array.from(b.keys()))).forEach(function (k) { var x = a.get(k) || 0, y = b.get(k) || 0; both += Math.min(x, y); all += Math.max(x, y); }); return all ? both / all : 0; }
  function rename(node, map) {
    if (Array.isArray(node)) { return node.map(function (x) { return rename(x, map); }); } if (!node || typeof node !== 'object') { return node; }
    var o = {}; Object.keys(node).forEach(function (k) { o[k] = rename(node[k], map); });
    if (o.k === 'name' && map.has(o.v)) { o.v = map.get(o.v); } if ((o.k === 'forrange' || o.k === 'foreach') && map.has(o.var)) { o.var = map.get(o.var); } return o;
  }
  function SpeTemplates(convert, store) {
    var ready = null; store = store || browserStore();
    function library() { return ready || (ready = Promise.all(Object.keys(L).map(function (id) { return convert.toIR(L[id], 'py').then(function (r) { var f = r.ir.body.filter(function (s) { return s.k === 'func'; })[0]; return { id: id, ir: f, shape: shape(f) }; }); }))); }
    async function known() { return (await library()).concat(store.get().map(function (t) { return { id: t.id, ir: t.ir, shape: shape(t.ir) }; })); }
    async function functions(source, lang) {
      var found = []; if (source === null || source === undefined) { return found; }
      var r = await convert.toIR(source, lang); walk(r.ir.body, function (n) { if (n.k === 'func') { found.push(n); } }); return found;
    }
    return {
      // after a correction was accepted: what changed and no template is near is kept
      learn: async function (before, after, lang) {
        var old = new Map(), kept = store.get(), names = [];
        try { (await functions(before, lang)).forEach(function (f) { old.set(f.name, JSON.stringify(f.body)); }); } catch (e) { /* it did not read before the correction */ }
        var now = await functions(after, lang), have = await known();
        now.forEach(function (f) {
          var text = JSON.stringify(f, function (k, v) { return k === 'pos' ? undefined : v; }), s = shape(f), size = 0; s.forEach(function (v) { size += v; });
          if (f.name === 'main' || old.get(f.name) === JSON.stringify(f.body) || size < 12 || text.length > LONG || !alone(f)) { return; }
          if (have.some(function (t) { return t.ir.params.length === f.params.length && likeness(s, t.shape) >= SAME; })) { return; }
          var t = { id: 'learned:' + f.name, ir: JSON.parse(text), lang: lang }; kept.push(t); have.push({ id: t.id, ir: t.ir, shape: s }); names.push(f.name);
        });
        if (names.length) { store.set(kept.slice(-KEPT)); }
        return names;
      },
      // what each function of a source does: the template it is (if one is near) and the idioms in it
      recognize: async function (source, lang) {
        var have = await known(), fs = await functions(source, lang), body = [];
        var whole = (await convert.toIR(source, lang)).ir.body.filter(function (s) { return s.k !== 'func' && s.k !== 'import' && s.k !== 'comment'; });
        if (whole.length) { body.push({ k: 'func', name: '', params: [], body: whole }); }
        return fs.concat(body).map(function (f) {
          var s = shape(f), best = null;
          have.forEach(function (t) { if (t.ir.params.length !== f.params.length || !f.name) { return; } var n = likeness(s, t.shape); if (n >= 0.75 && (!best || n > best.score)) { best = { id: t.id, score: n }; } });
          return { name: f.name, line: f.pos ? f.pos[0] + 1 : 0, algorithm: best, concepts: Meaning ? Meaning.concepts(f) : [] };
        });
      },
      // whole programs whose words the request uses, most first
      programs: function (words) {
        var said = String(words).toLowerCase();
        return EXTRA.programs.map(function (p) { return { id: p.id, code: p.code, n: p.words.toLowerCase().split(/\s+/).filter(function (w) { return said.indexOf(w) >= 0; }).length }; }).filter(function (p) { return p.n > 0; }).sort(function (a, b) { return b.n - a.n; });
      },
      match: async function (func) { var s = shape(func), n = (func.params || []).length; return (await known()).filter(function (t) { return t.ir.params.length === n; }).map(function (t) { return { id: t.id, ir: t.ir, score: likeness(s, t.shape) + (func.name && func.name.toLowerCase().replace(/_/g, '') === t.id.replace(/_/g, '') ? 0.3 : 0) }; }).filter(function (t) { return t.score >= 0.4; }).sort(function (a, b) { return b.score - a.score; }); },
      // the template under the names of the function it stands in for
      adapt: function (template, own) {
        var map = new Map(); template.params.forEach(function (p, i) { map.set(p.name, own.params[i].name); });
        var taken = new Set(map.values()); JSON.stringify(template, function (k, v) { if (v && v.k === 'name' && !map.has(v.v) && taken.has(v.v)) { map.set(v.v, v.v + '_'); } return v; });
        var f = rename(template, map); f.name = own.name; f.params = f.params.map(function (p) { return Object.assign({}, p, { name: map.get(p.name) || p.name }); }); return f;
      }
    };
  }
  SpeTemplates.LIBRARY = L; SpeTemplates.shape = shape; SpeTemplates.likeness = likeness; SpeTemplates.alone = alone;
  return SpeTemplates;
});
