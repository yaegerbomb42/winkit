# Winkit computer session image: GUI desktop in a container (Xvfb + fluxbox
# + x11vnc + noVNC + Chromium + xterm). debian:bookworm-slim is multi-arch
# (amd64 + arm64), so this builds natively on the Oracle Ampere aarch64 VPS.
# Sessions run it read-only/cap-drop-ALL via daemon/computer/container-spec.mjs;
# the only writable paths are the workspace bind mount and tmpfs.
FROM debian:bookworm-slim

# Optional heavy layer (Blender ~1 GB+): build with --build-arg INSTALL_BLENDER=1.
# Blender on 1-2 vCPU software rendering is usable for scripting/headless
# renders, not interactive sculpting — see docs/computer-service.md.
ARG INSTALL_BLENDER=0

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
       ca-certificates chromium curl fluxbox fonts-dejavu-core novnc x11-xserver-utils \
       procps tigervnc-tools websockify x11vnc xterm xvfb \
  && if [ "$INSTALL_BLENDER" = "1" ]; then \
       apt-get install -y --no-install-recommends blender libegl1 libgl1-mesa-dri; \
     fi \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --create-home --uid 10001 winkit \
  && mkdir -p /home/winkit/workspace /home/winkit/.vnc \
  && chown -R winkit:winkit /home/winkit

COPY entrypoint.sh /usr/local/bin/winkit-computer-entrypoint
# Chromium's own sandbox needs privileges the session spec drops
# (cap-drop ALL + no-new-privileges); the container is the boundary.
RUN chmod 0755 /usr/local/bin/winkit-computer-entrypoint \
  && printf '#!/bin/sh\nexec /usr/bin/chromium --no-sandbox --disable-dev-shm-usage --remote-debugging-port=9222 --remote-debugging-address=0.0.0.0 --user-data-dir="${WINKIT_BROWSER_PROFILE:-$HOME/workspace/.winkit-computer/browser-profile}" "$@"\n' \
       > /usr/local/bin/chromium \
  && chmod 0755 /usr/local/bin/chromium

ENV HOME=/home/winkit DISPLAY=:99 WINKIT_RESOLUTION=1280x800x24
WORKDIR /home/winkit/workspace
# 6080 = noVNC (published loopback-only by the spec). Raw VNC 5900 is
# bound to container localhost by x11vnc -localhost and never published.
EXPOSE 6080 9222
USER winkit
HEALTHCHECK --interval=15s --timeout=3s --retries=3 \
  CMD test -S /tmp/.X11-unix/X99 && DISPLAY=:99 xsetroot -solid "#1a1d23" && bash -c 'exec 3<>/dev/tcp/127.0.0.1/5900; head -c 3 <&3 | grep -q RFB' && curl -fsS http://127.0.0.1:6080/ >/dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/winkit-computer-entrypoint"]
