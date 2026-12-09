// 브이월드 지적도(필지 경계선) 그림(WMS) 주소를 만든다. 배경이 투명해 지도 타일 위에 겹쳐 그린다.
// 2026-12-06 배포 사이트에서 EPSG:3857(브이월드 2D)·EPSG:5179(바로e맵) 모두 주황 지적선이 나오는 것 확인.
import { vworldUrl } from './vworldRoute';

export function cadastralWmsUrl(key, crs, bbox) {
  const q = new URLSearchParams({
    SERVICE: 'WMS',
    REQUEST: 'GetMap',
    VERSION: '1.3.0',
    LAYERS: 'lp_pa_cbnd_bubun,lp_pa_cbnd_bonbun',
    // *_line 스타일 = 배경 없는 선만. 지번 포함 기본 스타일은 필지마다 흰 배경이 칠해져서(2026-12-06 확인)
    // 선은 이 그림으로, 지번 글자는 jibunLabels.js 가 직접 그린다.
    STYLES: 'lp_pa_cbnd_bubun_line,lp_pa_cbnd_bonbun_line',
    CRS: crs,
    BBOX: bbox.map((v) => v.toFixed(2)).join(','),
    // 타일은 256px 로 그려지므로 560px 로 받으면 732px 대비 약 30% 굵고, 원래(366px)보다는 약 35% 가늘게 보인다
    WIDTH: '560',
    HEIGHT: '560',
    FORMAT: 'image/png',
    TRANSPARENT: 'true',
    key,
    domain: window.location.origin,
  });
  return vworldUrl(`/req/wms?${q.toString()}`);
}

// 카카오맵 타일 한 장의 범위. 카카오 좌표(WTM)는 EPSG:5181 과 같고(2026-12-06 확인, 0.01m 일치),
// 타일 원점은 (-30000, -60000), 해상도는 2^(z-3) m/px. 브이월드는 5181 을 이상하게 처리해서
// 북쪽 원점만 100000 큰 EPSG:5186 으로 묻는다. 5186 은 WMS 1.3.0 에서 (북, 동) 순서라 여기서 순서를 바꿔 돌려준다.
export function kakaoTileBox5186(x, y, z) {
  const span = 256 * 2 ** (z - 3);
  const minX = x * span - 30000;
  const minY = y * span - 60000;
  return [minY + 100000, minX, minY + span + 100000, minX + span];
}

// 웹 메르카토르(EPSG:3857) 타일 한 장의 범위 (브이월드 2D 타일 번호 기준)
const HALF = 20037508.342789244;
export function mercatorTileBox(tx, ty, z) {
  const size = (2 * HALF) / 2 ** z;
  const minX = -HALF + tx * size;
  const maxY = HALF - ty * size;
  return [minX, maxY - size, minX + size, maxY];
}
