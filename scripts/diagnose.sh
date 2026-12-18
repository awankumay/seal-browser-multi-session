#!/usr/bin/env bash
# Collect diagnostics for troubleshooting (read-only; safe to run any time).
#   sudo scripts/diagnose.sh [--browser]     --browser also runs a live Chromium/WebGL/game check
source "$(dirname "$0")/lib/common.sh"
trap - ERR
set +e
BROWSER=0; [[ "${1:-}" == --browser ]] && BROWSER=1
MODE="$(detect_mode)"
section() { printf '\n%s## %s%s\n' "$C_BLU" "$1" "$C_OFF"; }
check() { if have "$1"; then ok "$1: $($1 ${2:---version} 2>&1 | head -1)"; else warn "$1 missing"; fi; }

section "System"
. /etc/os-release 2>/dev/null; echo "OS: ${PRETTY_NAME:-?}  kernel: $(uname -r)  arch: $(uname -m)  mode: $MODE"
echo "CPU: $(nproc) cores  load: $(cut -d' ' -f1-3 /proc/loadavg)"
free -h | sed -n '1,2p'
df -h "$MSB_DATA_DIR" 2>/dev/null || df -h /
echo "GPU devices: $(ls /dev/dri 2>/dev/null | tr '\n' ' ' || true)${C_DIM}(none = software WebGL via SwiftShader)${C_OFF}"
if grep -qi microsoft /proc/version 2>/dev/null; then
  echo "WSL2: /dev/dxg $([[ -e /dev/dxg ]] && echo present || echo MISSING)  libd3d12 $([[ -e /usr/lib/wsl/lib/libd3d12.so ]] && echo present || echo MISSING)${C_DIM}(container: see compose.override.wsl.example.yaml)${C_OFF}"
fi

section "Tools"
check node -v; check Xvfb -help; check x11vnc -version; check xauth -V; check xfwm4 --version; check dbus-run-session --version
check nginx -v; check cloudflared --version; check docker --version; check podman --version

section "Chromium sandbox prerequisites"
echo "kernel.apparmor_restrict_unprivileged_userns = $(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo n/a)"
if have aa-status; then aa-status 2>/dev/null | grep -q seal-msb-chromium && ok "AppArmor profile seal-msb-chromium loaded" || warn "AppArmor profile seal-msb-chromium not loaded"; fi
ls -d "$MSB_APP_DIR"/ms-playwright/chromium-*/ 2>/dev/null || warn "no Playwright Chromium in $MSB_APP_DIR/ms-playwright"

section "Service"
if [[ "$MODE" == container ]]; then compose ps; else systemctl --no-pager --lines=0 status "$MSB_SERVICE" 2>&1 | head -5; fi
curl -fsS --max-time 3 http://127.0.0.1:8080/api/health && echo || warn "health endpoint unreachable"

section "Listening ports (expect only 22, 80/443 public; 8080 on 127.0.0.1; no 59xx VNC, no 6000+ X, no 9222 CDP)"
ss -ltnp 2>/dev/null | awk 'NR==1 || $4 ~ /:(22|80|443|8080|59[0-9][0-9]|60[0-9][0-9]|9222)$/'

section "Firewall"
have ufw && ufw status verbose 2>/dev/null | head -20

section "X displays in use"
ls -la /tmp/.X11-unix/ 2>/dev/null; ls /tmp/.X*-lock 2>/dev/null
[[ -d /run/seal-msb ]] && ls -la /run/seal-msb

section "Env file"
if [[ "$MODE" == standalone && -r "$MSB_ENV_FILE" ]]; then
  stat -c '%a %U:%G %n' "$MSB_ENV_FILE"
  (set -a; . "$MSB_ENV_FILE"; set +a; node "$MSB_APP_DIR/backend/dist/cli/check-env.js")
elif [[ "$MODE" == container ]]; then compose exec -T seal-msb node backend/dist/cli/check-env.js; fi

section "Recent errors"
"$(dirname "$0")/logs.sh" errors -n 30 2>/dev/null | tail -30

if (( BROWSER )); then
  section "Live browser / WebGL / game check"
  if [[ "$MODE" == container ]]; then
    compose exec -T seal-msb node /app/scripts/browser-check.mjs 2>&1 || true
  else
    # shellcheck disable=SC2046 # intentional word splitting of KEY=VALUE pairs
    sudo -u "$MSB_USER" env $(grep -E '^(GAME_URL|CHROMIUM_[A-Z_]+|WEBGL_MODE|WINDOW_MANAGER)=' "$MSB_ENV_FILE" | xargs) \
      HOME="$MSB_DATA_DIR" PLAYWRIGHT_BROWSERS_PATH="$MSB_APP_DIR/ms-playwright" node "$MSB_APP_DIR/scripts/browser-check.mjs" --out /tmp/msb-browser-check.png
  fi
fi
