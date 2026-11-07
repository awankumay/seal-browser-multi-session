#!/usr/bin/env bash
# Install an extra browser that sessions can choose in the dashboard.
#
#   sudo scripts/install-browser.sh chrome|brave|opera [--no-policy] [--dry-run] [--yes]
#
# Uses each vendor's official package (amd64; Brave also arm64) and apt repository, so
# `apt upgrade` keeps it current. After installing, press "Re-scan" on the System page
# (or restart the service) so the dashboard lists it.
#
# Licences: Brave is open source (MPL-2.0). Google Chrome and Opera are proprietary:
# install them on your own server, and do not publish container images that contain them.
#
# Container mode: browsers belong in the image. Put EXTRA_BROWSERS="brave opera" in .env
# and run: sudo scripts/msb.sh rebuild. Inside the image build this runs with MSB_IN_IMAGE=1.
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

usage() { sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

KINDS=()
POLICY=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    chrome | brave | opera) KINDS+=("$1") ;;
    --no-policy) POLICY=0 ;;
    --dry-run) DRY_RUN=1 ;;
    --yes | -y) ASSUME_YES=1 ;;
    -h | --help) usage 0 ;;
    *) warn "unknown argument: $1"; usage 2 ;;
  esac
  shift
done
[[ ${#KINDS[@]} -gt 0 ]] || usage 2
IN_IMAGE="${MSB_IN_IMAGE:-0}"

require_root
ARCH="$(dpkg --print-architecture)"
export DEBIAN_FRONTEND=noninteractive

if [[ "$IN_IMAGE" != 1 && "$(detect_mode)" == container ]]; then
  die "this server runs in container mode: set EXTRA_BROWSERS=\"${KINDS[*]}\" in .env and run scripts/msb.sh rebuild (see docs/operations.md#extra-browsers)"
fi

apt_prereqs() {
  run apt-get update -qq
  run apt-get install -y -qq --no-install-recommends curl ca-certificates gnupg
}

# Download a vendor signing key into /usr/share/keyrings (binary form).
fetch_key() {
  local url="$1" out="$2" tmp
  tmp="$(mktemp)"
  run curl -fsSL "$url" -o "$tmp"
  if [[ "$DRY_RUN" != 1 ]]; then
    if grep -q 'BEGIN PGP' "$tmp"; then gpg --batch --yes --dearmor -o "$out" "$tmp"; else install -m 0644 "$tmp" "$out"; fi
    chmod 0644 "$out"
  fi
  rm -f "$tmp"
}

write_file() {
  local path="$1" content="$2"
  if [[ "$DRY_RUN" == 1 ]]; then printf '%s[dry-run]%s write %s\n' "$C_DIM" "$C_OFF" "$path"; return; fi
  install -d -m 0755 "$(dirname "$path")"
  printf '%s\n' "$content" >"$path"
  chmod 0644 "$path"
}

install_chrome() {
  [[ "$ARCH" == amd64 ]] || die "Google Chrome for Linux is only published for amd64 (this machine: $ARCH)"
  # The .deb registers Google's apt repository itself; adding our own list as well would
  # give apt a "conflicting Signed-By" error.
  local deb
  deb="$(mktemp --suffix=.deb)"
  run curl -fsSL https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb -o "$deb"
  run apt-get install -y -qq "$deb"
  rm -f "$deb"
  BIN=/usr/bin/google-chrome-stable
}

install_brave() {
  [[ "$ARCH" == amd64 || "$ARCH" == arm64 ]] || die "Brave for Linux is published for amd64 and arm64 only (this machine: $ARCH)"
  fetch_key https://brave-browser-apt-release.s3.brave.com/brave-browser-archive-keyring.gpg /usr/share/keyrings/brave-browser-archive-keyring.gpg
  write_file /etc/apt/sources.list.d/brave-browser-release.list \
    "deb [arch=$ARCH signed-by=/usr/share/keyrings/brave-browser-archive-keyring.gpg] https://brave-browser-apt-release.s3.brave.com/ stable main"
  run apt-get update -qq
  run apt-get install -y -qq brave-browser
  if [[ "$POLICY" == 1 ]]; then
    # Switch off features a game session does not need (and that cost memory or nag in the
    # viewer). Remove the file or pass --no-policy to keep them.
    write_file /etc/brave/policies/managed/seal-msb.json '{
  "BraveRewardsDisabled": true,
  "BraveWalletDisabled": true,
  "BraveVPNDisabled": true,
  "BraveAIChatEnabled": false,
  "TorDisabled": true,
  "BackgroundModeEnabled": false,
  "MetricsReportingEnabled": false
}'
  fi
  BIN=/usr/bin/brave-browser
}

install_opera() {
  [[ "$ARCH" == amd64 ]] || die "Opera for Linux is only published for amd64 (this machine: $ARCH)"
  # The package asks (debconf) whether to add its repository; we add it ourselves.
  if [[ "$DRY_RUN" != 1 ]]; then echo 'opera-stable opera-stable/add-deb-source boolean false' | debconf-set-selections; fi
  fetch_key https://deb.opera.com/archive.key /usr/share/keyrings/opera-browser.gpg
  write_file /etc/apt/sources.list.d/opera-stable.list \
    "deb [arch=amd64 signed-by=/usr/share/keyrings/opera-browser.gpg] https://deb.opera.com/opera-stable/ stable non-free"
  run apt-get update -qq
  run apt-get install -y -qq opera-stable
  BIN=/usr/bin/opera
}

# On Ubuntu 23.10+ unprivileged user namespaces need an AppArmor profile with "userns".
# Ubuntu 24.04 ships such profiles for several browsers; only add ours when the sandbox
# really fails for the service user.
check_sandbox() {
  local kind="$1" bin="$2" real profile dir out
  [[ "$IN_IMAGE" == 1 || "$DRY_RUN" == 1 ]] && return 0
  [[ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" == 1 ]] || return 0
  id "$MSB_USER" >/dev/null 2>&1 || { warn "user $MSB_USER not found; skipping the sandbox check"; return 0; }
  real="$(readlink -f "$bin")"
  # Wrapper scripts (brave-browser, google-chrome) exec the real binary next to them.
  case "$kind" in
    brave) [[ -x /opt/brave.com/brave/brave ]] && real=/opt/brave.com/brave/brave ;;
    chrome) [[ -x /opt/google/chrome/chrome ]] && real=/opt/google/chrome/chrome ;;
  esac
  dir="$(mktemp -d)"; chown "$MSB_USER" "$dir"
  out="$(timeout 30 runuser -u "$MSB_USER" -- env HOME="$dir" "$bin" --headless=new --no-first-run --user-data-dir="$dir/p" --dump-dom about:blank 2>&1 >/dev/null || true)"
  rm -rf "$dir"
  if ! grep -qiE 'no usable sandbox|failed to move to new namespace|zygote could not fork' <<<"$out"; then
    ok "$kind sandbox works for $MSB_USER"
    return 0
  fi
  warn "$kind sandbox failed for $MSB_USER; installing AppArmor profile seal-msb-$kind for $real"
  profile="/etc/apparmor.d/seal-msb-$kind"
  write_file "$profile" "# Installed by scripts/install-browser.sh: lets $kind create the user namespaces its sandbox needs.
abi <abi/4.0>,
include <tunables/global>

profile seal-msb-$kind $real flags=(unconfined) {
  userns,

  include if exists <local/seal-msb-$kind>
}"
  run apparmor_parser -r "$profile" || warn "could not load $profile; see docs/troubleshooting.md"
}

apt_prereqs
for kind in "${KINDS[@]}"; do
  info "Installing $kind"
  BIN=""
  "install_$kind"
  bin="$BIN"
  if [[ "$DRY_RUN" != 1 ]]; then
    [[ -x "$bin" ]] || die "$kind installed but $bin is missing"
    ok "$kind: $("$bin" --version 2>/dev/null | head -n1)"
  fi
  check_sandbox "$kind" "$bin"
done

if [[ "$IN_IMAGE" != 1 ]]; then
  info "Done. Press Re-scan on the System page (or: sudo systemctl restart $MSB_SERVICE) to use the new browser."
fi
