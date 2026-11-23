# syntax=docker/dockerfile:1
# Egress proxy for session pods (SESSION_EGRESS_PROXY). No dependencies besides Node.
#   docker build -f deploy/egress/Dockerfile -t seal-msb-egress .
ARG NODE_IMAGE=node:22-alpine
FROM ${NODE_IMAGE}
WORKDIR /app
COPY --chmod=0444 deploy/egress/egress-proxy.mjs ./egress-proxy.mjs
ENV PORT=3128
USER 65534:65534
EXPOSE 3128
CMD ["node", "/app/egress-proxy.mjs"]
