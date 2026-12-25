"""在 Windows 的真 Direct3D 上跑畫面測試（隱藏視窗、出錯不跳對話框），產生標準答案。用法：python run_reference.py <build_scene_test.py 加 HIDDEN 建出的資料夾> <輸出資料夾>（分 8、9 兩個子資料夾）"""
import ctypes,os,shutil,subprocess,sys
B,O=sys.argv[1:3]; ctypes.windll.kernel32.SetErrorMode(0x8003)
for v in '89':
    d=os.path.abspath(os.path.join(O,v)); os.makedirs(d,exist_ok=True); shutil.copy(os.path.join(B,'scene%s.exe'%v),d)
    try: r=subprocess.run([d+'/scene%s.exe'%v],cwd=d,capture_output=True,timeout=60); print(v,r.returncode,r.stdout[-120:],len([x for x in os.listdir(d) if x.endswith('.raw')]))
    except subprocess.TimeoutExpired: print(v,'逾時')
