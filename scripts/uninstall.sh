#!/usr/bin/env bash
# Uninstall the Seal Miriel Multi-Session Browser.
#
#   sudo scripts/uninstall.sh [--mode standalone|container] [--purge] [--tunnel] [--dry-run] [--yes]
#
# Removes only what scripts/setup.sh created for this app. It never stops, reloads with a
# broken config, or removes Nginx itself, never touches other Nginx sites, never changes
# firewall rules and never removes shared packages (nginx, node, xvfb, docker, ...).
#
# Default: keeps browser profiles/state, the env file, logs and backups, so a later
# setup.sh picks them up again. --purge also deletes those (after a confirmation) and the
# sealmsb user. Backups in /var/backups/seal-msb are always kept.
#
#   --tunnel   also remove the cloudflared service installed by cloudflare-tunnel.sh
#              (only if that tunnel is used for this app alone)
source "$(dirname "$0")/lib/common.sh"

MODE="" PURGE=0 TUNNEL=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode) MODE="$2"; shift 2 ;;
    --purge) PURGE=1; shift ;;
    --tunnel) TUNNEL=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done
[[ -n "$MODE" ]] || MODE="$(detect_mode)"
[[ "$MODE" == standalone || "$MODE" == container ]] \
  || die "cannot detect the installed mode; pass --mode standalone|container"

# rm -rf only on the absolute paths this app owns.
remove_path() {
  local p="$1"
  case "$p" in
    ''|/|/opt|/etc|/var|/var/lib|/var/log|/usr|/home|/root|/srv) die "refusing to remove '$p'" ;;
    /*) ;;
    *) die "refusing to remove relative path '$p'" ;;
  esac
  if [[ -e "$p" || -L "$p" ]]; then run rm -rf -- "$p"; [[ "$DRY_RUN" == 1 ]] || ok "removed $p"; fi
}

remove_nginx_site() {
  local changed=0 f
  for f in /etc/nginx/sites-enabled/seal-msb /etc/nginx/sites-available/seal-msb /etc/nginx/seal-msb-allow.conf; do
    if [[ -e "$f" || -L "$f" ]]; then run rm -f -- "$f"; [[ "$DRY_RUN" == 1 ]] || ok "removed $f"; changed=1; fi
  done
  (( changed )) || { ok "no seal-msb Nginx site installed"; return; }
  have nginx || return 0
  if [[ "$DRY_RUN" == 1 ]]; then run nginx -t; run systemctl reload nginx; return; fi
  if nginx -t >/dev/null 2>&1; then
    if systemctl is-active --quiet nginx 2>/dev/null; then run systemctl reload nginx; ok "Nginx reloaded; your other sites are untouched"; fi
  else
    # Not caused by us (our files are gone): leave the running Nginx alone.
    warn "nginx -t reports an error in the remaining configuration; Nginx was NOT reloaded:"
    nginx -t 2>&1 | sed 's/^/     /' >&2 || true
  fi
}

firewall_notes() {
  have ufw || return 0
  warn "firewall rules were left unchanged (other services may use them). To remove the ones setup added:"
  warn "  sudo ufw status numbered      then e.g.  sudo ufw delete allow 443/tcp   /   sudo ufw delete allow 80/tcp"
}

confirm_purge() {
  (( PURGE )) || return 0
  warn "--purge permanently deletes browser profiles (game logins), state, logs and the config/env file."
  warn "Make a backup first if unsure: sudo scripts/msb.sh backup --stop"
  confirm "Delete all Seal MSB data?" || die "aborted; nothing was removed"
}

uninstall_standalone() {
  require_root
  confirm_purge
  confirm "Uninstall the standalone service '$MSB_SERVICE'?" || die "aborted"

  info "stopping and disabling $MSB_SERVICE"
  if [[ -f "/etc/systemd/system/$MSB_SERVICE.service" ]]; then
    run systemctl disable --now "$MSB_SERVICE" || warn "could not stop $MSB_SERVICE"
  fi
  remove_path "/etc/systemd/system/$MSB_SERVICE.service"
  run systemctl daemon-reload || true

  info "removing the Nginx site (Nginx itself keeps running)"
  remove_nginx_site

  if [[ -f /etc/apparmor.d/seal-msb-chromium ]]; then
    info "removing the AppArmor profile"
    if have apparmor_parser; then run apparmor_parser -R /etc/apparmor.d/seal-msb-chromium 2>/dev/null || true; fi
    remove_path /etc/apparmor.d/seal-msb-chromium
  fi

  if (( TUNNEL )); then
    info "removing the cloudflared service"
    local tflags=(--uninstall)
    if [[ "$DRY_RUN" == 1 ]]; then tflags+=(--dry-run); fi
    "$MSB_REPO_DIR/scripts/cloudflare-tunnel.sh" "${tflags[@]}"
  fi

  info "removing application files"
  remove_path "$MSB_APP_DIR"
  remove_path "$MSB_APP_DIR.prev"
  remove_path "$MSB_ETC_DIR/mode"
  remove_path "$MSB_REPO_DIR/.msb-mode"

  if (( PURGE )); then
    info "purging data, logs and configuration"
    remove_path "$MSB_DATA_DIR"
    remove_path "$MSB_LOG_DIR"
    remove_path "$MSB_ETC_DIR"
    if id "$MSB_USER" >/dev/null 2>&1; then
      run userdel "$MSB_USER" || warn "could not remove user $MSB_USER"
      ok "removed user $MSB_USER"
    fi
  else
    ok "kept: $MSB_DATA_DIR (profiles), $MSB_ETC_DIR (env file, TLS), $MSB_LOG_DIR, user $MSB_USER"
  fi
  if [[ -d "$MSB_BACKUP_DIR" ]]; then ok "kept backups: $MSB_BACKUP_DIR"; fi
  if compgen -G "/etc/letsencrypt/live/*/" >/dev/null; then
    warn "Let's Encrypt certificates were kept; remove one with: sudo certbot delete --cert-name <domain>"
  fi
  firewall_notes
  ok "standalone uninstall complete (packages such as nginx, nodejs and xvfb were kept)"
}

uninstall_container() {
  confirm_purge
  confirm "Stop and remove the Seal MSB containers?" || die "aborted"
  if compose_cmd >/dev/null 2>&1; then
    info "removing containers"
    if (( PURGE )); then compose --profile tunnel down -v --remove-orphans
    else compose --profile tunnel down --remove-orphans; fi
    if (( PURGE )); then
      local engine; engine="$(engine_cmd)" || engine=""
      if [[ -n "$engine" ]]; then run "$engine" image rm localhost/seal-msb:latest 2>/dev/null || true; fi
    fi
  else
    warn "no Docker/Podman compose found; skipping container removal"
  fi
  if have nginx && [[ -e /etc/nginx/sites-enabled/seal-msb || -e /etc/nginx/sites-available/seal-msb ]]; then
    [[ "$DRY_RUN" == 1 || $EUID -eq 0 ]] || die "run as root to remove the Nginx site (sudo $0 --mode container ...)"
    info "removing the Nginx site (Nginx itself keeps running)"
    remove_nginx_site
  fi
  remove_path "$MSB_REPO_DIR/.msb-mode"
  if (( PURGE )); then
    remove_path "$MSB_REPO_DIR/.env"
  else
    ok "kept: data volume seal-msb_msb-data and $MSB_REPO_DIR/.env"
  fi
  firewall_notes
  ok "container uninstall complete"
}

case "$MODE" in
  standalone) uninstall_standalone ;;
  container) uninstall_container ;;
esac
