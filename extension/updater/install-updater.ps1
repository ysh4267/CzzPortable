# CzzPortable one-click update setup (run once per PC).
# Registers the native messaging host so the extension's Update button can run updater.bat.
# No admin rights needed (writes to HKCU only). ASCII only to avoid PowerShell 5.1 encoding issues.
$ErrorActionPreference = 'Stop'
$hostName = 'com.czzportable.updater'
$manifest = Join-Path $PSScriptRoot 'com.czzportable.updater.json'

if (-not (Test-Path $manifest)) {
  Write-Host ('Host manifest not found: ' + $manifest) -ForegroundColor Red
  exit 1
}
$targets = @(
  'HKCU:\Software\Google\Chrome\NativeMessagingHosts',
  'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts',
  'HKCU:\Software\Chromium\NativeMessagingHosts'
)
foreach ($base in $targets) {
  $key = Join-Path $base $hostName
  New-Item -Path $key -Force | Out-Null
  Set-Item -Path $key -Value $manifest   # store the manifest path in the key's default value
}

Write-Host ''
Write-Host 'Registered!' -ForegroundColor Green
Write-Host ('  host     : ' + $hostName)
Write-Host ('  manifest : ' + $manifest)
Write-Host ''
Write-Host 'Now open the extension popup and use the Update button.'
Write-Host 'Reload the extension once at chrome://extensions after this.'
