# Operations

All commands work in both modes; the mode is detected from `/etc/seal-msb/mode`
(standalone) or `.msb-mode` in the checkout (container). Everything goes through
`scripts/msb.sh` (or the individual scripts it calls). Add `--dry-run` to see commands first.

## Start / stop / restart
```bash
scripts/msb.sh start | stop | restart | status
scripts/msb.sh enable | disable      # start at boot (standalone: systemd; container: restart policy)
```
`stop` is graceful: every Chromium gets `SESSION_SHUTDOWN_TIMEOUT_MS` to close, profiles are
flushed, and the desired state is saved. On the next start, sessions that were running come
back automatically (staggered by `BOOT_START_STAGGER_MS`).

Individual sessions are started/stopped/restarted from the dashboard; stopping one never
touches the others.

## Admin account (Profil, Keamanan)
The avatar at the top right opens **Profil** (display name) and **Keamanan** (change the
password, see which browsers are logged in and sign them out) and **Keluar**. A password changed
there is stored hashed in `DATA_DIR/state/admin-account.json` and survives restarts.

Forgot it? Set a new one from the server and restart: installer menu *Ganti password admin*, or
`scripts/msb.sh hash-password` and put the result in `ADMIN_PASSWORD_HASH`. A changed
`ADMIN_PASSWORD_HASH` always replaces the password set in the dashboard.

The name in the header, login page and tab title is `APP_NAME` (default *Seal Miriel Sessions*).

## Logs
```bash
scripts/msb.sh logs app -f          # backend log (JSON, pino)
scripts/msb.sh logs errors -n 200   # warnings and errors only
scripts/msb.sh logs session A -f    # one session's lifecycle/console log
scripts/msb.sh logs sessions        # list per-session log files
scripts/msb.sh logs nginx | tunnel
```
Files: `LOG_DIR/app.log`, `LOG_DIR/sessions/<id>.jsonl` (rotated at 5 MB). The dashboard also
shows the last lines of each session log. Passwords, cookies, tokens and URL query strings are
redacted.

## Update / rebuild
```bash
scripts/msb.sh update            # git pull --ff-only, rebuild, restart, health check
scripts/msb.sh rebuild           # rebuild the current checkout (no git pull)
```
Standalone keeps the previous build in `/opt/seal-msb.prev`; if the health check fails the
script exits non-zero and prints the one-line rollback command
(`sudo rsync -a --delete /opt/seal-msb.prev/ /opt/seal-msb/ && sudo systemctl restart seal-msb`). Container mode rebuilds the image and recreates the container; the
data volume is untouched.

## Backup / restore
```bash
scripts/msb.sh backup [--stop]              # tarball of DATA_DIR (profiles, state) + env file
scripts/msb.sh restore backup.tar.gz        # refuses if data exists ...
scripts/msb.sh restore backup.tar.gz --force   # ... moves current data to *.pre-restore-<ts>
```
`--stop` stops the service for a consistent copy (recommended; Chromium writes cookies/LevelDB
continuously). Backups contain logged-in browser profiles and the env file: store them like
passwords.

## Uninstall
```bash
sudo scripts/msb.sh uninstall --dry-run   # show what would be removed
sudo scripts/msb.sh uninstall             # mode is detected; or --mode standalone|container
sudo scripts/msb.sh uninstall --purge     # also delete profiles, state, logs, env file, user
```
Standalone removes the service and unit, the seal-msb Nginx site (then `nginx -t` and a
reload, only when the remaining config is valid), the AppArmor profile, `/opt/seal-msb` and
`/opt/seal-msb.prev`. Container runs `compose down` (`--purge` adds `-v` and removes the image).

Always kept: Nginx itself and your other sites, packages (nginx, nodejs, xvfb, docker),
firewall rules (printed with the command to remove them), Let's Encrypt certificates, backups
in `/var/backups/seal-msb`, and a cloudflared service unless you pass `--tunnel`. Without
`--purge` the data and env file stay, so running `setup.sh` again brings back the same
sessions and logins. Switching modes = `uninstall` then `setup.sh --mode <other>`; data does
not move between modes automatically (use backup/restore).

## Remote control from a phone (trackpad mode)

The viewer's **🖱 Trackpad** button (on by default on touch devices, remembered per
device) adds a touchpad and **Klik Kiri / Klik Kanan** buttons under the remote screen:

| Gesture on the pad | Result |
| --- | --- |
| Slide one finger | Move the cursor (relative; faster strokes travel further) |
| Tap | Left click at the cursor |
| Tap, then tap-and-hold and slide | Drag (left button held) |
| Two-finger tap | Right click |
| Two-finger slide | Scroll |
| Hold **Klik Kiri** while sliding on the pad | Drag |

