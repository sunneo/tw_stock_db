# Muse-in-a-box built on the open-source muse-cli (https://github.com/nikships/muse-cli, MIT).
# muse-cli talks to muse.ai directly (no browser at runtime). Firefox + noVNC exist only for the one-time login,
# because muse-cli can read Firefox cookies on Linux (Chrome cookies are encrypted there).
FROM python:3.12-slim-bookworm
ARG MUSE_CLI_VERSION=0.3.18

RUN apt-get update && apt-get install -y --no-install-recommends \
      firefox-esr xvfb x11vnc novnc websockify ca-certificates procps \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir muse-cli==${MUSE_CLI_VERSION}

COPY container/ /app/
RUN chmod +x /app/entrypoint.sh

# HOME lives on the state volume: ~/.config/muse-cli (cookies) and ~/.mozilla (login profile) persist.
ENV HOME=/state/home DISPLAY=:99 MUSE_NO_UPDATE_CHECK=1 PYTHONUNBUFFERED=1
ENTRYPOINT ["/app/entrypoint.sh"]
