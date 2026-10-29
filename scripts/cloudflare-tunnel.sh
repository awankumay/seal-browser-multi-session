#!/usr/bin/env bash
# Deploy with Cloudflare Tunnel: publish the dashboard without opening inbound ports.
#
# A) Dashboard-managed tunnel (recommended):
#    1. Cloudflare Zero Trust > Networks > Tunnels > Create tunnel (cloudflared) > copy the token.
#    2. Add a Public Hostname, e.g. msb.example.com, service:
#         standalone: http://localhost:8080      container: http://seal-msb:8080
#    3. sudo scripts/cloudflare-tunnel.sh --token <TOKEN>
#
# B) Locally-managed tunnel (standalone only, interactive browser login):
#    sudo scripts/cloudflare-tunnel.sh --hostname msb.example.com [--name seal-msb]
#
# Other: --status, --uninstall, --dry-run
# Protect the hostname with a Cloudflare Access policy as well (docs/deployment-cloudflare.md).
source "$(dirname "$0")/lib/common.sh"

TOKEN="" HOSTNAME_="" NAME="seal-msb" ACTION=install
while [[ $# -gt 0 ]]; do
  case "$1" in
    --token) TOKEN="$2"; shift 2 ;;
    --token-file) TOKEN="$(tr -d '\n' <"$2")"; shift 2 ;;
    --hostname) HOSTNAME_="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --status) ACTION=status; shift ;;
    --uninstall) ACTION=uninstall; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done
MODE="$(detect_mode)"
[[ "$MODE" == unknown ]] && die "run scripts/setup.sh first"

install_cloudflared_pkg() {
  if have cloudflared; then ok "cloudflared $(cloudflared --version 2>&1 | head -1)"; return; fi
  info "installing cloudflared from pkg.cloudflare.com"
  run install -d -m 0755 /usr/share/keyrings
  if [[ "$DRY_RUN" != 1 ]]; then
    curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg
    echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" >/etc/apt/sources.list.d/cloudflared.list
  fi
  run apt-get update -q
  run apt-get install -y -q cloudflared
}

post_install_notes() {
  cat <<NOTES

Next steps:
  * Open https://<your-hostname>/ and log in. HTTPS is terminated by Cloudflare.
  * Add a Cloudflare Access application for the hostname (email OTP or SSO) so only
    you can even reach the login page.
  * No inbound ports are needed for the tunnel. If you do not use Nginx, you can remove
    the public 80/443 rules:  sudo ufw delete allow 80/tcp; sudo ufw delete allow 443/tcp
  * Logs: scripts/logs.sh tunnel -f
NOTES
}

if [[ "$ACTION" == status ]]; then
  if [[ "$MODE" == container ]]; then compose ps cloudflared; else systemctl --no-pager status cloudflared || true; fi
  exit 0
fi

if [[ "$MODE" == container ]]; then
  ENV_FILE="$MSB_REPO_DIR/.env"
  if [[ "$ACTION" == uninstall ]]; then compose --profile tunnel stop cloudflared; compose --profile tunnel rm -f cloudflared; ok "tunnel container removed"; exit 0; fi
  [[ -n "$TOKEN" ]] || die "container mode needs --token (dashboard-managed tunnel, service http://seal-msb:8080)"
  env_set "$ENV_FILE" CLOUDFLARE_TUNNEL_TOKEN "$TOKEN"
  run chmod 0600 "$ENV_FILE"
  compose --profile tunnel up -d
  ok "Cloudflare Tunnel container started"
  post_install_notes
  exit 0
fi

# standalone
require_root
if [[ "$ACTION" == uninstall ]]; then
  run cloudflared service uninstall || true
  ok "cloudflared service removed (package kept)"
  exit 0
fi
install_cloudflared_pkg

if [[ -n "$TOKEN" ]]; then
  if systemctl list-unit-files cloudflared.service >/dev/null 2>&1 && systemctl is-enabled cloudflared >/dev/null 2>&1; then
    warn "a cloudflared service already exists; replacing its token"
    run cloudflared service uninstall || true
  fi
  # The token is stored by cloudflared in its systemd unit (root only).
  run cloudflared service install "$TOKEN"
elif [[ -n "$HOSTNAME_" ]]; then
  CF_DIR=/etc/cloudflared
  run install -d -m 0750 "$CF_DIR"
  if [[ ! -f /root/.cloudflared/cert.pem ]]; then
    info "log in to Cloudflare in the browser window/URL shown below"
    run cloudflared tunnel login
  fi
  if ! cloudflared tunnel info "$NAME" >/dev/null 2>&1; then run cloudflared tunnel create "$NAME"; fi
  TUNNEL_ID="$(cloudflared tunnel list -o json 2>/dev/null | jq -r --arg n "$NAME" '.[] | select(.name==$n) | .id' | head -1)"
  [[ -n "$TUNNEL_ID" || "$DRY_RUN" == 1 ]] || die "could not determine tunnel id"
  run cp "/root/.cloudflared/$TUNNEL_ID.json" "$CF_DIR/$TUNNEL_ID.json"
  run chmod 0600 "$CF_DIR/$TUNNEL_ID.json"
  if [[ -f "$CF_DIR/config.yml" ]] && ! confirm "$CF_DIR/config.yml exists. Replace it?"; then die "aborted"; fi
  if [[ "$DRY_RUN" != 1 ]]; then
    sed -e "s|__TUNNEL_ID__|$TUNNEL_ID|g" -e "s|__HOSTNAME__|$HOSTNAME_|g" "$MSB_REPO_DIR/deploy/cloudflared/config.yml.example" >"$CF_DIR/config.yml"
  fi
  run cloudflared tunnel route dns "$NAME" "$HOSTNAME_"
  run cloudflared --config "$CF_DIR/config.yml" service install
else
  die "give --token <TOKEN> or --hostname <name>"
fi
run systemctl enable --now cloudflared
run systemctl restart cloudflared
ok "Cloudflare Tunnel running"
post_install_notes
