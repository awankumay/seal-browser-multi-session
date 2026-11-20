#!/usr/bin/env bash
# Shared helpers for the Seal Miriel Multi-Session Browser scripts.
# shellcheck disable=SC2034

set -Eeuo pipefail

MSB_REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MSB_APP_DIR="${MSB_APP_DIR:-/opt/seal-msb}"
MSB_DATA_DIR="${MSB_DATA_DIR:-/var/lib/seal-msb}"
MSB_LOG_DIR="${MSB_LOG_DIR:-/var/log/seal-msb}"
MSB_ETC_DIR="${MSB_ETC_DIR:-/etc/seal-msb}"
MSB_ENV_FILE="${MSB_ENV_FILE:-$MSB_ETC_DIR/seal-msb.env}"
MSB_USER="${MSB_USER:-sealmsb}"
MSB_SERVICE="seal-msb"
MSB_BACKUP_DIR="${MSB_BACKUP_DIR:-/var/backups/seal-msb}"
MSB_NODE_MAJOR="${MSB_NODE_MAJOR:-22}"
DRY_RUN="${DRY_RUN:-0}"
ASSUME_YES="${ASSUME_YES:-0}"

if [[ -t 1 ]]; then
  C_RED=$'\e[31m'; C_GRN=$'\e[32m'; C_YLW=$'\e[33m'; C_BLU=$'\e[34m'; C_DIM=$'\e[2m'; C_OFF=$'\e[0m'
else
  C_RED=''; C_GRN=''; C_YLW=''; C_BLU=''; C_DIM=''; C_OFF=''
fi

info() { printf '%s==>%s %s\n' "$C_BLU" "$C_OFF" "$*"; }
ok()   { printf '%s ok%s %s\n' "$C_GRN" "$C_OFF" "$*"; }
warn() { printf '%swarn%s %s\n' "$C_YLW" "$C_OFF" "$*" >&2; }
die()  { printf '%serror%s %s\n' "$C_RED" "$C_OFF" "$*" >&2; exit 1; }

trap 'die "command failed (line $LINENO): $BASH_COMMAND"' ERR

# Run a command, or only print it in --dry-run mode.
run() {
  if [[ "$DRY_RUN" == 1 ]]; then
    printf '%s[dry-run]%s %s\n' "$C_DIM" "$C_OFF" "$*"
  else
    "$@"
  fi
}

require_root() {
  [[ "$DRY_RUN" == 1 ]] && return 0
  [[ $EUID -eq 0 ]] || die "run as root (sudo $0 $*)"
}

confirm() {
  [[ "$ASSUME_YES" == 1 || "$DRY_RUN" == 1 ]] && return 0
  local reply
  read -r -p "$1 [y/N] " reply
  [[ "$reply" =~ ^[Yy]$ ]]
}

have() { command -v "$1" >/dev/null 2>&1; }

# Deployment mode is remembered after setup: standalone | container
mode_file() {
  if [[ -d "$MSB_ETC_DIR" ]]; then echo "$MSB_ETC_DIR/mode"; else echo "$MSB_REPO_DIR/.msb-mode"; fi
}

detect_mode() {
  if [[ -n "${MSB_MODE:-}" ]]; then echo "$MSB_MODE"; return; fi
  local f
  for f in "$MSB_ETC_DIR/mode" "$MSB_REPO_DIR/.msb-mode"; do
    if [[ -r "$f" ]]; then cat "$f"; return; fi
  done
  if [[ -f /etc/systemd/system/$MSB_SERVICE.service ]]; then echo standalone; return; fi
  if [[ -f "$MSB_REPO_DIR/.env" ]]; then echo container; return; fi
  echo unknown
}

save_mode() {
  local m="$1"
  if [[ "$m" == standalone ]]; then
    run install -d -m 0750 -o root -g "$MSB_USER" "$MSB_ETC_DIR"
    [[ "$DRY_RUN" == 1 ]] || echo "$m" >"$MSB_ETC_DIR/mode"
  else
    [[ "$DRY_RUN" == 1 ]] || echo "$m" >"$MSB_REPO_DIR/.msb-mode"
  fi
}

# Container engine: prints the compose command (docker compose | podman compose | podman-compose)
compose_cmd() {
  if [[ -n "${MSB_COMPOSE:-}" ]]; then echo "$MSB_COMPOSE"; return; fi
  if have docker && docker compose version >/dev/null 2>&1; then echo "docker compose"; return; fi
  if have podman && podman compose version >/dev/null 2>&1; then echo "podman compose"; return; fi
  if have podman-compose; then echo "podman-compose"; return; fi
  if have docker-compose && docker-compose version >/dev/null 2>&1; then echo "docker-compose"; return; fi
  return 1
}

