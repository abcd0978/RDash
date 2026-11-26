@echo off
rem RDash 윈도우 설치파일 빌드 — dist\RDash-Setup-<버전>.exe
cd /d %~dp0
for /f %%v in ('node -p "require('./package.json').version"') do set VER=%%v
for /f "delims=" %%n in ('where node') do if not defined NODE_EXE set "NODE_EXE=%%n"
if not exist dist mkdir dist
C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /win32icon:rdash.ico /out:dist\rdash.exe rdash.cs || exit /b 1
"%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe" /Qp /DAppVer=%VER% "/DNodeExe=%NODE_EXE%" rdash.iss
