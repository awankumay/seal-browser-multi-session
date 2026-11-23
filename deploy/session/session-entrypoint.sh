#!/bin/bash
# Session pod entrypoint: Xvfb + window manager + x11vnc (unix socket in /run/session only)
# + Chromium with the arguments the backend passes. The container ends when Chromium ends.
set -u
W=${MSB_WIDTH:-1280}
H=${MSB_HEIGHT:-720}
DEPTH=${MSB_DEPTH:-24}
FPS=${MSB_FPS:-}
SOCK=/run/session/vnc.sock
export DISPLAY=:99 XAUTHORITY=/tmp/Xauthority
mkdir -p "$HOME"
rm -f "$SOCK"

log() { echo "msb-session: $*" >&2; }

: > "$XAUTHORITY"
chmod 600 "$XAUTHORITY"
xauth -f "$XAUTHORITY" add :99 . "$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
Xvfb :99 -screen 0 "${W}x${H}x${DEPTH}" -nolisten tcp -nolisten local -auth "$XAUTHORITY" -dpi 96 +extension RANDR >/dev/null 2>&1 &
XPID=$!
for _ in $(seq 1 100); do [ -e /tmp/.X11-unix/X99 ] && break; kill -0 "$XPID" 2>/dev/null || break; sleep 0.1; done
if [ ! -e /tmp/.X11-unix/X99 ]; then log "Xvfb did not start"; exit 70; fi

dbus-run-session -- xfwm4 --compositor=off --sm-client-disable >/dev/null 2>&1 &

VNC_ARGS=(-display :99 -auth "$XAUTHORITY" -rfbport 0 -unixsock "$SOCK" -forever -shared -nopw -quiet -noxdamage -nobell -norc)
if [ -n "$FPS" ]; then
  MS=$(( 1000 / FPS )); [ "$MS" -lt 5 ] && MS=5
  VNC_ARGS+=(-wait "$MS" -defer "$MS")
fi
(
  umask 077
  for i in 1 2 3 4 5 6; do
    x11vnc "${VNC_ARGS[@]}" >/dev/null 2>&1
    log "x11vnc exited, restart $i"
    rm -f "$SOCK"
    sleep 1
  done
) &

CHROME=$(ls -d /ms-playwright/chromium-*/chrome-linux*/chrome 2>/dev/null | head -n1)
if [ -z "$CHROME" ]; then log "Chromium not found in the image"; exit 71; fi
"$CHROME" "$@" &
CPID=$!

# SIGINT makes Chromium quit like Ctrl+Q and write cookies to disk (SIGTERM loses recent ones).
trap 'kill -INT "$CPID" 2>/dev/null' TERM INT
# The session cannot continue without its X server.
( while kill -0 "$XPID" 2>/dev/null; do sleep 2; done; log "Xvfb exited"; kill -INT "$CPID" 2>/dev/null ) &

while kill -0 "$CPID" 2>/dev/null; do wait "$CPID"; done
wait "$CPID"; CODE=$?
kill "$XPID" 2>/dev/null
exit "$CODE"
