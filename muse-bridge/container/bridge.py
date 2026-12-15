"""Bridge daemon: inbox/<id>.json -> muse-cli -> outbox/<id>.json. Stdlib only.

Auth flow: while `muse-cli status` fails, open Firefox on the virtual display at the muse.ai login page and try
`muse-cli auth export --browser firefox` every few seconds; once status works, close Firefox.
Sessions: name -> muse-cli side chat id (sessions.json). "default" = the main chat (no --thread).
"""
import json, os, re, shlex, subprocess, time, pathlib, shutil
import native_sync

ROOT = pathlib.Path("/workspace/.muse-bridge")
IN, OUT, FILES = ROOT / "inbox", ROOT / "outbox", ROOT / "files"
WS = pathlib.Path("/workspace").resolve()
LOGIN_URL = os.environ.get("MUSE_LOGIN_URL", "https://muse.ai/")
MAX_ATTACH = 200_000
OUTDIR = WS / "muse-out"          # the only place Muse may write
MAX_ROUNDS = 12                   # tool-call rounds per request
DENY_DIRS = {".git", "node_modules", ".muse-bridge", "__pycache__"}
DENY_NAMES = {"id_rsa", "id_ed25519", "cookies.txt", "credentials.json"}
DENY_EXT = {".pem", ".key", ".pfx", ".p12"}
PREAMBLE = """You can read the user's local workspace through a bridge (you cannot access it directly).
To use it, put commands on their own lines in your reply; the bridge runs them and answers in the next message:
  @@list <dir>                       list a directory
  @@read <path> [offset] [length]    read characters offset..offset+length of a file (default 0, 20000; max 40000)
  @@grep <regex> [dir]               search text files, max 50 hits
  @@write <path>   ...content lines...   @@end    save a file under muse-out/ (the only writable place)
Read big files in several chunks. When you have no more commands, give your final answer with no @@ lines.
"""
for d in (IN, OUT, FILES):
    d.mkdir(parents=True, exist_ok=True)


def write_json(p, o):
    tmp = p.with_suffix(p.suffix + ".tmp")
    tmp.write_text(json.dumps(o, ensure_ascii=False, indent=2), encoding="utf8")
    os.replace(tmp, p)


def read_json(p, d):
    try:
        return json.loads(p.read_text(encoding="utf8"))
    except Exception:
        return d


def status(state, **kw):
    write_json(ROOT / "status.json", {"state": state, "ts": int(time.time()), **kw})


def muse(*args, timeout=600):
    r = subprocess.run(["muse-cli", *args], capture_output=True, text=True, timeout=timeout)
    return r.returncode, r.stdout, r.stderr


def logged_in():
    try:
        return muse("status", timeout=60)[0] == 0
    except Exception:
        return False


