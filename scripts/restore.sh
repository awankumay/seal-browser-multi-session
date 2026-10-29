#!/usr/bin/env bash
# Restore browser profiles and session state from a backup archive.
#   sudo scripts/restore.sh ARCHIVE [--dry-run] [--force]
# Without --force the restore refuses to overwrite existing session data. With --force the
# current data is first moved aside to <data>.pre-restore-<timestamp> (nothing is deleted).
# The env file inside the archive is restored only if none exists.
source "$(dirname "$0")/lib/common.sh"

ARCHIVE="" FORCE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --force) FORCE=1; shift ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) ARCHIVE="$1"; shift ;;
  esac
done
[[ -r "$ARCHIVE" ]] || die "usage: $0 ARCHIVE [--dry-run] [--force]"
MODE="$(detect_mode)"
[[ "$MODE" == standalone ]] || die "container restore: see docs/operations.md (Backup and restore)"
require_root

info "archive contents (sessions):"
tar -tzf "$ARCHIVE" | grep -E '^[^/]+/[^/]+/[^/]+/sessions/[^/]+/$' | sed 's#.*/sessions/##' | sort -u || true

if systemctl is-active --quiet "$MSB_SERVICE"; then
  [[ "$DRY_RUN" == 1 ]] && warn "service is running (would need to be stopped)" || die "stop the service first: sudo scripts/service.sh stop"
fi

existing=0
[[ -d "$MSB_DATA_DIR/sessions" && -n "$(ls -A "$MSB_DATA_DIR/sessions" 2>/dev/null)" ]] && existing=1
if (( existing && !FORCE )); then
  die "$MSB_DATA_DIR/sessions already has data. Re-run with --force to move it aside first."
fi
if (( existing )); then
  aside="$MSB_DATA_DIR.pre-restore-$(date +%Y%m%d-%H%M%S)"
  info "moving current data to $aside"
  run install -d -m 0700 -o "$MSB_USER" -g "$MSB_USER" "$aside"
  run mv "$MSB_DATA_DIR/sessions" "$aside/"
  [[ -d "$MSB_DATA_DIR/state" ]] && run mv "$MSB_DATA_DIR/state" "$aside/"
fi

info "extracting"
members=("${MSB_DATA_DIR#/}/sessions" "${MSB_DATA_DIR#/}/state")
run tar -xzf "$ARCHIVE" -C / "${members[@]}"
if [[ ! -f "$MSB_ENV_FILE" ]] && tar -tzf "$ARCHIVE" "${MSB_ENV_FILE#/}" >/dev/null 2>&1; then
  run tar -xzf "$ARCHIVE" -C / "${MSB_ENV_FILE#/}"
  run chown root:"$MSB_USER" "$MSB_ENV_FILE"; run chmod 0640 "$MSB_ENV_FILE"
fi
run chown -R "$MSB_USER:$MSB_USER" "$MSB_DATA_DIR"
run chmod 0700 "$MSB_DATA_DIR"
ok "restore complete. Start with: sudo scripts/service.sh start"
