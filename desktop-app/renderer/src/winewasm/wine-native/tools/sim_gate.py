#!/usr/bin/env python3
"""計時用的模擬鎖：等電腦閒下來、避開每日股市更新、取鎖、跑、全程記錄負載、放鎖、判定這輪算不算數。
用法：python sim_gate.py --name <這輪名稱> --secs <預計秒數> --out <負載紀錄.json> [--timeout 秒] [--no-idle] -- <指令…>
  結束碼 0＝有效；3＝作廢（其他程式太忙或碰到股市更新，要重跑）；4＝一直等不到閒置；其他＝指令自己的結束碼。
  --no-idle：不計時的工作（回歸、錄影）只取鎖與避開更新時段，不要求閒置、不判定作廢。
規則：非自己行程的處理器用量連續 10 秒平均低於 20% 才開跑（取到鎖後再確認一次）；整輪平均超過 25%，或連續 5 秒以上都超過 40%，作廢。
  每天 06:00、11:30、13:35、18:00 的股市更新：預計結束前會碰到就不開跑；正在更新就等它結束再等 60 秒。只檢查，不停止也不延後它。
  鎖＝.wine-work/SIM.lock 資料夾＋自己的擁有者檔；只移除自己建立的。自己＝本程式的整棵子行程樹。"""
import argparse, ctypes, datetime, json, os, random, signal, subprocess, sys, threading, time
from ctypes import wintypes as w
LOCK = os.environ.get('SIM_LOCK', 'D:/Downloads/muse-wine-worker/.wine-work/SIM.lock')
SLOTS = [(6, 0), (11, 30), (13, 35), (18, 0)]; IDLE, AVG, PEAK, PEAK_SEC = 20, 25, 40, 5
k = ctypes.WinDLL('kernel32', use_last_error=True); NC = os.cpu_count()
class PE(ctypes.Structure):
    _fields_ = [('dwSize', w.DWORD), ('u', w.DWORD), ('pid', w.DWORD), ('heap', ctypes.c_size_t), ('mod', w.DWORD), ('thr', w.DWORD), ('ppid', w.DWORD), ('pri', w.LONG), ('fl', w.DWORD), ('exe', w.WCHAR * 260)]
k.CreateToolhelp32Snapshot.restype = w.HANDLE; k.OpenProcess.restype = w.HANDLE
for f in (k.Process32FirstW, k.Process32NextW): f.argtypes = [w.HANDLE, ctypes.POINTER(PE)]
k.CloseHandle.argtypes = [w.HANDLE]; k.GetProcessTimes.argtypes = [w.HANDLE] + [ctypes.POINTER(w.FILETIME)] * 4
ft = lambda t: (t.dwHighDateTime << 32 | t.dwLowDateTime) / 1e7
def procs():
    h = k.CreateToolhelp32Snapshot(2, 0); e = PE(); e.dwSize = ctypes.sizeof(PE); r = {}; ok = k.Process32FirstW(h, ctypes.byref(e))
    while ok: r[e.pid] = (e.ppid, e.exe); ok = k.Process32NextW(h, ctypes.byref(e))
    k.CloseHandle(h); return r
def cpu_of(pid):
    h = k.OpenProcess(0x1000, False, pid)
    if not h: return None
    a = [w.FILETIME() for _ in range(4)]; ok = k.GetProcessTimes(h, *map(ctypes.byref, a)); k.CloseHandle(h); return (ft(a[0]), ft(a[2]) + ft(a[3])) if ok else None
def total():
    a = [w.FILETIME() for _ in range(3)]; k.GetSystemTimes(*map(ctypes.byref, a)); i, kr, u = map(ft, a); return kr + u - i
class Meter:   # 每次 sample() 給出上次到現在的（全部、自己、其他裡最忙的幾個）百分比
    def __init__(s): s.t = time.perf_counter(); s.tot = total(); s.c = s.snap()[0]
    def snap(s):
        p = procs(); own = {os.getpid()}; grew = True
        while grew:
            n = {x for x, (pp, _) in p.items() if pp in own} - own; grew = bool(n); own |= n
        return {x: c for x in p if x > 4 and (c := cpu_of(x))}, own, p
    def sample(s):
        c, own, p = s.snap(); t = time.perf_counter(); tot = total(); d = (t - s.t) * NC / 100
        use = {x: (v[1] - (s.c[x][1] if x in s.c and s.c[x][0] == v[0] else 0)) / d for x, v in c.items()}
        mine = sum(v for x, v in use.items() if x in own); a = (tot - s.tot) / d; s.t, s.tot, s.c = t, tot, c
        top = sorted(((round(v, 1), p[x][1]) for x, v in use.items() if x not in own and v > 2), reverse=True)[:4]; return a, mine, max(0, a - mine), top
def updating():
    if not any(e.lower().startswith('python') for _, e in procs().values()): return False
    o = subprocess.run(['powershell', '-NoProfile', '-Command', "@(Get-CimInstance Win32_Process -Filter \"Name like 'python%'\" | ? { $_.CommandLine -match 'run_daily_update\\.py|fetch_daily_and_intraday\\.py' }).Count"], capture_output=True, text=True).stdout.strip(); return o not in ('', '0')
