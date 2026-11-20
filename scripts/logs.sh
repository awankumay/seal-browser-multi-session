#!/usr/bin/env bash
# Check logs.
#   scripts/logs.sh app [-f] [-n 200]      service log (journald / container)
#   scripts/logs.sh errors [-n 200]        warnings and errors only
#   scripts/logs.sh session <ID> [-f]      one browser session's operator log
#   scripts/logs.sh sessions               list session log files
#   scripts/logs.sh nginx [-f]             Nginx access/error log for the dashboard
#   scripts/logs.sh tunnel [-f]            Cloudflare Tunnel log
source "$(dirname "$0")/lib/common.sh"

WHAT="${1:-app}"; shift || true
SESSION=""
if [[ "$WHAT" == session ]]; then SESSION="${1:-}"; shift || true; [[ "$SESSION" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$ ]] || die "usage: $0 session <ID>"; fi
FOLLOW=0 LINES=200
while [[ $# -gt 0 ]]; do
  case "$1" in
    -f|--follow) FOLLOW=1; shift ;;
    -n) LINES="$2"; shift 2 ;;
    *) die "unknown option: $1" ;;
  esac
done
MODE="$(detect_mode)"

pretty() {
  # Render JSON lines (pino / session logs) as "time level message"; pass anything else through.
  if have jq; then
    jq -Rr 'fromjson? // . | if type=="object" then "\(.time // "") \((.level|tostring) // "") \(if .sessionId then "["+.sessionId+"] " else "" end)\(.msg // .message // "")" else . end'
  else cat; fi
}

FF=(); (( FOLLOW )) && FF=(-f)
# podman-compose 1.0.x has no --no-log-prefix (and does not prefix lines anyway).
NP=(--no-log-prefix); [[ "$(compose_cmd 2>/dev/null)" == podman-compose ]] && NP=()

case "$WHAT" in
  app|errors)
    if [[ "$MODE" == container ]]; then
      if [[ "$WHAT" == errors ]]; then compose logs "${NP[@]}" --tail "$LINES" seal-msb | grep -E '"level":(40|50|60)' | pretty
      else compose logs "${NP[@]}" --tail "$LINES" "${FF[@]}" seal-msb | pretty; fi
    else
      prio=(); [[ "$WHAT" == errors ]] && prio=(-p warning)
      journalctl -u "$MSB_SERVICE" -o cat -n "$LINES" --no-pager "${prio[@]}" "${FF[@]}" | { if [[ "$WHAT" == errors ]]; then grep -E '"level":(40|50|60)|^[^{]' ; else cat; fi; } | pretty
    fi
    ;;
  session)
    if [[ "$MODE" == container ]]; then
      compose exec seal-msb tail -n "$LINES" "${FF[@]}" "/data/logs/sessions/$SESSION.log" | pretty
    else
      f="$MSB_LOG_DIR/sessions/$SESSION.log"
      [[ -r "$f" ]] || die "no log for session $SESSION ($f); run with sudo?"
      tail -n "$LINES" "${FF[@]}" "$f" | pretty
    fi
    ;;
  sessions)
    if [[ "$MODE" == container ]]; then compose exec seal-msb ls -la /data/logs/sessions
    else ls -la "$MSB_LOG_DIR/sessions"; fi
    ;;
  nginx)
    tail -n "$LINES" "${FF[@]}" /var/log/nginx/seal-msb.error.log /var/log/nginx/seal-msb.access.log
    ;;
  tunnel)
    if [[ "$MODE" == container ]]; then compose logs --tail "$LINES" "${FF[@]}" cloudflared
    else journalctl -u cloudflared -n "$LINES" --no-pager "${FF[@]}"; fi
    ;;
  *) sed -n '2,8p' "$0"; exit 1 ;;
esac
