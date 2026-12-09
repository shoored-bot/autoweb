@echo off
chcp 65001 > nul
rem 로컬 브릿지 서버(http://127.0.0.1:8000)를 켜는 실행 파일. 창을 닫으면 꺼집니다
cd /d "%~dp0"
python local_bridge.py
pause
