"""Native mode: mirror the workspace into the Muse VM filesystem (fs.write) and pull muse-out back (fs.list/fs.read).
Enabled only when /workspace/.muse-bridge/native.json has verified=true (created by native_probe.py --write).
The mirror is one-way (local -> VM) text files <= 1 MB, same deny rules as the @@ protocol. Pull is best effort."""
import base64, hashlib, json, pathlib, subprocess

CFG = pathlib.Path("/workspace/.muse-bridge/native.json")
STATE = pathlib.Path("/workspace/.muse-bridge/mirror_state.json")
MAX = 1_000_000


def cfg():
    try:
        c = json.loads(CFG.read_text())
        return c if c.get("verified") and c.get("write") else None
    except Exception:
        return None


def raw(method, body):
    r = subprocess.run(["muse-cli", "raw", method, "--body", json.dumps(body), "--timeout", "60"], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError((r.stderr or r.stdout)[:300])
    try:
        return json.loads(r.stdout)
    except Exception:
        return r.stdout


def subst(o, vals):
    if isinstance(o, dict):
        return {k: subst(v, vals) for k, v in o.items()}
    return vals.get(o, o) if isinstance(o, str) else o


def push(ws, walk_files):
    c = cfg()
    if not c:
        return False
    try:
        st = json.loads(STATE.read_text())
    except Exception:
        st = {}
    made = set()
    for p in walk_files(ws):
        if p.stat().st_size > MAX:
            continue
        try:
            text = p.read_text(encoding="utf8")
        except UnicodeDecodeError:
            continue
        rel = p.relative_to(ws).as_posix()
        h = hashlib.sha256(text.encode()).hexdigest()
        if st.get(rel) == h:
            continue
        vals = {"{path}": f"{c['mirror_root']}/{rel}", "{content}": text, "{text}": text,
                "{content_b64}": base64.b64encode(text.encode()).decode()}
        d = str(pathlib.PurePosixPath(vals["{path}"]).parent)
        if c.get("mkdir") and d not in made:
            raw("fs.mkdir", subst(c["mkdir"], {"{path}": d}))
            made.add(d)
        raw("fs.write", subst(c["write"], vals))
        st[rel] = h
    STATE.write_text(json.dumps(st))
    return True


def _walk_entries(o):
    if isinstance(o, dict):
        o = o.get("result", o) if isinstance(o.get("result"), dict) else o
        for k in ("entries", "files", "items", "result"):
            if isinstance(o.get(k), list):
                return o[k]
    return o if isinstance(o, list) else []


def pull(ws):
    """Fetch files Muse wrote under out_root into workspace/muse-out (flat listing only, text)."""
    c = cfg()
    if not c or not c.get("list") or not c.get("read"):
        return []
    got = []
    try:
        listing = raw("fs.list", {**c["list"], next(iter(c["list"])): c["out_root"]})
        for e in _walk_entries(listing):
            name = e.get("name") or e.get("path") if isinstance(e, dict) else str(e)
            if not name or (isinstance(e, dict) and (e.get("type") in ("dir", "directory") or e.get("is_dir"))):
                continue
            rel = pathlib.PurePosixPath(name).name
            buf, off = b"", 0
            for _ in range(200):  # chunked read until eof (max ~50 MB)
                body = subst(c["read"], {"{path}": f"{c['out_root']}/{rel}"})
                body["offset"], body["len"] = off, 262144
                d = raw("fs.read", body)
                d = d.get("result", d) if isinstance(d, dict) else {}
                if d.get("data_base64") is not None:
                    chunk = base64.b64decode(d["data_base64"])
                else:
                    chunk = (d.get("text") or "").encode()
                buf += chunk
                off += len(chunk)
                if d.get("eof") or not chunk:
                    break
            txt = buf.decode("utf8", errors="replace")
            if isinstance(txt, str):
                dst = ws / "muse-out" / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                dst.write_text(txt, encoding="utf8")
                got.append(f"muse-out/{rel}")
    except Exception:
        pass
    return got
