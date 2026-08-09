# Robust Electron binary install for machines behind a TLS-inspecting proxy
# (where the default `npm install` download fails or extracts incompletely).
# It keeps TLS verification ON by trusting the machine's own root CAs, then
# falls back to a manual extract of the cached zip if needed.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$elDir = Join-Path $root 'node_modules\electron'
if (-not (Test-Path $elDir)) { throw "Run 'npm install' first (it fetches the electron package)." }

# 1) Build a CA bundle from the Windows certificate store.
$pem = Join-Path $env:TEMP 'qtp-win-ca-bundle.pem'
$sb = New-Object System.Text.StringBuilder
foreach ($store in @('Root', 'CA')) {
  Get-ChildItem "Cert:\LocalMachine\$store", "Cert:\CurrentUser\$store" -ErrorAction SilentlyContinue | ForEach-Object {
    $b = [System.Convert]::ToBase64String($_.RawData, 'InsertLineBreaks')
    [void]$sb.AppendLine('-----BEGIN CERTIFICATE-----'); [void]$sb.AppendLine($b); [void]$sb.AppendLine('-----END CERTIFICATE-----')
  }
}
Set-Content -Path $pem -Value $sb.ToString() -Encoding ascii
$env:NODE_EXTRA_CA_CERTS = $pem

# 2) Let the official installer download (and cache) the zip.
Push-Location $elDir
try { node install.js } catch { Write-Warning $_ }
Pop-Location

# 3) If the binary is still missing, extract the cached zip manually.
$exe = Join-Path $elDir 'dist\electron.exe'
if (-not (Test-Path $exe)) {
  $ver = (Get-Content (Join-Path $elDir 'package.json') | ConvertFrom-Json).version
  $zip = Get-ChildItem "$env:LOCALAPPDATA\electron\Cache" -Recurse -Filter "electron-v$ver-win32-x64.zip" -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $zip) { throw "Could not find cached electron zip for v$ver. Check your network/proxy." }
  $dist = Join-Path $elDir 'dist'
  Remove-Item -Recurse -Force $dist -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force $dist | Out-Null
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($zip.FullName, $dist)
  Set-Content -Path (Join-Path $elDir 'path.txt') -Value 'electron.exe' -NoNewline -Encoding ascii
}

if (Test-Path $exe) { Write-Host "Electron ready: $exe" } else { throw 'Electron install failed.' }
