// 태양광 입지 검토: 브이월드 도로·건물을 받아 필지와의 최단 이격거리와 제한선을 계산한다.
import { cadastralParcels, vworldJsonp } from './geo';

/* ---------- 브이월드 레이어 받기 (페이지 나눠 받기) ---------- */
async function vworldLayer(data, filter, key, crs, limit = 3000) {
  const size = 1000;
  const features = [];
  for (let page = 1; ; page += 1) {
    const res = await vworldJsonp(
      '/req/data',
      { service: 'data', request: 'GetFeature', data, geometry: 'true', crs, size: String(size), page: String(page), ...filter },
      key,
    );
    const response = res?.response;
    if (page === 1 && response?.status === 'NOT_FOUND') return [];
    const rows = response?.result?.featureCollection?.features;
    const total = Number(response?.record?.total);
    if (response?.status !== 'OK' || !rows?.length || !Number.isFinite(total)) {
      throw new Error(`브이월드에서 ${data === 'LT_L_SPRD' ? '도로' : '건물'} 자료를 불러오지 못했어요.`);
    }
    features.push(...rows);
    if (features.length >= total || features.length >= limit) return features;
  }
}

/* ---------- 도형 꺼내기 ---------- */
// 선(도로)은 점 목록들, 면(필지·건물)은 고리(ring) 목록들로 바꾼다.
export function linesOf(geometry) {
  if (!geometry) return [];
  const { type, coordinates } = geometry;
  if (type === 'LineString') return [coordinates];
  if (type === 'MultiLineString' || type === 'Polygon') return coordinates;
  if (type === 'MultiPolygon') return coordinates.flat();
  return [];
}

/* ---------- 거리 계산 (모두 평면 좌표, 미터) ---------- */
function closestOnSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return [a[0] + t * dx, a[1] + t * dy];
}

function dist(p, q) {
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
}

