#!/usr/bin/env bash
# Seal Miriel Multi-Session Browser - installer for macOS (Docker Desktop / OrbStack).
# Also works on a Linux desktop with Docker. For an Ubuntu server use scripts/setup.sh.
# Double-click Install-macOS.command, or from Terminal:
#   bash installer/install.sh                 install, or show the menu when already installed
#   bash installer/install.sh start|stop|update|password|logs|uninstall
# Written for the bash 3.2 that ships with macOS.
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$ROOT/.env"
LOCAL_IMAGE="localhost/seal-msb:latest"
# The image is built from the source in this folder. MSB_IMAGE=<registry image> pulls instead.
DEFAULT_IMAGE="${MSB_IMAGE:-$LOCAL_IMAGE}"
ACTION=""
for a in "$@"; do
  case "$a" in
    install|start|stop|update|password|logs|uninstall) ACTION="$a" ;;
    *) echo "Pilihan tidak dikenal: $a"; exit 2 ;;
  esac
done

# Messages go to stderr so functions can return values on stdout.
say()  { printf '\033[36m==> %s\033[0m\n' "$*" >&2; }
ok()   { printf '\033[32mOK  %s\033[0m\n' "$*" >&2; }
warn() { printf '\033[33m!!  %s\033[0m\n' "$*" >&2; }
fail() { printf '\033[31mGAGAL: %s\033[0m\n' "$*" >&2; exit 1; }

docker_up() { docker info >/dev/null 2>&1; }

assert_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    warn "Docker Desktop belum terpasang."
    if [ "$(uname)" = Darwin ] && command -v brew >/dev/null 2>&1; then
      printf 'Pasang Docker Desktop sekarang lewat Homebrew? [Y/n] '; read -r a
      case "$a" in [nN]*) ;; *) brew install --cask docker || fail "brew install gagal"
        warn "Buka aplikasi Docker sekali sampai statusnya running, lalu jalankan installer ini lagi."; exit 0 ;; esac
    fi
    fail "Pasang Docker Desktop dari https://www.docker.com/products/docker-desktop/ (atau OrbStack), lalu jalankan installer ini lagi."
  fi
  if ! docker_up; then
    if [ "$(uname)" = Darwin ]; then say "Menyalakan Docker Desktop..."; open -a Docker 2>/dev/null || true; fi
    say "Menunggu Docker siap (maks. 3 menit)..."
    i=0; while [ $i -lt 90 ] && ! docker_up; do sleep 2; i=$((i + 1)); done
    docker_up || fail "Docker belum jalan. Buka Docker Desktop, tunggu statusnya running, lalu ulangi."
  fi
  docker compose version >/dev/null 2>&1 || fail '"docker compose" tidak ditemukan. Perbarui Docker Desktop.'
  ok "Docker siap"
}

env_get() { [ -f "$ENV_FILE" ] && sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1; }

env_set() {
  local tmp="$ENV_FILE.tmp"
  awk -v k="$1" -v v="$2" 'BEGIN { f = 0 } index($0, k "=") == 1 { print k "=" v; f = 1; next } { print } END { if (!f) print k "=" v }' \
    "$ENV_FILE" >"$tmp" && mv "$tmp" "$ENV_FILE" && chmod 600 "$ENV_FILE"
}

image() { local i; i="$(env_get MSB_IMAGE)"; echo "${i:-$DEFAULT_IMAGE}"; }
port()  { local p; p="$(env_get MSB_HOST_PORT)"; echo "${p:-8080}"; }

# Prints the image to use on stdout; progress goes to stderr.
get_image() {
  local img="$1" df="$ROOT/deploy/docker/Dockerfile"
  if [ "$img" != "$LOCAL_IMAGE" ]; then
    say "Mengunduh image $img (pertama kali sekitar 1,5 GB)..."
    if docker pull "$img" >&2; then echo "$img"; return; fi
    [ -f "$df" ] || fail "gagal mengunduh $img. Periksa koneksi internet lalu ulangi."
    warn "Unduh image gagal; image akan dibuat (build) dari source."
  fi
  [ -f "$df" ] || fail "source tidak ada di folder ini, jadi tidak bisa build. Unduh ZIP source lengkap."
  say "Membuat image dari source (10-15 menit untuk pertama kali, berikutnya lebih cepat)..."
  docker build -f "$df" -t "$LOCAL_IMAGE" "$ROOT" >&2 || fail "build image gagal (lihat pesan di atas)."
  echo "$LOCAL_IMAGE"
}

