# muse-bridge — muse.ai as a "subagent" for Claude, built on the open-source muse-cli

Base: [nikships/muse-cli](https://github.com/nikships/muse-cli) (MIT, unofficial), pinned to PyPI `muse-cli==0.3.18`
(audited: it only contacts muse.ai and, unless `MUSE_NO_UPDATE_CHECK=1` which we set, PyPI).
It speaks muse.ai's own gateway protocol, so no browser/extension/Playwright is needed at runtime.

Container = muse-cli + a Firefox/noVNC desktop used only for the first login + a stdlib Python bridge.

## Use
1. Double-click `muse-up.cmd` (or `node launcher/muse-up.mjs`).
   - muse.ai: it opens http://127.0.0.1:6080 (noVNC). Log in to muse.ai in the Firefox you see; the bridge then runs
     `muse-cli auth export --browser firefox` by itself, closes Firefox, and goes `ready`. Cookies persist in the `muse-state` volume.
2. Claude asks: `node launcher/ask-muse.mjs --workspace <dir> --session research "summarize this" --file notes.md`
   - `--session NAME` = its own muse side chat (created once via `session-start`, id kept in `sessions.json`); omit = main chat.
   - `--new-chat` restarts that session; `--status` shows `muse-cli status`.
   - Async ping-pong: `--no-wait` prints an id; later `--collect <id>`.
3. Files Muse produces are downloaded to `workspace/.muse-bridge/files/<id>/` and listed in the reply.

## How Muse "sees" the workspace
muse.ai runs the agent on **its own VM**, so it cannot mount your folder. Instead the bridge acts as its file tool:
every request starts with a preamble + a manifest (file names and sizes, max 300; `.git`, `node_modules`, dotdirs, `.env*`,
keys are hidden). Muse then asks for what it needs with lines in its reply, and the bridge answers in the same chat
(max 12 rounds per request; `"tools": false` disables):

    @@list <dir>   @@read <path> [offset] [length]   @@grep <regex> [dir]   @@write <path> ... @@end

Reads are chunked (default 20 000 chars, max 40 000) and confined to the workspace; writes go only to `workspace/muse-out/`.
Whatever Muse reads is sent to muse.ai's servers. `--file` still exists for inlining a small file directly.
Muse's own generated artifacts are downloaded to `workspace/.muse-bridge/files/<id>/`.

## Native mode (experimental, needs a one-time probe)
muse-cli 0.3.18 only reaches Muse's VM filesystem through `raw` (`fs.list/read/write/mkdir/search`, plus `node.*`), and the
request bodies are undocumented. After login run:

    docker exec muse-bridge python3 /app/native_probe.py            # read-only probes
    docker exec muse-bridge python3 /app/native_probe.py --write    # also writes/reads/deletes ONE scratch file on your Muse VM

If a write+read round trip verifies, it saves `.muse-bridge/native.json`; from then on each request first mirrors changed text
files (<= 1 MB, same deny rules) to `workspace/mirror/` on the VM, tells Muse to read them directly and save output under
`workspace/muse-out/`, and pulls that folder back (best effort, flat). Any native error falls back to the `@@` protocol.
Read-only probe result (real account, 2026-12-16): `fs.list {"path":"workspace"}` works and returns `{path, entries:[{name,type:file|directory,size,modifiedAt,read_only}]}`; paths must be relative (absolute -> `invalid_params`); `fs.stat` returns `{kind,size,modified_ms}`; `node.list` shows only the Chrome extension node (`browser.endpoint.v1`), no file capability. `fs.write/read` shapes still unverified. Not verified by me otherwise: paste the probe output if it fails; error texts usually name the fields.

## Protocol (`workspace/.muse-bridge/`)
`inbox/<id>.json {id, session, prompt, files[], newChat?, wait?}` → `outbox/<id>.json {id, status, reply, files?, raw}`;
`status.json` = `need-login | ready | busy`.

## Security notes
- Cookies (`hatch_sess`) are stored in the volume at `/state/home/.config/muse-cli/cookies.txt` (mode 600). Whoever has them is you on muse.ai: don't share the volume.
- noVNC and nothing else is published, on 127.0.0.1 only.
- Scripts never see your password; you type it in the Firefox inside the container.
- muse-cli is an unofficial client of an undocumented protocol; it may break or violate terms. Several forks exist — use the pinned upstream, not random forks (they handle your login cookies).
