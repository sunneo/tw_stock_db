import sys, difflib
def load(p):
    out = []
    for l in open(p):
        s = l.split()
        out.append((s[3] + ' ' + s[4], float(s[1])))
    return out
a, b = load(sys.argv[1]), load(sys.argv[2])
ha = [x[0] for x in a]; hb = [x[0] for x in b]
# 去掉相鄰重複
def dedup(h):
    r = []
    for x in h:
        if not r or r[-1] != x: r.append(x)
    return r
da, db = dedup(ha), dedup(hb)
sm = difflib.SequenceMatcher(None, da, db, autojunk=False)
m = sum(bl.size for bl in sm.get_matching_blocks())
print('presents', len(a), len(b), 'distinct-runs', len(da), len(db), 'matched', m)
for tag, i1, i2, j1, j2 in sm.get_opcodes():
    print(tag, i1, i2, j1, j2)
