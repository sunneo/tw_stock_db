"""Diablo II：標題→單人→第一個角色→進遊戲→儲存並離開→標題→離開，看能不能正常結束。看截圖決定下一步。
用法：python d2_quit.py <page-run 或 app-run/d2cmd.js 的輸出資料夾> <即時按鍵檔> [時限秒]；STAY=秒：進遊戲後先走動這麼久再離開；page-run 要設 HOST=real、CMDS=同一個按鍵檔。"""
import time,os,sys
from PIL import Image,ImageStat
O,S=sys.argv[1:3]; LIM=float(sys.argv[3]) if len(sys.argv)>3 else 200
def cmd(x):
    with open(S,'a',newline='\n') as f: f.write(x+'\n')
n=0; DBG=os.environ.get('DBG')
def shot():
    global n; n+=1; p=f'{O}/shot-L{n}.png'; cmd(f'shot L{n}')
    for _ in range(40):
        time.sleep(.25)
        try:
            if os.path.getsize(p)>0: time.sleep(.15); return Image.open(p).convert('RGB')
        except OSError: pass
def pic(a):   # 遊戲畫面在截圖裡的範圍（外殼是淺色，畫面有深色），切出來縮成 800x600
    if os.environ.get('RAW'): return a.resize((800,600))   # app-run/d2cmd.js 只截程式畫面
    d=a.crop((0,56,a.width,a.height)).convert('L').point(lambda v:255 if v<90 else 0); b=d.getbbox()
    return a.crop((b[0],b[1]+56,b[2],b[3]+56)).resize((800,600)) if b and b[2]-b[0]>200 and b[3]-b[1]>150 else None
def m(a,b): return ImageStat.Stat(a.crop(b)).mean
T=time.time()
while not os.path.isdir(O) or not shot():
    time.sleep(1)
    if time.time()-T>40: sys.exit('沒有畫面')
st='intro'; t0=tg=0; STAY=float(os.environ.get('STAY','0')); WALK=[(250,200),(400,330),(200,330),(420,200)]; say=lambda s: print(round(time.time()-T,1),n,s,flush=True)
while time.time()-T<LIM and not (st=='intro' and time.time()-T>60):
    a=shot()
    if not a:
        if os.path.exists(O+'/gone'): say('視窗關了，離開花 %.1f 秒'%(time.time()-t0) if st=='quit' else '視窗不見了：'+st); break
        say('截圖沒回應'); continue
    g=pic(a)
    if g is None:
        if st=='quit': say('視窗關了，離開花 %.1f 秒'%(time.time()-t0)); break
        time.sleep(.5); continue
    btn=m(g,(310,296,480,314)); logo=m(g,(230,40,570,160)); orb=m(g,(40,520,110,580))
    title=max(btn)-min(btn)<14 and 45<btn[0]<190 and logo[0]>logo[2]+15 and orb[0]<30
    hud=orb[0]>1.8*orb[1]>8 and orb[0]>40
    if DBG: print([round(x) for x in btn+logo+orb],st,title,hud)
    if st=='intro':
        if title: say('標題'); cmd('click 400 308'); time.sleep(4); cmd('click 200 150'); time.sleep(2); cmd('click 689 555'); st='load'
        else: cmd('click 700 30')
        time.sleep(1.5)
    elif st=='load':
        if hud: say('進遊戲'); time.sleep(4); cmd('click 420 200'); time.sleep(2); st='game'; tg=time.time()
        time.sleep(1)
    elif st=='game':
        if title: st='back'; continue
        if time.time()-tg<STAY: cmd('click %d %d'%WALK[n%4]); time.sleep(3); continue   # 留在遊戲裡走動，量穩定後的速度
        w=sum(1 for r,v,b in g.crop((20,260,100,350)).getdata() if r>110 and v<60 and b<60)/1000   # 選單左邊會轉的紅色五芒星
        if DBG: print('w',w)
        if w>.05: say('選單，點儲存並離開'); cmd('click 320 194'); t1=time.time(); st='back'   # 之後不再按 Esc：在標題按 Esc 就是離開遊戲
        else: cmd('key Escape'); time.sleep(2)
    elif st=='back':
        if title: say('回到標題，點離開'); time.sleep(1); cmd('click 400 551'); t0=time.time(); st='quit'
        elif hud and time.time()-t1>15: st='game'   # 沒點到
        time.sleep(1)
    else: time.sleep(1)
print('最後狀態',st,'截圖',n); time.sleep(1); cmd('end')
