#!/usr/bin/env bash
# One entry point for every operational task.
#   scripts/msb.sh setup [...]        first-time setup (standalone | container)
#   scripts/msb.sh update | rebuild   update from git / rebuild current checkout
#   scripts/msb.sh start|stop|restart|status
#   scripts/msb.sh logs [app|errors|session ID|nginx|tunnel] [-f]
#   scripts/msb.sh tunnel --token T   deploy with Cloudflare Tunnel
#   scripts/msb.sh backup | restore ARCHIVE
#   scripts/msb.sh diagnose [--browser]
#   scripts/msb.sh uninstall [--purge]  remove the app (keeps data unless --purge)
#   scripts/msb.sh check-env | hash-password
DIR="$(cd "$(dirname "$0")" && pwd)"
cmd="${1:-help}"; shift || true
case "$cmd" in
  setup) exec "$DIR/setup.sh" "$@" ;;
  update) exec "$DIR/update.sh" "$@" ;;
  rebuild) exec "$DIR/update.sh" --rebuild "$@" ;;
  start|stop|restart|status|enable|disable) exec "$DIR/service.sh" "$cmd" "$@" ;;
  logs) exec "$DIR/logs.sh" "$@" ;;
  tunnel|cloudflare) exec "$DIR/cloudflare-tunnel.sh" "$@" ;;
  backup) exec "$DIR/backup.sh" "$@" ;;
  restore) exec "$DIR/restore.sh" "$@" ;;
  diagnose) exec "$DIR/diagnose.sh" "$@" ;;
  uninstall) exec "$DIR/uninstall.sh" "$@" ;;
  check-env)
    source "$DIR/lib/common.sh"
    if [[ "$(detect_mode)" == container ]]; then compose exec -T seal-msb node backend/dist/cli/check-env.js
    else (set -a; . "$MSB_ENV_FILE"; set +a; node "$MSB_APP_DIR/backend/dist/cli/check-env.js"); fi ;;
  hash-password)
    source "$DIR/lib/common.sh"
    if [[ -f "$MSB_APP_DIR/backend/dist/cli/hash-password.js" ]]; then exec node "$MSB_APP_DIR/backend/dist/cli/hash-password.js"
    else exec node "$MSB_REPO_DIR/backend/dist/cli/hash-password.js"; fi ;;
  *) sed -n '2,11p' "$0" ;;
esac
