# Registers (or removes) QuickTime Player Win as an "Open with" handler for common
# video files. Uses HKCU only -> no administrator/elevation required.
param([switch]$Unregister)

$ErrorActionPreference = 'Stop'
$appDir   = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$electron = Join-Path $appDir 'node_modules\electron\dist\electron.exe'
$progId   = 'BetterMediaPlayer'
$exts     = @('.mp4', '.mkv', '.mov', '.avi', '.webm', '.m4v')
$classes  = 'HKCU:\Software\Classes'

if ($Unregister) {
    Remove-Item -Recurse -Force "$classes\$progId" -ErrorAction SilentlyContinue
    foreach ($e in $exts) {
        Remove-Item -Force "$classes\$e\OpenWithProgids\$progId" -ErrorAction SilentlyContinue
    }
    Write-Host 'Unregistered QuickTime Player Win.'
    return
}

if (-not (Test-Path $electron)) {
    throw "electron.exe not found at $electron. Run 'npm install' first."
}

$cmd = '"' + $electron + '" "' + $appDir + '" "%1"'

# ProgID
New-Item -Path "$classes\$progId" -Force | Out-Null
Set-ItemProperty -Path "$classes\$progId" -Name '(default)' -Value 'QuickTime Video'
New-Item -Path "$classes\$progId\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "$classes\$progId\shell\open\command" -Name '(default)' -Value $cmd
New-Item -Path "$classes\$progId\DefaultIcon" -Force | Out-Null
Set-ItemProperty -Path "$classes\$progId\DefaultIcon" -Name '(default)' -Value ('"' + $electron + '",0')

# FriendlyAppName so it shows nicely in the "Open with" list
Set-ItemProperty -Path "$classes\$progId" -Name 'FriendlyAppName' -Value 'Better Media Player'

# Also register under Applications\ so Explorer's "Open with" reliably lists it.
$appExe = 'HKCU:\Software\Classes\Applications\electron.exe'
New-Item -Path "$appExe\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "$appExe\shell\open\command" -Name '(default)' -Value $cmd
Set-ItemProperty -Path $appExe -Name 'FriendlyAppName' -Value 'Better Media Player'
New-Item -Path "$appExe\SupportedTypes" -Force | Out-Null
foreach ($e in $exts) { Set-ItemProperty -Path "$appExe\SupportedTypes" -Name $e -Value '' }

# Add to each extension's OpenWithProgids
foreach ($e in $exts) {
    New-Item -Path "$classes\$e\OpenWithProgids" -Force | Out-Null
    Set-ItemProperty -Path "$classes\$e\OpenWithProgids" -Name $progId -Value ([byte[]]@()) -Type Binary -ErrorAction SilentlyContinue
}

Write-Host "Registered Better Media Player for: $($exts -join ', ')"
Write-Host "Right-click a video -> Open with -> Better Media Player."