function segmentsCross(a, b, c, d) {
  const cross = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

// 두 선분 사이 가장 가까운 두 점
function segmentGap(a, b, c, d) {
  if (segmentsCross(a, b, c, d)) {
    // 교차하면 거리 0 (교점은 근사로 a-b 위의 가장 가까운 점)
    const p = closestOnSegment(c, a, b);
    return { distance: 0, from: p, to: p };
  }
  let best = null;
  for (const [p, s0, s1, fromSide] of [[a, c, d, true], [b, c, d, true], [c, a, b, false], [d, a, b, false]]) {
    const q = closestOnSegment(p, s0, s1);
    const g = dist(p, q);
    if (!best || g < best.distance) best = fromSide ? { distance: g, from: p, to: q } : { distance: g, from: q, to: p };
  }
  return best;
}

// 점이 면(고리 여러 개, 구멍 포함) 안에 있는지 — 짝홀 규칙
export function insideRings(p, rings) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

// 필지(고리들)와 대상(선 또는 면) 사이 최단거리. from 은 필지 쪽 점, to 는 대상 쪽 점.
export function nearestGap(siteRings, targetLines, targetIsArea) {
  // 대상이 필지 안에 들어와 있으면 0
  for (const line of targetLines) {
    for (const p of line) {
      if (insideRings(p, siteRings)) return { distance: 0, from: p, to: p };
    }
  }
  // 필지가 건물 안에 있으면 0 (드문 경우)
  if (targetIsArea && siteRings[0]?.[0] && insideRings(siteRings[0][0], targetLines)) {
    const p = siteRings[0][0];
    return { distance: 0, from: p, to: p };
  }
  let best = null;
  for (const ring of siteRings) {
    for (let i = 0; i + 1 < ring.length; i += 1) {
      for (const line of targetLines) {
        for (let j = 0; j + 1 < line.length; j += 1) {
          const gap = segmentGap(ring[i], ring[i + 1], line[j], line[j + 1]);
          if (!best || gap.distance < best.distance) best = gap;
          if (best.distance === 0) return best;
        }
      }
    }
  }
  return best;
}

// 점에서 필지까지 거리 (필지 안이면 0)
function distanceToSite(p, siteRings) {
  if (insideRings(p, siteRings)) return 0;
  let best = Infinity;
  for (const ring of siteRings) {
    for (let i = 0; i + 1 < ring.length; i += 1) {
      best = Math.min(best, dist(p, closestOnSegment(p, ring[i], ring[i + 1])));
    }
  }
  return best;
}

/* ---------- 제한선: 필지 경계에서 d 미터 떨어진 바깥선 ----------
   필지 중심에서 사방으로 선을 쏘아, 바깥에서 안쪽으로 오면서 처음 d 미터가 되는 지점을 찾는다.
   이 선 안에 도로·건물이 있으면 기준 이내라는 뜻. */
export function bufferLine(siteRings, d, rays = 720) {
  const points = siteRings.flat();
  const cx = points.reduce((s, p) => s + p[0], 0) / points.length;
  const cy = points.reduce((s, p) => s + p[1], 0) / points.length;
  const far = Math.max(...points.map((p) => Math.hypot(p[0] - cx, p[1] - cy))) + d + 5;
  const step = Math.max(d / 10, 0.5);
  const result = [];
  for (let k = 0; k < rays; k += 1) {
    const angle = (2 * Math.PI * k) / rays;
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    const at = (t) => [cx + t * ux, cy + t * uy];
    let outer = far;
    let inner = far - step;
    while (inner > 0 && distanceToSite(at(inner), siteRings) > d) {
      outer = inner;
      inner -= step;
    }
    if (inner <= 0) inner = 0;
    for (let n = 0; n < 40; n += 1) {
      const mid = (inner + outer) / 2;
      if (distanceToSite(at(mid), siteRings) > d) outer = mid;
      else inner = mid;
    }
    result.push(at((inner + outer) / 2));
  }
  return result;
}

/* ---------- 건물 용도: 건축물대장 표제부(/api/building-register)에서 주용도 ----------
   건물관리번호(bd_mgt_sn) 앞 19자리는 필지번호(PNU)와 비슷하지만 그대로 쓰면 안 된다 (2026-12-06 실제 확인).
   - 시도 코드가 옛 코드로 남아 있음: 전북 45 → 52 (2024 전북특별자치도), 강원 42 → 51 (2023 강원특별자치도).
     건축물대장은 새 코드로만 답한다.
   - 11번째 자리(대지/산)가 PNU와 다름: 0 이 대지(PNU 1).
   - 번지가 지금 지적도와 다를 수 있음(분할 등). 그래서 결과가 없으면 건물이 실제로 놓인 필지로 한 번 더 묻는다. */
const NEW_SIDO = { 42: '51', 45: '52' };

export function lotFromBuildingId(id) {
  const sn = String(id).slice(0, 19);
  if (!/^\d{19}$/.test(sn)) return null;
  const sido = NEW_SIDO[sn.slice(0, 2)] || sn.slice(0, 2);
  const land = sn[10] === '0' ? '1' : sn[10];
  return `${sido}${sn.slice(2, 10)}${land}${sn.slice(11)}`;
}

// 건축물대장 용도가 주택인지 (사용자 요청: 대장 기준으로 주택이면 빨갛게)
export const isHouseUse = (use) => /주택/.test(use || '');

/* 건물마다 건축물대장 용도 찾기 (2026-12-06 사용자 요청으로 처음 방식으로 되돌림)
   - 건물관리번호 필지(시도코드·대지 자리 보정)의 대장을 보고, 없거나 실패하면 건물이 실제로 놓인 필지의 대장을 본다.
   - 그 필지 대장의 주용도를 모두 모아 "동물및식물관련시설, 단독주택"처럼 적는다. 주택이 하나라도 있으면 주택(빨강).
   - 반경 안 건물(최대 60개), 3개씩 나눠 요청.
   2026-12-06 확인: 공공데이터포털은 한꺼번에 많이 부르면(약 30건/초) 몇 분간 모든 요청을 막는다(502).
   그래서 동시 요청을 3개로 줄이고, 실패하면 1.5초 쉬고 한 번 더, 성공한 결과는 페이지를 닫기 전까지 다시 부르지 않는다. */
const registerCache = new Map(); // PNU → 건축물대장 행 목록 (성공한 것만, 다시 계산해도 재사용)
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
async function fetchTitleRows(pnu) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt) await sleep(1500);
    try {
      const res = await fetch(`/api/building-register?${new URLSearchParams({ pnu, section: 'title', page: '1' })}`);
      if (res.ok) return (await res.json()).rows || [];
    } catch {
      // 네트워크 오류: 한 번 더
    }
  }
  return null;
}

