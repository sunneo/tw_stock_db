"""Discover the request shapes of muse.ai's fs.* gateway methods (they are not documented; muse-cli only
exposes them through `raw`). Run INSIDE the container after login:

    docker exec muse-bridge python3 /app/native_probe.py            # read-only: fs.list / fs.stat / node.list
    docker exec muse-bridge python3 /app/native_probe.py --write    # also writes+reads+deletes ONE scratch file
                                                                    # on your Muse VM: workspace/.bridge-probe/hello.txt
On success with --write it saves /workspace/.muse-bridge/native.json (templates used by native_sync.py).
"""
import json, subprocess, sys, base64, pathlib

ROOT = pathlib.Path("/workspace/.muse-bridge")
SCRATCH = "workspace/.bridge-probe/hello.txt"
MARK = "bridge-probe-ok"


def raw(method, body):
    r = subprocess.run(["muse-cli", "raw", method, "--body", json.dumps(body), "--timeout", "30"],
                       capture_output=True, text=True)
    return r.returncode, (r.stdout or r.stderr).strip()


def show(method, body, rc, out):
    print(f"[{'ok ' if rc == 0 else 'ERR'}] {method} {json.dumps(body)}\n      {out[:400]}")


def subst(o, vals):
    if isinstance(o, dict):
        return {k: subst(v, vals) for k, v in o.items()}
    if isinstance(o, str):
        return vals.get(o, o)
    return o


DEFAULTS = {"overwrite": True, "append": False, "recursive": False, "len": 1000, "offset": 0, "limit": 1000, "length": 1000, "max_bytes": 1000}
CONTENT_NAMES = ("content", "data", "text", "body", "contents")


def discover(method):
    """Learn required fields from serde 'missing field' errors. Uses an ABSOLUTE path, which the server
    rejects in validation, so nothing is ever written or deleted."""
    body = {"path": "/x"}
    for _ in range(14):
        rc, out = raw(method, body)
        import re
        m = re.search(r"missing field `(\w+)`", out)
        if m:
            f = m.group(1)
            body[f] = "{content}" if f in CONTENT_NAMES else DEFAULTS.get(f, False)
            continue
        t = re.search(r"(\w+): invalid type: .*?expected (?:a |an )?(\w+)", out)  # wrong guess -> fix the type
        if t:
            f, ty = t.group(1), t.group(2)
            body[f] = False if ty.startswith("bool") else 0 if ty in ("usize", "u64", "u32", "i64", "integer") else "" if ty in ("string", "str") else None
            continue
        return body, out
    return body, "gave up"


def main():
    write = "--write" in sys.argv
    print("== read-only probes ==")
    rc, out = raw("node.list", {}); show("node.list", {}, rc, out)
    list_ok = None
    for body in ({"path": "workspace"}, {"path": "/workspace"}, {"dir": "workspace"}, {"path": "."}, {"path": ""}, {}):
        rc, out = raw("fs.list", body); show("fs.list", body, rc, out)
        if rc == 0 and list_ok is None:
            list_ok = body
    for body in ({"path": "workspace"}, {"path": "/workspace"}):
        rc, out = raw("fs.stat", body); show("fs.stat", body, rc, out)
    print("\n== schema discovery (absolute path => rejected, nothing written) ==")
    disc = {}
    for m in ("fs.write", "fs.read", "fs.mkdir", "fs.delete"):
        disc[m] = discover(m)
        print(f"{m}: {json.dumps(disc[m][0])}\n      {disc[m][1][:200]}")
    cfg = {"verified": False, "list": list_ok, "mirror_root": "workspace/mirror", "out_root": "workspace/muse-out"}
    if write:
        print("\n== write probe (one scratch file on your Muse VM, deleted afterwards) ==")
        b64 = base64.b64encode(MARK.encode()).decode()
        vals = {"{path}": SCRATCH, "{content}": MARK, "{content_b64}": b64}
        tpl = {k: ("{path}" if k == "path" else v) for k, v in disc["fs.write"][0].items()}
        flags = {k: v for k, v in tpl.items() if k != "path" and v != "{content}"}
        shapes = [{**flags, "path": "{path}", ck: cv} for ck in ("content", "text", "data") for cv in ("{content}",)] + [tpl] + [{"path": "{path}", "content": "{content}"}, {"path": "{path}", "data": "{content}"},
                  {"path": "{path}", "text": "{content}"}, {"path": "{path}", "content": "{content_b64}", "encoding": "base64"},
                  {"path": "{path}", "content_base64": "{content_b64}"}, {"path": "{path}", "data": "{content_b64}", "encoding": "base64"}]
        mk = {k: ("workspace/.bridge-probe" if k == "path" else (True if k == "recursive" else v)) for k, v in disc["fs.mkdir"][0].items()}
        show("fs.mkdir", mk, *raw("fs.mkdir", mk))
        cfg["mkdir"] = {k: ("{path}" if k == "path" else (True if k == "recursive" else v)) for k, v in disc["fs.mkdir"][0].items()}
        for sh in shapes:
            body = subst(sh, vals)
            rc, out = raw("fs.write", body); show("fs.write", body, rc, out)
            if rc != 0:
                continue
            rtpl = {k: (SCRATCH if k == "path" else v) for k, v in disc["fs.read"][0].items()}
            for rb in (rtpl, {"path": SCRATCH}):
                rc2, o2 = raw("fs.read" if "path" in rb else "fs.reads", rb); show("fs.read", rb, rc2, o2)
                if rc2 == 0 and (MARK in o2 or b64 in o2):
                    cfg.update(write=sh, read={k: ("{path}" if k == "path" else v) for k, v in rb.items()}, verified=True)
                    break
            if cfg["verified"]:
                break
        print("cleanup:", raw("fs.delete", {"path": "workspace/.bridge-probe", "recursive": True}))
    if cfg.get("verified"):
        (ROOT / "native.json").write_text(json.dumps(cfg, indent=2))
        print("\nSAVED native.json -> native sync enabled")
    else:
        print("\nNot verified. Send this output back so the shapes can be fixed (error texts usually name the fields).")


if __name__ == "__main__":
    main()
