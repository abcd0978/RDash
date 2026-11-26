@echo off
rem RDash 설치 — 바탕화면과 시작 메뉴에 바로가기를 만든다
setlocal
set "REPO=%~dp0"
if "%REPO:~-1%"=="\" set "REPO=%REPO:~0,-1%"
powershell -NoProfile -Command ^
  "$ws=New-Object -ComObject WScript.Shell;" ^
  "foreach($d in @([Environment]::GetFolderPath('Desktop'),[Environment]::GetFolderPath('Programs'))){" ^
  "$l=$ws.CreateShortcut((Join-Path $d 'RDash.lnk'));" ^
  "$l.TargetPath='%REPO%\rdash.exe';$l.WorkingDirectory='%REPO%';$l.IconLocation='%REPO%\rdash.ico,0';" ^
  "$l.Description='RDash — ROS 웹 대시보드';$l.Save();Write-Host ('만듦: '+(Join-Path $d 'RDash.lnk'))}"
echo.
echo 완료. 바탕화면의 RDash 아이콘을 실행하세요.
pause