password_hash() {
  local p1 p2 h
  while :; do
    printf 'Buat password admin (minimal 12 karakter): ' >&2; read -rs p1 || fail "input berakhir"; echo >&2
    printf 'Ulangi password: ' >&2; read -rs p2 || fail "input berakhir"; echo >&2
    [ "$p1" = "$p2" ] || { warn "Password tidak sama, ulangi."; continue; }
    [ ${#p1} -ge 12 ] || { warn "Password minimal 12 karakter."; continue; }
    h="$(printf '%s' "$p1" | docker run --rm -i --entrypoint node "$1" backend/dist/cli/hash-password.js)"
    case "$h" in scrypt:*) echo "$h"; return ;; esac
    warn "Gagal membuat hash password, ulangi."
  done
}

port_free() { ! (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

compose() { (cd "$ROOT" && docker compose "$@"); }

open_url() {
  if command -v open >/dev/null 2>&1; then open "$1"
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$1" >/dev/null 2>&1 || true; fi
}

start_app() {
  compose up -d --no-build --force-recreate seal-msb || fail "container gagal start. Lihat log: bash installer/install.sh logs"
  local url i=0
  url="http://localhost:$(port)"
  say "Menunggu aplikasi siap..."
  until curl -fsS -m 3 "http://127.0.0.1:$(port)/api/health" >/dev/null 2>&1; do
    i=$((i + 1)); [ $i -lt 60 ] || fail "aplikasi tidak menjawab health check. Lihat log: bash installer/install.sh logs"
    sleep 2
  done
  ok "Aplikasi jalan di $url"
  open_url "$url"
}

install_app() {
  assert_docker
  local img fresh=0
  [ -f "$ENV_FILE" ] || fresh=1
  img="$(get_image "$(image)")" || exit 1
  if [ $fresh = 1 ]; then
    say "Membuat konfigurasi (.env)..."
    [ -f "$ROOT/.env.example" ] || fail ".env.example tidak ditemukan di folder ini."
    tr -d '\r' <"$ROOT/.env.example" >"$ENV_FILE"; chmod 600 "$ENV_FILE"
    env_set SESSION_SECRET "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
    local p=8080; while ! port_free $p; do p=$((p + 10)); done
    env_set MSB_HOST_PORT "$p"
    env_set MSB_IMAGE "$img"
    local h; h="$(password_hash "$img")"
    env_set ADMIN_PASSWORD_HASH "$h"
    ok ".env dibuat di $ENV_FILE"
  else
    env_set MSB_IMAGE "$img"
  fi
  start_app
  echo
  ok "Selesai. Login dengan user '$(env_get ADMIN_USERNAME)' dan password yang tadi dibuat."
  echo "    Buka lagi kapan saja: http://localhost:$(port)   Jangan hapus folder ini: $ROOT"
}

menu() {
  echo
  echo "Seal MSB sudah terpasang. Pilih:"
  echo "  1) Start / buka dashboard"
  echo "  2) Stop"
  echo "  3) Update ke versi terbaru"
  echo "  4) Ganti password admin"
  echo "  5) Lihat log"
  echo "  6) Uninstall"
  printf 'Nomor: '; read -r n
  case "$n" in 1) ACTION=start ;; 2) ACTION=stop ;; 3) ACTION=update ;; 4) ACTION=password ;;
    5) ACTION=logs ;; 6) ACTION=uninstall ;; *) exit 0 ;; esac
}

if [ -z "$ACTION" ]; then if [ -f "$ENV_FILE" ]; then menu; else ACTION=install; fi; fi
[ "$ACTION" = install ] || [ -f "$ENV_FILE" ] || fail "belum terpasang. Jalankan install dulu."

case "$ACTION" in
  install) install_app ;;
  start) assert_docker; start_app ;;
  stop) assert_docker; compose stop seal-msb; ok "Dihentikan. Profil login sesi tetap tersimpan." ;;
  update) assert_docker; img="$(get_image "$(image)")" || exit 1; env_set MSB_IMAGE "$img"; start_app ;;
  password) assert_docker; h="$(password_hash "$(image)")"; env_set ADMIN_PASSWORD_HASH "$h"; start_app ;;
  logs) assert_docker; compose logs --tail 200 -f seal-msb ;;
  uninstall)
    assert_docker
    compose --profile tunnel down
    printf 'Hapus juga semua data (profil login semua sesi)? Ketik HAPUS untuk ya: '; read -r a
    if [ "$a" = HAPUS ]; then docker volume rm seal-msb_msb-data; ok "Data dihapus."; else ok "Data disimpan (volume seal-msb_msb-data)."; fi
    rm -f "$ENV_FILE"
    ok "Uninstall selesai. Folder ini boleh dihapus." ;;
esac