def ensure_login():
    firefox = None
    while not logged_in():
        status("need-login", url=LOGIN_URL)
        if firefox is None or firefox.poll() is not None:
            firefox = subprocess.Popen(["firefox-esr", "--no-remote", LOGIN_URL],
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        muse("auth", "export", "--browser", "firefox", timeout=60)
        time.sleep(4)
    if firefox is not None:
        firefox.terminate()  # login done: no browser needed at runtime


def session_id(name, fresh=False):
    if name == "default":
        return None
    sp = ROOT / "sessions.json"
    s = read_json(sp, {})
    if fresh or name not in s:
        rc, out, err = muse("session-start", "--title", name, timeout=120)
        if rc != 0:
            raise RuntimeError("session-start failed: " + (err or out)[:300])
        d = json.loads(out)
        sid = d.get("session_id") or d.get("id")
        if not sid:
            raise RuntimeError("session-start returned no id: " + out[:300])
        s[name] = {"id": sid, "created": int(time.time())}
    s[name]["last_used"] = int(time.time())
    write_json(sp, s)
    return s[name]["id"]


def inline_files(paths):
    """Muse runs on its own VM, so local files are passed by value, confined to the workspace."""
    parts = []
    for rel in paths or []:
        p = (WS / rel).resolve()
        if WS not in p.parents and p != WS:
            raise RuntimeError(f"attachment outside workspace: {rel}")
        if ROOT in p.parents:
            raise RuntimeError("attachment inside .muse-bridge is not allowed")
        data = p.read_text(encoding="utf8", errors="replace")
        if len(data) > MAX_ATTACH:
            raise RuntimeError(f"{rel} larger than {MAX_ATTACH} chars")
        parts.append(f"\n\n--- file: {rel} ---\n{data}\n--- end file ---")
    return "".join(parts)


def safe(rel, write=False):
    base = OUTDIR if write else WS
    p = (base / rel).resolve()
    if p != base and base not in p.parents:
        raise ValueError("outside allowed folder")
    if not write:
        if set(p.relative_to(WS).parts) & DENY_DIRS or p.name in DENY_NAMES or p.suffix in DENY_EXT or p.name.startswith(".env"):
            raise ValueError("denied (sensitive path)")
    return p


def walk_files(root):
    for dp, dns, fns in os.walk(root):
        dns[:] = sorted(d for d in dns if d not in DENY_DIRS and not d.startswith("."))
        for fn in sorted(fns):
            p = pathlib.Path(dp) / fn
            if p.name in DENY_NAMES or p.suffix in DENY_EXT or p.name.startswith(".env"):
                continue
            yield p


def manifest(limit=300):
    rows = []
    for p in walk_files(WS):
        if len(rows) >= limit:
            rows.append("... (more files; use @@list)")
            break
        rows.append(f"{p.relative_to(WS).as_posix()} ({p.stat().st_size} bytes)")
    return "\n".join(rows) or "(empty)"


def parse(reply):
    cmds, lines, i = [], reply.splitlines(), 0
    while i < len(lines):
        l = lines[i].strip().strip("`")
        if l.startswith("@@") and l[2:].split(None, 1)[:1] not in ([], ["end"]):
            parts = l[2:].split(None, 1)
            verb, rest = parts[0], (parts[1] if len(parts) > 1 else "")
            if verb == "write":
                body, i = [], i + 1
                while i < len(lines) and lines[i].strip().strip("`") != "@@end":
                    body.append(lines[i]); i += 1
                cmds.append((verb, rest.strip(), "\n".join(body)))
            else:
                cmds.append((verb, rest, None))
        i += 1
    return cmds


def run_cmd(c):
    verb, rest, body = c
    try:
        a = shlex.split(rest) if rest else []
    except ValueError:
        a = rest.split()
    try:
        if verb == "list":
            p = safe(a[0] if a else ".")
            rows = [f"{x.name}{'/' if x.is_dir() else ''}  {x.stat().st_size if x.is_file() else ''}"
                    for x in sorted(p.iterdir()) if x.name not in DENY_DIRS and not x.name.startswith(".")]
            return f"== list {rest or '.'} ==\n" + "\n".join(rows)
        if verb == "read":
            p = safe(a[0]); off = int(a[1]) if len(a) > 1 else 0; ln = min(int(a[2]) if len(a) > 2 else 20000, 40000)
            t = p.read_text(encoding="utf8", errors="replace")
            ch = t[off:off + ln]
            return f"== read {a[0]} chars {off}-{off + len(ch)} of {len(t)} ==\n{ch}"
        if verb == "grep":
            rx = re.compile(a[0]); hits = []
            for p in walk_files(safe(a[1] if len(a) > 1 else ".")):
                if p.stat().st_size > 2_000_000:
                    continue
                for n, line in enumerate(p.read_text(encoding="utf8", errors="replace").splitlines(), 1):
                    if rx.search(line):
                        hits.append(f"{p.relative_to(WS).as_posix()}:{n}: {line[:200]}")
                        if len(hits) >= 50:
                            return f"== grep {rest} (first 50) ==\n" + "\n".join(hits)
            return f"== grep {rest} ==\n" + ("\n".join(hits) or "(no matches)")
        if verb == "write":
            p = safe(a[0], write=True)
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(body or "", encoding="utf8")
            return f"== write muse-out/{a[0]} ok ({len(body or '')} chars) =="
        return f"== unknown command @@{verb} =="
    except Exception as ex:  # noqa: BLE001
        return f"== @@{verb} {rest}: error: {ex} =="


def handle(req):
    name = req.get("session") or "default"
    out = {"id": req["id"], "session": name}
    try:
        if req.get("type") == "status":
            rc, o, e = muse("status")
            out["info"] = o or e
        else:
            sid = session_id(name, bool(req.get("newChat")))
            dl = FILES / req["id"]
            wait = int(req.get("wait", 300))

            def send(text):
                args = ["send", text, "--wait", str(wait), "--download", str(dl)]
                if sid:
                    args += ["--thread", sid]
                rc, o, e = muse(*args, timeout=wait + 60)
                if rc != 0:
                    raise RuntimeError((e or o)[:500])
                raw = json.loads(o)
                r = raw.get("reply")
                return (r.get("text") if isinstance(r, dict) else r) or "", raw

            native = False
            try:
                native = native_sync.push(WS, walk_files)
            except Exception as ex:  # noqa: BLE001 - fall back to the @@ protocol
                out["native_error"] = str(ex)
            tools = req.get("tools", True) and not native
            if native:
                c = native_sync.cfg()
                text = (f"The user's workspace is mirrored (read-only) on your VM under {c['mirror_root']}/. Read it directly. "
                        f"Save any files you create under {c['out_root']}/.\n\nTask:\n" + req["prompt"] + inline_files(req.get("files")))
            else:
                text = (PREAMBLE + "Workspace files:\n" + manifest() + "\n\nTask:\n" if tools else "") + req["prompt"] + inline_files(req.get("files"))
            for rnd in range(MAX_ROUNDS if tools else 1):
                reply, raw = send(text)
                cmds = parse(reply) if tools else []
                if not cmds:
                    break
                text = "[bridge results]\n" + "\n".join(run_cmd(c) for c in cmds) + "\n(continue; no @@ lines when done)"
            else:
                reply += "\n[bridge: stopped after %d tool rounds]" % MAX_ROUNDS
            out["reply"], out["raw"], out["rounds"] = reply, raw, rnd + 1
            if native:
                out["pulled"] = native_sync.pull(WS)
            if dl.exists() and any(dl.iterdir()):
                out["files"] = sorted(str(p.relative_to(WS)) for p in dl.rglob("*") if p.is_file())
            elif dl.exists():
                shutil.rmtree(dl, ignore_errors=True)
        out["status"] = "ok"
    except Exception as ex:  # noqa: BLE001
        out["status"], out["error"] = "error", str(ex)
    return out


def main():
    ensure_login()
    status("ready")
    print("bridge ready", flush=True)
    while True:
        for f in sorted(IN.glob("*.json")):
            req = read_json(f, None)
            f.unlink(missing_ok=True)
            if not req or "id" not in req:
                continue
            status("busy", id=req["id"])
            write_json(OUT / f"{req['id']}.json", handle(req))
            status("ready")
        time.sleep(1)


if __name__ == "__main__":
    main()
