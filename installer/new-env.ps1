# Create .env for Windows (Podman Desktop or Docker Desktop) from .env.example.
# Run from the repo folder after building the image:
#   powershell -ExecutionPolicy Bypass -File installer\new-env.ps1 [-Engine docker] [-MaxSessions 2] [-Gpu | -NoGpu]
# GPU: with Podman the script checks the machine for /dev/dxg (Windows GPU through WSL2) and, when
# present, renders WebGL on it: WEBGL_MODE=gpu and compose.override.yaml from
# compose.override.wsl.example.yaml. -Gpu forces that (e.g. Docker Desktop), -NoGpu keeps
# software WebGL on the CPU.
param(
  [ValidateSet('podman', 'docker')] [string]$Engine = 'podman',
  [int]$MaxSessions = 2,
  [switch]$Gpu,
  [switch]$NoGpu
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$EnvFile = Join-Path $Root '.env'
$Image = 'localhost/seal-msb:latest'
$Utf8 = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = $Utf8   # pipe the password to the container as UTF-8, not ASCII

if (Test-Path $EnvFile) { throw ".env sudah ada di $EnvFile. Hapus dulu jika ingin membuat ulang." }

do {
  $p1 = [Net.NetworkCredential]::new('', (Read-Host 'Password admin (min. 12 karakter)' -AsSecureString)).Password
  $p2 = [Net.NetworkCredential]::new('', (Read-Host 'Ulangi password' -AsSecureString)).Password
  $ok = ($p1 -eq $p2) -and ($p1.Length -ge 12)
  if (-not $ok) { Write-Host 'Password tidak sama atau kurang dari 12 karakter, ulangi.' -ForegroundColor Yellow }
} until ($ok)

$hash = "$($p1 | & $Engine run --rm -i --entrypoint node $Image backend/dist/cli/hash-password.js)".Trim()
if (-not $hash.StartsWith('scrypt:')) { throw "Gagal membuat hash password. Sudah build image $Image?" }

$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$secret = -join ($bytes | ForEach-Object { $_.ToString('x2') })

$token = Read-Host 'Token Cloudflare Tunnel (eyJ..., Enter untuk lewati)'

function Test-WslGpu {
  # PowerShell 5.1 turns native stderr into an error under 'Stop': check quietly.
  try { $null = & podman machine ssh 'ls /dev/dxg /usr/lib/wsl/lib/libd3d12.so' 2>&1; return ($LASTEXITCODE -eq 0) } catch { return $false }
}
$UseGpu = $Gpu.IsPresent
if (-not $Gpu -and -not $NoGpu -and $Engine -eq 'podman') {
  $UseGpu = Test-WslGpu
  if ($UseGpu) { Write-Host 'GPU WSL (/dev/dxg) terdeteksi di Podman machine: WebGL memakai GPU.' -ForegroundColor Green }
  else { Write-Host 'GPU WSL (/dev/dxg) tidak ada di Podman machine: WebGL di CPU (software). Lihat docs/quickstart-windows.md langkah 4a.' -ForegroundColor Yellow }
}

# Without a GPU the container renders WebGL in software: start small.
$set = [ordered]@{
  ADMIN_PASSWORD_HASH     = $hash
  SESSION_SECRET          = $secret
  MAX_SESSIONS            = $MaxSessions
  WEBGL_MODE              = $(if ($UseGpu) { 'gpu' } else { 'swiftshader' })
  CHROMIUM_EXTRA_ARGS     = $(if ($UseGpu) { '--use-angle=gl-egl --disable-infobars' } else { '--disable-infobars' })
  MSB_IMAGE               = $Image
  MSB_HOST_PORT           = '8080'
  CLOUDFLARE_TUNNEL_TOKEN = $token.Trim()
}
$text = [IO.File]::ReadAllText((Join-Path $Root '.env.example')) -replace "`r", ''
foreach ($k in $set.Keys) {
  $line = "$k=$($set[$k])"
  $pattern = "(?m)^#? ?$k=.*$"
  # MatchEvaluator so "$" in a value is never read as a substitution.
  if ($text -match $pattern) { $text = [regex]::Replace($text, $pattern, { $line }) }
  else { $text += "$line`n" }
}
[IO.File]::WriteAllText($EnvFile, $text, $Utf8)   # LF, no BOM: read inside Linux
Write-Host "OK  .env dibuat di $EnvFile" -ForegroundColor Green

if ($UseGpu) {
  Copy-Item (Join-Path $Root 'compose.override.wsl.example.yaml') (Join-Path $Root 'compose.override.yaml') -Force
  Write-Host 'OK  compose.override.yaml (GPU WSL /dev/dxg) dibuat' -ForegroundColor Green
  if ($Gpu -and $Engine -eq 'podman' -and -not (Test-WslGpu)) {
    Write-Host 'PERINGATAN: /dev/dxg atau /usr/lib/wsl/lib/libd3d12.so tidak ada di Podman machine. Pastikan machine memakai WSL (bukan Hyper-V), WSL terbaru (wsl --update) dan driver GPU Windows terbaru.' -ForegroundColor Yellow
  }
}
