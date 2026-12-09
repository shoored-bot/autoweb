// 이격거리 검토 결과(평면 좌표)를 지도에 그릴 도형 목록(위경도)으로 바꾼다.
import { isHouseUse } from './setback';
import { tmToLatLng } from './tm';

export const SETBACK_COLORS = {
  site: '#ff0000', // 선택한 부지 필지 (빨강 굵은 선)
  within: '#e5484d', // 기준 이내 주택·도로 (빨강)
  outside: '#8b93a7', // 그 밖 (회색)
  roadLimit: '#d9480f', // 도로 제한선 (주황 점선) — 특별지역일 때만
  buildingLimit: '#ae3ec9', // 주택 제한선 (보라 점선)
  nearest: '#f5b400', // 최단거리 선 (노랑)
};

// 법 관련 지역 색 — 지적선(주황·노랑), 부지·주택(빨강)과 겹치지 않는 색
export const ZONE_COLORS = {
  '국가유산 보호구역': '#1c3faa', // 진한 파랑
  역사문화환경보존지역: '#0b9ab0', // 청록
  '관광지·관광단지': '#c2255c', // 자홍
  자연취락지구: '#2b8a3e', // 초록
};

// 지도 글자는 HTML로 들어가므로 이름의 특수문자를 바꿔 둔다
export const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const MAX_LABELS = 30;

// 계산 전: 고른 필지만 빨간 선으로 (위경도 고리 목록)
export function sitePreview(parcels) {
  return {
    areas: parcels.flatMap((p) => p.rings.map((ring) => ({ pts: ring, color: SETBACK_COLORS.site, fillOpacity: 0.08, width: 3 }))),
    lines: [],
    labels: [],
  };
}

export function setbackShapes(result, uses, check) {
  const toLL = (pts) => pts.map((p) => tmToLatLng(result.crs, p));
  const C = SETBACK_COLORS;
  const areas = [];
  const lines = [];
  const labels = [];

  // 법 관련 지역 (가장 아래)
  const zoneLabeled = new Set();
  for (const z of result.zones) {
    const color = ZONE_COLORS[z.kind] || C.outside;
    for (const r of z.rings) areas.push({ pts: toLL(r), color, fillOpacity: 0.12, width: 2 });
    if (!zoneLabeled.has(z.kind)) { // 종류마다 가장 가까운 것 하나에만 글자
      zoneLabeled.add(z.kind);
      labels.push({ at: tmToLatLng(result.crs, z.to), text: `${z.name} ${z.distance === 0 ? '(부지 포함)' : `${z.distance.toFixed(1)}m`}` });
    }
  }

  // 제한선: 주택은 항상, 도로는 특별지역일 때만
  lines.push({ pts: toLL([...result.buildingBuffer, result.buildingBuffer[0]]), color: C.buildingLimit, width: 2, dash: true });
  if (check?.roadApplies && result.roadBuffer !== result.buildingBuffer) {
    lines.push({ pts: toLL([...result.roadBuffer, result.roadBuffer[0]]), color: C.roadLimit, width: 2, dash: true });
  }

  // 도로: 특별지역이면 기준 이내 빨강, 아니면 모두 회색(재생에너지법상 도로 이격 미적용)
  for (const road of [...result.roads].reverse()) {
    const hit = check?.roadApplies && road.distance <= result.roadLimit;
    for (const l of road.lines) lines.push({ pts: toLL(l), color: hit ? C.within : C.outside, width: hit ? 4 : 2 });
  }

  // 건물: 기준 이내 주택만 빨강
  const houseIds = new Set((check?.houses || []).map((b) => b.id));
  for (const b of [...result.buildings].reverse()) {
    const hit = houseIds.has(b.id);
    for (const r of b.rings) areas.push({ pts: toLL(r), color: hit ? C.within : C.outside, fillOpacity: hit ? 0.35 : 0.15 });
  }

  // 부지 (맨 위, 빨간 굵은 선)
  for (const ring of result.siteRings) areas.push({ pts: toLL(ring), color: C.site, fillOpacity: 0.08, width: 3 });

  // 최단거리 선과 글자
  const road = result.roads[0];
  if (road) {
    if (road.distance > 0) lines.push({ pts: toLL([road.from, road.to]), color: C.nearest, width: 3 });
    labels.push({ at: tmToLatLng(result.crs, road.to), text: `도로 ${road.distance.toFixed(1)}m ${road.name}${check?.roadApplies ? '' : '(참고)'}` });
  }
  // 건물 글자: 반경 안 주택은 개수 제한 없이 먼저, 그다음 가장 가까운 건물, 나머지는 합쳐서 30개까지.
  // 건축물대장상 주택은 빨강, 나머지는 검정
  const nearestId = result.buildings[0]?.id;
  const inRadius = result.buildings.filter((b) => b.distance <= result.buildingLimit || b.id === nearestId);
  const ordered = [
    ...inRadius.filter((b) => houseIds.has(b.id)),
    ...inRadius.filter((b) => !houseIds.has(b.id) && b.id === nearestId),
    ...inRadius.filter((b) => !houseIds.has(b.id) && b.id !== nearestId),
  ];
  let others = 0;
  ordered.forEach((b) => {
    const i = b.id === nearestId ? 0 : 1;
    if (!houseIds.has(b.id) && i > 0 && (others += 1) > MAX_LABELS) return;
    if (i === 0 && b.distance > 0) lines.push({ pts: toLL([b.from, b.to]), color: C.nearest, width: 3 });
    const use = uses?.get(b.id);
    const house = isHouseUse(use);
    // 지도 글자는 짧게: 용도가 길면 첫 용도 10자까지 (전체는 패널 표에 있음)
    // 대장 조회가 끝나기 전(uses 없음)에는 '용도 확인 중'으로 기다리는 중임을 알린다
    const short = use ? use.split(',')[0].trim().slice(0, 10) + (use.length > 10 || use.includes(',') ? '…' : '') : uses ? '' : '용도 확인 중';
    // 사용자 요청: 지도에는 용도만, 글자를 누르면 거리까지 보인다 (용도가 없으면 거리만)
    const head = i === 0 ? '최단 ' : '';
    const dist = `${b.distance.toFixed(1)}m`;
    // 사용자 요청(2026-12-07): 단독주택이 아닌 건물은 지도에 용도 앞 4글자만, 누르면 거리와 용도 전체
    const single = use && use.split(',')[0].trim() === '단독주택';
    const shown = use && !single ? use.slice(0, 4) + (use.length > 4 ? '…' : '') : short;
    const full = use && !single ? use : short;
    labels.push({ at: tmToLatLng(result.crs, b.to), house, text: `${head}${shown || dist}`, detail: full ? `${head}${dist} ${full}` : undefined });
  });

  return { areas, lines, labels };
}