export async function lookupUses(buildings, limit, key, crs, max = 60) {
  const targets = buildings.filter((b, i) => i === 0 || b.distance <= limit).slice(0, max);
  const asked = new Map(); // PNU → 건축물대장 행 목록 약속 (같은 필지는 한 번만)
  const register = (pnu) => {
    if (registerCache.has(pnu)) return Promise.resolve(registerCache.get(pnu));
    if (!asked.has(pnu)) {
      asked.set(pnu, fetchTitleRows(pnu).then((rows) => {
        if (rows) registerCache.set(pnu, rows);
        return rows;
      }));
    }
    return asked.get(pnu);
  };
  async function parcelUnder(b) {
    const ring = b.rings[0] || [];
    if (!ring.length) return null;
    const x = ring.reduce((sum, p) => sum + p[0], 0) / ring.length;
    const y = ring.reduce((sum, p) => sum + p[1], 0) / ring.length;
    try {
      const found = await cadastralParcels({ geomFilter: `POINT(${x} ${y})` }, key, crs);
      return found[0]?.properties?.pnu || null;
    } catch {
      return null;
    }
  }

  const uses = new Map(); // 건물관리번호 → 용도 글자
  let next = 0;
  async function worker() {
    while (next < targets.length) {
      const b = targets[next];
      next += 1;
      const lot = lotFromBuildingId(b.id);
      let rows = lot ? await register(lot) : null;
      let failed = lot !== null && rows === null;
      // 다른 필지는 '대장이 없을 때'만 본다. 조회가 실패했을 때 다른 필지로 넘어가면
      // 같은 건물이 계산할 때마다 단독주택/동물시설로 바뀌어 보였다 (2026-12-06 사진)
      if (!failed && (!rows || !rows.length)) {
        const under = await parcelUnder(b);
        if (under && under !== lot) {
          const other = await register(under);
          if (other) rows = other;
          else failed = true; // 놓인 필지 조회가 실패하면 '대장 없음'이 아니라 '조회 실패'
        }
      }
      const kinds = [...new Set((rows || []).map((row) => row.mainPurpsCdNm).filter(Boolean))];
      uses.set(b.id, kinds.length ? kinds.join(', ') : failed ? '조회 실패' : '대장 없음');
    }
  }
  await Promise.all(Array.from({ length: 3 }, worker));
  return uses;
}

/* ---------- 재생에너지법 제27조의3 관련 지역 (2026-12-06 브이월드에서 실제 확인한 레이어) ----------
   법: 국가유산 보존지역·보호구역, 생태·경관보전지역, 관광지·관광단지, 자연취락지구 안에서만 도로 등 이격 적용 가능.
   생태·경관보전지역은 지도 레이어를 찾지 못해 필지 토지이용계획(공식 목록)으로만 확인한다. */
export const ZONE_LAYERS = [
  { id: 'LT_C_UO101', kind: '국가유산 보호구역' }, // 절대·상대보호구역
  { id: 'LT_C_UO301', kind: '역사문화환경보존지역' },
  { id: 'LT_C_UO601', kind: '관광지·관광단지' },
  { id: 'LT_C_UQ128', kind: '자연취락지구' },
];
const SPECIAL_ZONE = /역사문화환경보존지역|(문화재|문화유산|국가유산)보호구역|생태.?경관보전지역|관광지|관광단지|자연취락지구/;
const ZONE_MARGIN = 500; // 지역은 500m 범위까지 찾아서 보여준다

