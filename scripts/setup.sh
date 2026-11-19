#!/usr/bin/env bash
# First-time setup ("Setup First") for the Seal Miriel Multi-Session Browser.
#
#   sudo scripts/setup.sh --mode standalone [--domain msb.example.com --email you@example.com]
#   sudo scripts/setup.sh --mode container  [--install-engine docker|podman]
#
# Idempotent: re-running keeps the existing env file, data and profiles.
source "$(dirname "$0")/lib/common.sh"

usage() {
  cat <<USAGE
Usage: sudo $0 [options]

  --mode standalone|container   Deployment mode (default: standalone)
  --domain NAME                 Public DNS name for Nginx/HTTPS (default: server hostname)
  --email ADDRESS               With --domain: obtain a Let's Encrypt certificate via certbot
  --allow-cidr CIDR             Restrict dashboard access to this network (repeatable), e.g. a VPN subnet
  --max-sessions N              MAX_SESSIONS for a new env file (default 2)
  --admin-user NAME             ADMIN_USERNAME for a new env file (default admin)
  --admin-password-file FILE    Read the admin password from FILE instead of prompting
  --no-nginx                    Do not configure Nginx (e.g. Cloudflare Tunnel only)
  --no-firewall                 Do not touch ufw
  --install-engine docker|podman  Container mode: install the engine with apt, only when no
                                Docker/Podman is installed yet (an existing one is always used)
  --yes                         Do not ask for confirmation
  --dry-run                     Print what would be done, change nothing
USAGE
}

MODE=standalone DOMAIN="" EMAIL="" MAX_SESSIONS=2 ADMIN_USER=admin PW_FILE="" NGINX=1 FIREWALL=1 ENGINE=""
ALLOW_CIDRS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode) MODE="$2"; shift 2 ;;
    --domain) DOMAIN="$2"; shift 2 ;;
    --email) EMAIL="$2"; shift 2 ;;
    --allow-cidr) ALLOW_CIDRS+=("$2"); shift 2 ;;
    --max-sessions) MAX_SESSIONS="$2"; shift 2 ;;
    --admin-user) ADMIN_USER="$2"; shift 2 ;;
    --admin-password-file) PW_FILE="$2"; shift 2 ;;
    --no-nginx) NGINX=0; shift ;;
    --no-firewall) FIREWALL=0; shift ;;
    --install-engine) ENGINE="$2"; shift 2 ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "unknown option: $1" ;;
  esac
done
[[ "$MODE" == standalone || "$MODE" == container ]] || die "--mode must be standalone or container"
[[ "$MAX_SESSIONS" =~ ^[1-8]$ ]] || die "--max-sessions must be 1-8"
require_root

admin_password() {
  if [[ -n "${MSB_ADMIN_PASSWORD:-}" ]]; then printf '%s' "$MSB_ADMIN_PASSWORD"
  elif [[ -n "$PW_FILE" ]]; then tr -d '\n' <"$PW_FILE"
  else read_password_twice
  fi
}

check_os() {
  if [[ -r /etc/os-release ]]; then
    . /etc/os-release
    [[ "${ID:-}" == ubuntu && "${VERSION_ID:-}" == 24.04 ]] || warn "tested on Ubuntu 24.04 LTS; detected ${PRETTY_NAME:-unknown}"
  fi
  [[ "$(uname -m)" == x86_64 ]] || warn "tested on x86_64; detected $(uname -m)"
}

# Write a new env file from .env.example with generated secrets. Never overwrites.
create_env_file() {
  local target="$1" hash_cmd="$2" mode_overrides="$3"
  if [[ -f "$target" ]]; then
    ok "keeping existing env file $target"
    return
  fi
  info "creating $target"
  if [[ "$DRY_RUN" == 1 ]]; then info "[dry-run] would generate secrets and ask for the admin password"; return; fi
  local pw hash secret
  pw="$(admin_password)"
  hash="$(printf '%s' "$pw" | eval "$hash_cmd")"
  unset pw
  [[ "$hash" == scrypt:* ]] || die "password hashing failed"
  secret="$(openssl rand -hex 32)"
  umask 077
  cp "$MSB_REPO_DIR/.env.example" "$target"
  env_set "$target" ADMIN_USERNAME "$ADMIN_USER"
  env_set "$target" ADMIN_PASSWORD_HASH "$hash"
  env_set "$target" SESSION_SECRET "$secret"
  env_set "$target" MAX_SESSIONS "$MAX_SESSIONS"
  local kv
  for kv in $mode_overrides; do env_set "$target" "${kv%%=*}" "${kv#*=}"; done
  ok "env file created (admin user: $ADMIN_USER)"
}

