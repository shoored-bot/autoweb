@echo off
chcp 65001 > nul
rem Vercel 로그인 후 이 폴더를 실제 사이트로 배포하는 실행 파일
cd /d "%~dp0"
echo.
echo [1/2] Vercel 로그인 - 브라우저가 열리면 로그인/허용을 눌러주세요
call npx --yes vercel login
echo.
echo [2/2] 배포 중입니다. 몇 분 걸릴 수 있어요
call npx --yes vercel --prod --yes
echo.
echo 끝났습니다. 위에 나온 https://....vercel.app 주소를 Claude에게 알려주세요
pause
