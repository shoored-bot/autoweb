# Vercel 배포 체크리스트

- [x] api/ownership-history.py 만들기 (소유권 연혁)
- [x] api/building-register.py 만들기 (건축물대장, 키는 환경변수 BUILDING_HUB_KEY)
- [x] api/topographic-sheets.py 만들기 (수치지형도 도엽)
- [x] vercel.json 만들기 (빌드 명령, out 폴더, 서울 지역 icn1)
- [x] .vercelignore 만들기 (node_modules, .next, 키 파일 제외)
- [x] 로컬에서 세 함수 문법·입력검사 테스트
- [x] (사용자) Vercel 가입 후 npx vercel 로 배포 → https://app-ebon-nine-54.vercel.app
- [x] Vercel 환경변수 BUILDING_HUB_KEY 등록 + Redeploy
- [x] 네이버·카카오에 https://app-ebon-nine-54.vercel.app 등록 (브이월드는 등록 없이 동작)
- [x] 배포된 사이트에서 지도와 세 기능 확인
- [x] deploy-vercel.bat 만들기 (더블클릭 배포)
- [x] 건축물대장 실패 시 자동 재시도 1회 추가 → 배포·확인 완료

# 바로e맵 (구글지도 대신) — 2026-12-05
- [x] 국토정보플랫폼 인증키 신청 (활용URL: https://app-ebon-nine-54.vercel.app) → 승인 대기 중
- [x] 바로e맵 규격 확인 (WMTS, EPSG:5179, 타일 256px, 기준점 -200000/4000000, L05~)
- [x] components/utmk.js 좌표 변환 만들기 (브이월드 값과 0.4cm 이내 일치)
- [x] components/BaroMap.jsx 만들기 (타일·마커·외곽선·클릭·드래그·휠)
- [x] 지도 목록에서 구글지도 → 바로e맵 교체, map-keys.js 에 baro 칸 추가
- [x] 문법 검사 통과 (실제 빌드는 작업 환경 인터넷 차단으로 Vercel에서 확인 필요)
- [ ] deploy-vercel.bat 으로 배포 → 목록에 바로e맵이 보이는지 확인
- [ ] 승인 후 map-keys.js 의 baro 칸에 인증키 넣고 배포 → 실제 지도 확인
- [ ] (선택) 내 컴퓨터 out 폴더 다시 빌드 (npm run build)

# 실제 지도 거리·면적 측정 + 지도 그림 저장 + 모바일 속도 진단 — 2026-12-05
## A. 거리·면적 측정 (카카오·네이버·브이월드 2D·바로e맵)
- [x] components/measure.js — 거리·면적 계산(UTM-K 평면), 표시 문구(m/km, ㎡·평)
- [x] components/MeasureLayer.jsx — 브이월드 2D·바로e맵 위에 선·면·글자 그리기
- [x] RealMap.jsx — 카카오·네이버 어댑터에 setMeasure 추가, SdkMap·VWorldMap에 measure 연결
- [x] BaroMap.jsx — MeasureLayer 연결
- [x] MapTool.jsx — 실제 지도용 측정 상태(realMeasure), 지도 클릭 시 점 추가, 두 번 누르면 끝, 버튼 연결
- [x] globals.css — 측정 글자·점 모양 추가
## B. 지도 그림 저장 (PNG)
- [x] components/mapImage.js — 같은 화면을 공공 배경지도(브이월드/바로e맵)로 다시 그려 외곽선·마커·측정·주소·축척·출처와 함께 PNG 저장
- [x] MapTool.jsx — "지도 저장" 버튼
## C. 모바일 속도 진단
- [x] components/PerfBadge.jsx — 주소 끝 ?debug=1 일 때 FPS·긴 작업·반응 시간 표시
## D. 확인
- [x] 문법 검사, 계산 단위 시험
- [x] 배포 후 컴퓨터에서 측정(카카오·네이버·브이월드 2D)·저장·진단 표시 확인
- [ ] 휴대폰에서 ?debug=1 로 숫자 받기
- [ ] 그림 저장 글자 크기 수정·바로e맵 외곽선 수정 배포 (다음 배포 때)
- [x] 브이월드 2D 외곽선이 타일 아래 가려지는 기존 문제 수정 (사용자 승인, 배포 대기)

# 태양광 입지·이격거리 검토 (1단계) — 2026-12-06
## 웹 (Vercel)
- [x] components/setback.js — 브이월드 도로(LT_L_SPRD)·건물(LT_C_SPBD) 받기, 필지와 최단거리, 제한선(필지 경계에서 기준거리 바깥선)
- [x] components/setbackDxf.js — 필지·도로·건물·제한선·최단거리선·요약 글자 DXF (레이어 7개)
- [x] components/SolarPanel.jsx — 기준거리 입력, 결과 표, DXF 다운로드, 조례·AI 검토 버튼, 공적장부 자동발급 버튼
- [x] MapTool.jsx — 카드 1줄, 패널 1줄, 가져오기 1줄 / geo.js — vworldJsonp 앞에 export
- [x] api/solar-review.py — 법제처 조례 검색(LAW_OC) + Claude 판정(ANTHROPIC_API_KEY), 키 없으면 안내만
- [x] vercel.json — solar-review 제한시간 60초
- [x] 계산 시험(가짜 도형): 최단거리·대각선·교차 0·제한선 오차 1e-11m·오목 필지, DXF 짝 맞음
- [x] 조례 함수 시험(가짜 응답): 시행규칙·다른 도 제외, 키 없을 때 안내
- [ ] (사용자) 법제처 OC, Claude API 키 발급 → Vercel 환경변수 LAW_OC, ANTHROPIC_API_KEY 등록
- [ ] deploy-vercel.bat 배포 → 실제 필지에서 거리·DXF(ZWCAD에서 열기) 확인
- [ ] 실제 법제처 응답 모양 확인 (조례 이름·본문 찾기)
## 로컬 브릿지 (사무실 PC, 배포 안 함)
- [x] local_bridge/local_bridge.py — FastAPI 127.0.0.1:8000, 비밀번호는 윈도우 자격 증명 관리자
- [x] install_bridge.bat / setup_secrets.bat / start_bridge.bat
- [ ] (사용자) 설치·비밀번호 저장·실행 → 웹에서 [공적장부 자동발급] 눌러 보기
- [ ] 토지이음 PDF 확인
- [ ] 정부24·인터넷등기소: _debug 화면 기록 보고 SELECTORS 실제 화면에 맞추기

- [x] 국가유산 영향진단 판정 줄 (3만㎡, 역사문화환경보존지역 영향검토)
- [ ] 매장유산 유존지역 경계 지도 표시 (공개 자료 없음)
- [x] 측정 글자 상자 X로 개별 취소
- [x] 이격거리 건물 글자: 용도만, 누르면 거리
- [x] 대장 조회 실패 원인(순간 호출 제한) 대응

## 공적장부 자동 발급 2단계 (2026-12-06 시작)
- [x] 사이트 실제 화면 확인: 토지이음 열람, 등기소 신청~결제대상 (정부24 다량신청은 점검 중이라 남음, 등기 결제 후 출력은 수동으로 결정)
- [x] 브릿지: 여러 필지 한 작업(parcels 목록) + 옵션(문서 종류, 등기 열람/발급, 범위, 출력=인쇄/PDF)
- [x] 브릿지: 로그인(웹 입력 또는 창에서 직접)·결제는 사용자 → 기다렸다가 이어서 진행
- [x] 브릿지: 토지이음 열람본 PDF 저장 (+ 인쇄 선택 시 기본 프린터)
- [x] 브릿지: 정부24 토지(임야)대장 다량신청 → 처리완료 기다림 → [문서출력] 창 PDF 저장 (첫 실제 실행 확인 필요)
- [x] 브릿지: 등기소 필지별(토지/건물) 결제대상에 담기 → 사용자 결제 (출력은 등기소 창에서 직접)
- [x] 웹 '공적장부 자동발급'(IssuePanel.jsx): 선택 필지 전체, 옵션, 로그인 입력, 진행 상황, 파일 목록
- [ ] 실제 PC에서 필지 1개 → 2개로 끝까지 시험
- [x] 토지대장: 평소 크롬 도우미 확장 방식으로 교체
- [x] 토지대장 도우미 v0.1.8: 신청 자동 → [문서출력]·[인쇄] 자동 → 사람이 [저장] 후 출력 창 닫기 → 다음 문서 (2필지 확인)
- [ ] 등기 산53-18 다음 화면 안 나오는 원인 (로그인 상태에서 크롬으로 재현 필요)
- [ ] 아이폰 사파리(IP 주소 가리기 켬)에서 지적도·지번 글자 나오는지 확인 (브이월드 서버 중계)
- [ ] (나중에) 핸드폰·다른 PC에서 AI 검토/공적장부 쓰기: 브릿지가 127.0.0.1 이라 사무실 PC에서만 됨. 후보 = Tailscale, 또는 공개 터널 + 접속 열쇠 + AI 검토만 공개
