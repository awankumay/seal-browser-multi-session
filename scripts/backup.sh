#!/usr/bin/env bash
# Back up browser profiles, session state and the env file.
#   sudo scripts/backup.sh [--dest DIR] [--stop] [--include-logs] [--dry-run]
# --stop stops the service during the copy for a consistent snapshot (recommended);
# without it, profiles in use are copied live and the newest data may be incomplete.
# Archives contain login cookies: they are written mode 0600; store them encrypted.
source "$(dirname "$0")/lib/common.sh"

DEST="$MSB_BACKUP_DIR" STOP=0 LOGS=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dest) DEST="$2"; shift 2 ;;
    --stop) STOP=1; shift ;;
    --include-logs) LOGS=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) sed -n '2,7p' "$0"; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done
MODE="$(detect_mode)"
STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="$DEST/seal-msb-$STAMP.tar.gz"
# Caches are large and rebuildable; profiles keep cookies, local storage and IndexedDB.
EXCLUDES=(--exclude='*/Cache/*' --exclude='*/Code Cache/*' --exclude='*/GPUCache/*' --exclude='*/GrShaderCache/*' --exclude='*/ShaderCache/*' --exclude='*/Crashpad/*' --exclude='*/Singleton*')

run install -d -m 0700 "$DEST"
was_running=0
if [[ "$MODE" == standalone ]]; then
  require_root
  if (( STOP )) && systemctl is-active --quiet "$MSB_SERVICE"; then was_running=1; info "stopping service for a consistent backup"; run systemctl stop "$MSB_SERVICE"; fi
  parts=(-C / "${MSB_DATA_DIR#/}/sessions" "${MSB_DATA_DIR#/}/state" "${MSB_ENV_FILE#/}")
  (( LOGS )) && parts+=("${MSB_LOG_DIR#/}")
  info "writing $ARCHIVE"
  if [[ "$DRY_RUN" == 1 ]]; then
    printf '[dry-run] tar -czf %s %s\n' "$ARCHIVE" "${parts[*]}"
    du -sh "$MSB_DATA_DIR/sessions" 2>/dev/null || true
  else
    rc=0
    (umask 077; tar "${EXCLUDES[@]}" --warning=no-file-changed -czf "$ARCHIVE" "${parts[@]}") || rc=$?
    # GNU tar exits 1 when files changed while being read (live profiles): archive is usable.
    (( rc == 1 )) && warn "some files changed during the copy; use --stop for a fully consistent snapshot"
    (( rc > 1 )) && die "tar failed (exit $rc)"
  fi
  (( was_running )) && run systemctl start "$MSB_SERVICE"
else
  if (( STOP )); then was_running=1; compose stop seal-msb; fi
  vol="seal-msb_msb-data"   # <compose project name>_<volume>
  engine="$(engine_cmd)" || die "no container engine"
  info "writing $ARCHIVE from volume $vol"
  run cp "$MSB_REPO_DIR/.env" "$DEST/seal-msb-$STAMP.env"
  run chmod 0600 "$DEST/seal-msb-$STAMP.env"
  inc="sessions state"; (( LOGS )) && inc="$inc logs"
  run "$engine" run --rm --user 0 -v "$vol:/data:ro" -v "$DEST:/backup" --entrypoint tar localhost/seal-msb:latest \
    "${EXCLUDES[@]}" -czf "/backup/seal-msb-$STAMP.tar.gz" -C /data $inc
  (( was_running )) && compose start seal-msb
fi
[[ "$DRY_RUN" == 1 ]] || { chmod 0600 "$ARCHIVE"; ok "backup written: $ARCHIVE ($(du -h "$ARCHIVE" | cut -f1))"; }
