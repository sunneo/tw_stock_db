#!/usr/bin/env python3
"""做一份「遊戲自己的計時每呼叫一次固定前進 2 毫秒」的 GLQuake 複本，供逐格比對。
用法：python quake_tick.py <games 資料夾>   （讀 glquake/，寫 glquake-tick/；原檔不動）
為什麼：SAMPLER_VCLOCK 是「每查一次時間前進固定步長」，轉接層多查一次視窗，遊戲時間就錯開，水波、粒子、
主控台會不同，看起來像畫錯。改遊戲的 QueryPerformanceCounter 呼叫後，內容只和遊戲自己的流程有關。"""
import struct, shutil, os, sys
G = sys.argv[1].rstrip('/\\') + '/'
if not os.path.exists(G+'glquake-tick'): shutil.copytree(G+'glquake',G+'glquake-tick')
p=G+'glquake-tick/GLQUAKE.EXE'; d=bytearray(open(G+'glquake/GLQUAKE.EXE','rb').read())
pe=struct.unpack_from('<I',d,0x3c)[0]; ns=struct.unpack_from('<H',d,pe+6)[0]; os_=struct.unpack_from('<H',d,pe+20)[0]; opt=pe+24
base=struct.unpack_from('<I',d,opt+28)[0]; imp=struct.unpack_from('<I',d,opt+104)[0]
sec=[]
for i in range(ns):
    o=opt+os_+40*i; n=d[o:o+8].rstrip(b'\0'); vs,va,rs,ra=struct.unpack_from('<4I',d,o+8); ch=struct.unpack_from('<I',d,o+36)[0]; sec.append((n,vs,va,rs,ra,ch,o))
off=lambda r: next(r-va+ra for n,vs,va,rs,ra,ch,o in sec if va<=r<va+max(vs,rs))
cs=lambda r: bytes(d[off(r):d.index(b'\0',off(r))])
iat=None; q=off(imp)
while struct.unpack_from('<I',d,q+12)[0]:
    lt,_,_,nm,ft=struct.unpack_from('<5I',d,q); k=0
    while (t:=struct.unpack_from('<I',d,off(lt or ft)+4*k)[0]):
        if not t>>31 and cs(t+2)==b'QueryPerformanceCounter': iat=base+ft+4*k
        k+=1
    q+=20
print('QPC iat',hex(iat))
pat=struct.pack('<I',iat); sites=[]; i=-1
while (i:=d.find(pat,i+1))>=0: sites.append((hex(i),d[i-2:i].hex()))
print(sites)
t=sec[0]; assert t[1]<t[3] and t[3]-t[1]>=40,(hex(t[1]),hex(t[3])); cave=t[2]+t[1]; co=t[4]+t[1]
w=next(s for s in sec if s[0]==b'.data')
end=w[2]+w[1]; assert 0x1000-(end&0xfff)>=16; ctr=base+((end+7)&~7)
# mov eax,[esp+4]; add dword [ctr],20000; mov edx,[ctr]; mov [eax],edx; mov dword [eax+4],1; mov eax,1; ret 4
code=bytes.fromhex('8b442404')+b'\x81\x05'+struct.pack('<II',ctr,20000)+b'\x8b\x15'+struct.pack('<I',ctr)+bytes.fromhex('8910c7400401000000b801000000c20400')
assert not any(d[co:co+len(code)]); d[co:co+len(code)]=code
struct.pack_into('<I',d,t[6]+8,t[1]+len(code))
n=0
for h,pre in sites:
    i=int(h,16)
    if pre=='ff15': va=next(i-2-s[4]+s[2] for s in sec if s[4]<=i-2<s[4]+s[3]); d[i-2:i+4]=b'\xe8'+struct.pack('<i',cave-(va+5))+b'\x90'; n+=1
assert n==1, sites
print('改',n,'處, stub',hex(base+cave),'ctr',hex(ctr)); open(p,'wb').write(d)