The `1×` chip on the pad changes cursor speed (0.75× to 3×). In landscape on a phone the
pad moves to the right of the screen. Tapping the remote screen directly still clicks
where you tap.

## Pause View (lighter previews)

Every live tile on the dashboard (and every live tile in the viewer's "Other sessions" rail) holds one
view-only noVNC stream. Pausing a preview closes that stream; the session's browser, game and login keep
running.

- **⏸ / ▶ on a tile** pauses or resumes that session's preview. The choice is remembered in this browser.
- **⏸ Pause all previews / ▶ Resume all previews** pauses or resumes every tile and clears per-tile choices.
  ▶ Resume on a single tile while everything is paused brings back only that tile.
- **Auto-pause: on** (default) closes a preview after it has been off screen, or the dashboard tab hidden,
  for 2 seconds, and reopens it when it is visible again. On a phone this means only the tiles you scroll to
  stream.
- **Focus layout → Side previews: Paused** (default) keeps only the large tile live; "Show live" on a side
  tile brings it back.
- A paused tile shows the last frame (dimmed) with the time it was taken and a `PAUSED · <reason>` tag.
- **Streams N/M** in the toolbar counts the open preview streams on this page.
- In the viewer, the "Other sessions" rail starts paused; "▶ Live previews" turns it on.

What it saves: x11vnc screen scanning and encoding, the backend's WebSocket relay, upload bandwidth, and
the phone's battery and data. What it does not save: the browser itself. Rendering the game (WebGL, in
software on a GPU-less server) is usually the largest cost and continues while a preview is paused. Measure
on your server before and after with `pidstat -C 'x11vnc|node|chrom' 5` and `nload`.

## Actions on several sessions

With two or more sessions, each dashboard tile has a checkbox and a bar above the tiles runs one action
on the selected sessions: **Start**, **Reload game**, **Restart** or **Stop**.

- The dashboard sends the action for all selected sessions at once, so the server finishes the batch even
  if the tab is closed or a phone puts it to sleep. Stop runs in parallel; browser launches (Start,
  Restart) are spaced `BOOT_START_STAGGER_MS` apart (default 3 s) by the server so they do not saturate the CPU.
- A button is disabled when no selected session can take that action; sessions in the wrong state are
  skipped and counted in the result toast (e.g. "Reload game: 1 done, 1 skipped").
- **Restart** and **Stop** ask for confirmation first. A failure on one session does not stop the rest.
- **Reload game** opens the start URL again. It needs browser mode `playwright`; in `manual` mode the
  server has no way to navigate the browser, so press F5 in the viewer instead.
- Every start, stop, restart and navigation is written to that session's log, as before.

