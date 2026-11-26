; RDash 윈도우 설치파일 — node 를 함께 넣어 사용자 폴더에 설치 (빌드: build-win.cmd)
[Setup]
AppId={{AECE6775-66F7-4E69-A2A5-2AC2047C2DD5}
AppName=RDash
AppVersion={#AppVer}
AppPublisher=ALUX
DefaultDirName={localappdata}\Programs\RDash
DefaultGroupName=RDash
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=dist
OutputBaseFilename=RDash-Setup-{#AppVer}
SetupIconFile=rdash.ico
UninstallDisplayIcon={app}\rdash.exe
Compression=lzma2
SolidCompression=yes
CloseApplications=yes

[Languages]
Name: "korean"; MessagesFile: "compiler:Languages\Korean.isl"

[Tasks]
Name: "desktopicon"; Description: "바탕화면에 바로가기 만들기"

[Files]
Source: "dist\rdash.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#NodeExe}"; DestDir: "{app}\node"; Flags: ignoreversion
Source: "*"; DestDir: "{app}"; Excludes: ".git,\dist,\test,\docs,*.deb,*.zip,*.log,rdash.exe,rdash.cs,rdash.iss,rdash.sh,rdash.png,run.sh,install.cmd,build-deb.sh,build-win.cmd,.gitignore,HANDOFF.md,ROBOTICS_ROADMAP.md"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{group}\RDash"; Filename: "{app}\rdash.exe"
Name: "{group}\RDash 제거"; Filename: "{uninstallexe}"
Name: "{autodesktop}\RDash"; Filename: "{app}\rdash.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\rdash.exe"; Description: "RDash 실행"; Flags: nowait postinstall skipifsilent