# ------------------------------------------------------------------ standalone

install_packages() {
  info "installing system packages"
  run apt-get update -q
  run env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends \
    ca-certificates curl gnupg rsync openssl jq \
    xvfb x11vnc xauth xfwm4 dbus dbus-x11 fonts-noto-color-emoji fonts-noto-cjk fonts-liberation \
    nginx ufw apparmor pci.ids
}

install_node() {
  local major=0
  have node && major="$(node -p 'process.versions.node.split(".")[0]')"
  if (( major >= MSB_NODE_MAJOR )); then ok "Node.js $(node -v) present"; return; fi
  info "installing Node.js ${MSB_NODE_MAJOR}.x from NodeSource"
  run install -d -m 0755 /etc/apt/keyrings
  if [[ "$DRY_RUN" != 1 ]]; then
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
    echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${MSB_NODE_MAJOR}.x nodistro main" >/etc/apt/sources.list.d/nodesource.list
  fi
  run apt-get update -q
  run apt-get install -y -q nodejs
}

create_user_and_dirs() {
  if id "$MSB_USER" >/dev/null 2>&1; then ok "user $MSB_USER exists"
  else
    info "creating system user $MSB_USER"
    run useradd --system --home-dir "$MSB_DATA_DIR" --shell /usr/sbin/nologin --user-group "$MSB_USER"
  fi
  run install -d -m 0755 -o root -g root "$MSB_APP_DIR"
  run install -d -m 0700 -o "$MSB_USER" -g "$MSB_USER" "$MSB_DATA_DIR"
  run install -d -m 0750 -o "$MSB_USER" -g "$MSB_USER" "$MSB_LOG_DIR"
  run install -d -m 0750 -o root -g "$MSB_USER" "$MSB_ETC_DIR"
  run install -d -m 0700 -o root -g root "$MSB_BACKUP_DIR"
}

deploy_code() {
  info "deploying application to $MSB_APP_DIR"
  run rsync -a --delete \
    --exclude .git --exclude node_modules --exclude 'data/' --exclude 'logs/' --exclude backups \
    --exclude .env --exclude '.env.*' --include .env.example --exclude test-results --exclude ms-playwright \
    "$MSB_REPO_DIR/" "$MSB_APP_DIR/"
  (cd "$MSB_APP_DIR" && run env PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --no-audit --no-fund)
  (cd "$MSB_APP_DIR" && run npm run build)
  (cd "$MSB_APP_DIR" && run npm prune --omit=dev --no-audit --no-fund)
  info "installing Playwright Chromium and its system libraries"
  (cd "$MSB_APP_DIR" && run env PLAYWRIGHT_BROWSERS_PATH="$MSB_APP_DIR/ms-playwright" npx --yes playwright install chromium)
  (cd "$MSB_APP_DIR" && run npx --yes playwright install-deps chromium)
  run chown -R root:root "$MSB_APP_DIR"
  run chmod -R go-w "$MSB_APP_DIR"
}

