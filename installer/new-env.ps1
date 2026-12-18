# Create .env for Windows (Podman Desktop or Docker Desktop) from .env.example.
# Run from the repo folder after building the image:
#   powershell -ExecutionPolicy Bypass -File installer\new-env.ps1 [-Engine docker] [-MaxSessions 2] [-Gpu]
# -Gpu: render WebGL on the Windows GPU through WSL2 (/dev/dxg); also writes compose.override.yaml
#       from compose.override.wsl.example.yaml. Without it WebGL runs in software on the CPU.
param(
  [ValidateSet('podman', 'docker')] [string]$Engine = 'podman',
  [int]$MaxSessions = 2,
  [switch]$Gpu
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

# Without -Gpu the container sees no GPU: force software WebGL and start small.
$set = [ordered]@{
  ADMIN_PASSWORD_HASH     = $hash
  SESSION_SECRET          = $secret
  MAX_SESSIONS            = $MaxSessions
  WEBGL_MODE              = $(if ($Gpu) { 'gpu' } else { 'swiftshader' })
  CHROMIUM_EXTRA_ARGS     = $(if ($Gpu) { '--use-angle=gl-egl --disable-infobars' } else { '--disable-infobars' })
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

if ($Gpu) {
  Copy-Item (Join-Path $Root 'compose.override.wsl.example.yaml') (Join-Path $Root 'compose.override.yaml') -Force
  Write-Host 'OK  compose.override.yaml (GPU WSL /dev/dxg) dibuat' -ForegroundColor Green
  if ($Engine -eq 'podman') {
    # PowerShell 5.1 turns native stderr into an error under 'Stop': check quietly.
    try { $null = & podman machine ssh 'ls /dev/dxg /usr/lib/wsl/lib/libd3d12.so' 2>&1; $found = ($LASTEXITCODE -eq 0) } catch { $found = $false }
    if (-not $found) { Write-Host 'PERINGATAN: /dev/dxg atau /usr/lib/wsl/lib/libd3d12.so tidak ada di Podman machine. Pastikan machine memakai WSL (bukan Hyper-V), WSL terbaru (wsl --update) dan driver GPU Windows terbaru.' -ForegroundColor Yellow }
  }
}
