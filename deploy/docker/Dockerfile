# syntax=docker/dockerfile:1
# Seal Miriel Multi-Session Browser - container image (Docker or Podman).
# Build from the repository root:  docker build -f deploy/docker/Dockerfile -t seal-msb .
ARG PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1.63.0-noble

FROM ${PLAYWRIGHT_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
# Behind a TLS-intercepting proxy, pass its CA without baking it into the image:
#   docker build --secret id=npm_ca,src=/path/ca.crt ...
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -s /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY shared shared
COPY backend backend
COPY frontend frontend
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -s /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm run build && npm prune --omit=dev --no-audit --no-fund

FROM ${PLAYWRIGHT_IMAGE}
# X server, VNC server (unix socket only), XFCE window manager and fonts.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xvfb x11vnc xauth xfwm4 dbus dbus-x11 tini fonts-noto-color-emoji fonts-noto-cjk pci.ids \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data && chown pwuser:pwuser /data
# Optional extra browsers (docker compose: EXTRA_BROWSERS in .env), e.g. "brave opera".
ARG EXTRA_BROWSERS=""
COPY scripts/install-browser.sh /tmp/msb-install/scripts/install-browser.sh
COPY scripts/lib/common.sh /tmp/msb-install/scripts/lib/common.sh
RUN if [ -n "$EXTRA_BROWSERS" ]; then \
      MSB_IN_IMAGE=1 bash /tmp/msb-install/scripts/install-browser.sh $EXTRA_BROWSERS --yes; \
    fi \
 && rm -rf /tmp/msb-install /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build --chown=root:root /app/package.json ./
COPY --from=build --chown=root:root /app/node_modules node_modules
COPY --from=build --chown=root:root /app/shared/package.json shared/package.json
COPY --from=build --chown=root:root /app/shared/dist shared/dist
COPY --from=build --chown=root:root /app/backend/package.json backend/package.json
COPY --from=build --chown=root:root /app/backend/dist backend/dist
COPY --from=build --chown=root:root /app/frontend/dist frontend/dist
COPY --chown=root:root scripts/browser-check.mjs scripts/browser-check.mjs

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    TRUST_PROXY=127.0.0.0/8,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16 \
    DATA_DIR=/data \
    LOG_DIR=/data/logs \
    FRONTEND_DIST=/app/frontend/dist \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    HOME=/data

USER pwuser
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["tini", "--"]
CMD ["sh", "-c", "node backend/dist/cli/check-env.js && exec node backend/dist/index.js"]
