# syntax=docker/dockerfile:1
# Session pod image (SaaS, SESSION_RUNTIME=container): one container per browser session.
# Holds only the X server, the window manager, the VNC server and Chromium; no backend code,
# no secrets. Build from the repository root:
#   docker build -f deploy/session/Dockerfile -t seal-msb-session .
ARG PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1.63.0-noble
FROM ${PLAYWRIGHT_IMAGE}
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xvfb x11vnc xauth xfwm4 dbus dbus-x11 tini fonts-noto-color-emoji fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/* \
 # Only Chromium runs here; drop the other Playwright browsers.
 && rm -rf /ms-playwright/firefox-* /ms-playwright/webkit-* /ms-playwright/chromium_headless_shell-* \
 && mkdir -p /profile /run/session
# Managed policy: no password manager, autofill, sync, sign-in or downloads (task 2.11).
COPY deploy/session/policy.json /etc/chromium/policies/managed/seal-msb.json
COPY deploy/session/policy.json /etc/opt/chrome/policies/managed/seal-msb.json
# Playwright's Chromium is a Chrome for Testing build, which reads its own directory.
COPY deploy/session/policy.json /etc/opt/chrome_for_testing/policies/managed/seal-msb.json
COPY --chmod=0755 deploy/session/session-entrypoint.sh /usr/local/bin/msb-session
ENV HOME=/tmp/home
# The backend runs the container with --user, --read-only and --cap-drop ALL.
USER pwuser
ENTRYPOINT ["tini", "--", "/usr/local/bin/msb-session"]