// 필지의 토지이용계획(용도지역·지구 목록). 브이월드 NED. 예: 역사문화환경보존지역(포함)
async function landUsesOf(pnu, key) {
  const data = await vworldJsonp('/ned/data/getLandUseAttr', { pnu, numOfRows: '100', pageNo: '1' }, key);
  const rows = [].concat(data?.landUses?.field || []);
  return rows.map((r) => ({ pnu, name: r.prposAreaDstrcCodeNm, relation: r.cnflcAtNm || '' })).filter((r) => r.name);
}

// 여러 필지의 토지이용계획에서 같은 이름은 하나로 (포함 > 접함)
function mergeLandUses(list) {
  const byName = new Map();
  for (const u of list) {
    const prev = byName.get(u.name);
    if (!prev || (prev.relation !== '포함' && u.relation === '포함')) byName.set(u.name, u);
  }
  return [...byName.values()];
}

/* ---------- 전체 검토 ----------
   pnus: 여러 필지를 하나의 부지로 본다. 거리는 모든 필지를 합친 경계에서 잰다. */
// 하천·소하천·하천예정지·도시계획선 레이어 (브이월드 Data API, 실패해도 나머지 검토는 계속)
export const WATER_PLAN_LAYERS = [
  { id: 'LT_C_WKMSTRM', kind: '하천' },
  { id: 'LT_C_UQ151', kind: '계획선' }, // 도시계획시설(하천·방재·계획도로 등)
];

const DITCH_LIMIT = 50; // 구거(수로 땅)를 찾는 거리: 부지 경계에서 50m (사용자 결정)
const WATER_PLAN_MARGIN = 200; // 하천선·소하천·계획선 조회 반경 (200m)