compose() {
  local c
  c="$(compose_cmd)" || die "no container engine found: install Docker (docker.io + docker-compose-v2) or Podman (podman + podman-compose)"
  (cd "$MSB_REPO_DIR" && run $c "$@")
}

engine_cmd() {
  if have docker && docker info >/dev/null 2>&1; then echo docker; elif have podman; then echo podman; else return 1; fi
}

# Read KEY from an env file without sourcing it.
env_get() {
  local file="$1" key="$2"
  [[ -r "$file" ]] || return 0
  grep -E "^${key}=" "$file" | tail -n1 | cut -d= -f2- || true
}

# Set KEY=VALUE in an env file (in place, keeps everything else).
env_set() {
  local file="$1" key="$2" value="$3"
  if [[ "$DRY_RUN" == 1 ]]; then printf '%s[dry-run]%s set %s in %s\n' "$C_DIM" "$C_OFF" "$key" "$file"; return; fi
  if grep -qE "^${key}=" "$file"; then
    local tmp; tmp="$(mktemp)"
    awk -v k="$key" -v v="$value" 'BEGIN{FS=OFS="="} $1==k {print k "=" v; next} {print}' "$file" >"$tmp"
    cat "$tmp" >"$file"; rm -f "$tmp"
  else
    printf '%s=%s\n' "$key" "$value" >>"$file"
  fi
}

health_check() {
  local url="${1:-http://127.0.0.1:8080/api/health}" tries="${2:-30}"
  [[ "$DRY_RUN" == 1 ]] && { info "[dry-run] would wait for $url"; return 0; }
  for ((i = 0; i < tries; i++)); do
    if curl -fsS --max-time 3 "$url" >/dev/null 2>&1; then ok "health check passed ($url)"; return 0; fi
    sleep 2
  done
  warn "health check failed: $url"
  return 1
}

read_password_twice() {
  local a b
  read -r -s -p "Admin password (min 12 characters): " a; echo >&2
  read -r -s -p "Repeat password: " b; echo >&2
  [[ "$a" == "$b" ]] || die "passwords do not match"
  [[ ${#a} -ge 12 ]] || die "password must be at least 12 characters"
  printf '%s' "$a"
}

# Build the image with the engine directly (works the same for Docker and Podman).
# MSB_BUILD_CA_FILE: CA bundle of a TLS-intercepting proxy, passed as a build secret.
build_image() {
  local engine; engine="$(engine_cmd)" || die "no container engine found"
  local extra=()
  [[ -n "${MSB_BUILD_CA_FILE:-}" ]] && extra+=(--secret "id=npm_ca,src=$MSB_BUILD_CA_FILE")
  # Extra browsers baked into the image (EXTRA_BROWSERS in .env, e.g. "brave opera").
  # docker build does not read .env itself, unlike docker compose build.
  local browsers
  browsers="${EXTRA_BROWSERS:-$(env_get "$MSB_REPO_DIR/.env" EXTRA_BROWSERS)}"
  browsers="${browsers//\"/}"; browsers="${browsers//\'/}"
  if [[ -n "${browsers// /}" ]]; then
    info "including extra browsers in the image: $browsers"
    extra+=(--build-arg "EXTRA_BROWSERS=$browsers")
  fi
  # Podman defaults to the OCI image format, which drops HEALTHCHECK; keep Docker's format.
  [[ "$engine" == podman ]] && extra+=(--format docker)
  (( $# )) && extra+=("$@")
  (cd "$MSB_REPO_DIR" && run "$engine" build "${extra[@]}" -f deploy/docker/Dockerfile -t localhost/seal-msb:latest .)
}

# Install the systemd unit, pointing it at the node binary actually installed.
install_unit_file() {
  local src="$1" node_bin
  node_bin="$(command -v node || echo /usr/bin/node)"
  if [[ "$DRY_RUN" == 1 ]]; then info "[dry-run] install $src -> /etc/systemd/system/$MSB_SERVICE.service (node: $node_bin)"; return; fi
  sed "s#/usr/bin/node #$node_bin #g" "$src" >"/etc/systemd/system/$MSB_SERVICE.service"
  chmod 0644 "/etc/systemd/system/$MSB_SERVICE.service"
}
