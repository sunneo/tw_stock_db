"""Diablo II 走到營地：看截圖決定下一步（固定秒數的按鍵遇到片頭長短不同就會錯過）。
用法：python d2_walk.py <page-run 的輸出資料夾> <即時按鍵檔> [到營地後停留秒數]；page-run 要設 HOST=real、CMDS=同一個按鍵檔。
有給停留秒數時不走動、不截圖（量測用），到達時間記在 ev.json 的 marks.camp。"""
import time,os,sys
from PIL import Image,ImageStat
O,S=sys.argv[1:3]; HOLD=float(sys.argv[3]) if len(sys.argv)>3 else 0
def cmd(x):
    with open(S,'a',newline='\n') as f: f.write(x+'\n')
n=0
def shot():
    global n; n+=1; p=f'{O}/shot-L{n}.png'; cmd(f'shot L{n}'); 
    for _ in range(40):
        time.sleep(.25)
        try:
            if os.path.getsize(p)>0: time.sleep(.2); return Image.open(p).convert('RGB')
        except OSError: pass
    return None
end=time.time()+900
while time.time()<end: 
    a=shot() if os.path.isdir(O) else None
    if a: break
    time.sleep(1)
def m(a,b): return ImageStat.Stat(a.crop(b)).mean
def title(a,s): print(round(time.time()-T),s,flush=True)
T=time.time(); st='intro'; tick=0
# 畫布在頁面 (25,59) 起；800x600 的視窗寬 850 左右、640x480 約 690
while time.time()-T<330:
    a=shot()
    if not a: continue
    big=sum(m(a,(780,300,800,320)))<700   # 該處是畫面而不是白底＝800x600
    btn=m(a,(330,348,500,366)); logo=m(a,(250,100,600,220))
    if st=='intro':
        gray=max(btn)-min(btn)<12 and 70<btn[0]<190 and logo[0]>logo[2]+15
        if big and gray: title(a,'選單'); cmd('click 400 308'); st='sel'; time.sleep(6)
        elif not big: cmd('key Escape'); time.sleep(3)
        else: cmd('click 700 30'); time.sleep(2)
    elif st=='sel': title(a,'選野蠻人'); cmd('click 400 308'); time.sleep(8); st='name'
    elif st=='name':
        for c in 'Tester': cmd('key '+c); time.sleep(.7)
        time.sleep(1); shot(); cmd('key Enter'); time.sleep(2); cmd('click 689 555'); st='load'; title(a,'輸名'); time.sleep(8)
    elif st=='load':
        if not big and m(a,(30,420,120,530))[0]>1.8*m(a,(30,420,120,530))[1]>20:
            title(a,'營地'); time.sleep(3)
            if HOLD: cmd('mark camp'); time.sleep(HOLD); st='camp'; break
            cmd('click 400 200'); time.sleep(6); shot(); cmd('click 240 300'); time.sleep(6); shot(); st='camp'; break
        time.sleep(2)
print('最後狀態',st,'截圖',n); cmd('end')
