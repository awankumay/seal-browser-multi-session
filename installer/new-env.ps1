# Create .env for Windows (Podman Desktop or Docker Desktop) from .env.example.
# Run from the repo folder after building the image:
#   powershell -ExecutionPolicy Bypass -File installer\new-env.ps1 [-Engine docker] [-MaxSessions 2]
param(
  [ValidateSet('podman', 'docker')] [string]$Engine = 'podman',
  [int]$MaxSessions = 2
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

# Windows containers get no GPU: force software WebGL and start small.
$set = [ordered]@{
  ADMIN_PASSWORD_HASH     = $hash
  SESSION_SECRET          = $secret
  MAX_SESSIONS            = $MaxSessions
  WEBGL_MODE              = 'swiftshader'
  CHROMIUM_EXTRA_ARGS     = '--disable-infobars'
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
