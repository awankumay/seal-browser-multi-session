#!/usr/bin/env bash
# Start | Stop | Restart | Status of the service (standalone systemd or containers).
#   scripts/service.sh start|stop|restart|status|enable|disable [--dry-run]
source "$(dirname "$0")/lib/common.sh"

ACTION="${1:-status}"; shift || true
[[ "${1:-}" == --dry-run ]] && DRY_RUN=1
MODE="$(detect_mode)"

case "$MODE" in
  standalone)
    case "$ACTION" in
      start|stop|restart|enable|disable)
        require_root
        [[ "$ACTION" == stop ]] && info "stopping: browsers close gracefully, sessions that were running restart on next start"
        run systemctl "$ACTION" "$MSB_SERVICE"
        [[ "$ACTION" == start || "$ACTION" == restart ]] && health_check
        ;;
      status)
        systemctl --no-pager status "$MSB_SERVICE" || true
        echo
        curl -fsS --max-time 3 http://127.0.0.1:8080/api/health && echo || warn "health endpoint not reachable"
        ;;
      *) die "unknown action: $ACTION (start|stop|restart|status|enable|disable)" ;;
    esac
    ;;
  container)
    case "$ACTION" in
      start) compose up -d; health_check ;;
      stop) compose stop ;;
      restart) compose restart; health_check ;;
      status) compose ps; curl -fsS --max-time 3 http://127.0.0.1:8080/api/health && echo || warn "health endpoint not reachable" ;;
      enable|disable) info "containers use restart: unless-stopped; nothing to $ACTION" ;;
      *) die "unknown action: $ACTION (start|stop|restart|status)" ;;
    esac
    ;;
  *) die "deployment mode unknown: run scripts/setup.sh first (or set MSB_MODE=standalone|container)" ;;
esac
