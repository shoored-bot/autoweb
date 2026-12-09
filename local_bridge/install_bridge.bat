@echo off
chcp 65001 > nul
rem 로컬 브릿지에 필요한 파이썬 패키지와 브라우저 부품을 설치하는 실행 파일 (처음 한 번만)
cd /d "%~dp0"
python -m pip install -r requirements.txt
python -m playwright install chromium
echo.
echo 설치 끝. 다음으로 setup_secrets.bat 을 실행해 비밀번호를 저장해 주세요.
pause