def slot_clash(secs, now=None):   # 現在到預計結束（多留 60 秒）會碰到更新時刻，或更新時刻剛過 2 分鐘（可能還沒起跑）
    now = now or datetime.datetime.now()
    for h, m in SLOTS:
        t = now.replace(hour=h, minute=m, second=0, microsecond=0)
        if now - datetime.timedelta(seconds=120) <= t <= now + datetime.timedelta(seconds=secs + 60): return t.strftime('%H:%M')
def say(*a): print(time.strftime('%H:%M:%S'), *a, flush=True)
def quiet(secs, idle, dead):
    said = None
    while True:
        c = slot_clash(secs)
        if c:
            if said != c: say('會碰到', c, '的股市更新，先不開跑'); said = c
            time.sleep(20); continue
        if updating():
            say('股市更新進行中，等它結束')
            while updating(): time.sleep(15)
            time.sleep(60); continue
        if not idle: return True
        m = Meter(); v = []; tops = []
        for _ in range(10): time.sleep(1); x = m.sample(); v.append(x[2]); tops = x[3] or tops
        if sum(v) / 10 < IDLE: return round(sum(v) / 10, 1) or 0.1
        if said != 'busy': say('其他程式用了 %.0f%%，等閒下來：%s' % (sum(v) / 10, tops)); said = 'busy'
        if time.time() > dead: return None
def main():
    i = sys.argv.index('--'); ap = argparse.ArgumentParser(); ap.add_argument('--name', required=True); ap.add_argument('--secs', type=int, required=True); ap.add_argument('--out'); ap.add_argument('--timeout', type=int); ap.add_argument('--no-idle', action='store_true'); ap.add_argument('--wait', type=int, default=7200)
    a = ap.parse_args(sys.argv[1:i]); cmd = sys.argv[i + 1:]; idle = not a.no_idle; dead = time.time() + a.wait; own = None
    def free():
        nonlocal own
        if own and os.path.exists(own): os.remove(own); os.rmdir(LOCK)
        own = None
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143)); p = None
    try:
        while True:
            q = quiet(a.secs, idle, dead)
            if q is None: say('等不到閒置，不跑'); return 4
            try: os.mkdir(LOCK)
            except OSError: time.sleep(3); continue
            own = '%s/owner-gate-%s-%d' % (LOCK, a.name, os.getpid()); open(own, 'w').close()
            if slot_clash(a.secs) or updating(): free(); continue
            m = Meter(); time.sleep(3); o = m.sample()
            if idle and o[2] >= IDLE: free(); continue
            break
        say(a.name, '開跑（開跑前其他程式 %s%%）' % q); t0 = time.time(); rows = []; gpu = []; upd = False
        g = subprocess.Popen(['powershell', '-NoProfile', '-Command', r"while($true){ $s=(Get-Counter '\GPU Engine(*engtype_3D)\Utilization Percentage' -EA SilentlyContinue).CounterSamples | ? CookedValue -gt 0.5; '['+(($s | % { '['+($_.InstanceName -replace 'pid_(\d+)_.*','$1')+','+[math]::Round($_.CookedValue,1)+']' }) -join ',')+']'; Start-Sleep 8 }"], stdout=subprocess.PIPE, text=True) if a.out else None
        if g:
            def rd():
                for l in g.stdout:
                    try: gpu.append([round(time.time() - t0), json.loads(l), None])
                    except ValueError: pass
            threading.Thread(target=rd, daemon=True).start()
        p = subprocess.Popen(cmd); m = Meter(); ownpid = set(); n = 0
        while p.poll() is None:
            time.sleep(1); x = m.sample(); rows.append([round(time.time() - t0, 1)] + [round(v, 1) for v in x[:3]] + [x[3]]); n += 1; ownpid |= m.snap()[1] if n % 5 == 1 else set()
            if n % 15 == 0: upd = upd or updating()
            if a.timeout and time.time() - t0 > a.timeout: say('逾時，停掉自己的行程'); subprocess.run(['taskkill', '/T', '/F', '/PID', str(p.pid)], capture_output=True); break
        rc = p.wait(); g and g.kill(); o = [r[3] for r in rows]; av = sum(o) / max(1, len(o)); run = best = 0
        for v in o: run = run + 1 if v > PEAK else 0; best = max(best, run)
        gs = [(sum(v for q, v in r[1] if q in ownpid), sum(v for q, v in r[1] if q not in ownpid)) for r in gpu]; bad = idle and (av > AVG or best >= PEAK_SEC or upd)
        r = {'name': a.name, 'start': time.strftime('%H:%M:%S', time.localtime(t0)), 'sec': round(time.time() - t0), 'before': q, 'own_cpu': round(sum(r[2] for r in rows) / max(1, len(rows)), 1), 'other_cpu': round(av, 1), 'other_max': max(o or [0]), 'busy_run': best, 'update': upd, 'own_gpu': round(sum(x[0] for x in gs) / max(1, len(gs)), 1), 'other_gpu': round(sum(x[1] for x in gs) / max(1, len(gs)), 1), 'valid': not bad, 'rc': rc}
        say(json.dumps(r, ensure_ascii=False))
        if a.out: json.dump(dict(r, rows=rows, gpu=gpu), open(a.out, 'w', encoding='utf8'), ensure_ascii=False)
        return 3 if bad else rc
    finally:
        if p and p.poll() is None: subprocess.run(['taskkill', '/T', '/F', '/PID', str(p.pid)], capture_output=True)
        free()
if __name__ == '__main__': sys.stdout.reconfigure(encoding='utf8'); sys.exit(main())
