// 이격거리 검토 결과(평면 좌표)를 지도에 그릴 도형 목록(위경도)으로 바꾼다.
import { isHouseUse, lotFromBuildingId } from './setback';
import { tmToLatLng } from './tm';

export const SETBACK_COLORS = {
  site: '#ff0000', // 선택한 부지 필지 (빨강 굵은 선)
  within: '#e5484d', // 기준 이내 주택·도로 (빨강)
  outside: '#8b93a7', // 그 밖 (회색)
  roadLimit: '#d9480f', // 도로 제한선 (주황 점선) — 특별지역일 때만
  buildingLimit: '#ae3ec9', // 주택 제한선 (보라 점선)
  nearest: '#f5b400', // 최단거리 선 (노랑)
  ditch: '#1c7ed6', // 부지 50m 안 구거(수로 땅) (파랑)
  river: '#0077b6', // 하천·소하천 (진한 청록)
  plan: '#6741d9', // 하천예정지·도시계획선 (보라 점선)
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

export function setbackShapes(result, uses, check, canals = []) {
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
      labels.push({
        at: tmToLatLng(result.crs, z.to),
        text: z.kind.slice(0, 2),
        detail: `${z.name} ${z.distance === 0 ? '(부지 포함)' : `${z.distance.toFixed(1)}m`}`,
      });
    }
  }

  // 하천망·소하천·하천예정지·도시계획선 (반경 200m 안, 같은 이름은 가장 가까운 1곳에만 라벨)
  const seenWaterPlan = new Set();
  for (const w of (result.waterPlans || []).slice(0, 20)) {
    const isPlan = w.kind !== '하천';
    const color = isPlan ? C.plan : C.river;
    for (const r of w.rings) {
      if (isPlan || !w.isArea) {
        lines.push({ pts: toLL(r), color, width: isPlan ? 2 : 3, dash: isPlan });
      } else {
        areas.push({ pts: toLL(r), color, fillOpacity: 0.22, width: 2 });
      }
    }
    const wKey = `${w.kind}:${w.name}`;
    if (!seenWaterPlan.has(wKey)) {
      seenWaterPlan.add(wKey);
      labels.push({
        at: tmToLatLng(result.crs, w.to),
        text: isPlan ? '계획' : '하천',
        detail: `${w.kind} ${w.name} ${w.distance === 0 ? '(부지와 겹침)' : `${w.distance.toFixed(1)}m`}`,
      });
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

  // 구거(수로 땅, 지목 '구'): 파랗게 칠하고 앞 2글자('구거'), 누르면 지번·거리 전체
  for (const d of result.ditches || []) {
    for (const r of d.rings) areas.push({ pts: toLL(r), color: C.ditch, fillOpacity: 0.3, width: 2 });
    labels.push({
      at: tmToLatLng(result.crs, d.to),
      text: '구거',
      detail: `구거 ${d.jibun.replace(/\s*구$/, '')} ${d.distance === 0 ? '(맞닿음)' : `${d.distance.toFixed(1)}m`}`,
    });
  }

  // 하천·소하천 필지 (지목 '천'): 진한 청록으로 칠하고 앞 2글자('하천'), 누르면 지번·거리 전체
  for (const rv of result.rivers || []) {
    for (const r of rv.rings) areas.push({ pts: toLL(r), color: C.river, fillOpacity: 0.28, width: 2 });
    labels.push({
      at: tmToLatLng(result.crs, rv.to),
      text: '하천',
      detail: `하천(지목 천) ${rv.jibun.replace(/\s*천$/, '')} ${rv.distance === 0 ? '(맞닿음)' : `${rv.distance.toFixed(1)}m`}`,
    });
  }

  // 농수로제원 API 계측지점: 앞 2글자('수로'), 누르면 수로명·거리·폭·수위·주소 전체
  for (const c of (canals || []).slice(0, 15)) {
    const spec = [
      c.width ? `폭 ${c.width}m` : '',
      c.height ? `높이 ${c.height}m` : '',
      c.waterLevel ? `수위 ${c.waterLevel}m` : '',
    ].filter(Boolean).join(', ');
    labels.push({
      at: { lat: c.lat, lng: c.lng },
      text: '수로',
      detail: `농수로 ${c.name} ${c.distance.toFixed(0)}m${spec ? ` (${spec})` : ''}${c.address ? ` · ${c.address}` : ''}`,
    });
  }

  // 부지 (맨 위, 빨간 굵은 선)
  for (const ring of result.siteRings) areas.push({ pts: toLL(ring), color: C.site, fillOpacity: 0.08, width: 3 });

  // 최단거리 도로 선과 글자: 앞 2글자('도로'), 누르면 거리·도로명 전체
  const road = result.roads[0];
  if (road) {
    if (road.distance > 0) lines.push({ pts: toLL([road.from, road.to]), color: C.nearest, width: 3 });
    labels.push({
      at: tmToLatLng(result.crs, road.to),
      text: '도로',
      detail: `도로 ${road.distance.toFixed(1)}m ${road.name}${check?.roadApplies ? '' : '(참고)'}`,
    });
  }

  // 건물 글자: 반경 안 주택은 개수 제한 없이 먼저, 그다음 가장 가까운 건물, 나머지는 합쳐서 30개까지.
  // 같은 도로명 주소의 단독주택은 가장 가까운 1동에만 '단독주택' 글자 표시.
  // 단독주택이 아닌 건물은 앞 2글자만 표시하고 누르면 거리와 용도 전체 표시.
  const nearestId = result.buildings[0]?.id;
  const inRadius = result.buildings.filter((b) => b.distance <= result.buildingLimit || b.id === nearestId);
  const ordered = [
    ...inRadius.filter((b) => houseIds.has(b.id)),
    ...inRadius.filter((b) => !houseIds.has(b.id) && b.id === nearestId),
    ...inRadius.filter((b) => !houseIds.has(b.id) && b.id !== nearestId),
  ];
  const seenSingleHouse = new Set();
  let others = 0;
  ordered.forEach((b) => {
    const i = b.id === nearestId ? 0 : 1;
    if (!houseIds.has(b.id) && i > 0 && (others += 1) > MAX_LABELS) return;
    if (i === 0 && b.distance > 0) lines.push({ pts: toLL([b.from, b.to]), color: C.nearest, width: 3 });
    const use = uses?.get(b.id);
    const house = isHouseUse(use);
    const single = use && use.split(',')[0].trim() === '단독주택';

    // 같은 도로명 주소(없으면 필지)의 단독주택은 가장 가까운 1개에만 '단독주택' 글자 표시
    if (single) {
      const hKey = /\d/.test(b.address) ? `addr:${b.address}` : lotFromBuildingId(b.id) || `id:${b.id}`;
      if (seenSingleHouse.has(hKey)) return;
      seenSingleHouse.add(hKey);
    }

    const head = i === 0 ? '최단 ' : '';
    const dist = `${b.distance.toFixed(1)}m`;
    const shown = !use
      ? (uses ? '' : '확인')
      : single
        ? '단독주택'
        : use.split(',')[0].trim().slice(0, 2);
    const detail = use
      ? `${head}${dist} ${use}${b.address ? ` (${b.address})` : ''}`
      : `${head}${dist}`;
    labels.push({
      at: tmToLatLng(result.crs, b.to),
      house,
      text: `${head}${shown || dist}`,
      detail,
    });
  });

  return { areas, lines, labels };
}
