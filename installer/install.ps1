# Seal Miriel Multi-Session Browser - installer for Windows 10/11 (Docker Desktop).
# Double-click Install-Windows.cmd, or from PowerShell:
#   .\installer\install.ps1                 install, or show the menu when already installed
#   .\installer\install.ps1 start|stop|update|password|logs|uninstall
# Compatible with Windows PowerShell 5.1 (the one built into Windows).
param(
  [ValidateSet('', 'install', 'start', 'stop', 'update', 'password', 'logs', 'uninstall')]
  [string]$Action = ''
)

$ErrorActionPreference = 'Continue'   # native commands report through $LASTEXITCODE
$Root = Split-Path -Parent $PSScriptRoot
$EnvFile = Join-Path $Root '.env'
$LocalImage = 'localhost/seal-msb:latest'
# The image is built from the source in this folder. $env:MSB_IMAGE=<registry image> pulls instead.
$DefaultImage = if ($env:MSB_IMAGE) { $env:MSB_IMAGE } else { $LocalImage }
$Utf8 = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = $Utf8   # pipe the password to docker as UTF-8, not ASCII

function Say($m)  { Write-Host "==> $m" -ForegroundColor Cyan }
function Ok($m)   { Write-Host "OK  $m" -ForegroundColor Green }
function Warn($m) { Write-Host "!!  $m" -ForegroundColor Yellow }
function Fail($m) { Write-Host "GAGAL: $m" -ForegroundColor Red; exit 1 }

function Test-Docker { docker info *> $null; return $LASTEXITCODE -eq 0 }

function Assert-Docker {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Warn 'Docker Desktop belum terpasang.'
    if (Get-Command winget -ErrorAction SilentlyContinue) {
      $a = Read-Host 'Pasang Docker Desktop sekarang lewat winget? [Y/n]'
      if ($a -notmatch '^[nN]') {
        winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements
        Write-Host ''
        Warn 'Setelah selesai: restart Windows, buka Docker Desktop sekali sampai statusnya "running",'
        Warn 'lalu jalankan installer ini lagi.'
        exit 0
      }
    }
    Fail 'Pasang Docker Desktop dari https://www.docker.com/products/docker-desktop/ lalu jalankan installer ini lagi.'
  }
  if (-not (Test-Docker)) {
    $exe = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (Test-Path $exe) { Say 'Menyalakan Docker Desktop...'; Start-Process $exe }
    Say 'Menunggu Docker siap (maks. 3 menit)...'
    for ($i = 0; $i -lt 90 -and -not (Test-Docker); $i++) { Start-Sleep 2 }
    if (-not (Test-Docker)) { Fail 'Docker belum jalan. Buka Docker Desktop, tunggu statusnya "running", lalu ulangi.' }
  }
  docker compose version *> $null
  if ($LASTEXITCODE -ne 0) { Fail '"docker compose" tidak ditemukan. Perbarui Docker Desktop.' }
  Ok 'Docker siap'
}

function Get-EnvValue($key) {
  if (-not (Test-Path $EnvFile)) { return '' }
  foreach ($l in [IO.File]::ReadAllLines($EnvFile)) { if ($l.StartsWith("$key=")) { return $l.Substring($key.Length + 1) } }
  return ''
}

# Set KEY=VALUE in .env (LF line endings, no BOM: the file is read inside Linux).
function Set-EnvValue($key, $value) {
  $lines = New-Object System.Collections.Generic.List[string]
  $found = $false
  foreach ($l in [IO.File]::ReadAllLines($EnvFile)) {
    if ($l.StartsWith("$key=")) { $lines.Add("$key=$value"); $found = $true } else { $lines.Add($l) }
  }
  if (-not $found) { $lines.Add("$key=$value") }
  [IO.File]::WriteAllText($EnvFile, (($lines -join "`n") + "`n"), $Utf8)
}

function Get-Image { $i = Get-EnvValue 'MSB_IMAGE'; if ($i) { return $i } else { return $DefaultImage } }
function Get-Port  { $p = Get-EnvValue 'MSB_HOST_PORT'; if ($p) { return $p } else { return '8080' } }

function Get-AppImage($image) {
  $dockerfile = Join-Path $Root 'deploy\docker\Dockerfile'
  if ($image -ne $LocalImage) {
    Say "Mengunduh image $image (pertama kali sekitar 1,5 GB)..."
    docker pull $image | Out-Host   # keep docker's output out of the function's return value
    if ($LASTEXITCODE -eq 0) { return $image }
    if (-not (Test-Path $dockerfile)) { Fail "gagal mengunduh $image. Periksa koneksi internet lalu ulangi." }
    Warn 'Unduh image gagal; image akan dibuat (build) dari source.'
  }
  if (-not (Test-Path $dockerfile)) { Fail 'source tidak ada di folder ini, jadi tidak bisa build. Unduh ZIP source lengkap.' }
  Say 'Membuat image dari source (10-15 menit untuk pertama kali, berikutnya lebih cepat)...'
  docker build -f $dockerfile -t $LocalImage $Root | Out-Host
  if ($LASTEXITCODE -ne 0) { Fail 'build image gagal (lihat pesan di atas).' }
  return $LocalImage
}

