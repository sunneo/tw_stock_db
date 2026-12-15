#!/bin/bash
set -u
mkdir -p /state/home /workspace/.muse-bridge/inbox /workspace/.muse-bridge/outbox
# only the bridge dir under the bind mount is ever written by us

# Debian firefox-esr keeps its profile in ~/.config/mozilla; muse-cli looks in ~/.mozilla
mkdir -p /state/home/.mozilla /state/home/.config/mozilla
ln -sfn /state/home/.config/mozilla/firefox /state/home/.mozilla/firefox

# --- Login desktop (only used until muse-cli has valid cookies) ---
Xvfb :99 -screen 0 1280x800x24 >/dev/null 2>&1 &
sleep 1
x11vnc -display :99 -forever -shared -nopw -localhost -rfbport 5900 -quiet >/dev/null 2>&1 &
websockify --web=/usr/share/novnc 6080 localhost:5900 >/dev/null 2>&1 &

exec python3 /app/bridge.py
