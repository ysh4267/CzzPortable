# CzzPortable native messaging host.
# The extension's Update button connects here. It updates the extension IN PLACE with no git needed:
#   download the latest GitHub release zip and extract it over the extension folder.
# Then the extension calls chrome.runtime.reload() to pick up the new files.
#
# IMPORTANT: stdout must contain ONLY [4-byte length][JSON] frames. Never write anything else to stdout.
# ASCII only on purpose (Windows PowerShell 5.1 reads .ps1 as the system code page unless there is a UTF-8 BOM).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$REPO = 'ysh4267/CzzPortable'
$stdin = [Console]::OpenStandardInput()
$stdout = [Console]::OpenStandardOutput()

function Read-Message($stream) {
  $lenBytes = New-Object byte[] 4
  $n = $stream.Read($lenBytes, 0, 4)
  if ($n -lt 4) { return $null }
  $len = [BitConverter]::ToUInt32($lenBytes, 0)
  if ($len -le 0 -or $len -gt 1048576) { return $null }
  $buf = New-Object byte[] $len
  $off = 0
  while ($off -lt $len) {
    $r = $stream.Read($buf, $off, $len - $off)
    if ($r -le 0) { break }
    $off += $r
  }
  return [System.Text.Encoding]::UTF8.GetString($buf, 0, $off)
}

function Write-Message($stream, $obj) {
  $json = $obj | ConvertTo-Json -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $len = [BitConverter]::GetBytes([UInt32]$bytes.Length)
  $stream.Write($len, 0, 4)
  $stream.Write($bytes, 0, $bytes.Length)
  $stream.Flush()
}

function Get-Version($path) {
  try { return (Get-Content $path -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch { return '' }
}

try {
  $req = Read-Message $stdin
  $reqObj = $null
  try { if ($req) { $reqObj = $req | ConvertFrom-Json } } catch { }
  if ($reqObj -and $reqObj.cmd -eq 'ping') {   # setup check only - do nothing
    Write-Message $stdout @{ ok = $true; ping = $true }
    return
  }

  $extRoot = Split-Path -Parent $PSScriptRoot        # folder that contains manifest.json
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $headers = @{ 'User-Agent' = 'CzzPortable-Updater' }
  $curVer = Get-Version (Join-Path $extRoot 'manifest.json')

  $rel = Invoke-RestMethod -Uri ('https://api.github.com/repos/' + $REPO + '/releases/latest') -Headers $headers
  $latest = ($rel.tag_name -replace '^v', '')
  $asset = $rel.assets | Where-Object { $_.name -like '*.zip' } | Select-Object -First 1
  if (-not $asset) { Write-Message $stdout @{ ok = $false; error = 'No zip asset in the latest release.' }; return }

  $tmpZip = Join-Path $env:TEMP ('czzp_' + [guid]::NewGuid().ToString('N') + '.zip')
  $tmpDir = Join-Path $env:TEMP ('czzp_' + [guid]::NewGuid().ToString('N'))
  try {
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $tmpZip -Headers $headers -UseBasicParsing
    Expand-Archive -Path $tmpZip -DestinationPath $tmpDir -Force
    $src = Join-Path $tmpDir 'extension'
    if (-not (Test-Path (Join-Path $src 'manifest.json'))) { $src = $tmpDir }  # fallback if zip has no extension/ root
    if (-not (Test-Path (Join-Path $src 'manifest.json'))) { Write-Message $stdout @{ ok = $false; error = 'Downloaded zip has no manifest.json.' }; return }
    Copy-Item -Path (Join-Path $src '*') -Destination $extRoot -Recurse -Force
    Write-Message $stdout @{ ok = $true; updated = ($curVer -ne $latest); version = $latest }
  }
  finally {
    Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue
    Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
catch {
  try { Write-Message $stdout @{ ok = $false; error = ('host error: ' + $_.Exception.Message) } } catch { }
}
