# Troubleshooting

Start with `scripts/msb.sh diagnose --browser` and `scripts/msb.sh logs errors`.

## Service will not start (exit 78)
Configuration error. `scripts/msb.sh check-env` prints which variable is wrong. Common cases:
`SESSION_SECRET` shorter than 32 chars, `ADMIN_PASSWORD_HASH` missing or not `scrypt:...`
(hashes use `:` separators so they survive shell/env-file quoting), `COOKIE_SECURE=false` in
production.

## Chromium fails: "No usable sandbox" / namespace errors
Ubuntu 24.04 restricts unprivileged user namespaces. Standalone setup installs
`/etc/apparmor.d/seal-msb-chromium`. Check:
```bash
sudo aa-status | grep seal-msb
sudo apparmor_parser -r /etc/apparmor.d/seal-msb-chromium
```
Do not disable the restriction globally. As a last resort for one host, `CHROMIUM_SANDBOX=false`
(less isolation; documented in [security.md](security.md)). Containers use
`CHROMIUM_SANDBOX=false` by default because the container is the boundary.

## Brave / Opera / Chrome do not start {#other-browsers}
- *"is not installed"*: the executable is not at the standard path. Install with
  `sudo scripts/install-browser.sh <browser>`, or set `BROWSER_PATH_<BROWSER>` in the env file, then
  press **Re-scan** on the System page.
- *Sandbox / namespace errors*: Ubuntu 24.04 ships AppArmor profiles for these browsers, and
  `install-browser.sh` tests the sandbox as the service user and adds
  `/etc/apparmor.d/seal-msb-<browser>` only when it fails. Check with
  `sudo aa-status | grep -Ei 'brave|opera|chrome'`.
- *"did not accept the Playwright automation channel"*: use Manual mode for that browser
  (Opera always runs in Manual mode).
- *Brave shows the page but the game stays empty*: Shields may block game scripts or randomise the
  WebGL/canvas fingerprint. Click the Brave (lion) icon in the address bar in the viewer and turn
  Shields off for the game site; the setting is stored in that session's Brave profile.

## Chromium fails: "profile in use" / SingletonLock
Left over from a hard kill. The app removes a stale lock automatically when no process uses
that profile. If a stray Chromium still holds it: `pgrep -af -- '--user-data-dir=.*profiles/<id>'`.

## More and more tabs after each Start/Restart

Chromium reopens the previous run's tabs whenever that run ended without closing the window (stop from the dashboard, crash, reboot) and then opens the start URL as one extra tab. The backend deletes the saved tab list (`<profile>/Default/Sessions`) before every start, so each start shows exactly one tab on the session's start URL; cookies, localStorage and the game login are kept. Tabs that were already piled up disappear on the next Restart. Tabs you open yourself while playing (e.g. "Play in browser") stay until that restart.

## WebGL black / not available {#webgl}
1. `scripts/msb.sh diagnose --browser` shows WebGL1/WebGL2 renderer. Expected on a VPS without
   GPU: `SwiftShader`.
2. `WEBGL_MODE=auto` (default) lets Chromium pick: a GPU when there is one, otherwise
   SwiftShader (the app passes `--enable-unsafe-swiftshader`, which recent Chromium needs for
   that fallback; before this fix, sessions in manual browser mode had no WebGL at all and a
   game stayed on its loading screen).
   `WEBGL_MODE=swiftshader` forces software WebGL (`--use-angle=swiftshader`);
   `gpu` is for a server with a real GPU and X server.
3. Intermittent: once during automated tests a WebGL canvas appeared blank in the VNC image
   while it rendered correctly on the X display in isolated runs. If you see this, reload the
   page; if it persists, try `CHROMIUM_EXTRA_ARGS=--disable-gpu-compositing` and report the
   output of `diagnose --browser`.
4. Visit `chrome://gpu` inside the session viewer for details.
5. The **System** page GPU card shows whether sessions actually render on the GPU (per-session
   GPU %) and lists what is missing (device mapping, render group, `WEBGL_MODE`).

