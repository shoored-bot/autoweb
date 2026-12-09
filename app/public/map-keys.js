/*
  지도·주소 검색 연결 키
  ---------------------------------------------------------------
  각 지도 회사에서 발급받은 키를 아래 따옴표 안에 넣고 저장하면,
  다시 빌드하지 않아도 새로고침만으로 실제 지도와 주소 검색이 켜집니다.
  키가 비어 있는 지도는 예시 지도로 표시됩니다.

  kakao  : 카카오 디벨로퍼스 > 내 애플리케이션 > 앱 키 > "JavaScript 키"
           (플랫폼 > Web 에 이 사이트 주소를 등록해야 동작합니다)
           → 카카오맵, 주소 검색, 필지번호(PNU) 계산, 지형·지적도(용도지역)·로드뷰 레이어
  naver  : 네이버 클라우드 플랫폼 > Maps > Application 의 "Client ID"
           (Web 서비스 URL 에 이 사이트 주소 등록)
  google : Google Cloud 콘솔 > Maps JavaScript API 키
           (Geocoding API 도 켜 두면 카카오 키가 없을 때 주소 검색에 쓰입니다)
  vworld : 브이월드 오픈API 인증키 (이 사이트 주소로 발급)
           → 브이월드 배경지도·항공사진
  baro   : 국토정보플랫폼(map.ngii.go.kr) > API인증키관리 의 "인증키"
           (활용URL 에 이 사이트 주소 등록, 승인 후 동작)
           → 바로e맵 배경지도
*/
window.MAP_KEYS = {
  kakao: 'fbffa3963eee091138b5f5b178f06634',
  naver: '3amtfhgdha',
  google: '',
  vworld: '0A2C4DA7-9C5A-46BC-A8CC-4533E8C823FF',
  baro: '',
};
