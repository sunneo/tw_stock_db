// Ported verbatim from desktop-app (sunneo), renderer/src/ir/ir_ops_core.js @ 4dcf877bd. One change here (keep it when re-copying): render() puts
// Differs here (keep when re-copying): render() has a checked mode for Python source (CHECKED: a missing element or key fails) and a 5th argument that turns it off; forms() lists both templates for the readers.
// parentheses around a $N argument that stands as an operand ('$0 // $1' lost them: (a + b) // 2 came out as a + b // 2); four helpers that templates named but nobody defined are added at the end.
// Also at the end: C++/C#/Java layers (fa_dict in insertion order, fa_dictOf, fa_str_float) and the C++ conv.str / C# str.split_sep cells that needed fixing.
// Also at the end: floats printed as Python prints them, and min/max of nothing raising.
// Also at the end: JavaScript/Ruby/Perl functions (sorting and min/max by content, split like Python, an insertion-ordered Perl hash) and the Perl/Ruby cells that gave a list or a set wrong.
/* 標準函式庫通用轉接層：以「語意操作」為單位的語言中立目錄。純函式 UMD。設計見 DESIGN.core-ir.md 第 3 節。
 *
 * 一個操作 = { id, p:[參數型別], r:回傳型別, sem:語意（純度／副作用／錯誤行為／複雜度）, pit:[陷阱], cells:{語言→樣板}, h:{語言→[輔助函式 id]}, need:{語言→[匯入]} }
 * 語言鍵：py nodejs java c cpp cs rb pl（py＝Python，nodejs＝JavaScript／Node.js，cs＝C#，rb＝Ruby，pl＝Perl）。
 * 樣板：字串，$N＝第 N 個引數原文，@N＝第 N 個引數（必要時加括號，當接收者用），$*＝第 1 個起的其餘引數用逗號連起來；
 *       物件 {int:…,str:…,'*':…}＝依第 0 個引數的型別分派（list／dict／set／str／int／float／bool）；null＝這個語言沒有精準對應（見 cells 的註解與 degrade）。
 * 型別字串：'int'、'list<$e0>'（$e0＝第 0 個引數的元素型別）、'$k0'／'$v0'（字典的鍵／值型別）、'$0'（第 0 個引數的型別）、'$j'（所有引數型別合流）。
 * 每個操作列出語意差異與陷阱 pit，供轉換時提醒、及「無法精準對應」時降級（degrade）。 */
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(typeof require === 'function' ? require('./ir_core.js') : root.FaIr, typeof require === 'function' ? require('./json_struct_core.js') : root.FaJsonStruct); else root.FaIrOps = factory(root.FaIr, root.FaJsonStruct); })(typeof self !== 'undefined' ? self : this, function (IR, JSS) {
    'use strict';
    const LANGS = ['py', 'nodejs', 'java', 'c', 'cpp', 'cs', 'rb', 'pl'];
    const LANG_OF = { python: 'py', nodejs: 'nodejs', javascript: 'nodejs', java: 'java', c: 'c', cpp: 'cpp', csharp: 'cs', ruby: 'rb', perl: 'pl' };
    const OPS = {};
    // 簡寫：cells 用 [py, nodejs, java, c, cpp, cs, rb, pl] 的陣列
    function O(id, p, r, sem, cells, extra) {
        const c = {}; LANGS.forEach((l, i) => { c[l] = cells[i] === undefined ? null : cells[i]; });
        OPS[id] = Object.assign({ id, p, r, sem, cells: c, pit: [], h: {}, need: {} }, extra || {});
    }
    const PURE = '純函式', E_ERR = (s) => '錯誤：' + s;

    // ---------- 輸入輸出 ----------
    O('io.print_line', ['any'], 'void', '副作用：標準輸出＋換行', ['print($0)',
        { bool: 'console.log($0 ? "True" : "False")', '*': 'console.log($0)' },
        { bool: 'System.out.println(@0 ? "True" : "False")', '*': 'System.out.println($0)' },
        { int: 'printf("%lld\\n", (long long)($0))', str: 'puts($0)', bool: 'puts(@0 ? "True" : "False")', '*': 'printf("%g\\n", (double)($0))' },
        { bool: 'std::cout << (@0 ? "True" : "False") << "\\n"', '*': 'std::cout << ($0) << "\\n"' },
        { bool: 'Console.WriteLine(@0 ? "True" : "False")', '*': 'Console.WriteLine($0)' },
        { bool: 'puts(@0 ? "True" : "False")', '*': 'puts($0)' }, 'print "$0\\n"'],
    { stmt: true, pit: ['Python 的布林印成 True／False，其他語言多是小寫 true／false，要明確轉', '浮點數的列印格式各語言不同（Python 用最短可還原表示，Java 用科學記號門檻不同，C 用 %g）→ 需要固定位數時用 fmt.fixed', 'JavaScript 的整數超過 2^53 會失精度或印成科學記號'] });
    O('io.read_line', [], 'str', '副作用：讀標準輸入一行（不含換行）；到檔尾 Python 丟 EOFError', ['input()', 'fa_readLine()', 'fa_readLine()', 'fa_readLine()', 'fa_readLine()', 'Console.ReadLine()', 'gets.chomp', 'do { my $l = <STDIN>; chomp $l; $l }'],
        { h: { nodejs: ['fa_readLine'], java: ['fa_readLine'], c: ['fa_readLine'], cpp: ['fa_readLine'] }, pit: ['檔尾行為：Python 丟例外，Java readLine 回 null，C fgets 回 NULL，Ruby gets 回 nil——轉換時統一成「檔尾回空字串」並標註', '行尾的 \\r（Windows 換行）Python 的 input 會保留，要由呼叫端 strip'] });
    O('io.read_all', [], 'str', '副作用：讀完標準輸入', ['sys.stdin.read()', 'require("fs").readFileSync(0, "utf8")', 'fa_readAll()', 'fa_readAll()', null, 'Console.In.ReadToEnd()', '$stdin.read', 'do { local $/; <STDIN> }'], { h: { java: ['fa_readAll'], c: ['fa_readAll'] }, need: { py: ['sys'] }, pit: ['位元組與字元：Python 依區域編碼解碼，C 是原始位元組'] });

    // ---------- 轉型 ----------
    O('conv.int', ['any'], 'int', '字串→整數會剖析（失敗丟錯）；浮點→整數朝零截斷', [
        'int($0)',
        { str: 'fa_parseInt($0)', '*': 'Math.trunc($0)' },
        { str: 'Long.parseLong(@0.trim())', float: '(long)($0)', bool: '($0 ? 1L : 0L)', '*': '(long)($0)' },
        { str: 'strtoll($0, NULL, 10)', '*': '(long long)($0)' },
        { str: 'std::stoll($0)', '*': '(long long)($0)' },
        { str: 'long.Parse($0)', '*': '(long)($0)' },
        { str: 'Integer($0)', '*': '@0.to_i' }, 'int($0)'],
    { h: { nodejs: ['fa_parseInt'] }, pit: ['JavaScript parseInt 會吃前綴 "12abc"→12，Python 丟 ValueError → 用嚴格剖析輔助函式', 'C strtoll 失敗不丟錯（回 0）；要檢查需看 endptr——目前降級為不檢查並標註', '浮點轉整數是朝零截斷（int(-2.7)=-2），不是 floor'] });
    O('conv.float', ['any'], 'float', '字串→浮點（失敗丟錯）', ['float($0)', { str: 'Number($0)', '*': '$0' }, { str: 'Double.parseDouble(@0.trim())', '*': '(double)($0)' }, { str: 'strtod($0, NULL)', '*': '(double)($0)' }, { str: 'std::stod($0)', '*': '(double)($0)' }, 'double.Parse($0)', 'Float($0)', '($0 + 0)'], { pit: ['Number("") 是 0 而 Python 丟錯'] });
    O('conv.str', ['any'], 'str', '轉成字串', ['str($0)', { bool: '($0 ? "True" : "False")', '*': 'String($0)' }, { bool: '(@0 ? "True" : "False")', int: 'Long.toString($0)', '*': 'String.valueOf($0)' }, { int: 'fa_itoa($0)', '*': null }, { int: 'std::to_string($0)', '*': 'std::to_string($0)' }, '$0.ToString()', '$0.to_s', '"$0"'], { h: { c: ['fa_itoa'] }, pit: ['布林 True／False 的大小寫', '浮點的字串表示各語言不同'] });
    O('conv.bool', ['any'], 'bool', '真值判斷（Python 的 bool(x)：0、空字串、空容器為 False）', ['bool($0)', { int: '($0 !== 0)', str: '($0.length > 0)', list: '($0.length > 0)', '*': 'Boolean($0)' }, { int: '($0 != 0)', str: '(!@0.isEmpty())', list: '(!@0.isEmpty())', '*': '($0 != 0)' }, { int: '($0 != 0)', str: '(@0[0] != 0)', list: '(@0.n > 0)', '*': '($0 != 0)' }, '($0 != 0)', '($0 != 0)', null, null], { pit: ['JavaScript 的空陣列 [] 是真值（Python 為假）', 'JavaScript 的 "0" 是真值'] });

    // ---------- 數值 ----------
    O('num.abs', ['int'], '$0', PURE, ['abs($0)', 'Math.abs($0)', 'Math.abs($0)', { float: 'fabs($0)', '*': 'llabs($0)' }, 'std::abs($0)', 'Math.Abs($0)', '@0.abs', 'abs($0)'], { pit: ['Java／C 的 abs(最小整數) 溢位仍是負數；Python 整數無上限'] });
    O('num.min', ['int', 'int'], '$j', PURE, ['min($0, $1)', 'Math.min($0, $1)', 'Math.min($0, $1)', { float: 'fmin($0, $1)', '*': 'fa_min($0, $1)' }, 'std::min($0, $1)', 'Math.Min($0, $1)', '[$0, $1].min', 'List::Util::min($0, $1)'], { h: { c: ['fa_min'] }, need: { pl: ['List::Util'] }, pit: ['含 NaN 時各語言結果不同'] });
    O('num.max', ['int', 'int'], '$j', PURE, ['max($0, $1)', 'Math.max($0, $1)', 'Math.max($0, $1)', { float: 'fmax($0, $1)', '*': 'fa_max($0, $1)' }, 'std::max($0, $1)', 'Math.Max($0, $1)', '[$0, $1].max', 'List::Util::max($0, $1)'], { h: { c: ['fa_max'] }, need: { pl: ['List::Util'] } });
    O('list.min', ['list<T>'], '$e0', E_ERR('空串列丟 ValueError'), ['min($0)', 'Math.min(...$0)', 'Collections.min($0)', 'fa_list_min($0)', '*std::min_element(@0.begin(), @0.end())', 'Enumerable.Min($0)', '@0.min', 'List::Util::min(@{$0})'], { h: { c: ['fa_list_min'] }, need: { pl: ['List::Util'] }, pit: ['空串列：JavaScript 回 Infinity、C++ 未定義、Python／Java 丟錯', 'JavaScript 展開運算子在元素數十萬以上會爆堆疊'] });
    O('list.max', ['list<T>'], '$e0', E_ERR('空串列丟 ValueError'), ['max($0)', 'Math.max(...$0)', 'Collections.max($0)', 'fa_list_max($0)', '*std::max_element(@0.begin(), @0.end())', 'Enumerable.Max($0)', '@0.max', 'List::Util::max(@{$0})'], { h: { c: ['fa_list_max'] }, need: { pl: ['List::Util'] }, pit: ['同 list.min'] });
    O('list.sum', ['list<int>'], '$e0', PURE + '；O(n)', ['sum($0)', '$0.reduce((a, b) => a + b, 0)', '$0.stream().mapToLong(Long::longValue).sum()', 'fa_list_sum($0)', 'std::accumulate(@0.begin(), @0.end(), 0LL)', 'Enumerable.Sum($0)', '@0.sum', 'List::Util::sum0(@{$0})'], { h: { c: ['fa_list_sum'] }, need: { pl: ['List::Util'] }, pit: ['整數溢位：Python 無上限，Java／C 為 64 位元環繞，JavaScript 超過 2^53 失精度', '浮點加總的順序影響結果（Python 3.12 起 sum 用補償加總）'] });
    O('int.floordiv', ['int', 'int'], 'int', E_ERR('除以 0'), ['$0 // $1', 'Math.floor(@0 / @1)', 'Math.floorDiv($0, $1)', 'fa_floordiv($0, $1)', 'fa_floordiv($0, $1)', 'fa_floordiv($0, $1)', '@0.div($1)', 'POSIX::floor($0 / $1)'], { h: { c: ['fa_floordiv'], cpp: ['fa_floordiv'], cs: ['fa_floordiv'] }, need: { pl: ['POSIX'] }, pit: ['Python 的 // 是向負無限取整（-7//2=-4），C／C++／C#／Java 的 / 是朝零截斷（-7/2=-3）→ 用 floorDiv', 'JavaScript 用浮點除法，超過 2^53 的整數不精確', '除以 0：Python／Java／C#／Ruby 丟錯，JavaScript 得 Infinity，C 是未定義行為'] });
    O('int.mod', ['int', 'int'], 'int', E_ERR('除以 0'), ['$0 % $1', '((@0 % @1) + $1) % @1', 'Math.floorMod($0, $1)', 'fa_mod($0, $1)', 'fa_mod($0, $1)', 'fa_mod($0, $1)', '@0 % $1', '$0 % $1'], { h: { c: ['fa_mod'], cpp: ['fa_mod'], cs: ['fa_mod'] }, pit: ['Python／Ruby／Perl 的 % 結果與除數同號（-7%3=2），C／C++／C#／Java／JavaScript 與被除數同號（-7%3=-1）→ 用 floorMod', 'JavaScript 的括號寫法在被除數很大時仍有浮點精度問題'] });
    O('num.div', ['num', 'num'], 'float', E_ERR('除以 0（Python）'), ['$0 / $1', '$0 / $1', '((double)@0 / @1)', '((double)@0 / @1)', '((double)@0 / @1)', '((double)@0 / @1)', '@0.fdiv($1)', '$0 / $1'], { pit: ['Python 3 的 / 永遠是浮點除法；Java／C 兩個整數相除是整數除法，必須轉 double', '除以 0：Python 丟錯，其他語言得 Infinity／NaN'] });
    O('int.pow', ['int', 'int'], 'int', PURE + '；負指數 Python 會變浮點', ['$0 ** $1', 'Math.pow($0, $1)', 'fa_ipow($0, $1)', 'fa_ipow($0, $1)', 'fa_ipow($0, $1)', '(long)Math.Pow($0, $1)', '$0 ** $1', '$0 ** $1'], { h: { java: ['fa_ipow'], c: ['fa_ipow'] }, pit: ['Python 的整數次方無上限；Java／C 為 64 位元環繞；JavaScript 為浮點'] });
    O('math.sqrt', ['float'], 'float', E_ERR('負數 Python 丟 ValueError，其他回 NaN'), ['math.sqrt($0)', 'Math.sqrt($0)', 'Math.sqrt($0)', 'sqrt($0)', 'std::sqrt($0)', 'Math.Sqrt($0)', 'Math.sqrt($0)', 'sqrt($0)'], { need: { py: ['math'] }, pit: ['負數：Python 丟錯、其他回 NaN'] });
    O('math.floor', ['float'], 'int', PURE, ['math.floor($0)', 'Math.floor($0)', '(long)Math.floor($0)', '(long long)floor($0)', '(long long)std::floor($0)', '(long)Math.Floor($0)', '@0.floor', 'POSIX::floor($0)'], { need: { py: ['math'], pl: ['POSIX'] } });
    O('math.ceil', ['float'], 'int', PURE, ['math.ceil($0)', 'Math.ceil($0)', '(long)Math.ceil($0)', '(long long)ceil($0)', '(long long)std::ceil($0)', '(long)Math.Ceiling($0)', '@0.ceil', 'POSIX::ceil($0)'], { need: { py: ['math'], pl: ['POSIX'] } });
    O('math.gcd', ['int', 'int'], 'int', PURE, ['math.gcd($0, $1)', 'fa_gcd($0, $1)', 'fa_gcd($0, $1)', 'fa_gcd($0, $1)', 'std::gcd($0, $1)', '(long)System.Numerics.BigInteger.GreatestCommonDivisor($0, $1)', '@0.gcd($1)', 'fa_gcd($0, $1)'], { h: { nodejs: ['fa_gcd'], java: ['fa_gcd'], c: ['fa_gcd'] }, need: { py: ['math'] }, pit: ['結果恆為非負；gcd(0,0)=0'] });
    O('num.round', ['float'], 'int', '銀行家捨入（四捨六入五成雙）', ['round($0)', 'fa_roundEven($0)', '(long)Math.rint($0)', '(long long)nearbyint($0)', '(long long)std::nearbyint($0)', '(long)Math.Round($0, MidpointRounding.ToEven)', '@0.round(half: :even)', 'sprintf("%.0f", $0)'], { h: { nodejs: ['fa_roundEven'] }, pit: ['Python 的 round 是五成雙（round(2.5)=2、round(3.5)=4）；JavaScript Math.round 是四捨五入且負數往正無限（Math.round(-0.5) 為 -0、Math.round(2.5)=3）'] });
    O('fmt.fixed', ['float', 'int'], 'str', '固定小數位格式化（精確的二進位值、五成雙）', ['"%.*f" % ($1, $0)', 'fa_fixed($0, $1)', 'new java.math.BigDecimal($0).setScale((int)($1), java.math.RoundingMode.HALF_EVEN).toPlainString()', 'fa_fixed($0, $1)', null, '$0.ToString("F" + $1, System.Globalization.CultureInfo.InvariantCulture)', '"%.#{$1}f" % $0', 'sprintf("%.${1}f", $0)'], { h: { nodejs: ['fa_fixed'], c: ['fa_fixed'] }, pit: ['JavaScript 的 toFixed 在「精確平手」時進位（0.125.toFixed(2) 得 0.13，Python 與 C 是 0.12；實測）——用精確展開＋五成雙的輔助函式', 'Java 的 String.format("%.2f") 用「四捨五入（HALF_UP）」對十進位展開，0.125→0.13，而 Python／C 是 0.12——用 BigDecimal(精確值)＋HALF_EVEN 才對得上', '負的接近零（-0.001）Python 印 -0.00，Java 的 BigDecimal 路徑印 0.00（未處理）；無窮大與 NaN 各語言寫法不同', '區域設定：C# 要指定 InvariantCulture，否則小數點可能變逗號'] });
    O('rand.randint', ['int', 'int'], 'int', '副作用：亂數；含兩端', ['random.randint($0, $1)', '($0 + Math.floor(Math.random() * ($1 - $0 + 1)))', '($0 + new Random().nextInt((int)($1 - $0 + 1)))', '($0 + rand() % ($1 - $0 + 1))', null, 'new Random().Next((int)$0, (int)$1 + 1)', 'rand($0..$1)', '($0 + int(rand($1 - $0 + 1)))'], { need: { py: ['random'] }, pit: ['亂數種子與演算法各語言不同，同種子不會得到同序列；C 的 rand()%n 有取模偏差'] });
    O('time.now_seconds', [], 'float', '副作用：讀時鐘；自 1970 起的秒（浮點）', ['time.time()', 'Date.now() / 1000', 'System.currentTimeMillis() / 1000.0', '(double)time(NULL)', null, 'DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000.0', 'Time.now.to_f', 'time()'], { need: { py: ['time'] }, pit: ['C 的 time() 只有整數秒'] });

    // ---------- 容器共通 ----------
    O('coll.len', ['any'], 'int', PURE + '；O(1)（C 的字串 O(n)）', [
        'len($0)',
        { dict: '@0.size', set: '@0.size', '*': '@0.length' },
        { str: '(long)@0.length()', '*': '(long)@0.size()' },
        { str: '(long long)strlen($0)', list: '@0.n', '*': null },
        '(long long)@0.size()',
        { str: '@0.Length', '*': '@0.Count' }, '@0.length', { list: 'scalar(@{$0})', dict: 'scalar(keys %{$0})', '*': 'length($0)' }],
    { pit: ['字串長度的單位：Python 數 Unicode 碼位，Java／JavaScript 數 UTF-16 碼元（emoji 算 2），C 數位元組（UTF-8 中文算 3）——含非 ASCII 時結果不同，需要使用者確認或改用碼位計數'] });
    O('coll.contains', ['any', 'any'], 'bool', PURE + '；list/str O(n)、dict/set O(1)', [
        '$1 in $0',
        { dict: '@0.has($1)', set: '@0.has($1)', '*': '@0.includes($1)' },
        { dict: '@0.containsKey($1)', '*': '@0.contains($1)' },
        { str: '(strstr($0, $1) != NULL)', list: 'fa_list_contains($0, $1)', '*': null },
        { dict: '(@0.count($1) > 0)', str: '(@0.find($1) != std::string::npos)', '*': '(std::find(@0.begin(), @0.end(), $1) != @0.end())' },
        { dict: '@0.ContainsKey($1)', '*': '@0.Contains($1)' }, { dict: '@0.key?($1)', '*': '@0.include?($1)' }, { dict: 'exists $0->{$1}', '*': 'scalar(grep { $_ == $1 } @{$0})' }],
    { h: { c: ['fa_list_contains'] }, pit: ['JavaScript 的 includes 對 NaN 為真而 == 為假；陣列 includes 用嚴格相等，無自動轉型', '字串的 in 是子字串判斷，串列的 in 是元素相等'] });

    // ---------- 串列 ----------
    O('list.new', [], 'list<unknown>', '空串列', ['[]', '[]', 'new ArrayList<>()', 'fa_new()', '{}', 'new List<T>()', '[]', '[]'], { emit: 'node', h: { c: ['fa_new'] } });
    O('list.filled', ['T', 'int'], 'list<$0>', PURE + '；O(n)', ['[$0] * $1', 'new Array($1).fill($0)', 'new ArrayList<>(Collections.nCopies((int)($1), $0))', 'fa_filled($0, $1)', 'std::vector<decltype($0)>($1, $0)', 'Enumerable.Repeat($0, (int)$1).ToList()', 'Array.new($1, $0)', '[($0) x $1]'], { h: { c: ['fa_filled'] }, pit: ['元素是可變物件時所有位置共用同一個參考（[[0]*m]*n 的經典陷阱）——Python 與 JavaScript fill 相同，Java nCopies 也相同，轉換時語意一致但常是 bug 來源'] });
    O('list.append', ['list<T>', 'T'], 'void', '副作用：就地加到尾端；攤銷 O(1)', ['@0.append($1)', '@0.push($1)', '@0.add($1)', 'fa_push(&$0, $1)', '@0.push_back($1)', '@0.Add($1)', '@0.push($1)', 'push @{$0}, $1'], { stmt: true, h: { c: ['fa_push'] }, pit: ['C：串列以值傳入函式時，對參數 append 不會回到呼叫端（別名語意不同）——轉換器對「參數被 append」標記為不支援，需要改傳指標'] });
    O('list.pop', ['list<T>'], '$e0', E_ERR('空串列丟 IndexError'), ['@0.pop()', 'fa_pop($0)', '@0.remove(@0.size() - 1)', 'fa_pop(&$0)', null, 'fa_pop($0)', '@0.pop', 'pop @{$0}'], { h: { nodejs: ['fa_pop'], c: ['fa_pop'], cs: [] }, pit: ['空串列：JavaScript 回 undefined 不丟錯 → 用輔助函式補丟錯'] });
    O('list.insert', ['list<T>', 'int', 'T'], 'void', '副作用；O(n)', ['@0.insert($1, $2)', '@0.splice($1, 0, $2)', '@0.add((int)($1), $2)', null, '@0.insert(@0.begin() + ($1), $2)', '@0.Insert((int)$1, $2)', '@0.insert($1, $2)', 'splice(@{$0}, $1, 0, $2)'], { stmt: true, pit: ['索引超出範圍時 Python 夾到尾端，Java 丟 IndexOutOfBounds'] });
    O('list.reverse', ['list<T>'], 'void', '副作用：就地反轉', ['@0.reverse()', '@0.reverse()', 'Collections.reverse($0)', 'fa_list_reverse($0)', 'std::reverse(@0.begin(), @0.end())', '@0.Reverse()', '@0.reverse!', '@{$0} = reverse @{$0}'], { stmt: true, h: { c: ['fa_list_reverse'] } });
    O('list.sorted', ['list<T>'], 'list<$e0>', '回傳新串列，穩定排序；O(n log n)', ['sorted($0)', { str: '[...@0].sort()', '*': '[...@0].sort((a, b) => a - b)' }, 'fa_sorted($0)', 'fa_sorted($0)', 'fa_sorted($0)', 'Enumerable.OrderBy($0, x => x).ToList()', '@0.sort', 'sort { $a <=> $b } @{$0}'], { h: { java: ['fa_sorted'], c: ['fa_sorted'] }, pit: ['JavaScript 預設 sort 是字串字典序（[10,9,1].sort()→[1,10,9]）：數字必須給比較函式', 'C 的 qsort 不穩定；排序鍵相同的記錄會改變相對順序（純整數看不出來）', '字串排序：Python 依碼位，Java／JavaScript 依 UTF-16 碼元，C 依位元組——非 ASCII 時順序可能不同', 'Perl 的 sort 預設是字串字典序，數字要用 <=>'] });
    O('list.index_of', ['list<T>', 'T'], 'int', E_ERR('找不到 Python 丟 ValueError，其他回 -1'), ['@0.index($1)', '@0.indexOf($1)', '(long)@0.indexOf($1)', null, null, '@0.IndexOf($1)', '@0.index($1)', null], { pit: ['找不到：Python 丟錯，其他語言回 -1——語意不同，轉換時需補檢查'] });
    O('list.copy', ['list<T>'], '$0', '淺拷貝', ['list($0)', '[...$0]', 'new ArrayList<>($0)', 'fa_list_copy($0)', '$0', 'new List<T>($0)', '@0.dup', '[@{$0}]'], { h: { c: ['fa_list_copy'] } });
    O('list.get', ['list<T>', 'int'], '$e0', E_ERR('越界 IndexError；Python 允許負索引'), ['$0[$1]', '$0[$1]', '$0.get((int)($1))', '$0.d[$1]', '$0[$1]', '$0[$1]', '$0[$1]', '$0->[$1]'], { pit: ['負索引：Python a[-1] 是最後一個；JavaScript 得 undefined，Java 丟例外，C 是未定義行為——轉換器對字面負索引改寫成 len-k；變數索引需要使用者確認', '越界：JavaScript 得 undefined 不丟錯，C 未定義'] });
    O('list.set', ['list<T>', 'int', 'T'], 'void', '副作用', ['$0[$1] = $2', '$0[$1] = $2', '$0.set((int)($1), $2)', '$0.d[$1] = $2', '$0[$1] = $2', '$0[$1] = $2', '$0[$1] = $2', '$0->[$1] = $2'], { stmt: true });
    O('list.slice', ['list<T>', 'int', 'int'], 'list<$e0>', '回傳新串列；範圍夾在邊界內', ['$0[$1:$2]', '@0.slice($1, $2)', 'new ArrayList<>($0.subList((int)Math.max(0, $1), (int)Math.min($0.size(), $2)))', null, null, '@0.GetRange((int)$1, (int)($2 - $1))', '@0[$1...$2]', '[@{$0}[$1..$2-1]]'], { pit: ['Java subList 越界丟例外而 Python 夾邊界；subList 是原串列的「視圖」，不是拷貝，要包 new ArrayList'] });

    // ---------- 字串 ----------
    O('str.char_at', ['str', 'int'], 'str', E_ERR('越界'), ['$0[$1]', '$0[$1]', 'String.valueOf($0.charAt((int)($1)))', '$0[$1]', 'std::string(1, $0[$1])', '$0[(int)$1].ToString()', '$0[$1]', 'substr($0, $1, 1)'], { pit: ['C：結果是 char 而不是長度 1 的字串，只能與另一個 char 比較；轉換器限制只在比較時使用', '字元的單位同 coll.len（碼位 vs 碼元 vs 位元組）'] });
    O('str.split_ws', ['str'], 'list<str>', '依任意空白切開並丟掉空欄位', ['$0.split()', 'fa_splitWs($0)', 'fa_splitWs($0)', null, null, '$0.Split((char[])null, StringSplitOptions.RemoveEmptyEntries)', '$0.split', "split(' ', $0)"], { h: { nodejs: ['fa_splitWs'], java: ['fa_splitWs'] }, pit: ['JavaScript 的 split(/\\s+/) 對前導空白會產生空欄位——輔助函式先 trim', 'C 沒有字串串列型別 → 常見組合 split+int 請用 str.split_ints'] });
    O('str.split_sep', ['str', 'str'], 'list<str>', '依分隔字串切開（保留空欄位）', ['$0.split($1)', '$0.split($1)', 'fa_split($0, $1)', null, null, '$0.Split($1)', '$0.split($1, -1)', 'split(quotemeta($1), $0, -1)'], { h: { java: ['fa_split'] }, pit: ['Java 的 String.split 吃正規表示式且丟掉結尾空欄位——輔助函式用 Pattern.quote 且 limit=-1', 'Ruby 預設也會丟掉結尾空欄位，要給 -1'] });
    O('str.split_ints', ['str'], 'list<int>', '慣用語：list(map(int, s.split()))；依空白切開並轉整數', ['list(map(int, $0.split()))', 'fa_splitInts($0)', 'fa_splitInts($0)', 'fa_splitInts($0)', null, 'Array.ConvertAll($0.Split((char[])null, StringSplitOptions.RemoveEmptyEntries), long.Parse).ToList()', '$0.split.map(&:to_i)', 'map { int($_) } split(" ", $0)'], { h: { nodejs: ['fa_splitInts'], java: ['fa_splitInts'], c: ['fa_splitInts'] }, pit: ['慣用語被認出來才能在沒有字串串列型別的 C 裡表達'] });
    O('str.strip', ['str'], 'str', PURE, ['$0.strip()', '$0.trim()', '$0.trim()', 'fa_strip($0)', null, '$0.Trim()', '$0.strip', '($0 =~ s/^\\s+|\\s+$//gr)'], { h: { c: ['fa_strip'] }, pit: ['空白字元的定義略有不同（Java trim 只去 <=U+0020）'] });
    O('str.upper', ['str'], 'str', PURE, ['$0.upper()', '$0.toUpperCase()', '$0.toUpperCase(Locale.ROOT)', null, null, '$0.ToUpperInvariant()', '$0.upcase', 'uc($0)'], { pit: ['特殊字元（德文 ß→SS）與土耳其語 i 的區域問題；Java 要指定 Locale.ROOT'] });
    O('str.lower', ['str'], 'str', PURE, ['$0.lower()', '$0.toLowerCase()', '$0.toLowerCase(Locale.ROOT)', null, null, '$0.ToLowerInvariant()', '$0.downcase', 'lc($0)'], {});
    O('str.join', ['str', 'list<str>'], 'str', PURE, ['$0.join($1)', '@1.join($0)', 'String.join($0, $1)', null, null, 'string.Join($0, $1)', '@1.join($0)', 'join($0, @{$1})'], { pit: ['Python 的 join 要求每項都是字串，其他語言的 join 會自動轉型——輸入含數字時要先 conv.str'] });
    O('str.join_num', ['str', 'list<int>'], 'str', '慣用語：sep.join(map(str, 整數串列))', ['$0.join(map(str, $1))', '@1.join($0)', 'fa_joinNums($0, $1)', 'fa_joinNums($0, $1)', null, 'string.Join($0, $1)', '@1.join($0)', 'join($0, @{$1})'], { h: { java: ['fa_joinNums'], c: ['fa_joinNums'] }, pit: ['元素若是布林，Python 會印 True／False，其他語言是 true／false——本慣用語只對整數串列成立'] });
    O('list.sort', ['list<T>'], 'void', '副作用：就地排序，穩定', ['@0.sort()', { str: '@0.sort()', '*': '@0.sort((a, b) => a - b)' }, 'Collections.sort($0)', 'fa_sort($0)', 'std::sort(@0.begin(), @0.end())', '@0.Sort()', '@0.sort!', '@{$0} = sort { $a <=> $b } @{$0}'], { stmt: true, h: { c: ['fa_sort'] }, pit: ['同 list.sorted 的穩定性與預設字典序陷阱'] });
    O('str.replace',['str', 'str', 'str'], 'str', PURE + '（全部取代，不是正規表示式）', ['$0.replace($1, $2)', '$0.split($1).join($2)', '$0.replace($1, $2)', null, null, '$0.Replace($1, $2)', '$0.gsub($1, $2)', '($0 =~ s/\\Q$1\\E/$2/gr)'], { pit: ['JavaScript replace 只換第一個、replaceAll 要 Node 15+、字串取代要避開正規表示式的特殊字元；Ruby gsub 的第一參數字串當字面值但第二參數的反斜線有特殊意義'] });
    O('str.startswith', ['str', 'str'], 'bool', PURE, ['$0.startswith($1)', '$0.startsWith($1)', '$0.startsWith($1)', '(strncmp($0, $1, strlen($1)) == 0)', '(@0.rfind($1, 0) == 0)', '$0.StartsWith($1, StringComparison.Ordinal)', '$0.start_with?($1)', '(index($0, $1) == 0)'], { pit: ['C#：StartsWith(string) 預設用文化比較，要指定 Ordinal'] });
    O('str.endswith', ['str', 'str'], 'bool', PURE, ['$0.endswith($1)', '$0.endsWith($1)', '$0.endsWith($1)', null, null, '$0.EndsWith($1, StringComparison.Ordinal)', '$0.end_with?($1)', null], {});
    O('str.find', ['str', 'str'], 'int', '找不到回 -1', ['$0.find($1)', '$0.indexOf($1)', '(long)$0.indexOf($1)', 'fa_find($0, $1)', '(long long)(int)@0.find($1)', '$0.IndexOf($1, StringComparison.Ordinal)', '($0.index($1) || -1)', 'index($0, $1)'], { h: { c: ['fa_find'] }, pit: ['Ruby 的 index 找不到回 nil，位置 0 在 Ruby 是真值但需注意 ||'] });
    O('str.concat', ['str', 'str'], 'str', PURE + '；產生新字串（迴圈內連接是 O(n²)）', ['$0 + $1', '$0 + $1', '$0 + $1', 'fa_concat($0, $1)', '$0 + $1', '$0 + $1', '$0 + $1', '$0 . $1'], { h: { c: ['fa_concat'] }, pit: ['C 的 fa_concat 配置新記憶體且不釋放（洩漏）；Perl 用 . 而不是 +', 'Java／JavaScript／C# 的字串加整數會自動轉型而 Python 丟 TypeError——轉換器只在兩邊都是 str 時用本操作'] });
    O('str.repeat', ['str', 'int'], 'str', PURE, ['$0 * $1', '$0.repeat($1)', '$0.repeat((int)($1))', null, null, 'string.Concat(Enumerable.Repeat($0, (int)$1))', '$0 * $1', '$0 x $1'], { pit: ['負次數：Python 回空字串，JavaScript／Java 丟例外；Java 的 String.repeat 要 JDK 11'] });
    O('str.slice', ['str', 'int', 'int'], 'str', PURE + '（範圍夾在邊界內）', ['$0[$1:$2]', '$0.slice($1, $2)', 'fa_slice($0, $1, $2)', null, '@0.substr($1, $2 - $1)', '$0.Substring((int)$1, (int)($2 - $1))', '$0[$1...$2]', 'substr($0, $1, $2 - $1)'], { h: { java: ['fa_slice'] }, pit: ['Java／C# 的 substring 越界丟例外而 Python 夾邊界 → 輔助函式先夾邊界'] });
    O('str.is_digit', ['str'], 'bool', PURE, ['$0.isdigit()', '/^[0-9]+$/.test($0)', '$0.matches("[0-9]+")', null, null, '$0.All(char.IsDigit)', '$0.match?(/\\A\\d+\\z/)', '($0 =~ /^[0-9]+$/)'], { pit: ['Python isdigit 對其他文字的數字（如全形數字）也為真；空字串為假'] });
    O('str.char_code', ['str'], 'int', '碼位', ['ord($0)', '$0.codePointAt(0)', '(long)$0.codePointAt(0)', '(long long)(unsigned char)$0[0]', null, '(long)char.ConvertToUtf32($0, 0)', '$0.ord', 'ord($0)'], { pit: ['C 只取第一個位元組'] });
    O('str.from_code', ['int'], 'str', PURE, ['chr($0)', 'String.fromCodePoint($0)', 'new String(Character.toChars((int)($0)))', null, null, 'char.ConvertFromUtf32((int)$0)', '$0.chr(Encoding::UTF_8)', 'chr($0)'], {});

    // ---------- 字典／集合 ----------
    O('dict.new', [], 'dict<unknown,unknown>', '空字典（插入順序）', ['{}', 'new Map()', 'new LinkedHashMap<>()', null, '{}', 'new Dictionary<K,V>()', '{}', '{}'], { emit: 'node', pit: ['Java HashMap 不保證順序，要保留 Python 的插入順序必須用 LinkedHashMap；C 沒有內建雜湊表（轉換器標為不支援，或需要附帶執行階段函式庫）'] });
    O('dict.get', ['dict<K,V>', 'K'], '$v0', E_ERR('缺鍵 KeyError'), ['$0[$1]', 'fa_dget($0, $1)', 'fa_dget($0, $1)', null, '$0.at($1)', '$0[$1]', '$0.fetch($1)', '$0->{$1}'], { h: { nodejs: ['fa_dget'], java: ['fa_dget'] }, pit: ['Java Map.get 缺鍵回 null（拆箱時 NPE）、JavaScript Map.get 回 undefined——輔助函式補丟錯', '鍵的相等：JavaScript Map 用 SameValueZero，物件鍵是參考相等；Java 用 equals/hashCode'] });
    O('dict.get_default', ['dict<K,V>', 'K', 'V'], '$v0', PURE, ['$0.get($1, $2)', '(@0.has($1) ? @0.get($1) : $2)', '@0.getOrDefault($1, $2)', null, null, '@0.GetValueOrDefault($1, $2)', '@0.fetch($1, $2)', '($0->{$1} // $2)'], { pit: ['值為 None/null 時 getOrDefault 與 Python 的 get 行為不同（Python 回 None，Java 回預設值）'] });
    O('dict.put', ['dict<K,V>', 'K', 'V'], 'void', '副作用', ['$0[$1] = $2', '@0.set($1, $2)', '@0.put($1, $2)', null, '$0[$1] = $2', '$0[$1] = $2', '$0[$1] = $2', '$0->{$1} = $2'], { stmt: true });
    O('dict.delete', ['dict<K,V>', 'K'], 'void', E_ERR('缺鍵 KeyError'), ['del $0[$1]', '@0.delete($1)', '@0.remove($1)', null, '@0.erase($1)', '@0.Remove($1)', '@0.delete($1)', 'delete $0->{$1}'], { stmt: true, pit: ['缺鍵時只有 Python 丟錯，其他語言靜默'] });
    O('dict.sorted_keys', ['dict<K,V>'], 'list<$k0>', '依鍵排序的鍵串列', ['sorted($0)', '[...@0.keys()].sort((a, b) => a - b)', 'new ArrayList<>(new TreeMap<>($0).keySet())', null, null, '@0.Keys.OrderBy(k => k).ToList()', '@0.keys.sort', 'sort { $a <=> $b } keys %{$0}'], { pit: ['JavaScript 的 sort 預設字典序——數字鍵必須給比較函式'] });
    O('dict.keys', ['dict<K,V>'], 'list<$k0>', '插入順序的鍵', ['list($0.keys())', '[...@0.keys()]', 'new ArrayList<>($0.keySet())', null, null, '@0.Keys.ToList()', '@0.keys', 'keys %{$0}'], { pit: ['Perl 的 keys 順序不保證；Java 需 LinkedHashMap 才保證插入順序'] });
    O('set.add', ['set<T>', 'T'], 'void', '副作用', ['@0.add($1)', '@0.add($1)', '@0.add($1)', null, '@0.insert($1)', '@0.Add($1)', '@0.add($1)', '$0->{$1} = 1'], { stmt: true });

    // ---------- 檔案、JSON、正規表示式 ----------
    O('set.remove', ['set<T>', 'T'], 'void', '副作用；沒有這個元素時失敗（Python 的 KeyError）', ['@0.remove($1)', 'fa_sremove($0, $1)', 'fa_sremove($0, $1)', null, 'fa_sremove($0, $1)', 'fa_sremove($0, $1)', 'fa_sremove($0, $1)', 'fa_sremove($0, $1)'], { stmt: true, h: { nodejs: ['fa_sremove'], java: ['fa_sremove'], cpp: ['fa_sremove'], cs: ['fa_sremove'], rb: ['fa_sremove'], pl: ['fa_sremove'] } });
    O('set.discard', ['set<T>', 'T'], 'void', '副作用；沒有這個元素時什麼都不做', ['@0.discard($1)', '@0.delete($1)', '@0.remove($1)', null, '@0.erase($1)', '@0.Remove($1)', '@0.delete($1)', 'delete $0->{$1}'], { stmt: true });
    O('io.write', ['str'], 'void', '副作用：標準輸出，不換行', ['print($0, end="")', 'process.stdout.write($0)', 'System.out.print($0); System.out.flush()', null, 'std::cout << $0', 'Console.Write($0)', '$stdout.write($0)', 'print(($0))'], { stmt: true });
    O('file.read_all', ['str'], 'str', '副作用：讀檔；找不到丟錯', ['open($0, encoding="utf-8").read()', 'require("fs").readFileSync($0, "utf8")', 'new String(java.nio.file.Files.readAllBytes(java.nio.file.Paths.get($0)), java.nio.charset.StandardCharsets.UTF_8)', 'fa_readFile($0)', null, 'File.ReadAllText($0)', 'File.read($0)', 'do { local $/; open(my $f, "<", $0) or die; <$f> }'], { h: { c: ['fa_readFile'] }, pit: ['編碼：Python open 預設用區域編碼，要明確指定 utf-8；換行轉換（Windows）', 'Java 8 沒有 Files.readString'] });
    O('file.write_all', ['str', 'str'], 'void', '副作用：覆寫檔案', ['open($0, "w", encoding="utf-8").write($1)', 'require("fs").writeFileSync($0, $1)', 'java.nio.file.Files.write(java.nio.file.Paths.get($0), $1.getBytes(java.nio.charset.StandardCharsets.UTF_8))', null, null, 'File.WriteAllText($0, $1)', 'File.write($0, $1)', 'do { open(my $f, ">", $0) or die; print $f $1; close $f }'], { stmt: true, pit: ['Python 的 open(...).write 不保證立刻關檔（靠垃圾回收），其他語言通常立即寫入'] });
    O('regex.search', ['str', 'str'], 'bool', '字串中是否有符合；正規表示式', ['re.search($1, $0) is not None', 'new RegExp($1).test($0)', 'java.util.regex.Pattern.compile($1).matcher($0).find()', null, 'std::regex_search($0, std::regex($1))', 'System.Text.RegularExpressions.Regex.IsMatch($0, $1)', '$0.match?(Regexp.new($1))', '($0 =~ /$1/)'], { need: { py: ['re'] }, pit: ['正規表示式方言不同：lookbehind、命名群組語法（Python (?P<n>)、JavaScript (?<n>)）、\\d 是否含 Unicode、POSIX 字元類別、跳脫規則；轉換器只保證簡單子集（字元類、量詞、群組、錨點），其餘標原生區塊並請使用者確認'] });
    O('json.dumps', ['any'], 'str', PURE + '（鍵順序依插入）', ['json.dumps($0)', 'JSON.stringify($0)', null, null, null, 'System.Text.Json.JsonSerializer.Serialize($0)', '$0.to_json', 'encode_json($0)'], { need: { py: ['json'], rb: ['json'], pl: ['JSON::PP'] }, pit: ['Python 預設分隔符是 ", " 與 ": "（有空白），JavaScript 是無空白；ensure_ascii 預設不同（Python 逸出非 ASCII）；NaN／Infinity 的處理不同', 'Java 標準函式庫沒有 JSON → 需要第三方函式庫（降級：標原生區塊並請使用者決定）'] });
    O('json.loads', ['str'], 'any', E_ERR('格式錯誤丟錯'), ['json.loads($0)', 'JSON.parse($0)', null, null, null, 'System.Text.Json.JsonSerializer.Deserialize<object>($0)', 'JSON.parse($0)', 'decode_json($0)'], { need: { py: ['json'], rb: ['json'], pl: ['JSON::PP'] }, pit: ['大整數：JavaScript 超過 2^53 失精度；Python 保留；浮點與整數的區分（1 vs 1.0）'] });

    // ---------- 輔助函式（各語言各一份；輸出器依用到的操作貼在檔案開頭）----------
    const HELPERS = {
        nodejs: {
            fa_readLine: 'const __fa_lines = require("fs").readFileSync(0, "utf8").split("\\n"); let __fa_li = 0;\nfunction fa_readLine() { if (__fa_li >= __fa_lines.length || __fa_li === __fa_lines.length - 1 && __fa_lines[__fa_li] === "") throw new Error("EOFError: EOF when reading a line"); return __fa_lines[__fa_li++].replace(/\\r$/, ""); }',
            fa_parseInt: 'function fa_parseInt(s) { if (!/^\\s*[+-]?\\d+\\s*$/.test(s)) throw new Error("invalid literal for int(): " + s); return parseInt(s, 10); }',
            fa_splitWs: 'function fa_splitWs(s) { s = s.trim(); return s === "" ? [] : s.split(/\\s+/); }',
            fa_splitInts: 'function fa_splitInts(s) { s = s.trim(); return s === "" ? [] : s.split(/\\s+/).map(fa_parseInt); }',
            fa_pop: 'function fa_pop(a) { if (a.length === 0) throw new Error("pop from empty list"); return a.pop(); }',
            fa_dget: 'function fa_dget(m, k) { if (!m.has(k)) throw new Error("KeyError: " + k); return m.get(k); }',
            fa_gcd: 'function fa_gcd(a, b) { a = Math.abs(a); b = Math.abs(b); while (b) { const t = a % b; a = b; b = t; } return a; }',
            fa_fixed: 'function fa_fixed(x, d) { if (!isFinite(x)) return Number.isNaN(x) ? "nan" : (x < 0 ? "-inf" : "inf"); const neg = x < 0 || Object.is(x, -0), ax = Math.abs(x); if (ax >= 1e21) return (neg ? "-" : "") + BigInt(ax).toString() + (d > 0 ? "." + "0".repeat(d) : ""); const s = ax.toFixed(Math.min(100, d + 30)); const dot = s.indexOf("."), ip = s.slice(0, dot), fp = s.slice(dot + 1), keep = fp.slice(0, d), rest = fp.slice(d); let up = false; if (rest.length) { const c = rest.charCodeAt(0) - 48; if (c > 5) up = true; else if (c === 5) up = /[1-9]/.test(rest.slice(1)) ? true : (Number((ip + keep).slice(-1)) % 2 === 1); } let digits = (ip + keep).split(""); if (up) { let i = digits.length - 1; while (i >= 0) { if (digits[i] === "9") { digits[i] = "0"; i--; } else { digits[i] = String(Number(digits[i]) + 1); break; } } if (i < 0) digits.unshift("1"); } const all = digits.join(""), il = all.length - d; return (neg ? "-" : "") + all.slice(0, il) + (d > 0 ? "." + all.slice(il) : ""); }',
            fa_roundEven: 'function fa_roundEven(x) { const r = Math.round(x); return (Math.abs(x % 1) === 0.5 && r % 2 !== 0) ? r - 1 : r; }'
        },
        java: {
            fa_readLine: 'static BufferedReader __br = new BufferedReader(new InputStreamReader(System.in));\n    static String fa_readLine() { try { String l = __br.readLine(); if (l == null) throw new RuntimeException("EOFError: EOF when reading a line"); return l.replaceAll("\\\\r$", ""); } catch (IOException e) { throw new RuntimeException(e); } }',
            fa_readAll: 'static String fa_readAll() { try { return new String(System.in.readAllBytes(), "UTF-8"); } catch (IOException e) { throw new RuntimeException(e); } }',
            fa_splitWs: 'static List<String> fa_splitWs(String s) { s = s.trim(); return s.isEmpty() ? new ArrayList<String>() : new ArrayList<String>(Arrays.asList(s.split("\\\\s+"))); }',
            fa_splitInts: 'static List<Long> fa_splitInts(String s) { List<Long> r = new ArrayList<>(); for (String t : fa_splitWs(s)) r.add(Long.parseLong(t)); return r; }',
            fa_joinNums: 'static String fa_joinNums(String sep, List<Long> a) { StringBuilder sb = new StringBuilder(); for (int i = 0; i < a.size(); i++) { if (i > 0) sb.append(sep); sb.append(a.get(i)); } return sb.toString(); }',
            fa_split: 'static List<String> fa_split(String s, String sep) { return new ArrayList<String>(Arrays.asList(s.split(java.util.regex.Pattern.quote(sep), -1))); }',
            fa_sorted: 'static <T extends Comparable<T>> List<T> fa_sorted(Collection<T> a) { List<T> r = new ArrayList<>(a); Collections.sort(r); return r; }',
            fa_dget: 'static <K, V> V fa_dget(Map<K, V> m, K k) { if (!m.containsKey(k)) throw new RuntimeException("KeyError: " + k); return m.get(k); }',
            fa_ipow: 'static long fa_ipow(long b, long e) { long r = 1; while (e > 0) { if ((e & 1) == 1) r *= b; b *= b; e >>= 1; } return r; }',
            fa_gcd: 'static long fa_gcd(long a, long b) { a = Math.abs(a); b = Math.abs(b); while (b != 0) { long t = a % b; a = b; b = t; } return a; }',
            fa_slice: 'static String fa_slice(String s, long a, long b) { long n = s.length(); if (a < 0) a = Math.max(0, a + n); if (b < 0) b = Math.max(0, b + n); a = Math.min(a, n); b = Math.min(b, n); return a >= b ? "" : s.substring((int) a, (int) b); }'
        },
        c: {
            fa_list: 'typedef struct { long long *d; long long n, cap; } IL;',
            fa_new: 'static IL fa_new(void) { IL l = {0, 0, 0}; return l; }',
            fa_push: 'static void fa_push(IL *l, long long v) { if (l->n == l->cap) { l->cap = l->cap ? l->cap * 2 : 8; l->d = (long long *)realloc(l->d, l->cap * sizeof(long long)); } l->d[l->n++] = v; }',
            fa_pop: 'static long long fa_pop(IL *l) { if (l->n == 0) { fprintf(stderr, "pop from empty list\\n"); exit(1); } return l->d[--l->n]; }',
            fa_filled: 'static IL fa_filled(long long x, long long n) { IL l = fa_new(); for (long long i = 0; i < n; i++) fa_push(&l, x); return l; }',
            fa_list_copy: 'static IL fa_list_copy(IL a) { IL l = fa_new(); for (long long i = 0; i < a.n; i++) fa_push(&l, a.d[i]); return l; }',
            fa_list_sum: 'static long long fa_list_sum(IL a) { long long s = 0; for (long long i = 0; i < a.n; i++) s += a.d[i]; return s; }',
            fa_list_min: 'static long long fa_list_min(IL a) { if (a.n == 0) { fprintf(stderr, "min() of empty list\\n"); exit(1); } long long m = a.d[0]; for (long long i = 1; i < a.n; i++) if (a.d[i] < m) m = a.d[i]; return m; }',
            fa_list_max: 'static long long fa_list_max(IL a) { if (a.n == 0) { fprintf(stderr, "max() of empty list\\n"); exit(1); } long long m = a.d[0]; for (long long i = 1; i < a.n; i++) if (a.d[i] > m) m = a.d[i]; return m; }',
            fa_list_contains: 'static int fa_list_contains(IL a, long long x) { for (long long i = 0; i < a.n; i++) if (a.d[i] == x) return 1; return 0; }',
            fa_list_reverse: 'static void fa_list_reverse(IL a) { for (long long i = 0, j = a.n - 1; i < j; i++, j--) { long long t = a.d[i]; a.d[i] = a.d[j]; a.d[j] = t; } }',
            fa_sorted: 'static int fa_cmp(const void *x, const void *y) { long long a = *(const long long *)x, b = *(const long long *)y; return a < b ? -1 : a > b; }\nstatic IL fa_sorted(IL a) { IL l = fa_list_copy(a); if (l.n > 1) qsort(l.d, l.n, sizeof(long long), fa_cmp); return l; }',
            fa_sort: 'static int fa_cmp2(const void *x, const void *y) { long long a = *(const long long *)x, b = *(const long long *)y; return a < b ? -1 : a > b; }\nstatic void fa_sort(IL a) { if (a.n > 1) qsort(a.d, a.n, sizeof(long long), fa_cmp2); }',
            fa_joinNums: 'static char *fa_joinNums(const char *sep, IL a) { size_t cap = 64 + (size_t)a.n * 24 + (size_t)(a.n > 0 ? a.n - 1 : 0) * strlen(sep), n = 0; char *s = (char *)malloc(cap); s[0] = 0; for (long long i = 0; i < a.n; i++) { if (i) { strcpy(s + n, sep); n += strlen(sep); } n += (size_t)sprintf(s + n, "%lld", a.d[i]); } return s; }',
            fa_min: 'static long long fa_min(long long a, long long b) { return a < b ? a : b; }',
            fa_max: 'static long long fa_max(long long a, long long b) { return a > b ? a : b; }',
            fa_floordiv: 'static long long fa_floordiv(long long a, long long b) { if (b == 0) { fprintf(stderr, "division by zero\\n"); exit(1); } long long q = a / b; if ((a % b != 0) && ((a < 0) != (b < 0))) q--; return q; }',
            fa_mod: 'static long long fa_mod(long long a, long long b) { if (b == 0) { fprintf(stderr, "modulo by zero\\n"); exit(1); } long long r = a % b; if (r != 0 && ((r < 0) != (b < 0))) r += b; return r; }',
            fa_ipow: 'static long long fa_ipow(long long b, long long e) { long long r = 1; while (e > 0) { if (e & 1) r *= b; b *= b; e >>= 1; } return r; }',
            fa_gcd: 'static long long fa_gcd(long long a, long long b) { if (a < 0) a = -a; if (b < 0) b = -b; while (b) { long long t = a % b; a = b; b = t; } return a; }',
            fa_readLine: 'static char *fa_readLine(void) { size_t cap = 256, n = 0; char *s = (char *)malloc(cap); int ch; while ((ch = getchar()) != EOF && ch != \'\\n\') { if (n + 1 >= cap) { cap *= 2; s = (char *)realloc(s, cap); } s[n++] = (char)ch; } if (n && s[n - 1] == \'\\r\') n--; s[n] = 0; return s; }',
            fa_readAll: 'static char *fa_readAll(void) { size_t cap = 4096, n = 0; char *s = (char *)malloc(cap); int ch; while ((ch = getchar()) != EOF) { if (n + 1 >= cap) { cap *= 2; s = (char *)realloc(s, cap); } s[n++] = (char)ch; } s[n] = 0; return s; }',
            fa_splitInts: 'static IL fa_splitInts(const char *s) { IL l = fa_new(); char *e; while (1) { while (*s == \' \' || *s == \'\\t\' || *s == \'\\r\') s++; if (!*s) break; long long v = strtoll(s, &e, 10); if (e == s) { fprintf(stderr, "invalid literal for int()\\n"); exit(1); } fa_push(&l, v); s = e; } return l; }',
            fa_itoa: 'static char *fa_itoa(long long v) { char *s = (char *)malloc(32); snprintf(s, 32, "%lld", v); return s; }',
            fa_concat: 'static char *fa_concat(const char *a, const char *b) { size_t x = strlen(a), y = strlen(b); char *s = (char *)malloc(x + y + 1); memcpy(s, a, x); memcpy(s + x, b, y + 1); return s; }',
            fa_strip: 'static char *fa_strip(const char *a) { while (*a == \' \' || *a == \'\\t\' || *a == \'\\n\' || *a == \'\\r\') a++; size_t n = strlen(a); while (n && (a[n - 1] == \' \' || a[n - 1] == \'\\t\' || a[n - 1] == \'\\n\' || a[n - 1] == \'\\r\')) n--; char *s = (char *)malloc(n + 1); memcpy(s, a, n); s[n] = 0; return s; }',
            fa_find: 'static long long fa_find(const char *a, const char *b) { const char *p = strstr(a, b); return p ? (long long)(p - a) : -1; }',
            fa_fixed: 'static char *fa_fixed(double x, long long d) { char *s = (char *)malloc(400); snprintf(s, 400, "%.*f", (int)d, x); return s; }',
            fa_readFile: 'static char *fa_readFile(const char *p) { FILE *f = fopen(p, "rb"); if (!f) { fprintf(stderr, "cannot open file\\n"); exit(1); } fseek(f, 0, SEEK_END); long n = ftell(f); fseek(f, 0, SEEK_SET); char *s = (char *)malloc(n + 1); size_t r = fread(s, 1, n, f); s[r] = 0; fclose(f); return s; }'
        }
    };
    // 輔助函式的相依（先貼被依賴的）
    // ---------- C++／C#／Ruby／Perl 的補丁（2026-11-08）：目錄裡原本是 null 的格子與輔助函式。輸出器實跑過的才算數（ir_out_more.test.js） ----------
    const patchCell = (id, lang, tpl, h) => { const o = OPS[id]; if (!o) return; o.cells[lang] = tpl; if (h) o.h[lang] = h; };
    patchCell('str.split_ints', 'cpp', 'fa_splitInts($0)', ['fa_splitInts']); patchCell('str.split_ws', 'cpp', 'fa_splitWs($0)', ['fa_splitWs']); patchCell('str.strip', 'cpp', 'fa_strip($0)', ['fa_strip']); patchCell('str.upper', 'cpp', 'fa_upper($0)', ['fa_upper']);
    patchCell('dict.get_default', 'cpp', 'fa_dgetd($0, $1, $2)', ['fa_dgetd']); patchCell('dict.sorted_keys', 'cpp', 'fa_sortedKeys($0)', ['fa_sortedKeys']); patchCell('str.join_num', 'cpp', 'fa_joinNums($0, $1)', ['fa_joinNums']);
    patchCell('fmt.fixed', 'cpp', 'fa_fixed($0, $1)', ['fa_fixed']); patchCell('list.pop', 'cpp', 'fa_pop($0)', ['fa_pop']);
    HELPERS.cpp = {
        fa_readLine: 'static std::string fa_readLine() { std::string l; if (!std::getline(std::cin, l)) { std::cout.flush(); throw std::runtime_error("EOFError: EOF when reading a line"); } if (!l.empty() && l.back() == \'\\r\') l.pop_back(); return l; }',
        fa_floordiv: 'static long long fa_floordiv(long long a, long long b) { if (b == 0) throw std::runtime_error("division by zero"); long long q = a / b; if ((a % b != 0) && ((a < 0) != (b < 0))) q--; return q; }',
        fa_mod: 'static long long fa_mod(long long a, long long b) { if (b == 0) throw std::runtime_error("modulo by zero"); long long r = a % b; if (r != 0 && ((r < 0) != (b < 0))) r += b; return r; }',
        fa_splitWs: 'static std::vector<std::string> fa_splitWs(const std::string &s) { std::vector<std::string> r; std::istringstream is(s); std::string t; while (is >> t) r.push_back(t); return r; }',
        fa_splitInts: 'static std::vector<long long> fa_splitInts(const std::string &s) { std::vector<long long> r; for (const std::string &t : fa_splitWs(s)) r.push_back(std::stoll(t)); return r; }',
        fa_strip: 'static std::string fa_strip(const std::string &s) { size_t a = 0, b = s.size(); while (a < b && isspace((unsigned char)s[a])) a++; while (b > a && isspace((unsigned char)s[b - 1])) b--; return s.substr(a, b - a); }',
        fa_upper: 'static std::string fa_upper(std::string s) { for (char &c : s) c = (char)toupper((unsigned char)c); return s; }',
        fa_dgetd: 'template <class M, class K, class V> static V fa_dgetd(const M &m, const K &k, V d) { auto it = m.find(k); return it == m.end() ? d : it->second; }',
        fa_sortedKeys: 'template <class M> static std::vector<typename M::key_type> fa_sortedKeys(const M &m) { std::vector<typename M::key_type> r; for (const auto &kv : m) r.push_back(kv.first); std::sort(r.begin(), r.end()); return r; }',
        fa_joinNums: 'static std::string fa_joinNums(const std::string &sep, const std::vector<long long> &a) { std::string r; for (size_t i = 0; i < a.size(); i++) { if (i) r += sep; r += std::to_string(a[i]); } return r; }',
        fa_fixed: 'static std::string fa_fixed(double x, long long d) { char buf[512]; snprintf(buf, sizeof buf, "%.*f", (int)d, x); return std::string(buf); }',
        fa_pop: 'template <class T> static T fa_pop(std::vector<T> &a) { if (a.empty()) throw std::runtime_error("pop from empty list"); T v = a.back(); a.pop_back(); return v; }'
    };
    // C++ 第二批補丁（2026-11-10）：原本沒樣板的 19 個操作補上 18 個（json.loads 的回傳是「任意型別」，C++ 沒有對應型別，維持不支援）。實跑見 ir_cpp_ops.test.js
    [['io.read_all', 'fa_readAll()', 'fa_readAll'], ['rand.randint', 'fa_randint($0, $1)', 'fa_randint'], ['time.now_seconds', 'fa_now()', 'fa_now'], ['list.index_of', 'fa_indexOf($0, $1)', 'fa_indexOf'], ['list.slice', 'fa_lslice($0, $1, $2)', 'fa_lslice'],
        ['str.split_sep', 'fa_split($0, $1)', 'fa_split'], ['str.lower', 'fa_lower($0)', 'fa_lower'], ['str.join', 'fa_join($0, $1)', 'fa_join'], ['str.replace', 'fa_replace($0, $1, $2)', 'fa_replace'], ['str.endswith', 'fa_endswith($0, $1)', 'fa_endswith'],
        ['str.repeat', 'fa_repeat($0, $1)', 'fa_repeat'], ['str.is_digit', 'fa_isdigit($0)', 'fa_isdigit'], ['str.char_code', 'fa_ord($0)', 'fa_ord'], ['str.from_code', 'fa_chr($0)', 'fa_chr'], ['dict.keys', 'fa_keys($0)', 'fa_keys'],
        ['file.read_all', 'fa_readFile($0)', 'fa_readFile'], ['file.write_all', 'fa_writeFile($0, $1)', 'fa_writeFile'], ['json.dumps', 'fa_json($0)', 'fa_json'], ['json.loads', 'fa_jparse($0)', 'fa_jv']].forEach((x) => patchCell(x[0], 'cpp', x[1], [x[2]]));
    patchCell('conv.str', 'cpp', { any: 'fa_jv_str($0)', int: 'std::to_string($0)', '*': 'std::to_string($0)' }, []); // any 才需要 fa_jv：由 C++ 輸出器在引數型別是 any 時加上
    Object.assign(HELPERS.cpp, {
        fa_readAll: 'static std::string fa_readAll() { return std::string((std::istreambuf_iterator<char>(std::cin)), std::istreambuf_iterator<char>()); }',
        fa_randint: 'static long long fa_randint(long long a, long long b) { static std::mt19937_64 g(std::random_device{}()); if (b < a) throw std::runtime_error("empty range for randint()"); return std::uniform_int_distribution<long long>(a, b)(g); }',
        fa_now: 'static double fa_now() { return std::chrono::duration<double>(std::chrono::system_clock::now().time_since_epoch()).count(); }',
        fa_indexOf: 'template <class T> static long long fa_indexOf(const std::vector<T> &a, const T &x) { for (size_t i = 0; i < a.size(); i++) if (a[i] == x) return (long long)i; throw std::runtime_error("value is not in list"); }',
        fa_lslice: 'template <class T> static std::vector<T> fa_lslice(const std::vector<T> &a, long long i, long long j) { long long n = (long long)a.size(); if (i < 0) i = std::max(0LL, i + n); if (j < 0) j = std::max(0LL, j + n); i = std::min(i, n); j = std::min(j, n); return i >= j ? std::vector<T>() : std::vector<T>(a.begin() + i, a.begin() + j); }',
        fa_split: 'static std::vector<std::string> fa_split(const std::string &s, const std::string &sep) { if (sep.empty()) throw std::runtime_error("empty separator"); std::vector<std::string> r; size_t p = 0, q; while ((q = s.find(sep, p)) != std::string::npos) { r.push_back(s.substr(p, q - p)); p = q + sep.size(); } r.push_back(s.substr(p)); return r; }',
        fa_lower: 'static std::string fa_lower(std::string s) { for (char &c : s) c = (char)tolower((unsigned char)c); return s; }',
        fa_join: 'static std::string fa_join(const std::string &sep, const std::vector<std::string> &a) { std::string r; for (size_t i = 0; i < a.size(); i++) { if (i) r += sep; r += a[i]; } return r; }',
        fa_replace: 'static std::string fa_replace(const std::string &s, const std::string &a, const std::string &b) { std::string r; if (a.empty()) { for (char c : s) { r += b; r += c; } r += b; return r; } size_t p = 0, q; while ((q = s.find(a, p)) != std::string::npos) { r.append(s, p, q - p); r += b; p = q + a.size(); } r.append(s, p, std::string::npos); return r; }',
        fa_endswith: 'static bool fa_endswith(const std::string &s, const std::string &t) { return s.size() >= t.size() && s.compare(s.size() - t.size(), t.size(), t) == 0; }',
        fa_repeat: 'static std::string fa_repeat(const std::string &s, long long n) { std::string r; for (long long i = 0; i < n; i++) r += s; return r; }',
        fa_isdigit: 'static bool fa_isdigit(const std::string &s) { if (s.empty()) return false; for (char c : s) if (c < \'0\' || c > \'9\') return false; return true; }',
        fa_ord: 'static long long fa_ord(const std::string &s) { if (s.empty()) throw std::runtime_error("ord() expected a character"); unsigned char c = (unsigned char)s[0]; int n = c < 0x80 ? 0 : c < 0xE0 ? 1 : c < 0xF0 ? 2 : 3; long long v = n == 0 ? c : (c & (0x3F >> n)); for (int i = 1; i <= n && i < (int)s.size(); i++) v = (v << 6) | ((unsigned char)s[i] & 0x3F); return v; }',
        fa_chr: 'static std::string fa_chr(long long v) { std::string r; if (v < 0x80) r += (char)v; else if (v < 0x800) { r += (char)(0xC0 | (v >> 6)); r += (char)(0x80 | (v & 0x3F)); } else if (v < 0x10000) { r += (char)(0xE0 | (v >> 12)); r += (char)(0x80 | ((v >> 6) & 0x3F)); r += (char)(0x80 | (v & 0x3F)); } else { r += (char)(0xF0 | (v >> 18)); r += (char)(0x80 | ((v >> 12) & 0x3F)); r += (char)(0x80 | ((v >> 6) & 0x3F)); r += (char)(0x80 | (v & 0x3F)); } return r; }',
        fa_keys: 'template <class M> static std::vector<typename M::key_type> fa_keys(const M &m) { std::vector<typename M::key_type> r; for (const auto &kv : m) r.push_back(kv.first); return r; }',
        fa_readFile: 'static std::string fa_readFile(const std::string &p) { std::ifstream f(p, std::ios::binary); if (!f) throw std::runtime_error("cannot open file"); return std::string((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>()); }',
        fa_writeFile: 'static void fa_writeFile(const std::string &p, const std::string &s) { std::ofstream f(p, std::ios::binary); if (!f) throw std::runtime_error("cannot open file"); f << s; }',
        // JSON：json.loads 回傳通用值 JV（C++ 沒有「任意型別」，用 JV 這個帶標籤的值）；json.dumps 吃基本型別、vector、鍵為字串的 map、JV。執行期（剖析器、輸出器）與 json_struct_core.js 產生 struct 用的是同一份
        fa_jv: JSS.CPP_JSON_RUNTIME + '\nstatic std::string fa_jv_str(const JV &v) { switch (v.t) { case JV::STR: case JV::BIGINT: return v.s; case JV::INT: return std::to_string(v.i); case JV::FLOAT: return fa_jv_float(v.d); case JV::BOOL: return v.b ? "True" : "False"; case JV::NUL: return "None"; default: return fa_jdump(v); } }',
        fa_json: 'static std::string fa_json(const JV &v) { return fa_jdump(v); }\nstatic std::string fa_json(long long v) { return std::to_string(v); }\nstatic std::string fa_json(int v) { return std::to_string(v); }\nstatic std::string fa_json(bool v) { return v ? "true" : "false"; }\nstatic std::string fa_json(const std::string &v) { return fa_jv_quote(v); }\nstatic std::string fa_json(const char *v) { return fa_jv_quote(v); }\nstatic std::string fa_json(double v) { return fa_jv_float(v); }\n' +
            'template <class T> static std::string fa_json(const std::vector<T> &a);\ntemplate <class V> static std::string fa_json(const std::map<std::string, V> &m);\n' +
            'template <class T> static std::string fa_json(const std::vector<T> &a) { std::string r = "["; for (size_t i = 0; i < a.size(); i++) { if (i) r += ", "; r += fa_json(a[i]); } return r + "]"; }\n' +
            'template <class V> static std::string fa_json(const std::map<std::string, V> &m) { std::string r = "{"; bool f = true; for (const auto &kv : m) { if (!f) r += ", "; f = false; r += fa_jv_quote(kv.first) + ": " + fa_json(kv.second); } return r + "}"; }'
    });
    HELPERS.cs = {
        fa_floordiv: 'static long fa_floordiv(long a, long b) { if (b == 0) throw new DivideByZeroException(); long q = a / b; if ((a % b != 0) && ((a < 0) != (b < 0))) q--; return q; }',
        fa_mod: 'static long fa_mod(long a, long b) { if (b == 0) throw new DivideByZeroException(); long r = a % b; if (r != 0 && ((r < 0) != (b < 0))) r += b; return r; }'
    };
    patchCell('list.copy', 'cs', 'Enumerable.ToList($0)'); patchCell('conv.float', 'cs', { str: 'double.Parse($0)', '*': '(double)($0)' });
    patchCell('list.get', 'cs', '$0[(int)($1)]'); patchCell('list.set', 'cs', '$0[(int)($1)] = $2');
    patchCell('str.split_ws', 'cs', '$0.Split((char[])null, StringSplitOptions.RemoveEmptyEntries).ToList()');
    // Perl：串列／字典是參考；字串內插不能放任意運算式，所以 print 與 conv.str 改用括號運算式
    patchCell('io.print_line', 'pl', { bool: 'print((@0 ? "True" : "False"), "\\n")', '*': 'print(($0), "\\n")' });
    patchCell('io.read_line', 'pl', 'fa_readLine()', ['fa_readLine']);
    patchCell('str.split_ints', 'pl', "[map { int($_) } split(' ', $0)]"); patchCell('str.split_ws', 'pl', "[split(' ', $0)]");
    patchCell('dict.sorted_keys', 'pl', 'fa_sortedKeys($0)', ['fa_sortedKeys']); patchCell('conv.str', 'pl', { bool: '(($0) ? "True" : "False")', '*': '("" . ($0))' }); // 布林要寫成 True／False（Perl 的 1 與空字串不對）
    patchCell('int.floordiv', 'pl', 'fa_floordiv($0, $1)', ['fa_floordiv']); patchCell('fmt.fixed', 'pl', 'sprintf("%." . ($1) . "f", $0)');
    HELPERS.pl = {
        fa_readLine: 'sub fa_readLine { my $l = <STDIN>; die("EOFError: EOF when reading a line\\n") unless defined $l; $l =~ s/\\r?\\n$//; return $l; }',
        fa_floordiv: 'sub fa_floordiv { use integer; my ($a, $b) = @_; die("division by zero") if $b == 0; my $q = $a / $b; my $r = $a - $q * $b; $q -= 1 if $r != 0 && (($r < 0) != ($b < 0)); return $q; }',
        fa_sortedKeys: 'sub fa_sortedKeys { my ($d) = @_; my @k = keys %{$d}; my $num = !grep { $_ !~ /^-?\\d+(?:\\.\\d+)?$/ } @k; return [$num ? sort { $a <=> $b } @k : sort @k]; }'
    };
    patchCell('conv.bool', 'rb', { int: '(@0 != 0)', str: '(!@0.empty?)', list: '(!@0.empty?)', '*': '(!!@0)' }); patchCell('conv.bool', 'pl', '(($0) ? 1 : 0)');
    HELPERS.rb = {};
    // ---------- 溢位檢查模式（prepare 選項 overflow:'check'）：整數 + - * ** 超出目標語言的整數範圍就明確失敗，不悄悄環繞／失精度 ----------
    // Python／Ruby 本來就是任意長度整數，樣板就是原運算；Perl 預設超過 64 位元會悄悄變浮點，所以也要檢查。
    const OVF_SEM = '純函式；與 Python 不同處：結果超出目標語言整數範圍時丟錯（overflow），不環繞';
    const OVF_PIT = ['Python 的 int 沒有上限；Java／C／C++／C# 為 64 位元（無檢查時環繞）、JavaScript 為 2^53 以內精確、Perl 超過 64 位元悄悄變浮點 → 檢查模式改成明確失敗，需要大整數結果的程式請改用支援大整數的語言（Python／Ruby）或另外處理'];
    [['cadd', '+', 'add', 'addExact'], ['csub', '-', 'sub', 'subtractExact'], ['cmul', '*', 'mul', 'multiplyExact']].forEach((x) => {
        O('int.' + x[0], ['int', 'int'], 'int', OVF_SEM, ['$0 ' + x[1] + ' $1', 'fa_' + x[0] + '($0, $1)', 'Math.' + x[3] + '($0, $1)', 'fa_' + x[0] + '($0, $1)', 'fa_' + x[0] + '($0, $1)', 'checked($0 ' + x[1] + ' $1)', '$0 ' + x[1] + ' $1', 'fa_' + x[0] + '($0, $1)'],
            { h: { nodejs: ['fa_' + x[0]], c: ['fa_' + x[0]], cpp: ['fa_' + x[0]], pl: ['fa_' + x[0]] }, pit: OVF_PIT });
        HELPERS.nodejs['fa_' + x[0]] = 'function fa_' + x[0] + '(a, b) { const r = a ' + x[1] + ' b; if (!Number.isSafeInteger(r)) throw new Error("integer overflow (beyond 2^53)"); return r; }';
        HELPERS.c['fa_' + x[0]] = 'static long long fa_' + x[0] + '(long long a, long long b) { long long r; if (__builtin_' + x[2] + '_overflow(a, b, &r)) { fprintf(stderr, "integer overflow\\n"); exit(1); } return r; }';
        HELPERS.cpp['fa_' + x[0]] = 'static long long fa_' + x[0] + '(long long a, long long b) { long long r; if (__builtin_' + x[2] + '_overflow(a, b, &r)) throw std::overflow_error("integer overflow"); return r; }';
        HELPERS.pl['fa_' + x[0]] = 'sub fa_' + x[0] + ' { my ($a, $b) = @_; my $r = $a ' + x[1] + ' $b; die("integer overflow\\n") if $r != int($r) || abs($r) >= 9.2233720368547758e18; return $r; }';
    });
    O('int.cpow', ['int', 'int'], 'int', OVF_SEM + '；負指數 Python 會變浮點', ['$0 ** $1', 'fa_cpow($0, $1)', 'fa_cpow($0, $1)', 'fa_cpow($0, $1)', 'fa_cpow($0, $1)', 'fa_cpow($0, $1)', '$0 ** $1', 'fa_cpow($0, $1)'],
        { h: { nodejs: ['fa_cpow'], java: ['fa_cpow'], c: ['fa_cpow'], cpp: ['fa_cpow'], cs: ['fa_cpow'], pl: ['fa_cpow'] }, pit: OVF_PIT });
    HELPERS.nodejs.fa_cpow = 'function fa_cpow(b, e) { let r = 1; for (let i = 0; i < e; i++) { r *= b; if (!Number.isSafeInteger(r)) throw new Error("integer overflow (beyond 2^53)"); } return r; }';
    HELPERS.java.fa_cpow = 'static long fa_cpow(long b, long e) { long r = 1; for (long i = 0; i < e; i++) r = Math.multiplyExact(r, b); return r; }';
    HELPERS.c.fa_cpow = 'static long long fa_cpow(long long b, long long e) { long long r = 1; for (long long i = 0; i < e; i++) { if (__builtin_mul_overflow(r, b, &r)) { fprintf(stderr, "integer overflow\\n"); exit(1); } } return r; }';
    HELPERS.cpp.fa_cpow = 'static long long fa_cpow(long long b, long long e) { long long r = 1; for (long long i = 0; i < e; i++) { if (__builtin_mul_overflow(r, b, &r)) throw std::overflow_error("integer overflow"); } return r; }';
    HELPERS.cs.fa_cpow = 'static long fa_cpow(long b, long e) { long r = 1; for (long i = 0; i < e; i++) r = checked(r * b); return r; }';
    HELPERS.pl.fa_cpow = 'sub fa_cpow { my ($b, $e) = @_; my $r = 1; for (my $i = 0; $i < $e; $i++) { $r *= $b; die("integer overflow\\n") if $r != int($r) || abs($r) >= 9.2233720368547758e18; } return $r; }';
    const HDEPS = { c: { fa_new: ['fa_list'], fa_push: ['fa_list'], fa_pop: ['fa_list'], fa_filled: ['fa_new', 'fa_push'], fa_list_copy: ['fa_new', 'fa_push'], fa_list_sum: ['fa_list'], fa_list_min: ['fa_list'], fa_list_max: ['fa_list'], fa_list_contains: ['fa_list'], fa_list_reverse: ['fa_list'], fa_sorted: ['fa_list_copy'], fa_sort: ['fa_list'], fa_joinNums: ['fa_list'], fa_splitInts: ['fa_new', 'fa_push'] }, java: { fa_splitInts: ['fa_splitWs'] }, nodejs: { fa_splitInts: ['fa_parseInt'] }, cpp: { fa_splitInts: ['fa_splitWs'], fa_json: ['fa_jv'] } };

    // ---------- 查表 ----------
    const has = (id) => !!OPS[id];
    const get = (id) => OPS[id] || null;
    const ids = () => Object.keys(OPS);
    const baseOf = (ty) => (ty && ty.t) || 'unknown';
    function pick(cell, argTys) {
        if (cell == null || typeof cell === 'string') return cell;
        const b = baseOf(argTys && argTys[0]); if (cell[b] !== undefined) return cell[b];
        if (b === 'unknown' || b === 'any') { return cell['*'] !== undefined ? cell['*'] : null; }
        return cell['*'] !== undefined ? cell['*'] : null;
    }
    // 回傳型別：依引數型別代入
    function retType(op, argTys) {
        const o = OPS[op]; if (!o) return IR.T.unknown; const r = o.r; const a0 = (argTys && argTys[0]) || IR.T.unknown;
        if (r === '$j') return (argTys || []).reduce((acc, t, i) => (i === 0 ? t : IR.tyJoin(acc, t)), IR.T.unknown);
        if (/\$/.test(r)) {
            const elem = (a0.a && a0.a[0]) || (a0.t === 'str' ? IR.T.str : IR.T.unknown);
            const tys = { e0: elem, k0: (a0.t === 'dict' && a0.a[0]) || IR.T.unknown, v0: (a0.t === 'dict' && a0.a[1]) || IR.T.unknown, 0: a0, 1: (argTys && argTys[1]) || IR.T.unknown };
            const sub = (s) => s.replace(/\$(e0|k0|v0|0|1)/g, (m, k) => '@@' + k + '@@'); const s = sub(r);
            const m = /^@@(e0|k0|v0|0|1)@@$/.exec(s); if (m) return tys[m[1]];
            const m2 = /^(list|set)<@@(e0|k0|v0|0|1)@@>$/.exec(s); if (m2) return { t: m2[1], a: [tys[m2[2]]] };
            return IR.tyParse(r.replace(/\$\w+/g, 'unknown'));
        }
        return IR.tyParse(r);
    }
    // 展開樣板。args：[{raw, atom}]。回傳 {code, helpers, needs, missing}
    // 5th argument: the index is known to be in range, so the plain form is written even in checked mode.
    let checking = false; const checked = (on, fn) => { const was = checking; checking = on; try { return fn(); } finally { checking = was; } };
    // Text that may hold characters outside ASCII (C++, which counts bytes) or outside the BMP (JavaScript, Java, C#, which count halves):
    // the operations that count or take by position go through helpers that count characters, as Python does.
    let widening = false; const wide = (on, fn) => { const was = widening; widening = on; try { return fn(); } finally { widening = was; } };
    function render(op, lang, args, argTys, inRange) {
        const o = OPS[op]; const L = LANG_OF[lang] || lang; if (!o) return { code: null, missing: '不認得的操作 ' + op };
        // (what may be a list, a string or an object at run time is left to the language's own access)
        const strict = checking && !inRange && !(argTys && argTys[0] && argTys[0].t === 'any') && !(op === 'conv.float' && !(argTys && argTys[0] && argTys[0].t === 'str')) && CHECKED[L] && CHECKED[L][op];
        // index() of a text has a helper of its own in JavaScript and Java: read back, a bare indexOf is find()
        const over = (widening || (checking && op === 'list.index_of' && (L === 'nodejs' || L === 'java'))) && argTys && argTys[0] && argTys[0].t === 'str' && WIDE[L] && WIDE[L][op];
        if (over) return { code: over[0].replace(/\$(\d)/g, (m, n) => (args[+n] ? args[+n].raw : m)), helpers: [over[1]], needs: [] };
        // a value whose type is only known when it runs (what json.loads gives), and JSON text as Python writes it
        const late = checking && ((argTys && argTys[0] && argTys[0].t === 'any' && ANY[L] && ANY[L][op]) || (JSON_AS_PYTHON[L] && JSON_AS_PYTHON[L][op]));
        if (late) return { code: late[0].replace(/\$(\d)/g, (m, n) => (args[+n] ? args[+n].raw : m)), helpers: [late[1]], needs: [] };
        // C# orders text by the rules of the machine's culture unless it is told to compare characters
        const first = argTys && argTys[0], held = first && first.a && first.a[0] && first.a[0].t;
        if (checking && L === 'cs' && held === 'str' && ORDINAL[op]) return { code: ORDINAL[op].replace(/\$(\d)/g, (m, n) => (args[+n] ? args[+n].atom : m)), helpers: [], needs: [] };
        const cell = pick(strict ? strict[0] : o.cells[L], argTys || []); if (cell == null) return { code: null, missing: op + ' 在 ' + lang + ' 沒有精準對應' + (argTys && argTys[0] ? '（引數型別 ' + IR.tyStr(argTys[0]) + '）' : '') };
        const code = cell.replace(/([$@])(\d|\*)/g, (m, sig, n, at) => { if (n === '*') return args.slice(1).map((a) => a.raw).join(', '); const a = args[+n]; if (!a) return m; return sig === '@' || !alone(cell, at, at + m.length) ? a.atom : a.raw; });
        return { code, helpers: strict ? strict.slice(1) : (o.h[L] || []).filter((h) => !/^fa_(float|str_float|lmin|lmax|some)$/.test(h) || cell.includes(h)), needs: (o.need[L] || []).slice() };
    }
    // Is the slot a whole argument or element (between brackets, commas, or the ends), not an operand of an operator or a method?
    function alone(cell, from, to) {
        const before = cell.slice(0, from).replace(/\s+$/, ''), after = cell.slice(to).replace(/^\s+/, '');
        return (!before || /([([{,;:?]|(^|[^=!<>+\-*\/%&|^])=)$/.test(before)) && (!after || /^[)\]},;:?]/.test(after));
    }
    // 一段運算式文字是不是「原子」（可直接當接收者／運算元，不必再加括號）：最外層（括號外、引號外）沒有空白，且不以一元運算子開頭
    function atomic(s) {
        // (a cast binds less tightly than a method call on what follows it)
        s = String(s); if (/^[-+!~*&]/.test(s) || /^\((long|int|double|float|long long|bool|boolean|char|size_t)\)/.test(s)) return false; let depth = 0, q = null;
        for (let i = 0; i < s.length; i++) {
            const ch = s[i];
            if (q) { if (ch === '\\') i++; else if (ch === q) q = null; continue; }
            if (ch === '"' || ch === "'" || ch === '`') { q = ch; continue; }
            if ('([{'.indexOf(ch) >= 0) depth++; else if (')]}'.indexOf(ch) >= 0) depth--; else if (depth === 0 && /\s/.test(ch)) return false;
        }
        return true;
    }
    // 展開輔助函式相依；回傳依序要貼的程式
    function helperSource(lang, idsUsed) {
        const L = LANG_OF[lang] || lang, tbl = HELPERS[L] || {}, deps = (HDEPS[L] || {}), seen = [], out = [];
        const add = (id) => { if (seen.indexOf(id) >= 0) return; seen.push(id); (deps[id] || []).forEach(add); if (tbl[id] != null) out.push(tbl[id]); };
        idsUsed.forEach(add); return out;
    }
    // 該語言的覆蓋：沒有精準對應的操作清單
    function coverage() { const out = {}; LANGS.forEach((l) => { const n = ids().filter((id) => { const c = OPS[id].cells[l]; return c != null && !(typeof c === 'object' && Object.keys(c).every((k) => c[k] == null)); }).length; out[l] = { mapped: n, total: ids().length }; }); return out; }

    // ---------- Python 原始碼的辨識表（Python「進」模組用）：慣用寫法 → 操作 id ----------
    const PY = {
        func: { len: 'coll.len', int: 'conv.int', float: 'conv.float', str: 'conv.str', bool: 'conv.bool', abs: 'num.abs', sum: 'list.sum', round: 'num.round', chr: 'str.from_code', ord: 'str.char_code', input: 'io.read_line' },
        func2: { min: 'num.min', max: 'num.max', pow: 'int.pow' },        // 兩個引數時
        func1: { min: 'list.min', max: 'list.max', sorted: 'list.sorted' },  // 一個引數時
        method: { append: 'list.append', pop: 'list.pop', insert: 'list.insert', reverse: 'list.reverse', index: 'list.index_of', copy: 'list.copy', strip: 'str.strip', upper: 'str.upper', lower: 'str.lower', replace: 'str.replace', startswith: 'str.startswith', endswith: 'str.endswith', find: 'str.find', keys: 'dict.keys', add: 'set.add', isdigit: 'str.is_digit' },
        module: { 'math.sqrt': 'math.sqrt', 'math.floor': 'math.floor', 'math.ceil': 'math.ceil', 'math.gcd': 'math.gcd', 'random.randint': 'rand.randint', 'time.time': 'time.now_seconds', 'json.dumps': 'json.dumps', 'json.loads': 'json.loads', 'sys.stdin.read': 'io.read_all' }
    };

    // Helpers that a template names for a language without one (the output did not compile).
    HELPERS.cpp.fa_ipow = HELPERS.c.fa_ipow;
    HELPERS.cpp.fa_sorted = 'template <class C> static C fa_sorted(C c) { std::sort(c.begin(), c.end()); return c; }';
    (HELPERS.cs = HELPERS.cs || {}).fa_pop = 'static T fa_pop<T>(List<T> a) { T v = a[a.Count - 1]; a.RemoveAt(a.Count - 1); return v; }';
    (HELPERS.pl = HELPERS.pl || {}).fa_gcd = 'sub fa_gcd { my ($m, $n) = (abs $_[0], abs $_[1]); ($m, $n) = ($n, $m % $n) while $n; return $m; }';
    [['int.pow', 'cpp', 'fa_ipow'], ['list.sorted', 'cpp', 'fa_sorted'], ['list.pop', 'cs', 'fa_pop'], ['math.gcd', 'pl', 'fa_gcd']].forEach(([op, L, h]) => { OPS[op].h[L] = [h]; });
    // C++／C#／Java layers for what those languages lack (kept apart from the other languages' cells).
    patchCell('conv.str', 'cpp', { any: 'fa_jv_str($0)', str: '$0', bool: '($0 ? std::string("True") : std::string("False"))', float: 'fa_str_float($0)', int: 'std::to_string($0)', '*': 'std::to_string($0)' }, ['fa_str_float']);
    patchCell('str.split_sep', 'cs', '$0.Split($1).ToList()');
    HELPERS.cpp.fa_str_float = 'static std::string fa_str_float(double x) { char b[64]; if (!std::isfinite(x)) return std::isnan(x) ? "nan" : x < 0 ? "-inf" : "inf"; int p = 0; for (; p < 17; p++) { snprintf(b, sizeof b, "%.*e", p, x); if (std::strtod(b, nullptr) == x) break; } int e = std::atoi(std::strchr(b, \'e\') + 1); if (e >= -4 && e < 16) snprintf(b, sizeof b, "%.*f", p - e > 1 ? p - e : 1, x); return b; }';
    // A dictionary that keeps insertion order (std::map sorts by key). A deque, so that a reference to a value survives a later insertion.
    HELPERS.cpp.fa_dict = [
        '#include <deque>',
        '// dictionary in insertion order, as in the source language',
        'template <class K, class V> struct fa_dict {',
        '    typedef K key_type;',
        '    typedef std::deque<std::pair<K, V>> items_t;',
        '    items_t items; std::map<K, size_t> where;',
        '    fa_dict() {}',
        '    fa_dict(std::initializer_list<std::pair<K, V>> l) { for (const auto &p : l) (*this)[p.first] = p.second; }',
        '    V &operator[](const K &k) { auto it = where.find(k); if (it != where.end()) return items[it->second].second; where[k] = items.size(); items.push_back(std::make_pair(k, V())); return items.back().second; }',
        '    V &at(const K &k) { return items[where.at(k)].second; }',
        '    const V &at(const K &k) const { return items[where.at(k)].second; }',
        '    size_t count(const K &k) const { return where.count(k); }',
        '    size_t size() const { return items.size(); }',
        '    typename items_t::const_iterator begin() const { return items.begin(); }',
        '    typename items_t::const_iterator end() const { return items.end(); }',
        '    typename items_t::const_iterator find(const K &k) const { auto it = where.find(k); return it == where.end() ? items.end() : items.begin() + it->second; }',
        '    void erase(const K &k) { auto it = where.find(k); if (it == where.end()) return; size_t i = it->second; where.erase(it); items.erase(items.begin() + i); for (auto &w : where) if (w.second > i) w.second--; }',
        '    bool operator==(const fa_dict &o) const { if (size() != o.size()) return false; for (const auto &p : items) { auto it = o.find(p.first); if (it == o.end() || !(it->second == p.second)) return false; } return true; }',
        '    bool operator!=(const fa_dict &o) const { return !(*this == o); }',
        '};'
    ].join('\n');
    HELPERS.cpp.fa_json_dict = 'template <class V> static std::string fa_json(const fa_dict<std::string, V> &m) { std::string r = "{"; bool f = true; for (const auto &kv : m) { if (!f) r += ", "; f = false; r += fa_jv_quote(kv.first) + ": " + fa_json(kv.second); } return r + "}"; }';
    // C#: Dictionary reuses the place of a removed key, so a program that removes and walks gets this one.
    HELPERS.cs.fa_dict = 'class fa_dict<K, V> : System.Collections.IEnumerable { Dictionary<K, V> map = new Dictionary<K, V>(); List<K> order = new List<K>(); public void Add(K k, V v) { map.Add(k, v); order.Add(k); } public V this[K k] { get { return map[k]; } set { if (!map.ContainsKey(k)) order.Add(k); map[k] = value; } } public bool ContainsKey(K k) { return map.ContainsKey(k); } public bool Remove(K k) { if (!map.Remove(k)) return false; order.Remove(k); return true; } public int Count { get { return map.Count; } } public List<K> Keys { get { return new List<K>(order); } } public V GetValueOrDefault(K k, V other) { V v; return map.TryGetValue(k, out v) ? v : other; } public System.Collections.IEnumerator GetEnumerator() { return order.GetEnumerator(); } }';
    HELPERS.java.fa_dictOf = '@SuppressWarnings("unchecked") static <K, V> Map<K, V> fa_dictOf(Object... kv) { Map<K, V> m = new LinkedHashMap<>(); for (int i = 0; i < kv.length; i += 2) m.put((K) kv[i], (V) kv[i + 1]); return m; }';
    // JavaScript, Ruby and Perl: functions for what the language lacks or does differently from Python (the writers pick them by element type).
    Object.assign(HELPERS.nodejs, {
        fa_cmp: 'function fa_cmp(a, b) { if (Array.isArray(a) && Array.isArray(b)) { for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = fa_cmp(a[i], b[i]); if (c) return c; } return a.length - b.length; } return a < b ? -1 : a > b ? 1 : 0; }',
        fa_lmin: 'function fa_lmin(a) { const v = [...a]; if (!v.length) throw new Error("min() of an empty list"); return v.reduce((m, x) => (fa_cmp(x, m) < 0 ? x : m)); }',
        fa_lmax: 'function fa_lmax(a) { const v = [...a]; if (!v.length) throw new Error("max() of an empty list"); return v.reduce((m, x) => (fa_cmp(x, m) > 0 ? x : m)); }'
    });
    (HDEPS.nodejs = HDEPS.nodejs || {}).fa_lmin = ['fa_cmp']; HDEPS.nodejs.fa_lmax = ['fa_cmp'];
    Object.assign(HELPERS.rb, { fa_split: 'def fa_split(s, sep)\n    s.empty? ? [""] : s.split(sep == " " ? / / : sep, -1)\nend' });
    patchCell('str.split_sep', 'rb', 'fa_split($0, $1)', ['fa_split']); patchCell('coll.len', 'rb', { set: '@0.size', '*': '@0.length' });
    Object.assign(HELPERS.pl, {
        fa_split: 'sub fa_split { my ($s, $sep) = @_; die("empty separator") if $sep eq ""; return [""] if $s eq ""; return [split(quotemeta($sep), $s, -1)]; }',
        fa_indexOf: 'sub fa_indexOf { my ($l, $x) = @_; if (!ref($l)) { my $at = index($l, $x); die("substring not found\\n") if $at < 0; return $at; } for my $i (0 .. $#{$l}) { return $i if $l->[$i] eq $x; } die("value is not in list\\n"); }',
        fa_endswith: 'sub fa_endswith { my ($s, $t) = @_; return length($s) >= length($t) && substr($s, length($s) - length($t)) eq $t; }',
        fa_sortList: 'sub fa_sortList { my ($l) = @_; my $num = !grep { $_ !~ /^-?\\d+(?:\\.\\d+)?$/ } @{$l}; return [$num ? sort { $a <=> $b } @{$l} : sort @{$l}]; }',
        // Perl's hashes have no order; this one keeps the order the keys were put in, as Python's dict does.
        fa_odict: 'package FaODict {\n    sub TIEHASH { return bless { v => {}, k => [], at => 0 }, shift }\n    sub STORE { my ($s, $k, $v) = @_; push @{$s->{k}}, $k unless exists $s->{v}{$k}; $s->{v}{$k} = $v; }\n    sub FETCH { return $_[0]{v}{$_[1]} }\n    sub EXISTS { return exists $_[0]{v}{$_[1]} }\n    sub DELETE { my ($s, $k) = @_; return undef unless exists $s->{v}{$k}; @{$s->{k}} = grep { $_ ne $k } @{$s->{k}}; return delete $s->{v}{$k}; }\n    sub CLEAR { $_[0]{v} = {}; $_[0]{k} = []; }\n    sub FIRSTKEY { $_[0]{at} = 0; return $_[0]{k}[0] }\n    sub NEXTKEY { return $_[0]{k}[++$_[0]{at}] }\n    sub SCALAR { return scalar @{$_[0]{k}} }\n}\nsub fa_odict { my %h; tie %h, "FaODict"; while (@_) { my $k = shift; $h{$k} = shift; } return \\%h; }'
    });
    patchCell('str.split_sep', 'pl', 'fa_split($0, $1)', ['fa_split']); patchCell('dict.keys', 'pl', '[keys %{$0}]'); patchCell('list.sorted', 'pl', '[sort { $a <=> $b } @{$0}]');
    patchCell('list.index_of', 'pl', 'fa_indexOf($0, $1)', ['fa_indexOf']); patchCell('str.endswith', 'pl', 'fa_endswith($0, $1)', ['fa_endswith']);
    patchCell('coll.contains', 'pl', { dict: 'exists $0->{$1}', set: 'exists $0->{$1}', str: '(index($0, $1) >= 0)', '*': 'scalar(grep { $_ == $1 } @{$0})' });
    patchCell('coll.len', 'pl', { list: 'scalar(@{$0})', dict: 'scalar(keys %{$0})', set: 'scalar(keys %{$0})', '*': 'length($0)' });

    // ---------- sets: removing, and True/False in Ruby ----------
    HELPERS.nodejs.fa_sremove = 'function fa_sremove(s, x) { if (!s.delete(x)) throw new Error("KeyError: " + x); }';
    HELPERS.java.fa_sremove = 'static <T> void fa_sremove(Set<T> s, T x) { if (!s.remove(x)) throw new RuntimeException("KeyError: " + x); }';
    HELPERS.cpp.fa_sremove = 'template <class T> static void fa_sremove(std::set<T> &s, const T &x) { if (!s.erase(x)) { std::cout.flush(); std::cerr << "KeyError: " << x << "\\n"; std::exit(1); } }';
    HELPERS.cs.fa_sremove = 'static void fa_sremove<T>(HashSet<T> s, T x) { if (!s.Remove(x)) throw new Exception("KeyError: " + x); }';
    HELPERS.rb.fa_sremove = 'def fa_sremove(s, x)\n    raise KeyError, x.to_s unless s.delete?(x)\nend';
    HELPERS.pl.fa_sremove = 'sub fa_sremove { my ($s, $x) = @_; die("KeyError: $x\\n") unless exists $s->{$x}; delete $s->{$x}; return; }';
    patchCell('conv.str', 'rb', { bool: '(@0 ? "True" : "False")', '*': '$0.to_s' });
    // ---------- A float prints as Python prints it (shortest digits, always .0 or an exponent); min()/max() of nothing raises ----------
    const floatCell = (id, lang, tpl) => { const o = OPS[id], c = o.cells[lang]; o.cells[lang] = Object.assign({}, typeof c === 'string' ? { '*': c } : c, { float: tpl }); };
    floatCell('conv.str', 'nodejs', 'fa_float($0)'); floatCell('io.print_line', 'nodejs', 'console.log(fa_float($0))');
    floatCell('conv.str', 'rb', 'fa_float($0)'); floatCell('io.print_line', 'rb', 'puts(fa_float($0))');
    floatCell('conv.str', 'pl', 'fa_float($0)'); floatCell('io.print_line', 'pl', 'print(fa_float($0), "\\n")');
    floatCell('conv.str', 'java', 'fa_float($0)'); floatCell('io.print_line', 'java', 'System.out.println(fa_float($0))');
    floatCell('conv.str', 'cs', 'fa_float($0)'); floatCell('io.print_line', 'cs', 'Console.WriteLine(fa_float($0))');
    floatCell('conv.str', 'cpp', 'fa_str_float($0)'); floatCell('io.print_line', 'cpp', 'std::cout << fa_str_float($0) << "\\n"');
    (HDEPS.cpp = HDEPS.cpp || {});
    HELPERS.nodejs.fa_float = 'function fa_float(x) { if (!Number.isFinite(x)) return Number.isNaN(x) ? "nan" : x < 0 ? "-inf" : "inf"; const [m, e] = x.toExponential().split("e"); const k = Number(e); if (k >= -4 && k < 16) { if (Object.is(x, -0)) return "-0.0"; const s = String(x); return s.includes(".") ? s : s + ".0"; } return m + "e" + (k < 0 ? "-" : "+") + String(Math.abs(k)).padStart(2, "0"); }';
    HELPERS.rb.fa_float = 'def fa_float(x)\n  return x.to_s unless x.is_a?(Float)\n  return "nan" if x.nan?\n  return (x < 0 ? "-inf" : "inf") if x.infinite?\n  x.to_s.sub(/\\.0e/, "e")\nend';
    HELPERS.pl.fa_float = 'sub fa_float { my ($x) = @_; return "nan" if $x != $x; return $x < 0 ? "-inf" : "inf" if abs($x) == 9**9**9; my $s; for my $p (0 .. 16) { $s = sprintf("%.*e", $p, $x); last if $s == $x; } my ($m, $e) = split(/e/, $s); $e += 0; return $s if $e < -4 || $e >= 16; my $n = () = $m =~ /\\d/g; my $d = $n - 1 - $e; return sprintf("%.*f", $d > 1 ? $d : 1, $x); }';
    // digits d (no trailing zeros) and exponent e laid out as Python does; the same in Java and C#
    const layout = (len, sub, zeros) => 'if (e >= -4 && e < 16) { if (e < 0) return sign + "0." + ' + zeros('-e - 1') + ' + d; if (' + len('d') + ' <= e + 1) return sign + d + ' + zeros('e + 1 - ' + len('d')) + ' + ".0"; return sign + ' + sub('0', 'e + 1') + ' + "." + d.' + (len('d') === 'd.length()' ? 'substring' : 'Substring') + '(e + 1); } return sign + ' + sub('0', '1') + ' + (' + len('d') + ' > 1 ? "." + d.' + (len('d') === 'd.length()' ? 'substring' : 'Substring') + '(1) : "") + "e" + (e < 0 ? "-" : "+") + (Math.' + (len('d') === 'd.length()' ? 'abs' : 'Abs') + '(e) < 10 ? "0" : "") + Math.' + (len('d') === 'd.length()' ? 'abs' : 'Abs') + '(e); }';
    HELPERS.java.fa_float = 'static String fa_float(double x) { if (Double.isNaN(x)) return "nan"; if (Double.isInfinite(x)) return x < 0 ? "-inf" : "inf"; java.math.BigDecimal b = new java.math.BigDecimal(x), r = b; for (int p = 1; p <= 17; p++) { r = b.round(new java.math.MathContext(p)); if (r.doubleValue() == x) break; } r = r.stripTrailingZeros(); String d = r.unscaledValue().abs().toString(); int e = x == 0 ? 0 : d.length() - 1 - r.scale(); String sign = Double.doubleToRawLongBits(x) < 0 ? "-" : ""; ' + layout((v) => v + '.length()', (a, b) => 'd.substring(' + a + ', ' + b + ')', (n) => 'String.join("", Collections.nCopies(' + n + ', "0"))');
    HELPERS.cs.fa_float = 'static string fa_float(double x) { if (double.IsNaN(x)) return "nan"; if (double.IsInfinity(x)) return x < 0 ? "-inf" : "inf"; var c = System.Globalization.CultureInfo.InvariantCulture; string s = ""; for (int p = 0; p < 17; p++) { s = x.ToString("E" + p, c); if (double.Parse(s, c) == x) break; } int at = s.IndexOf(\'E\'); string d = s.Substring(0, at).Replace("-", "").Replace(".", "").TrimEnd(\'0\'); if (d == "") d = "0"; int e = int.Parse(s.Substring(at + 1), c); string sign = BitConverter.DoubleToInt64Bits(x) < 0 ? "-" : ""; ' + layout((v) => v + '.Length', (a, b) => 'd.Substring(' + a + ', ' + b + ' - ' + a + ')', (n) => 'new string(\'0\', ' + n + ')');
    patchCell('list.min', 'rb', 'fa_lmin($0)'); patchCell('list.max', 'rb', 'fa_lmax($0)');
    HELPERS.rb.fa_lmin = 'def fa_lmin(a)\n  a = a.keys if a.is_a?(Hash)\n  raise "min() of an empty sequence" if a.count == 0\n  a.min\nend';
    HELPERS.rb.fa_lmax = 'def fa_lmax(a)\n  a = a.keys if a.is_a?(Hash)\n  raise "max() of an empty sequence" if a.count == 0\n  a.max\nend';
    patchCell('list.min', 'pl', 'List::Util::min(fa_some(@{$0}))'); patchCell('list.max', 'pl', 'List::Util::max(fa_some(@{$0}))');
    HELPERS.pl.fa_some = 'sub fa_some { die("min() or max() of an empty sequence\\n") unless @_; return @_; }';
    patchCell('list.min', 'cpp', 'fa_lmin($0)'); patchCell('list.max', 'cpp', 'fa_lmax($0)');
    patchCell('list.min', 'cs', 'fa_lmin($0)'); patchCell('list.max', 'cs', 'fa_lmax($0)');
    ['min', 'max'].forEach((w) => {
        const op = w === 'min' ? '<' : '>';
        HELPERS.cpp['fa_l' + w] = 'template <class C> static typename C::value_type fa_l' + w + '(const C &a) { if (a.begin() == a.end()) { std::cout.flush(); throw std::runtime_error("' + w + '() of an empty sequence"); } return *std::' + w + '_element(a.begin(), a.end()); }';
        // text is compared by its characters, not by the culture of the machine
        HELPERS.cs['fa_l' + w] = 'static T fa_l' + w + '<T>(IEnumerable<T> a) { T m = default(T); bool any = false; foreach (T x in a) { if (!any || (typeof(T) == typeof(string) ? string.CompareOrdinal((string)(object)x, (string)(object)m) : Comparer<T>.Default.Compare(x, m)) ' + op + ' 0) m = x; any = true; } if (!any) throw new InvalidOperationException("' + w + '() of an empty sequence"); return m; }';
    });

    // ---------- Python source: an element or key that is not there fails, as it does in Python (render() in checked mode) ----------
    // op -> [template, helpers...]. Negative positions count from the end, as in Python. The readers take these helpers back (ir_prep_core).
    const CHECKED = {
        nodejs: { 'list.get': ['fa_at($0, $1)', 'fa_at'], 'list.set': ['fa_set($0, $1, $2)', 'fa_set'], 'str.char_at': ['fa_at($0, $1)', 'fa_at'], 'dict.delete': ['fa_ddel($0, $1)', 'fa_ddel'], 'list.index_of': ['fa_indexOf($0, $1)', 'fa_indexOf'] },
        cpp: { 'list.get': ['fa_at($0, $1)', 'fa_at'], 'list.set': ['fa_at($0, $1) = $2', 'fa_at'], 'str.char_at': ['std::string(1, fa_at($0, $1))', 'fa_at'], 'dict.delete': ['fa_ddel($0, $1)', 'fa_ddel'] },
        rb: { 'list.get': ['@0.fetch($1)'], 'list.set': ['fa_set($0, $1, $2)', 'fa_set'], 'str.char_at': ['fa_at($0, $1)', 'fa_at'], 'dict.delete': ['fa_ddel($0, $1)', 'fa_ddel'], 'list.index_of': ['fa_indexOf($0, $1)', 'fa_indexOf'], 'list.pop': ['fa_pop($0)', 'fa_pop'] },
        pl: { 'list.get': ['fa_get($0, $1)', 'fa_get'], 'list.set': ['fa_set($0, $1, $2)', 'fa_set'], 'str.char_at': ['fa_at($0, $1)', 'fa_at'], 'dict.get': ['fa_dget($0, $1)', 'fa_dget'], 'dict.delete': ['fa_ddel($0, $1)', 'fa_ddel'], 'list.pop': ['fa_pop($0)', 'fa_pop'] },
        java: { 'dict.delete': ['fa_ddel($0, $1)', 'fa_ddel'], 'list.index_of': ['fa_indexOf($0, $1)', 'fa_indexOf'] },
        cs: { 'io.read_line': ['fa_readLine()', 'fa_readLine'], 'dict.delete': ['fa_ddel(@0.Remove($1))', 'fa_ddel'], 'list.index_of': ['fa_indexOf($0, $1)', 'fa_indexOf'] }
    };
    Object.assign(HELPERS.nodejs, {
        fa_ix: 'function fa_ix(a, i) { const k = i < 0 ? i + a.length : i; if (!(k >= 0 && k < a.length)) throw new Error("IndexError: index out of range"); return k; }',
        fa_at: 'function fa_at(a, i) { return a[fa_ix(a, i)]; }',
        fa_set: 'function fa_set(a, i, v) { a[fa_ix(a, i)] = v; }',
        fa_ddel: 'function fa_ddel(m, k) { if (!m.delete(k)) throw new Error("KeyError: " + k); }',
        fa_indexOf: 'function fa_indexOf(a, x) { const i = a.indexOf(x); if (i < 0) throw new Error("ValueError: value is not in list"); return i; }'
    });
    (HDEPS.nodejs = HDEPS.nodejs || {}).fa_at = ['fa_ix']; HDEPS.nodejs.fa_set = ['fa_ix'];
    Object.assign(HELPERS.cpp, {
        fa_at: 'template <class C> static auto fa_at(C &&a, long long i) -> decltype(a[0]) { long long n = (long long)a.size(); if (i < 0) i += n; if (i < 0 || i >= n) throw std::out_of_range("IndexError: index out of range"); return a[i]; }',
        fa_ddel: 'template <class M, class K> static void fa_ddel(M &m, const K &k) { if (!m.count(k)) throw std::out_of_range("KeyError"); m.erase(k); }'
    });
    HELPERS.cpp.fa_indexOf += '\nstatic long long fa_indexOf(const std::string &a, const std::string &x) { size_t i = a.find(x); if (i == std::string::npos) throw std::runtime_error("substring not found"); return (long long)i; }';
    Object.assign(HELPERS.rb, {
        fa_at: 'def fa_at(s, i)\n    raise IndexError, "index out of range" if i >= s.length || i < -s.length\n    s[i]\nend',
        fa_set: 'def fa_set(a, i, v)\n    raise IndexError, "list assignment index out of range" if i >= a.size || i < -a.size\n    a[i] = v\nend',
        fa_ddel: 'def fa_ddel(d, k)\n    raise KeyError, k.to_s unless d.key?(k)\n    d.delete(k)\nend',
        fa_indexOf: 'def fa_indexOf(a, x)\n    i = a.index(x)\n    raise ArgumentError, "value is not in list" if i.nil?\n    i\nend',
        fa_pop: 'def fa_pop(a)\n    raise IndexError, "pop from empty list" if a.empty?\n    a.pop\nend'
    });
    Object.assign(HELPERS.pl, {
        fa_get: 'sub fa_get { my ($l, $i) = @_; die("IndexError: index out of range\\n") if $i >= @{$l} || $i < -@{$l}; return $l->[$i]; }',
        fa_set: 'sub fa_set { my ($l, $i, $v) = @_; die("IndexError: list assignment index out of range\\n") if $i >= @{$l} || $i < -@{$l}; $l->[$i] = $v; return; }',
        fa_at: 'sub fa_at { my ($s, $i) = @_; die("IndexError: string index out of range\\n") if $i >= length($s) || $i < -length($s); return substr($s, $i, 1); }',
        fa_dget: 'sub fa_dget { my ($d, $k) = @_; die("KeyError: $k\\n") unless exists $d->{$k}; return $d->{$k}; }',
        fa_ddel: 'sub fa_ddel { my ($d, $k) = @_; die("KeyError: $k\\n") unless exists $d->{$k}; delete $d->{$k}; return; }',
        fa_pop: 'sub fa_pop { my ($l) = @_; die("IndexError: pop from empty list\\n") unless @{$l}; return pop @{$l}; }'
    });
    HELPERS.java.fa_ddel = 'static <K, V> void fa_ddel(Map<K, V> m, K k) { if (!m.containsKey(k)) throw new RuntimeException("KeyError: " + k); m.remove(k); }';
    HELPERS.java.fa_indexOf = 'static <T> long fa_indexOf(List<T> a, T x) { int i = a.indexOf(x); if (i < 0) throw new RuntimeException("ValueError: value is not in list"); return i; }\nstatic long fa_indexOf(String a, String x) { int i = a.indexOf(x); if (i < 0) throw new RuntimeException("ValueError: substring not found"); return a.codePointCount(0, i); }';
    HELPERS.cs.fa_readLine = 'static string fa_readLine() { var l = Console.ReadLine(); if (l == null) throw new Exception("EOFError: EOF when reading a line"); return l; }';
    HELPERS.cs.fa_ddel = 'static void fa_ddel(bool there) { if (!there) throw new Exception("KeyError"); }';
    HELPERS.cs.fa_indexOf = 'static long fa_indexOf<T>(List<T> a, T x) { int i = a.IndexOf(x); if (i < 0) throw new Exception("ValueError: value is not in list"); return i; }\nstatic long fa_indexOf(string a, string x) { int i = a.IndexOf(x, StringComparison.Ordinal); if (i < 0) throw new Exception("ValueError: substring not found"); return i; }';

    const WIDE = {};
    ['nodejs', 'cpp', 'java', 'cs'].forEach((L) => { WIDE[L] = { 'coll.len': ['fa_ulen($0)', 'fa_ulen'], 'str.char_at': ['fa_uat($0, $1)', 'fa_uat'], 'str.slice': ['fa_uslice($0, $1, $2)', 'fa_uslice'], 'str.find': ['fa_ufind($0, $1)', 'fa_ufind'], 'list.index_of': ['fa_uindex($0, $1)', 'fa_uindex'] }; });
    Object.assign(HELPERS.nodejs, {
        fa_ulen: 'function fa_ulen(s) { return [...s].length; }',
        fa_uat: 'function fa_uat(s, i) { const c = [...s]; const k = i < 0 ? i + c.length : i; if (!(k >= 0 && k < c.length)) throw new Error("IndexError: string index out of range"); return c[k]; }',
        fa_uslice: 'function fa_uslice(s, a, b) { return [...s].slice(a, b).join(""); }',
        fa_ufind: 'function fa_ufind(s, t) { const i = s.indexOf(t); return i < 0 ? -1 : [...s.slice(0, i)].length; }',
        fa_uindex: 'function fa_uindex(s, t) { const i = s.indexOf(t); if (i < 0) throw new Error("ValueError: substring not found"); return [...s.slice(0, i)].length; }'
    });
    Object.assign(HELPERS.java, {
        fa_ulen: 'static long fa_ulen(String s) { return s.codePointCount(0, s.length()); }',
        fa_uat: 'static String fa_uat(String s, long i) { long n = s.codePointCount(0, s.length()); if (i < 0) i += n; if (i < 0 || i >= n) throw new IndexOutOfBoundsException("string index out of range"); int a = s.offsetByCodePoints(0, (int) i); return s.substring(a, a + Character.charCount(s.codePointAt(a))); }',
        fa_uslice: 'static String fa_uslice(String s, long a, long b) { long n = s.codePointCount(0, s.length()); if (a < 0) a = Math.max(0, a + n); if (b < 0) b = Math.max(0, b + n); a = Math.min(a, n); b = Math.min(b, n); return a >= b ? "" : s.substring(s.offsetByCodePoints(0, (int) a), s.offsetByCodePoints(0, (int) b)); }',
        fa_ufind: 'static long fa_ufind(String s, String t) { int i = s.indexOf(t); return i < 0 ? -1 : s.codePointCount(0, i); }',
        fa_uindex: 'static long fa_uindex(String s, String t) { int i = s.indexOf(t); if (i < 0) throw new RuntimeException("ValueError: substring not found"); return s.codePointCount(0, i); }'
    });
    HELPERS.cs = Object.assign(HELPERS.cs || {}, {
        fa_ulist: 'static List<string> fa_ulist(string s) { var r = new List<string>(); for (int i = 0; i < s.Length; i++) { int n = char.IsHighSurrogate(s[i]) && i + 1 < s.Length ? 2 : 1; r.Add(s.Substring(i, n)); i += n - 1; } return r; }',
        fa_ulen: 'static long fa_ulen(string s) { return fa_ulist(s).Count; }',
        fa_uat: 'static string fa_uat(string s, long i) { var c = fa_ulist(s); if (i < 0) i += c.Count; return c[(int)i]; }',
        fa_uslice: 'static string fa_uslice(string s, long a, long b) { var c = fa_ulist(s); long n = c.Count; if (a < 0) a = Math.Max(0, a + n); if (b < 0) b = Math.Max(0, b + n); a = Math.Min(a, n); b = Math.Min(b, n); return a >= b ? "" : string.Concat(c.GetRange((int)a, (int)(b - a))); }',
        fa_ufind: 'static long fa_ufind(string s, string t) { int i = s.IndexOf(t, StringComparison.Ordinal); return i < 0 ? -1 : fa_ulist(s.Substring(0, i)).Count; }',
        fa_uindex: 'static long fa_uindex(string s, string t) { long i = fa_ufind(s, t); if (i < 0) throw new Exception("ValueError: substring not found"); return i; }'
    });
    (HDEPS.cs = HDEPS.cs || {}).fa_ulen = ['fa_ulist']; HDEPS.cs.fa_uat = ['fa_ulist']; HDEPS.cs.fa_uslice = ['fa_ulist']; HDEPS.cs.fa_ufind = ['fa_ulist']; HDEPS.cs.fa_uindex = ['fa_ufind']; HDEPS.cs.fa_ufind = ['fa_ulist'];
    Object.assign(HELPERS.cpp, {
        fa_ulen: 'static long long fa_ulen(const std::string &s) { long long n = 0; for (unsigned char c : s) if ((c & 0xC0) != 0x80) n++; return n; }',
        fa_uoff: 'static size_t fa_uoff(const std::string &s, long long k) { size_t i = 0; while (i < s.size() && k > 0) { i++; while (i < s.size() && ((unsigned char)s[i] & 0xC0) == 0x80) i++; k--; } return i; }',
        fa_uat: 'static std::string fa_uat(const std::string &s, long long i) { long long n = fa_ulen(s); if (i < 0) i += n; if (i < 0 || i >= n) throw std::out_of_range("IndexError: string index out of range"); size_t a = fa_uoff(s, i); return s.substr(a, fa_uoff(s, i + 1) - a); }',
        fa_uslice: 'static std::string fa_uslice(const std::string &s, long long a, long long b) { long long n = fa_ulen(s); if (a < 0) a = std::max(0LL, a + n); if (b < 0) b = std::max(0LL, b + n); a = std::min(a, n); b = std::min(b, n); if (a >= b) return ""; size_t x = fa_uoff(s, a); return s.substr(x, fa_uoff(s, b) - x); }',
        fa_ufind: 'static long long fa_ufind(const std::string &s, const std::string &t) { size_t i = s.find(t); return i == std::string::npos ? -1 : fa_ulen(s.substr(0, i)); }',
        fa_uindex: 'static long long fa_uindex(const std::string &s, const std::string &t) { long long i = fa_ufind(s, t); if (i < 0) throw std::runtime_error("substring not found"); return i; }'
    });
    (HDEPS.cpp = HDEPS.cpp || {}).fa_uat = ['fa_ulen', 'fa_uoff']; HDEPS.cpp.fa_uslice = ['fa_ulen', 'fa_uoff']; HDEPS.cpp.fa_ufind = ['fa_ulen']; HDEPS.cpp.fa_uindex = ['fa_ufind']; HDEPS.cpp.fa_ufind = ['fa_ulen'];
    // C++ changes the case of ASCII only: anything else ends the program rather than staying as it was
    ['fa_upper', 'fa_lower'].forEach((h) => { HELPERS.cpp[h] = HELPERS.cpp[h].replace('for (char &c : s) ', 'for (char &c : s) if ((unsigned char)c > 127) throw std::runtime_error("changing the case of this text is not supported"); else '); });
    HELPERS.cpp.fa_replace = HELPERS.cpp.fa_replace.replace('for (char c : s) { r += b; r += c; }', 'for (char c : s) { if (((unsigned char)c & 0xC0) != 0x80) r += b; r += c; }');

    const ORDINAL = { 'list.sort': '$0.Sort(StringComparer.Ordinal)', 'list.sorted': 'Enumerable.OrderBy($0, x => x, StringComparer.Ordinal).ToList()', 'dict.sorted_keys': '$0.Keys.OrderBy(k => k, StringComparer.Ordinal).ToList()' };
    const ANY = {
        nodejs: { 'list.get': ['fa_item($0, $1)', 'fa_item'], 'dict.get': ['fa_item($0, $1)', 'fa_item'], 'io.print_line': ['console.log(fa_text($0))', 'fa_text'], 'conv.str': ['fa_text($0)', 'fa_text'], 'coll.len': ['fa_count($0)', 'fa_count'] },
        rb: { 'list.get': ['fa_item($0, $1)', 'fa_item'], 'dict.get': ['fa_item($0, $1)', 'fa_item'], 'io.print_line': ['puts(fa_text($0))', 'fa_text'], 'conv.str': ['fa_text($0)', 'fa_text'] },
        pl: { 'list.get': ['fa_item($0, $1)', 'fa_item'], 'dict.get': ['fa_item($0, $1)', 'fa_item'], 'io.print_line': ['print(fa_text($0), "\\n")', 'fa_text'], 'conv.str': ['fa_text($0)', 'fa_text'], 'coll.len': ['fa_count($0)', 'fa_count'] }
    };
    const JSON_AS_PYTHON = { nodejs: { 'json.loads': ['fa_loads($0)', 'fa_loads'], 'json.dumps': ['fa_dumps($0)', 'fa_dumps'] }, rb: { 'json.loads': ['fa_loads($0)', 'fa_loads'], 'json.dumps': ['fa_dumps($0)', 'fa_dumps'] }, pl: { 'json.loads': ['fa_loads($0)', 'fa_loads'] } };
    Object.assign(HELPERS.nodejs, {
        fa_item: 'function fa_item(o, k) { if (typeof o === "string" || Array.isArray(o)) { const c = typeof o === "string" ? [...o] : o; const i = k < 0 ? k + c.length : k; if (typeof k !== "number" || !(i >= 0 && i < c.length)) throw new Error("IndexError: index out of range"); return c[i]; } if (o instanceof Map) { if (!o.has(k)) throw new Error("KeyError: " + k); return o.get(k); } if (o === null || typeof o !== "object" || !Object.prototype.hasOwnProperty.call(o, k)) throw new Error("KeyError: " + k); return o[k]; }',
        fa_text: 'function fa_text(v) { if (typeof v === "string") return v; if (typeof v === "boolean") return v ? "True" : "False"; if (v === null) return "None"; if (typeof v === "number") return String(v); throw new Error("a list or dictionary cannot be printed as Python prints it"); }',
        fa_count: 'function fa_count(o) { if (typeof o === "string") return [...o].length; if (Array.isArray(o)) return o.length; if (o instanceof Map) return o.size; if (o !== null && typeof o === "object") return Object.keys(o).length; throw new Error("TypeError: this has no len()"); }',
        fa_loads: 'function fa_loads(s) { for (const n of String(s).replace(/"(?:\\\\.|[^"\\\\])*"/g, "").match(/-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?/g) || []) { if (/[.eE]/.test(n) && Number.isInteger(Number(n))) throw new Error("a whole float in JSON cannot be told from a whole number here"); } return JSON.parse(s, (k, v) => { if (typeof v === "number" && Math.abs(v) > 9007199254740991) throw new Error("this number is too large to be held exactly"); return v; }); }',
        fa_dumps: 'function fa_dumps(v) { if (v === null) return "null"; if (typeof v === "string") return JSON.stringify(v).replace(/[\\u007f-\\uffff]/g, (c) => "\\\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")); if (typeof v !== "object") return String(v); if (Array.isArray(v)) return "[" + v.map(fa_dumps).join(", ") + "]"; const e = v instanceof Map ? [...v] : Object.entries(v); return "{" + e.map(([k, x]) => fa_dumps(String(k)) + ": " + fa_dumps(x)).join(", ") + "}"; }'
    });
    Object.assign(HELPERS.rb, {
        fa_item: 'def fa_item(o, k)\n    return o.fetch(k) if o.is_a?(Hash)\n    raise IndexError, "index out of range" unless k.is_a?(Integer) && k < o.length && k >= -o.length\n    o[k]\nend',
        fa_text: 'def fa_text(v)\n    return v if v.is_a?(String)\n    return v ? "True" : "False" if v == true || v == false\n    return "None" if v.nil?\n    raise TypeError, "a list or dictionary cannot be printed as Python prints it" unless v.is_a?(Numeric)\n    v.to_s\nend',
        fa_loads: 'require \'json\'\ndef fa_loads(s)\n    JSON.parse(s)\nend',
        fa_dumps: 'require \'json\'\ndef fa_dumps(v)\n    case v\n    when Hash then "{" + v.map { |k, x| fa_dumps(k.to_s) + ": " + fa_dumps(x) }.join(", ") + "}"\n    when Array then "[" + v.map { |x| fa_dumps(x) }.join(", ") + "]"\n    when String then JSON.generate(v, ascii_only: true)\n    when nil then "null"\n    else v.to_s\n    end\nend'
    });
    Object.assign(HELPERS.pl, {
        fa_item: 'sub fa_item { my ($o, $k) = @_; if (ref($o) eq "HASH") { die("KeyError: $k\\n") unless exists $o->{$k}; return $o->{$k}; } my $n = ref($o) eq "ARRAY" ? @{$o} : length($o); die("IndexError: index out of range\\n") unless $k =~ /^-?\\d+$/ && $k < $n && $k >= -$n; return ref($o) eq "ARRAY" ? $o->[$k] : substr($o, $k, 1); }',
        fa_text: 'sub fa_text { my ($v) = @_; return "None" unless defined $v; return $v ? "True" : "False" if ref($v) eq "JSON::PP::Boolean"; die("a list or dictionary cannot be printed as Python prints it\\n") if ref($v); return "$v"; }',
        fa_count: 'sub fa_count { my ($o) = @_; return scalar @{$o} if ref($o) eq "ARRAY"; return scalar keys %{$o} if ref($o) eq "HASH"; die("TypeError: this has no len()\\n") if ref($o) || !defined $o; return length($o); }',
        fa_loads: 'use JSON::PP ();\nsub fa_loads { (my $bare = $_[0]) =~ s/"(?:\\\\.|[^"\\\\])*"//g; foreach my $n ($bare =~ /-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?/g) { die "a whole float in JSON cannot be told from a whole number here\\n" if $n =~ /[.eE]/ && $n == int($n); die "this number is too large to be held exactly\\n" if length($n) > 18 && $n !~ /[.eE]/; } return JSON::PP->new->allow_nonref->decode($_[0]); }'
    });
    HELPERS.cpp.fa_jv = HELPERS.cpp.fa_jv.replace('default: return fa_jdump(v); } }', 'default: throw std::runtime_error("a list or dictionary cannot be printed as Python prints it"); } }');

    // ---------- Python source: what strip() and split() take for a blank (text read at run time may hold any of them) ----------
    // 9-13, 28-32, 85, A0, 1680, 2000-200A, 2028, 2029, 202F, 205F, 3000: the languages' own trim and split each know a different set
    const BLANKS = '\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
    const hex = (form) => BLANKS.replace(/\\(?:x|u)([0-9a-f]+)/g, (m, h) => form(h));
    ['nodejs', 'java', 'cpp', 'cs', 'rb', 'pl'].forEach((L) => { CHECKED[L]['str.strip'] = ['fa_pystrip($0)', 'fa_pystrip']; CHECKED[L]['str.split_ws'] = ['fa_pysplit($0)', 'fa_pysplit']; });
    ['nodejs', 'rb', 'pl'].forEach((L) => { ANY[L]['str.strip'] = CHECKED[L]['str.strip']; ANY[L]['str.split_ws'] = CHECKED[L]['str.split_ws']; });
    HELPERS.nodejs.fa_pystrip = 'function fa_pystrip(s) { return s.replace(/^[' + BLANKS + ']+|(?<![' + BLANKS + '])[' + BLANKS + ']+$/g, ""); }';
    HELPERS.nodejs.fa_pysplit = 'function fa_pysplit(s) { return s.split(/[' + BLANKS + ']+/).filter((w) => w !== ""); }';
    const jv = hex((h) => '\\x{' + h + '}').replace(/\\/g, '\\\\');
    HELPERS.java.fa_pystrip = 'static String fa_pystrip(String s) { return s.replaceAll("^[' + jv + ']+|(?<![' + jv + '])[' + jv + ']+$", ""); }';
    HELPERS.java.fa_pysplit = 'static List<String> fa_pysplit(String s) { List<String> r = new ArrayList<String>(); for (String w : s.split("[' + jv + ']+")) if (!w.isEmpty()) r.add(w); return r; }';
    // C++ holds UTF-8 bytes: how many bytes the blank at i takes, 0 when there is none
    HELPERS.cpp.fa_blank = 'static size_t fa_blank(const std::string &s, size_t i) { auto at = [&](size_t k) { return i + k < s.size() ? (unsigned char)s[i + k] : 0; }; unsigned char c = at(0); if ((c >= 9 && c <= 13) || (c >= 28 && c <= 32)) return 1; if (c == 0xC2 && (at(1) == 0x85 || at(1) == 0xA0)) return 2; if (c == 0xE1 && at(1) == 0x9A && at(2) == 0x80) return 3; if (c == 0xE2 && at(1) == 0x80 && ((at(2) >= 0x80 && at(2) <= 0x8A) || at(2) == 0xA8 || at(2) == 0xA9 || at(2) == 0xAF)) return 3; if ((c == 0xE2 && at(1) == 0x81 && at(2) == 0x9F) || (c == 0xE3 && at(1) == 0x80 && at(2) == 0x80)) return 3; return 0; }';
    HELPERS.cpp.fa_pystrip = 'static std::string fa_pystrip(const std::string &s) { size_t a = 0, b = 0, i = 0; while (a < s.size() && fa_blank(s, a)) a += fa_blank(s, a); for (i = a; i < s.size(); ) { size_t n = fa_blank(s, i); if (n) i += n; else b = ++i; } return b > a ? s.substr(a, b - a) : std::string(); }';
    HELPERS.cpp.fa_pysplit = 'static std::vector<std::string> fa_pysplit(const std::string &s) { std::vector<std::string> r; std::string w; for (size_t i = 0; i < s.size(); ) { size_t n = fa_blank(s, i); if (n) { if (!w.empty()) r.push_back(w); w.clear(); i += n; } else w += s[i++]; } if (!w.empty()) r.push_back(w); return r; }';
    HDEPS.cpp.fa_pystrip = ['fa_blank']; HDEPS.cpp.fa_pysplit = ['fa_blank'];
    HELPERS.cs.fa_blank = 'static bool fa_blank(char c) { return (c >= 9 && c <= 13) || (c >= 28 && c <= 32) || c == 0x85 || c == 0xA0 || c == 0x1680 || (c >= 0x2000 && c <= 0x200A) || c == 0x2028 || c == 0x2029 || c == 0x202F || c == 0x205F || c == 0x3000; }';
    HELPERS.cs.fa_pystrip = 'static string fa_pystrip(string s) { int a = 0, b = s.Length; while (a < b && fa_blank(s[a])) a++; while (b > a && fa_blank(s[b - 1])) b--; return s.Substring(a, b - a); }';
    HELPERS.cs.fa_pysplit = 'static List<string> fa_pysplit(string s) { var r = new List<string>(); int a = 0; for (int i = 0; i <= s.Length; i++) { if (i == s.Length || fa_blank(s[i])) { if (i > a) r.Add(s.Substring(a, i - a)); a = i + 1; } } return r; }';
    HDEPS.cs.fa_pystrip = ['fa_blank']; HDEPS.cs.fa_pysplit = ['fa_blank'];
    const rb = hex((h) => '\\u{' + h + '}');
    HELPERS.rb.fa_pystrip = 'def fa_pystrip(s)\n    s.sub(/\\A[' + rb + ']+/, "").sub(/(?<![' + rb + '])[' + rb + ']+\\z/, "")\nend';
    HELPERS.rb.fa_pysplit = 'def fa_pysplit(s)\n    s.split(/[' + rb + ']+/).reject(&:empty?)\nend';
    const pl = hex((h) => '\\x{' + h + '}');
    HELPERS.pl.fa_pystrip = 'sub fa_pystrip { my ($s) = @_; $s =~ s/\\A[' + pl + ']+//; $s =~ s/(?<![' + pl + '])[' + pl + ']+\\z//; return $s; }';
    HELPERS.pl.fa_pysplit = 'sub fa_pysplit { return [grep { length($_) } split(/[' + pl + ']+/, $_[0])]; }';

    // C# on Mono reads "-0.0" as 0.0
    CHECKED.cs['conv.float'] = ['fa_pyfloat($0)', 'fa_pyfloat'];
    HELPERS.cs.fa_pyfloat = 'static double fa_pyfloat(string s) { var v = double.Parse(s, System.Globalization.CultureInfo.InvariantCulture); return v == 0 && s.TrimStart().StartsWith("-") ? -0.0 : v; }';

    // the templates an operation is written with in a language, the checked one included: what the readers recognise
    const forms = (id, L) => { const out = []; [OPS[id].cells[L], CHECKED[L] && CHECKED[L][id] && CHECKED[L][id][0]].forEach((c) => { if (c != null) (typeof c === 'string' ? [c] : Object.values(c)).forEach((t) => { // `console.log(fa_float(x))` is read as print(str(x)): the float must not be forgotten
 if (t != null && out.indexOf(t) < 0 && !((id === 'io.print_line' || id === 'conv.str') && /\bfa_(str_)?float\(/.test(t))) out.push(t); }); }); return out; };

    // a helper named by one cell is listed on its operation; render() leaves it out when another cell is picked
    Object.values(OPS).forEach((o) => Object.entries(o.cells).forEach(([L, c]) => { const names = (typeof c === 'string' ? [c] : Object.values(c || {})).join(' ').match(/\bfa_(float|str_float|lmin|lmax|some)\b/g); if (names) o.h[L] = (o.h[L] || []).concat(names.filter((n) => (o.h[L] || []).indexOf(n) < 0)); }));

    return { checked, wide, forms, LANGS, LANG_OF, OPS, HELPERS, PY, has, get, ids, pick, retType, render, helperSource, atomic, coverage, count: () => ids().length };
});
