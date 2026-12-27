# Winkit computer: an XFCE desktop in a container, with a controller any model
# can use. Multi-arch (amd64 + arm64); the Oracle VPS is aarch64. Sessions run
# it read-only with every capability dropped (daemon/computer/container-spec.mjs):
# the only writable places are the workspace mount and tmpfs.
ARG BASE_IMAGE=debian:bookworm-slim
ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE} AS node

FROM ${BASE_IMAGE}
# Optional heavy layer (Blender ~1 GB+): build with --build-arg INSTALL_BLENDER=1.
ARG INSTALL_BLENDER=0
ARG CLAUDE_CODE_VERSION=latest

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
       ca-certificates chromium curl git procps ripgrep \
       xvfb x11vnc tigervnc-tools novnc websockify x11-xserver-utils \
       xfwm4 xfce4-panel xfce4-session xfce4-settings xfdesktop4 xfce4-terminal thunar mousepad \
       adwaita-icon-theme fonts-dejavu-core fonts-noto-color-emoji dbus-x11 libglib2.0-bin \
       at-spi2-core gir1.2-atspi-2.0 python3-gi python3-pil python3-websocket \
       tesseract-ocr tesseract-ocr-eng xdotool \
  && if [ "$INSTALL_BLENDER" = "1" ]; then \
       apt-get install -y --no-install-recommends blender libegl1 libgl1-mesa-dri; \
     fi \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --create-home --uid 10001 winkit \
  && mkdir -p /home/winkit/workspace /home/winkit/.vnc /home/winkit/.local /opt/winkit \
  && chown -R winkit:winkit /home/winkit

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN node /usr/local/lib/node_modules/npm/bin/npm-cli.js install -g --prefix /usr/local \
      "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
  && claude --version

COPY entrypoint.sh /usr/local/bin/winkit-computer-entrypoint
COPY winkit_desk.py desk-mcp.cjs desk-tools.json seed-claude.cjs egress-proxy.cjs /opt/winkit/
# Chromium's own sandbox needs privileges the session spec drops; the container
# is the boundary. Current Chromium ignores --remote-debugging-address and only
# listens on container loopback, so the entrypoint relays 9222 to it.
RUN chmod 0755 /usr/local/bin/winkit-computer-entrypoint /opt/winkit/winkit_desk.py \
  && ln -s /opt/winkit/winkit_desk.py /usr/local/bin/desk \
  && printf '%s\n' '#!/bin/sh' \
       'exec /usr/bin/chromium --no-sandbox --disable-dev-shm-usage --no-first-run --no-default-browser-check --hide-crash-restore-bubble \' \
       '  --force-renderer-accessibility --remote-debugging-port=9223 ${https_proxy:+--proxy-server="$https_proxy"} \' \
       '  --user-data-dir="${WINKIT_BROWSER_PROFILE:-$HOME/workspace/.winkit-computer/browser-profile}" "$@"' \
       > /usr/local/bin/chromium \
  && chmod 0755 /usr/local/bin/chromium

ENV HOME=/home/winkit DISPLAY=:99 WINKIT_RESOLUTION=1280x800x24 LANG=C.UTF-8 PYTHONDONTWRITEBYTECODE=1 \
    GTK_MODULES=gail:atk-bridge NO_AT_BRIDGE=0 \
    WINKIT_COMPUTER_HOME=/home/winkit/workspace/.winkit-computer \
    CLAUDE_CONFIG_DIR=/home/winkit/workspace/.winkit-computer/claude DISABLE_AUTOUPDATER=1
WORKDIR /home/winkit/workspace
# 6080 = noVNC, 9222 = CDP relay (both published on host loopback only). Raw VNC
# 5900 and the desk API 7070 stay on container loopback.
EXPOSE 6080 9222
USER winkit
HEALTHCHECK --interval=15s --timeout=8s --start-period=20s --retries=3 \
  CMD test -S /tmp/.X11-unix/X99 && bash -c 'exec 3<>/dev/tcp/127.0.0.1/5900; head -c 3 <&3 | grep -q RFB' && curl -fsS --noproxy '*' http://127.0.0.1:6080/ >/dev/null && desk status >/dev/null || exit 1
# Git tree of this directory: lets a deploy tell whether an image matches its source.
ARG SRC_TREE=dev
LABEL winkit.src=${SRC_TREE}
ENTRYPOINT ["/usr/local/bin/winkit-computer-entrypoint"]