These are actions on the browser process only. They never send input to the game; gameplay macros
(recorded clicks, auto-click, loops, input sent to several sessions) are not part of this project.
See [security.md](security.md#automation-policy).

## Viewer keyboard

**Keyboard** in the viewer toolbar opens a keyboard drawn by the dashboard under the screen, in place
of the trackpad (tap **Trackpad** or **Keyboard** again to hide the panel; the choice is remembered per
device). It replaces the phone's own keyboard and the old *Send text* box.

- Three pages: **ABC** (letters, Space, Enter, Backspace, Esc), **123 · F** (digits, F1–F12) and
  **Navigasi** (arrows, Tab, Home/End, PgUp/PgDn, Delete).
- Each key is sent as a real key press (X11 keysym plus key code), so **Space** reaches the game.
  A phone keyboard sends composed text instead, and its Space was often lost on the way.
- A key goes down when the finger touches it and up when the finger lifts, so it can be **held**
  (walking with an arrow) and several keys can be held at once.
- **Ctrl, Alt, Shift** are sticky: one tap applies to the next key, a second tap locks it, a third
  tap turns it off.
- Keys are released when the panel closes, the tab is hidden or the window loses focus, so nothing
  stays stuck down on the remote side.

## Viewer shortcut buttons (Tombol Pintas)

**Tombol Pintas** in the viewer toolbar shows a row of labelled buttons under the screen (on by
default on phones and tablets). Defaults: Ctrl+V and F5; single keys live on the keyboard. Each press
sends **one key or one combination pressed together, once, to the session in the viewer only**,
through the same noVNC connection as the normal keyboard.

- A combination is Ctrl/Alt/Shift plus up to three other keys, all pressed together (for example
  Alt+1, or W+D).
- **Hold**: the keys stay down while the finger stays on the button, then are released.
- **F5** (and other keys that reload or close the page, such as Ctrl+W or Alt+F4) needs a second press
  within 2 seconds, so a stray tap does not reload the game. Such keys cannot be hold buttons.
- **Edit** removes buttons or adds one. **Reset to defaults** restores the default row. The list is
  stored in this browser only, so a phone and a PC can differ. Lists saved by an older version are
  kept as they are.
- Click into the game first so its window has keyboard focus, just like with a physical keyboard.
- A button has no repeat, timer, key sequence or "send to all sessions". Entries with such fields are
  dropped when the list is loaded.

## Viewer macros (Rekam & Putar Ulang)

The Tombol Pintas row also holds macros. **● Rekam** starts recording everything the viewer sends
to this session (mouse or trackpad movement and clicks, keyboard keys, shortcut buttons) with its
timing; **■ Selesai** stops, then give it a name and **Simpan**. A **▶ name** button plays the
recording back **once** at the recorded speed; while it plays the button shows **■ Stop**.

- Playback goes only to the session open in the viewer, at the same screen positions. Keep the game
  window in the same place and size as when recording.
- Limits: 12 macros, 3000 events or 2 minutes per recording. There is no loop, timer or "play on all
  sessions" (see [security.md](security.md#automation-policy)).
- Macros are stored in this browser only. **Edit** removes them.
- Using macros may be against the game's rules; that is the owner's decision.

## Full-screen game mode (Layar Penuh)

**⛶ Layar Penuh** in the viewer toolbar (also on phones) hides the toolbar, the side previews and
the dashboard chrome so the screen shows only the game. The browser goes full screen where it can.

- **Phones: Sentuh langsung (default).** The finger is the mouse: touching the game presses the
  left button right there, dragging moves with it held, lifting releases it, with no delay or dead
  zone. Use this with the game's own mobile controls (its on-screen trackpad / joystick). VNC
  carries one pointer, so a second finger at the same time is ignored.
- **Phone, portrait:** the game sits at the top. Below it: **⋯** (menu) and the Tombol Pintas row,
  then **Spasi** (stays down while held) and **Sentuh / Trackpad / ⌨**. Trackpad shows the
  dashboard trackpad with Klik Kiri / Klik Kanan; ⌨ shows the keyboard (touch on the game stays direct).
- **Phone, landscape:** the game uses the full height; small translucent buttons float at the side
  edges. Left: **⋯**, **Pintas**, **⌨**. Right: **✥ Pad** (the game picture becomes the dashboard
  trackpad, Klik Kiri / Klik Kanan appear) and **Spasi**.
- **Landscape without the phone's auto-rotate:** the **⟳** button next to **⋯** in portrait (or
  **Putar ke landscape** in the menu) switches to landscape while auto-rotate stays off. Android
  Chrome enters full screen and locks the screen to landscape. iPhone (and Android when the lock is
  refused) turns the dashboard view itself 90°: hold the phone sideways with its top to the left.
  Touches, Pad and the keyboard follow the turned view. **↺** on the left rail (or **Kembali ke
  portrait** in the menu) goes back. The choice is remembered per browser. In iPhone Safari (not
  the home-screen icon) Safari's bars take part of the long side, so the turned picture is smaller.
- **iPhone:** Safari has no full screen for web pages, so its bars stay. Add the dashboard to the home
  screen (Share → Add to Home Screen) and open it from the icon: it then runs without Safari's bars
  (log in once more there). The game menu shows this hint on iPhone.
- **Desktop:** mouse and keyboard go straight to the game. One faint round button (bright on hover)
  opens the menu; drag it to the left or right edge, the spot is remembered per browser.
- The menu (**⋯** or the round button) has the session chips, Tombol Pintas & macro, Fit / 1:1 and
  **Keluar layar penuh**.
- Leaving: the menu, the phone's **Back** button, or on desktop **hold Esc** (Chrome/Edge; a short
  Esc press still reaches the game). In Firefox Esc leaves full screen at once.
- If the phone drops browser full screen (notification, app switch), game mode stays and offers
  **⛶ Ketuk untuk layar penuh lagi**.
- A lost connection shows a card over the game with **Sambungkan lagi** and **Keluar**.
- The phone screen is kept on (Wake Lock) while in game mode. Game mode is remembered for the tab, so
  switching sessions keeps it. Closing the Tombol Pintas row stops a macro that is playing.

## Browser modes
Each session has a browser mode (Session settings; default from `BROWSER_MODE`):