## Viewer stays "Connecting" or closes with 1006 / 403
- Through Nginx: the WebSocket location must re-set `Host`, `X-Forwarded-*`, `Upgrade` and
  `Connection` (a `proxy_set_header` inside a location drops the inherited ones). The shipped
  config does this; check custom configs.
- The ticket is single-use and valid 60 s; the page fetches a new one on Reconnect.
- The origin must match: open the dashboard on the same hostname the proxy forwards.
- Cloudflare: WebSockets must be enabled for the zone (default on).
- `scripts/msb.sh logs app | grep viewer` shows the reason (`bad origin`, `invalid ticket`).

## Conflicts with an existing Nginx {#nginx-conflicts}
- Setup stopped with `nginx -t failed with the seal-msb site enabled`: the seal-msb site was
  disabled again and Nginx was not reloaded, so your sites are unaffected. The printed error
  names the clash, usually a `server` for the same name/port with `default_server`, or a
  `limit_req_zone` named `msb_login`/`msb_api` defined elsewhere. Rename or use another
  `--domain`, then re-run setup.
- `server_name ... is also used by`: two sites answer for one name; Nginx serves only one.
  Use a dedicated subdomain.
- To take seal-msb out of Nginx completely: `sudo scripts/msb.sh uninstall` (keeps data).

## Nginx fails to start
- `nginx -t` mentions `[::]:443`: the host has no IPv6. Setup removes IPv6 `listen` lines when
  IPv6 is absent; remove them manually in a custom config.
- `unknown directive "http2"`: nginx 1.24 (Ubuntu 24.04) uses `listen 443 ssl http2;`.
- Port 80 in use by the default site: `sudo rm /etc/nginx/sites-enabled/default`.

## x11vnc "buffer overflow" / socket path errors
Unix socket paths are limited to 107 bytes. Keep `RUNTIME_DIR` short (`/run/seal-msb`, or the
default `/tmp/seal-msb-<uid>`). The app refuses paths over 100 bytes with a clear error.

## Playwright browser download fails
The Playwright CDN (`playwright.azureedge.net` / `cdn.playwright.dev`) must be reachable during
setup. Behind a proxy set `HTTPS_PROXY`; for Docker builds pass `MSB_BUILD_CA_FILE`.

## Port checks
Only 22, 80 and 443 should be public:
```bash
sudo ss -tlnp                # 8080 must be on 127.0.0.1 only; no 5900/9222
sudo ufw status verbose
```

## Login shows "The security check failed to load" (Cloudflare) {#human-verification}
Cloudflare's human verification (Turnstile) often refuses browsers that report themselves as
automation-controlled. In browser mode **playwright** Chromium runs under Playwright, which sets
`navigator.webdriver = true`. Switch the session to **manual**:

1. Dashboard → session → **Session settings** → Browser mode: **Manual** → Save.
2. **Restart** the session, open the viewer and log in by hand.

Manual mode starts the same Chromium build with the same profile and display, but with no
automation channel and none of Playwright's switches; nothing is spoofed. The dashboard can then
only start, stop and watch that browser: **Go to start page**, the page title and the diagnostic
routines are unavailable (use the address bar in the viewer). Set `BROWSER_MODE=manual` to make
it the default for new sessions.

Notes:
- The yellow "Chrome for Testing ... only for automated testing" bar is informational (it is the
  build Playwright installs) and does not mean the browser is automated.
- After switching a profile from playwright to manual, the first start may restore one extra tab
  from the previous run; close it.
- Still failing in manual mode: check the server clock (`timedatectl` → synchronized: yes), that
  `challenges.cloudflare.com` is reachable from the server, and try another Cloudflare-protected
  site in the same session. Whether the game's check passes in manual mode was **not verifiable**
  from the build environment (the site is blocked there).

## Game site not loading
`diagnose --browser` reports reachability of `GAME_URL`. DNS errors (`ERR_NAME_NOT_RESOLVED`)
or 403s come from the network, not the app. Navigation is limited to `ALLOWED_START_ORIGINS`
(defaults to the origin of `GAME_URL`).