function New-PasswordHash($image) {
  while ($true) {
    $s1 = Read-Host 'Buat password admin (minimal 12 karakter)' -AsSecureString
    $s2 = Read-Host 'Ulangi password' -AsSecureString
    $p1 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s1))
    $p2 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s2))
    if ($p1 -ne $p2) { Warn 'Password tidak sama, ulangi.'; continue }
    if ($p1.Length -lt 12) { Warn 'Password minimal 12 karakter.'; continue }
    $hash = ($p1 | docker run --rm -i --entrypoint node $image backend/dist/cli/hash-password.js)
    if ($LASTEXITCODE -eq 0 -and "$hash".StartsWith('scrypt:')) { return "$hash".Trim() }
    Warn 'Gagal membuat hash password, ulangi.'
  }
}

function Test-PortFree($port) {
  $l = $null
  try { $l = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, [int]$port); $l.Start(); return $true }
  catch { return $false } finally { if ($l) { $l.Stop() } }
}

function Invoke-Compose { Push-Location $Root; try { docker compose @args } finally { Pop-Location } }

function Start-App {
  Invoke-Compose up -d --no-build --force-recreate seal-msb
  if ($LASTEXITCODE -ne 0) { Fail 'container gagal start. Lihat log: Install-Windows.cmd logs' }
  $url = "http://localhost:$(Get-Port)"
  Say 'Menunggu aplikasi siap...'
  for ($i = 0; $i -lt 60; $i++) {
    try { $r = Invoke-WebRequest "http://127.0.0.1:$(Get-Port)/api/health" -UseBasicParsing -TimeoutSec 3; if ($r.StatusCode -eq 200) { break } } catch { }
    Start-Sleep 2
  }
  if ($i -ge 60) { Fail 'aplikasi tidak menjawab health check. Lihat log: Install-Windows.cmd logs' }
  Ok "Aplikasi jalan di $url"
  Start-Process $url
}

function Install-App {
  Assert-Docker
  $fresh = -not (Test-Path $EnvFile)
  $image = Get-AppImage (Get-Image)
  if ($fresh) {
    Say 'Membuat konfigurasi (.env)...'
    $example = Join-Path $Root '.env.example'
    if (-not (Test-Path $example)) { Fail '.env.example tidak ditemukan di folder ini.' }
    [IO.File]::WriteAllText($EnvFile, ([IO.File]::ReadAllText($example) -replace "`r", ''), $Utf8)
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    Set-EnvValue 'SESSION_SECRET' (($bytes | ForEach-Object { $_.ToString('x2') }) -join '')
    $port = 8080
    while (-not (Test-PortFree $port)) { $port += 10 }
    Set-EnvValue 'MSB_HOST_PORT' $port
    Set-EnvValue 'MSB_IMAGE' $image
    Set-EnvValue 'ADMIN_PASSWORD_HASH' (New-PasswordHash $image)
    Ok ".env dibuat di $EnvFile"
  } else {
    Set-EnvValue 'MSB_IMAGE' $image
  }
  Start-App
  $lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Seal MSB.url'
  [IO.File]::WriteAllText($lnk, "[InternetShortcut]`r`nURL=http://localhost:$(Get-Port)/`r`n")
  Write-Host ''
  Ok "Selesai. Login dengan user '$(Get-EnvValue 'ADMIN_USERNAME')' dan password yang tadi dibuat."
  Write-Host "    Shortcut 'Seal MSB' sudah dibuat di Desktop. Jangan hapus folder ini: $Root"
}

function Show-Menu {
  Write-Host ''
  Write-Host 'Seal MSB sudah terpasang. Pilih:'
  Write-Host '  1) Start / buka dashboard'
  Write-Host '  2) Stop'
  Write-Host '  3) Update ke versi terbaru'
  Write-Host '  4) Ganti password admin'
  Write-Host '  5) Lihat log'
  Write-Host '  6) Uninstall'
  switch (Read-Host 'Nomor') {
    '1' { return 'start' } '2' { return 'stop' } '3' { return 'update' }
    '4' { return 'password' } '5' { return 'logs' } '6' { return 'uninstall' }
    default { exit 0 }
  }
}

if (-not $Action) { if (Test-Path $EnvFile) { $Action = Show-Menu } else { $Action = 'install' } }
if ($Action -ne 'install' -and -not (Test-Path $EnvFile)) { Fail 'belum terpasang. Jalankan install dulu.' }

switch ($Action) {
  'install'  { Install-App }
  'start'    { Assert-Docker; Start-App }
  'stop'     { Assert-Docker; Invoke-Compose stop seal-msb; Ok 'Dihentikan. Profil login sesi tetap tersimpan.' }
  'update'   { Assert-Docker; Set-EnvValue 'MSB_IMAGE' (Get-AppImage (Get-Image)); Start-App }
  'password' { Assert-Docker; Set-EnvValue 'ADMIN_PASSWORD_HASH' (New-PasswordHash (Get-Image)); Start-App }
  'logs'     { Assert-Docker; Invoke-Compose logs --tail 200 -f seal-msb }
  'uninstall' {
    Assert-Docker
    Invoke-Compose --profile tunnel down
    $a = Read-Host 'Hapus juga semua data (profil login semua sesi)? Ketik HAPUS untuk ya'
    if ($a -ceq 'HAPUS') { docker volume rm seal-msb_msb-data; Ok 'Data dihapus.' } else { Ok 'Data disimpan (volume seal-msb_msb-data).' }
    Remove-Item $EnvFile, (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Seal MSB.url') -ErrorAction SilentlyContinue
    Ok 'Uninstall selesai. Folder ini boleh dihapus.'
  }
}
