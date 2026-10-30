# Deploy with Cloudflare Tunnel

A tunnel publishes the dashboard without opening any inbound port: `cloudflared` makes an
outbound connection to Cloudflare and forwards requests to `localhost:8080`.

## A) Dashboard-managed tunnel (recommended, both modes)
1. Cloudflare Zero Trust → **Networks → Tunnels → Create a tunnel** (type *Cloudflared*). Copy
   the token.
2. **Public Hostname** → add `msb.example.com`, service:
   - standalone: `http://localhost:8080`
   - container: `http://seal-msb:8080`
3. On the server:
   ```bash
   sudo scripts/cloudflare-tunnel.sh --token <TOKEN>
   ```
   - standalone: installs `cloudflared` (Cloudflare apt repo) and the `cloudflared` systemd
     service with the token.
   - container: stores `CLOUDFLARE_TUNNEL_TOKEN` in `.env` (0600) and starts the `cloudflared`
     service (compose profile `tunnel`).
4. **Protect it with Cloudflare Access** (Zero Trust → Access → Applications → Self-hosted,
   hostname `msb.example.com`, policy: allow your e-mail / one-time PIN). The app login stays
   as a second factor.

## B) Locally-managed tunnel (standalone, interactive)
```bash
sudo scripts/cloudflare-tunnel.sh --hostname msb.example.com [--name seal-msb]
```
Runs `cloudflared tunnel login` (opens a URL to authorize), creates the tunnel, the DNS route
and `/etc/cloudflared/config.yml` from `deploy/cloudflared/config.yml.example`.

## App settings for the tunnel
- `TRUST_PROXY=loopback` (standalone, cloudflared on the same host) or the private ranges
  set in `compose.yaml` (container). Never `true` or a hop count: either lets a client pick its
  own IP via `X-Forwarded-For` and bypass the login rate limit.
- `COOKIE_SECURE=true` (Cloudflare terminates HTTPS).
- If the tunnel is the only entry, install with `--no-nginx`, or keep Nginx for LAN access.

## cloudflared version
- Container: the image tag is pinned in `compose.yaml` (currently `2026.10.5`). Override it with
  `CLOUDFLARED_VERSION=<tag>` in `.env` (`latest` is accepted). `scripts/msb.sh update` /
  `rebuild` pulls the selected tag and recreates the tunnel container.
- Standalone: `cloudflared` comes from Cloudflare's apt repository; upgrade it with
  `sudo apt-get update && sudo apt-get install --only-upgrade cloudflared`.

## Manage
```bash
sudo scripts/cloudflare-tunnel.sh --status
scripts/msb.sh logs tunnel -f
sudo scripts/cloudflare-tunnel.sh --uninstall
```

## Status of this feature
The scripts were tested for install/start/uninstall with a dummy token (container mode).
A real tunnel to Cloudflare could not be established from the test environment, so the
end-to-end path through Cloudflare (including WebSocket viewer traffic) is **not verified**.
