@echo off
chcp 65001 > nul
rem 토지대장 출력용: 인쇄 창 없이 바로 'PDF로 저장'하는 크롬(--kiosk-printing)을 켠다. 이 크롬에서는 모든 사이트 인쇄가 창 없이 실행된다
set "CHROME="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined CHROME if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "CHROME=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined CHROME if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "CHROME=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not defined CHROME (
  echo 크롬을 찾지 못했어요.
  pause
  exit /b 1
)
tasklist /FI "IMAGENAME eq chrome.exe" 2>nul | find /I "chrome.exe" > nul
if not errorlevel 1 (
  echo 크롬이 아직 켜져 있어요. 이미 켜진 크롬에는 '인쇄 창 없이 바로 저장'이 적용되지 않아요.
  echo 크롬 창을 모두 닫고, 작업표시줄 오른쪽 아래 숨은 아이콘에 크롬이 있으면 그것도 [종료]한 뒤
  echo 이 파일을 다시 실행해 주세요.
  pause
  exit /b 1
)
start "" "%CHROME%" --kiosk-printing "https://app-ebon-nine-54.vercel.app/"