export async function analyzeSetback({ pnus, key, crs, roadLimit, buildingLimit, houseCount }) {
  const parcelSets = await Promise.all(pnus.map((pnu) => cadastralParcels({ attrFilter: `pnu:=:${pnu}` }, key, crs)));
  const parcels = parcelSets.flat();
  const siteRings = parcels.flatMap((f) => linesOf(f.geometry));
  if (!siteRings.length) throw new Error('선택한 필지의 경계를 찾지 못했어요.');

  const xs = siteRings.flat().map((p) => p[0]);
  const ys = siteRings.flat().map((p) => p[1]);
  const boxAround = (margin) => [Math.min(...xs) - margin, Math.min(...ys) - margin, Math.max(...xs) + margin, Math.max(...ys) + margin];
  const asFilter = (b) => `BOX(${b.map((v) => v.toFixed(2)).join(',')})`;
  // 기준거리보다 100m 더 넓게 찾아서, 기준 밖이라도 가장 가까운 것을 보여준다.
  const box = boxAround(Math.max(roadLimit, buildingLimit) + 100);
  const zoneBox = boxAround(ZONE_MARGIN);
  const waterBox = boxAround(WATER_PLAN_MARGIN);

  const [roadFeatures, buildingFeatures, zoneSets, landUseSets, parcelsNear, waterPlanSets] = await Promise.all([
    vworldLayer('LT_L_SPRD', { geomFilter: asFilter(box) }, key, crs),
    vworldLayer('LT_C_SPBD', { geomFilter: asFilter(box) }, key, crs),
    Promise.all(ZONE_LAYERS.map((z) => vworldLayer(z.id, { geomFilter: asFilter(zoneBox) }, key, crs).catch(() => null))),
    Promise.all(pnus.map((pnu) => landUsesOf(pnu, key).catch(() => []))),
    // 수로가 놓인 땅(지목 '구' = 구거, 지목 '천' = 하천/소하천)을 찾으려고 부지 둘레 필지를 받는다. 실패해도 나머지 검토는 계속
    cadastralParcels({ geomFilter: asFilter(boxAround(DITCH_LIMIT + 10)) }, key, crs).catch(() => null),
    Promise.all(WATER_PLAN_LAYERS.map((w) => vworldLayer(w.id, { geomFilter: asFilter(waterBox) }, key, crs).catch(() => []))),
  ]);

  const roads = roadFeatures.map(({ geometry, properties: p = {} }) => {
    const lines = linesOf(geometry);
    const width = Number(p.road_bt ?? p.ROAD_BT);
    return {
      name: p.rn || p.RN || '이름 없는 도로',
      width: Number.isFinite(width) && width > 0 ? width : null,
      lines,
      ...nearestGap(siteRings, lines, false),
    };
  }).filter((r) => r.distance != null).sort((a, b) => a.distance - b.distance);

  const buildings = buildingFeatures.map(({ geometry, properties: p = {} }) => {
    const rings = linesOf(geometry);
    return {
      id: p.bd_mgt_sn || '',
      name: p.buld_nm || p.buld_nm_dc || '이름 없는 건물',
      address: [p.rd_nm, p.buld_no].filter(Boolean).join(' '),
      floors: Number(p.gro_flo_co) || null,
      rings,
      ...nearestGap(siteRings, rings, true),
    };
  }).filter((b) => b.distance != null).sort((a, b) => a.distance - b.distance);

  const zones = ZONE_LAYERS.flatMap((layer, i) => (zoneSets[i] || []).map(({ geometry, properties: p = {} }) => {
    const rings = linesOf(geometry);
    return { kind: layer.kind, name: p.uname || layer.kind, rings, ...nearestGap(siteRings, rings, true) };
  })).filter((z) => z.distance != null).sort((a, b) => a.distance - b.distance);
  const zonesFailed = ZONE_LAYERS.filter((z, i) => zoneSets[i] === null).map((z) => z.kind);

  // 부지 경계에서 50m 안 구거 (지목 '구') 및 하천·소하천 필지 (지목 '천')
  const ditches = (parcelsNear || [])
    .filter(({ properties: p = {} }) => /구$/.test(p.jibun || '') && !pnus.includes(p.pnu))
    .map(({ geometry, properties: p = {} }) => {
      const rings = linesOf(geometry);
      return { pnu: p.pnu, jibun: p.jibun, address: p.addr || '', rings, ...nearestGap(siteRings, rings, true) };
    })
    .filter((d) => d.distance != null && d.distance <= DITCH_LIMIT)
    .sort((a, b) => a.distance - b.distance);

  const rivers = (parcelsNear || [])
    .filter(({ properties: p = {} }) => /천$/.test(p.jibun || '') && !pnus.includes(p.pnu))
    .map(({ geometry, properties: p = {} }) => {
      const rings = linesOf(geometry);
      return { pnu: p.pnu, jibun: p.jibun, address: p.addr || '', rings, ...nearestGap(siteRings, rings, true) };
    })
    .filter((d) => d.distance != null && d.distance <= DITCH_LIMIT)
    .sort((a, b) => a.distance - b.distance);

  // 하천망 + 하천예정지/도시계획선 (반경 200m 안)
  const waterPlans = WATER_PLAN_LAYERS.flatMap((layer, i) => (waterPlanSets[i] || []).map(({ geometry, properties: p = {} }) => {
    const rings = linesOf(geometry);
    const isArea = geometry?.type === 'Polygon' || geometry?.type === 'MultiPolygon';
    const rawName = p.riv_nm || p.strm_nm || p.uname || p.dgm_nm || p.fclt_nm || layer.kind;
    const isRiverPlan = layer.kind === '하천' || /하천|소하천|수로|유수지/.test(rawName);
    return {
      kind: layer.kind === '하천' ? '하천' : isRiverPlan ? '하천예정지' : '계획선',
      name: rawName,
      isArea,
      rings,
      ...nearestGap(siteRings, rings, isArea),
    };
  })).filter((w) => w.distance != null && w.distance <= WATER_PLAN_MARGIN).sort((a, b) => a.distance - b.distance);

  const roadBuffer = bufferLine(siteRings, roadLimit);
  const buildingBuffer = buildingLimit === roadLimit ? roadBuffer : bufferLine(siteRings, buildingLimit);

  return {
    pnu: pnus[0],
    pnus,
    crs,
    roadLimit,
    buildingLimit,
    houseCount,
    siteRings,
    box,
    roads,
    buildings,
    zones,
    zonesFailed,
    ditches,
    rivers,
    waterPlans,
    ditchLimit: DITCH_LIMIT,
    ditchesFailed: parcelsNear === null,
    landUses: mergeLandUses(landUseSets.flat()),
    roadBuffer,
    buildingBuffer,
    // 법령의 "이내"는 기준값을 포함하므로 <= 로 센다.
    roadsWithin: roads.filter((r) => r.distance <= roadLimit).length,
    buildingsWithin: buildings.filter((b) => b.distance <= buildingLimit).length,
  };
}

