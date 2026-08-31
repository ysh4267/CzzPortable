# CzzPortable 원클릭 업데이트 등록 (PC당 1회 실행)
# 확장 팝업의 '업데이트' 버튼이 이 폴더의 updater.bat 을 실행할 수 있도록
# 네이티브 메시징 호스트를 현재 사용자 레지스트리에 등록한다. (관리자 권한 불필요)
$ErrorActionPreference = 'Stop'
$hostName = 'com.czzportable.updater'
$manifest = Join-Path $PSScriptRoot 'com.czzportable.updater.json'

if (-not (Test-Path $manifest)) {
  Write-Host "호스트 매니페스트를 찾을 수 없습니다: $manifest" -ForegroundColor Red
  exit 1
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host "경고: git 이 PATH에 없습니다. 자동 업데이트를 쓰려면 Git 설치가 필요합니다." -ForegroundColor Yellow
}

$targets = @(
  'HKCU:\Software\Google\Chrome\NativeMessagingHosts',
  'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts',
  'HKCU:\Software\Chromium\NativeMessagingHosts'
)
foreach ($base in $targets) {
  $key = Join-Path $base $hostName
  New-Item -Path $key -Force | Out-Null
  Set-Item -Path $key -Value $manifest   # 키의 기본값에 매니페스트 경로 저장
}

Write-Host ""
Write-Host "등록 완료!" -ForegroundColor Green
Write-Host "  호스트     : $hostName"
Write-Host "  매니페스트 : $manifest"
Write-Host ""
Write-Host "이제 확장 아이콘 팝업의 '업데이트' 버튼으로 git pull + 재적용을 원클릭으로 할 수 있습니다."
Write-Host "확장을 chrome://extensions 에서 한 번 새로고침(⟳)한 뒤 사용하세요."
