// 브이월드 요청 길: 평소엔 바로 받고, 바로 가는 요청이 막히면(아이폰 사파리 'IP 주소 가리기' 등) 우리 서버(/api/vworld, 서울)를 거친다
const ORIGIN = 'https://api.vworld.kr';

let viaServer = false;
try {
  viaServer = sessionStorage.getItem('vworldViaServer') === '1';
} catch {
  // 서버에서 미리 그릴 때나 저장소를 못 쓰는 브라우저면 그냥 바로 받는다
}

export function vworldViaServer() {
  return viaServer;
}

export function switchVworldToServer() {
  viaServer = true;
  try {
    sessionStorage.setItem('vworldViaServer', '1');
  } catch {
    // 저장 못 해도 이 화면에서는 서버 길을 쓴다
  }
}

const throughServer = (pathAndQuery) => `/api/vworld?u=${encodeURIComponent(pathAndQuery)}`;

// '/req/wms?...' 같은 브이월드 주소 뒷부분 → 지금 쓸 전체 주소
export function vworldUrl(pathAndQuery) {
  return viaServer ? throughServer(pathAndQuery) : ORIGIN + pathAndQuery;
}

// 브이월드 그림 하나를 바로 못 받았으면 서버 길로 바꿔 다시 받는다 (서버 길에서도 실패하면 더 하지 않는다)
export function retryImage(img) {
  const src = img.getAttribute('src') || '';
  if (!src.startsWith(ORIGIN)) return;
  switchVworldToServer();
  img.src = throughServer(src.slice(ORIGIN.length));
}