/* ---------- 재생에너지법 제27조의3 기준 정리 (용도 조회가 끝난 뒤) ----------
   - 주택: 반경(기본 200m) 안 주택이 조례 호수(최소 5호) 이상일 때만 주택 이격 적용.
     호수는 도로명주소(도로명+건물번호)가 같은 주택을 1호로 센다. 주소가 없는 건물은 지번으로 (2026-12-07 사용자 요청).
     지도의 빨간 주택 표시는 동마다 전부 그대로. 공동주택 가구 수는 반영 못 함.
   - 도로 등: 특별지역(국가유산 보존지역·보호구역, 생태·경관보전지역, 관광지·단지, 자연취락지구) 안일 때만. */
// 부지 면적(도면상, m²): 고른 필지 고리들의 넓이 합 — 국가유산 영향진단 3만㎡ 기준 판정용
function siteArea(rings) {
  return rings.reduce((total, ring) => {
    let sum = 0;
    for (let i = 0; i < ring.length; i += 1) {
      const [x1, y1] = ring[i];
      const [x2, y2] = ring[(i + 1) % ring.length];
      sum += x1 * y2 - x2 * y1;
    }
    return total + Math.abs(sum) / 2;
  }, 0);
}

// 국가유산영향진단법(2025.2.14 시행): 유존지역 제외 사업면적 3만㎡ 이상이면 영향진단,
// 역사문화환경 보존지역을 포함하면 영향검토도 함께
export const HERITAGE_AREA = 30000;

export function lawCheck(result, uses) {
  const isHouse = (b) => isHouseUse(uses?.get(b.id));
  const houses = result.buildings.filter((b) => b.distance <= result.buildingLimit && isHouse(b));
  // 도로명주소(도로명+건물번호, 예 '용순길 47-19')가 같은 주택은 하나로 센다. 건물번호가 없으면 지번(건물 id 앞 19자리 → 필지), 그것도 없으면 그 건물 하나
  const houseLots = new Set(houses.map((b) => (/\d/.test(b.address) ? `addr:${b.address}` : lotFromBuildingId(b.id) || `id:${b.id}`))).size;
  const officialSpecial = result.landUses.filter((u) => SPECIAL_ZONE.test(u.name));
  const mapSpecial = result.zones.filter((z) => z.distance === 0);
  const specialNames = [...new Set([...officialSpecial.map((u) => `${u.name}(${u.relation || '토지이용계획'})`), ...mapSpecial.map((z) => `${z.name}(지도상 겹침)`)])];
  return {
    houses,
    houseLots,
    housesApply: houseLots >= result.houseCount,
    inSpecial: specialNames.length > 0,
    specialNames,
    roadApplies: specialNames.length > 0,
    nearestZones: ZONE_LAYERS.map((l) => result.zones.find((z) => z.kind === l.kind)).filter(Boolean),
    siteArea: siteArea(result.siteRings),
    heritageDiag: siteArea(result.siteRings) >= HERITAGE_AREA,
    heritageReview: specialNames.some((n) => /역사문화환경보존지역/.test(n)),
  };
}