install_apparmor() {
  if [[ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" != 1 ]]; then
    ok "unprivileged user namespaces not restricted; AppArmor profile not required"
    return
  fi
  if have apparmor_parser && [[ -d /etc/apparmor.d ]]; then
    info "installing AppArmor profile for the Chromium sandbox"
    run install -m 0644 "$MSB_REPO_DIR/deploy/apparmor/seal-msb-chromium" /etc/apparmor.d/seal-msb-chromium
    run apparmor_parser -r /etc/apparmor.d/seal-msb-chromium || warn "could not load AppArmor profile; see docs/troubleshooting.md"
  fi
}

install_systemd() {
  info "installing systemd unit"
  install_unit_file "$MSB_REPO_DIR/deploy/systemd/seal-msb.service"
  run systemctl daemon-reload
  run systemctl enable "$MSB_SERVICE"
  run systemctl restart "$MSB_SERVICE"
}

install_nginx() {
  local name="${DOMAIN:-$(hostname -f 2>/dev/null || hostname)}" cert key
  info "configuring Nginx for $name"
  if [[ -n "$DOMAIN" && -n "$EMAIL" ]]; then
    run env DEBIAN_FRONTEND=noninteractive apt-get install -y -q certbot
    cert="/etc/letsencrypt/live/$DOMAIN/fullchain.pem"; key="/etc/letsencrypt/live/$DOMAIN/privkey.pem"
  else
    cert="$MSB_ETC_DIR/tls/selfsigned.crt"; key="$MSB_ETC_DIR/tls/selfsigned.key"
    if [[ ! -f "$cert" ]]; then
      warn "no --domain + --email given: using a self-signed certificate for $name (browsers will warn)"
      run install -d -m 0750 -o root -g root "$MSB_ETC_DIR/tls"
      run openssl req -x509 -newkey rsa:3072 -nodes -days 825 -subj "/CN=$name" -addext "subjectAltName=DNS:$name" -keyout "$key" -out "$cert" 2>/dev/null
      run chmod 0600 "$key"
    fi
  fi
  # Allow-list include (empty file = allow from anywhere the firewall allows).
  if [[ "$DRY_RUN" != 1 ]]; then
    {
      echo "# Managed by scripts/setup.sh"
      for c in "${ALLOW_CIDRS[@]}"; do echo "allow $c;"; done
      (( ${#ALLOW_CIDRS[@]} )) && echo "allow 127.0.0.1;" && echo "deny all;"
      true
    } >/etc/nginx/seal-msb-allow.conf
  fi
  if [[ "$DRY_RUN" != 1 ]]; then
    sed -e "s|__SERVER_NAME__|$name|g" -e "s|__CERT__|$cert|g" -e "s|__KEY__|$key|g" \
      "$MSB_REPO_DIR/deploy/nginx/seal-msb.conf" >/etc/nginx/sites-available/seal-msb
    # Hosts without IPv6 cannot bind [::]; drop those listen lines.
    [[ -e /proc/net/if_inet6 ]] || sed -i '/listen \[::\]/d' /etc/nginx/sites-available/seal-msb
  fi
  # Another site already answering for this name would shadow (or be shadowed by) ours.
  local other
  other="$(grep -RlsE "^[[:space:]]*server_name[^;]*[[:space:]]${name//./\\.}([[:space:]]|;)" /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null \
    | while read -r f; do [[ "$(readlink -f "$f")" == /etc/nginx/sites-available/seal-msb ]] || echo "$f"; done || true)"
  [[ -z "$other" ]] || warn "server_name $name is also used by: $other (Nginx will pick one of them; use a separate --domain)"
  run ln -sf /etc/nginx/sites-available/seal-msb /etc/nginx/sites-enabled/seal-msb
  if [[ -n "$DOMAIN" && -n "$EMAIL" && ! -f "$cert" ]]; then
    # Bootstrap: serve HTTP only for the ACME challenge, then obtain the certificate.
    run rm -f /etc/nginx/sites-enabled/seal-msb
    run systemctl reload nginx
    run certbot certonly --webroot -w /var/www/html -d "$DOMAIN" --email "$EMAIL" --agree-tos --non-interactive
    run ln -sf /etc/nginx/sites-available/seal-msb /etc/nginx/sites-enabled/seal-msb
  fi
  if [[ "$DRY_RUN" == 1 ]]; then run nginx -t; run systemctl reload nginx; return; fi
  # Never leave an existing Nginx with a config it cannot load: on error, take our site out
  # again so your other sites keep working, and stop.
  if ! nginx -t >/dev/null 2>&1; then
    nginx -t 2>&1 | sed 's/^/     /' >&2 || true
    rm -f /etc/nginx/sites-enabled/seal-msb
    die "nginx -t failed with the seal-msb site enabled; the site was disabled again and Nginx was not reloaded (see docs/troubleshooting.md#nginx-conflicts)"
  fi
  systemctl reload nginx
}

configure_firewall() {
  have ufw || { warn "ufw not installed; configure your firewall manually (docs/security.md)"; return; }
  info "firewall rules (ufw): allow SSH, HTTP(S) only; backend 8080, VNC and X stay closed"
  run ufw allow OpenSSH 2>/dev/null || run ufw allow 22/tcp
  if (( NGINX )); then
    if (( ${#ALLOW_CIDRS[@]} )); then
      for c in "${ALLOW_CIDRS[@]}"; do run ufw allow from "$c" to any port 443 proto tcp; done
      run ufw allow 80/tcp
    else
      run ufw allow 80/tcp
      run ufw allow 443/tcp
    fi
  fi
  if ufw status | grep -q "Status: inactive"; then
    if confirm "ufw is inactive. Enable it now (SSH stays allowed)?"; then run ufw --force enable; else warn "ufw left inactive"; fi
  fi
  run ufw status verbose
}

setup_standalone() {
  check_os
  if [[ "$(cat "$MSB_REPO_DIR/.msb-mode" 2>/dev/null)" == container ]]; then
    die "a container install exists in this checkout; remove it first: scripts/uninstall.sh --mode container (data volume is kept)"
  fi
  install_packages
  install_node
  create_user_and_dirs
  deploy_code
  install_apparmor
  create_env_file "$MSB_ENV_FILE" "node '$MSB_APP_DIR/backend/dist/cli/hash-password.js'" ""
  run chown root:"$MSB_USER" "$MSB_ENV_FILE"
  run chmod 0640 "$MSB_ENV_FILE"
  info "validating env file"
  [[ "$DRY_RUN" == 1 ]] || (set -a; . "$MSB_ENV_FILE"; set +a; node "$MSB_APP_DIR/backend/dist/cli/check-env.js")
  save_mode standalone
  install_systemd
  (( NGINX )) && install_nginx
  (( FIREWALL )) && configure_firewall
  health_check || die "service is not healthy: run scripts/logs.sh app"
  ok "standalone setup complete"
  cat <<DONE

  Dashboard:  https://${DOMAIN:-<this-server>}/   (user: $(env_get "$MSB_ENV_FILE" ADMIN_USERNAME))
  Service:    scripts/service.sh status | restart
  Logs:       scripts/logs.sh app -f
  Tunnel:     sudo scripts/cloudflare-tunnel.sh --token <TOKEN>   (optional)
DONE
}

# ------------------------------------------------------------------ container

setup_container() {
  check_os
  if [[ -f "/etc/systemd/system/$MSB_SERVICE.service" ]]; then
    die "a standalone install exists (service $MSB_SERVICE); remove it first: sudo scripts/uninstall.sh --mode standalone (data is kept)"
  fi
  # An engine that is already installed is always used as is: never apt-install over it
  # (docker.io from Ubuntu conflicts with docker-ce/containerd.io from Docker's repo).
  local c
  if c="$(compose_cmd)"; then
    [[ -z "$ENGINE" ]] || ok "a container engine is already installed; ignoring --install-engine $ENGINE"
  elif have docker || have podman; then
    if have docker && dpkg -s docker-ce >/dev/null 2>&1; then
      die "Docker CE is installed but the compose plugin is missing: sudo apt-get install docker-compose-plugin"
    elif have docker; then
      die "Docker is installed but 'docker compose' is missing: sudo apt-get install docker-compose-v2 (Ubuntu docker.io) or the compose plugin from your Docker source"
    else
      die "Podman is installed but no compose provider was found: sudo apt-get install podman-compose"
    fi
  elif [[ -n "$ENGINE" ]]; then
    info "installing container engine: $ENGINE"
    run apt-get update -q
    case "$ENGINE" in
      docker) run env DEBIAN_FRONTEND=noninteractive apt-get install -y -q docker.io docker-compose-v2 ;;
      podman) run env DEBIAN_FRONTEND=noninteractive apt-get install -y -q podman podman-compose ;;
      *) die "--install-engine must be docker or podman" ;;
    esac
    c="$(compose_cmd)" || die "container engine installed but compose is still not available"
  else
    die "no Docker/Podman found. Install one, or re-run with --install-engine docker|podman"
  fi
  ok "using: $c"
  if [[ "$c" == docker* ]] && ! docker info >/dev/null 2>&1; then
    die "the Docker daemon is not reachable: sudo systemctl enable --now docker"
  fi
  info "building image"
  build_image
  local engine; engine="$(engine_cmd)" || engine=docker
  create_env_file "$MSB_REPO_DIR/.env" "$engine run --rm -i --entrypoint node localhost/seal-msb:latest backend/dist/cli/hash-password.js" \
    "HOST=0.0.0.0 DATA_DIR=/data LOG_DIR=/data/logs TRUST_PROXY=127.0.0.0/8,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16"
  run chmod 0600 "$MSB_REPO_DIR/.env"
  save_mode container
  info "starting containers"
  # Only seal-msb: podman-compose 1.0.x ignores `profiles:` and would also start cloudflared.
  compose up -d seal-msb
  health_check "http://127.0.0.1:$(env_get "$MSB_REPO_DIR/.env" MSB_HOST_PORT | grep . || echo 8080)/api/health" || die "container is not healthy: run scripts/logs.sh app"
  if (( NGINX )) && [[ -n "$DOMAIN" ]]; then
    if have nginx && have openssl; then ok "using the installed Nginx"
    else run env DEBIAN_FRONTEND=noninteractive apt-get install -y -q nginx openssl; fi
    install_nginx
    (( FIREWALL )) && configure_firewall
  fi
  ok "container setup complete"
  cat <<DONE

  Local access:  ssh -L 8080:127.0.0.1:8080 <server>  then open http://localhost:8080/
  Public access: sudo scripts/cloudflare-tunnel.sh --token <TOKEN>   or  --domain with Nginx
  Service:       scripts/service.sh status | restart
  Logs:          scripts/logs.sh app -f
DONE
}

case "$MODE" in
  standalone) setup_standalone ;;
  container) setup_container ;;
esac
