# CzzPortable 네이티브 메시징 호스트 — 확장 팝업의 '업데이트' 버튼이 이 스크립트를 실행한다.
# stdin으로 온 요청(내용 무관)에 대해 저장소에서 git pull 하고, 결과를 stdout으로 프레이밍해 응답한다.
# stdout에는 반드시 [4바이트 길이][JSON] 프레임만 써야 하므로 다른 출력은 절대 내지 않는다.
$ErrorActionPreference = 'Stop'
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

try {
  $req = Read-Message $stdin
  $reqObj = $null
  try { if ($req) { $reqObj = $req | ConvertFrom-Json } } catch { }
  if ($reqObj -and $reqObj.cmd -eq 'ping') {   # 설정 여부 확인용 — git pull 하지 않고 즉시 응답
    Write-Message $stdout @{ ok = $true; ping = $true }
    return
  }

  # 저장소 루트 = 이 스크립트(.../extension/updater)의 두 단계 위
  $repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

  $git = Get-Command git -ErrorAction SilentlyContinue
  if (-not $git) {
    Write-Message $stdout @{ ok = $false; error = 'git 실행 파일을 찾을 수 없습니다. Git이 설치되어 PATH에 있어야 합니다.' }
    return
  }
  if (-not (Test-Path (Join-Path $repo '.git'))) {
    Write-Message $stdout @{ ok = $false; error = "git 저장소가 아닙니다: $repo`nzip이 아니라 'git clone'으로 받은 폴더에서만 자동 업데이트가 됩니다." }
    return
  }

  $before = (& git -C "$repo" rev-parse HEAD 2>$null)
  $out = (& git -C "$repo" pull --ff-only 2>&1 | Out-String)
  $code = $LASTEXITCODE
  $after = (& git -C "$repo" rev-parse HEAD 2>$null)

  if ($code -ne 0) {
    Write-Message $stdout @{ ok = $false; error = ("git pull 실패:`n" + $out.Trim()) }
  } else {
    Write-Message $stdout @{ ok = $true; updated = ($before -ne $after); output = $out.Trim() }
  }
}
catch {
  try { Write-Message $stdout @{ ok = $false; error = ('호스트 오류: ' + $_.Exception.Message) } } catch { }
}