| Mode | How Chromium runs | Dashboard features |
|---|---|---|
| `playwright` (default) | Playwright over `--remote-debugging-pipe` | Navigate, page title/URL, diagnostic routines |
| `manual` | Plain Chromium process, no automation channel | Start/stop/restart, viewer, crash recovery, resources |

Use `manual` for logins protected by human verification (see
[troubleshooting.md](troubleshooting.md#human-verification)). A mode change applies on the next
start. Manual mode stops Chromium with SIGINT (a normal quit) so new cookies are written to disk.

## Choosing the browser (Chromium, Google Chrome, Brave, Opera) {#extra-browsers}
Each session runs one Chromium-based browser, chosen in **New session** or **Session settings**
(default from `DEFAULT_BROWSER`, normally `chromium`). The System page lists what is installed
(version, path, allowed modes, sessions using it); press **Re-scan** after installing one.

| Browser | Install | Modes | Notes |
|---|---|---|---|
| Chromium | bundled (Playwright, Chrome for Testing) | playwright, manual | Tested with the game. |
| Google Chrome | `sudo scripts/install-browser.sh chrome` | playwright, manual | amd64 only; proprietary licence. |
| Brave | `sudo scripts/install-browser.sh brave` | playwright, manual | amd64/arm64. The script adds a policy (`/etc/brave/policies/managed/seal-msb.json`) that turns off Rewards, Wallet, VPN, Leo and Tor; `--no-policy` skips it. If the game does not load, turn Shields off for the game site once in the viewer. |
| Opera | `sudo scripts/install-browser.sh opera` | manual only | amd64 only; proprietary licence. Its Chromium is older than what Playwright expects. |

Extra browsers are installed from the vendors' official apt repositories, so `apt upgrade` keeps
them current. Override the search paths with `BROWSER_PATH_CHROME`, `BROWSER_PATH_BRAVE`,
`BROWSER_PATH_OPERA`.

**Profiles:** each browser keeps its own profile per session (`sessions/<id>/profile` for Chromium,
`sessions/<id>/profile-<browser>` for the others). Switching a session to another browser means
logging in again; switching back brings the old login back. The change applies on the next start.

**Container mode:** browsers are part of the image. Put `EXTRA_BROWSERS="brave opera"` (any of
`chrome brave opera`) in `.env` and run `sudo scripts/msb.sh rebuild`. Do not push an image with
Chrome or Opera to a public registry (licence).

Only Chromium and Google Chrome have been tested with this application so far. Brave and Opera
have not been tested against the live game (login with Cloudflare, WebGL); check them on the server
before relying on them.

## Browser extensions (Sistem → Extension) {#extensions}
Upload an unpacked Chrome extension as a `.zip` (Manifest V3, max 20 MB; the ZIP may hold
the files at its root or inside one folder, as GitHub "Download ZIP" and `scripts/pack.sh`
make them). This page only installs it on the server. Turn it on or off per session in
**session → Pengaturan → Extension** (off by default). It is loaded with
`--load-extension` the next time that session is started or restarted, in both browser
modes; no Developer mode and no clicks in the viewer. The session log shows
`Extensions loaded: <name> <version>`.

- Files live in `DATA_DIR/extensions/<name>/` (part of `msb.sh backup`). Uploading a ZIP with
  the same `name` in `manifest.json` replaces the files in the same folder, so the extension
  keeps its ID and its saved settings (`chrome.storage`) in every session profile.
- Sessions created before the per-session switch follow the old global switch until their own
  switch is changed. Hapus deletes the files and turns the extension off in every session. Settings stored inside each profile are not deleted.
- **Telegram (global).** The same page has a Bot Token and Chat ID used as the default in every
  session. They go to extensions whose ZIP contains `server-config.json` (Seal Extension 0.11.0+),
  by writing that file in the extension's folder; the extension applies it when the browser
  starts, so Restart running sessions. Each save is applied once per session profile and replaces
  what was set in the extension's popup; changes made in the popup afterwards are kept until the
  next global save. Hapus also clears the token from profiles still using it, at their next start.
- Works with Chromium (default), Chrome for Testing, Brave and Opera. **Google Chrome 137+**
  ignores `--load-extension`; for a Chrome session open `chrome://extensions` in the viewer,
  turn on Developer mode and use *Load unpacked* with the folder shown on the page.
- The Firefox package (`-firefox.zip`, `background.scripts`) is rejected: sessions only run
  Chromium-based browsers.
- Playwright mode no longer passes `--disable-extensions`, so extensions installed by hand in a
  session profile also run there.
- **Nginx:** servers installed before this feature limit request bodies to 64 KB. Re-run
  `sudo scripts/setup.sh` or copy the `location = /api/extensions` block from
  `deploy/nginx/seal-msb.conf` into `/etc/nginx/sites-available/seal-msb`, then
  `sudo nginx -t && sudo systemctl reload nginx`. Without it the upload fails with
  "File terlalu besar".

## Scaling from 2 to 4 sessions
1. Set `MAX_SESSIONS=4` in the env file (hard cap 8).
2. `scripts/msb.sh restart`.
3. Create sessions C and D in the dashboard.
4. Watch **System** in the dashboard; set `AUTO_STOP_ON_MEMORY_PERCENT=92` to have the newest
   session stopped automatically before the host runs out of memory.

## Resource sizing
Measured in the test environment (software rendering, idle on a light test page):
about **250 MiB PSS per session** (Chromium + Xvfb + x11vnc + xfwm4), host overhead about
150 MiB for the backend. A real WebGL game will need much more; the numbers below are
estimates, **not measured with the game**.

| Sessions | Minimum | Recommended (no GPU) | Notes |
|---|---|---|---|
| 2 | 2 vCPU, 4 GB | 4 vCPU, 6–8 GB | Software WebGL (SwiftShader) is CPU-bound |
| 4 | 4 vCPU, 8 GB | 6–8 vCPU, 12–16 GB | Expect 1–1.5 vCPU per actively rendering session |

- **VPS without GPU**: WebGL runs on SwiftShader (CPU). Works for 2D/light 3D; heavy scenes will
  lower FPS and raise CPU. Keep `SCREEN_WIDTH/HEIGHT` at 1280x720 or lower, and close idle
  viewers (an open viewer costs encoding CPU).
- **Server with GPU**: Xvfb has no GPU access; set `WEBGL_MODE=gpu` and use a GPU-capable X
  server (e.g. Xorg with the dummy driver + vendor driver / VirtualGL). Not tested in this
  release.
- Disk: each profile grows with the game's cache (typically 100–500 MB).

## Monitoring
`GET /api/health` (no auth, minimal) and the dashboard **System** page (CPU, RAM, load, per
session memory/CPU/processes). Warnings are logged when `MEMORY_WARN_PERCENT` /
`CPU_WARN_PERCENT` are exceeded.

### GPU
The **System** page has a GPU card, the dashboard strip a GPU meter, and every session a GPU
column. Sources, all read-only:

| Shown | Source | Notes |
| --- | --- | --- |
| Device name, driver, render node | `/sys/class/drm/cardN/device` + `pci.ids` | Without the `pci.ids` package the name is `AMD GPU [1002:1681]`. |
| Utilisation, VRAM, GTT | amdgpu `gpu_busy_percent`, `mem_info_{vram,gtt}_*` | Integrated GPUs (e.g. Radeon 680M) have a small VRAM carve-out and use GTT (system RAM) for most buffers. Intel exposes no utilisation file, so only the name and access are shown. |
| Temperature, power, clock | amdgpu `hwmon` / `pp_dpm_sclk` | Hidden when the driver does not expose them. |
| NVIDIA metrics | `nvidia-smi` | Only when the tool is installed. |
| Per-session GPU % and memory | `/proc/<pid>/fdinfo` of the session's `/dev/dri` file descriptors | Render engine busy time. "CPU" means no session process has a GPU device open, so WebGL runs in software. |
| WebGL: GPU (hardware) / CPU (software) | the per-session data above | "hardware" once a running session has submitted work to the GPU. |

The card also lists setup hints: GPU visible in `/sys` but `/dev/dri` not mapped into the
container, no permission on the render node (standalone: `sudo usermod -aG render,video
sealmsb`; container: `group_add` with the GID from `stat -c %g /dev/dri/renderD128`), a usable
GPU while `WEBGL_MODE` is not `gpu`, and `WEBGL_MODE=gpu` without `--use-angle=gl-egl`.
`WEBGL_MODE=gpu` with running sessions that stay on the CPU is reported as a warning. See
`compose.override.example.yaml` for the container GPU setup.

## Crash recovery
If Chromium, Xvfb or the VNC server dies, the session goes to `CRASHED` and, with
`AUTO_RECOVERY=true`, is restarted with exponential backoff (`RECOVERY_BACKOFF_MS`, up to
`MAX_RECOVERY_ATTEMPTS`), then left in `ERROR` for manual action. The profile is reused, so
the login survives. systemd / the container restart policy covers backend crashes.
