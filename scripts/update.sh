#!/usr/bin/env bash
# Update | Rebuild the application.
#   sudo scripts/update.sh              git pull + rebuild + restart
#   sudo scripts/update.sh --rebuild    rebuild current checkout without pulling
#   options: --branch NAME  --no-restart  --dry-run
# Data, browser profiles and the env file are never touched.
source "$(dirname "$0")/lib/common.sh"

PULL=1 RESTART=1 BRANCH=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --rebuild|--no-pull) PULL=0; shift ;;
    --branch) BRANCH="$2"; shift 2 ;;
    --no-restart) RESTART=0; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) sed -n '2,7p' "$0"; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done
MODE="$(detect_mode)"
[[ "$MODE" == unknown ]] && die "run scripts/setup.sh first"

if (( PULL )); then
  info "updating source in $MSB_REPO_DIR"
  [[ -d "$MSB_REPO_DIR/.git" ]] || die "$MSB_REPO_DIR is not a git checkout; use --rebuild"
  if [[ -n "$(git -C "$MSB_REPO_DIR" status --porcelain --untracked-files=no)" ]]; then
    die "local changes in $MSB_REPO_DIR; commit or stash them first"
  fi
  [[ -n "$BRANCH" ]] && run git -C "$MSB_REPO_DIR" checkout "$BRANCH"
  run git -C "$MSB_REPO_DIR" pull --ff-only
  ok "now at $(git -C "$MSB_REPO_DIR" log -1 --format='%h %s')"
fi

if [[ "$MODE" == standalone ]]; then
  require_root
  info "keeping a rollback copy in $MSB_APP_DIR.prev"
  run rsync -a --delete "$MSB_APP_DIR/" "$MSB_APP_DIR.prev/"
  run rsync -a --delete \
    --exclude .git --exclude node_modules --exclude 'data/' --exclude 'logs/' --exclude backups \
    --exclude .env --exclude '.env.*' --include .env.example --exclude test-results --exclude ms-playwright \
    "$MSB_REPO_DIR/" "$MSB_APP_DIR/"
  (cd "$MSB_APP_DIR" && run env PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --no-audit --no-fund)
  (cd "$MSB_APP_DIR" && run npm run build)
  (cd "$MSB_APP_DIR" && run npm prune --omit=dev --no-audit --no-fund)
  # A Playwright upgrade may need a newer Chromium build.
  (cd "$MSB_APP_DIR" && run env PLAYWRIGHT_BROWSERS_PATH="$MSB_APP_DIR/ms-playwright" npx --yes playwright install chromium)
  run chown -R root:root "$MSB_APP_DIR"
  install_unit_file "$MSB_APP_DIR/deploy/systemd/seal-msb.service"
  run systemctl daemon-reload
  info "validating env file"
  [[ "$DRY_RUN" == 1 ]] || (set -a; . "$MSB_ENV_FILE"; set +a; node "$MSB_APP_DIR/backend/dist/cli/check-env.js")
  if (( RESTART )); then
    run systemctl restart "$MSB_SERVICE"
    if ! health_check; then
      warn "new version is unhealthy. Roll back with:"
      warn "  sudo rsync -a --delete $MSB_APP_DIR.prev/ $MSB_APP_DIR/ && sudo systemctl restart $MSB_SERVICE"
      exit 1
    fi
  fi
else
  info "rebuilding container image"
  build_image --pull
  tunnel=()
  services=(seal-msb)  # named: podman-compose 1.0.x ignores `profiles:`
  if [[ -n "$(env_get "$MSB_REPO_DIR/.env" CLOUDFLARE_TUNNEL_TOKEN 2>/dev/null)" ]]; then
    tunnel=(--profile tunnel)
    services+=(cloudflared)
    info "pulling the cloudflared image"
    compose "${tunnel[@]}" pull cloudflared
  fi
  if (( RESTART )); then
    # --force-recreate: podman-compose 1.0.x keeps the old container on `up -d` after a rebuild.
    compose "${tunnel[@]}" up -d --force-recreate "${services[@]}"
    health_check || die "container is unhealthy after update: scripts/logs.sh app"
  fi
fi
ok "update complete"
