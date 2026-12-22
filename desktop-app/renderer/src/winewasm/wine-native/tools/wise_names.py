import struct,re,sys,os,shutil
raw=sys.argv[1]; dst=sys.argv[2]
idx=[tuple(map(int,l.split())) for l in open(raw+'/index.txt')]
script=open(raw+'/f0001.bin','rb').read()
bysize={}
for k,a,c,n in idx: bysize.setdefault(n,[]).append(k)
got={}
for m in re.finditer(rb'%MAINDIR%\\([^\x00]+)\x00',script):
    name=m.group(1).decode('cp1252'); pre=script[max(0,m.start()-80):m.start()]
    for off in range(len(pre)-4,-1,-1):
        v=struct.unpack_from('<I',pre,off)[0]
        cand=[k for k in bysize.get(v,[]) if k not in got.values()]
        if v>0 and cand and name not in got:
            got[name]=min(cand); break
for name,k in got.items():
    p=os.path.join(dst,*name.split('\\')); os.makedirs(os.path.dirname(p),exist_ok=True)
    shutil.copyfile(raw+'/f%04d.bin'%k,p)
    print(k,os.path.getsize(p),name)
print(len(got),'of',len(idx), 'unused',[ (k,n) for k,a,c,n in idx if k not in got.values()])
