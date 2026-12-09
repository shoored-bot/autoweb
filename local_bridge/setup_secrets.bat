@echo off
chcp 65001 > nul
rem 공동인증서·인터넷등기소 비밀번호를 윈도우 자격 증명 관리자에 저장하는 실행 파일
cd /d "%~dp0"
python local_bridge.py --setup
pause
