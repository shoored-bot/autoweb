// 실제 지도 위 거리·면적·반경 측정 계산과 표시 문구 (위경도를 UTM-K 평면 좌표로 바꿔 계산)

import { toUtmk } from './utmk';

const PYEONG = 3.305785; // 1평 = 3.305785㎡
// UTM-K 평면 거리는 실제보다 조금 짧거나 길다(축척계수). 그 위치의 축척계수로 나눠 실제 거리로 맞춘다
const scaleAt = (x) => 0.9996 * (1 + (x - 1000000) ** 2 / (2 * 6381000 ** 2));

export function measureLength(pts) {
  let total = 0;
  for (let i = 1; i < pts.length; i += 1) {
    const [x1, y1] = toUtmk(pts[i - 1]);
    const [x2, y2] = toUtmk(pts[i]);
    total += Math.hypot(x2 - x1, y2 - y1) / scaleAt((x1 + x2) / 2);
  }
  return total;
}

export function measureArea(pts) {
  if (pts.length < 3) return 0;
  const xy = pts.map(toUtmk);
  let sum = 0;
  for (let i = 0; i < xy.length; i += 1) {
    const [x1, y1] = xy[i];
    const [x2, y2] = xy[(i + 1) % xy.length];
    sum += x1 * y2 - x2 * y1;
  }
  const k = scaleAt(xy.reduce((t, [x]) => t + x, 0) / xy.length);
  return Math.abs(sum) / 2 / (k * k);
}

// 중심 위경도(center)에서 반경 radiusM(미터)인 원의 꼭짓점 목록(64각)
export function circleRing(center, radiusM, steps = 64) {
  if (!center || !Number.isFinite(radiusM) || radiusM <= 0) return [];
  const dLat = radiusM / 111320;
  const dLng = radiusM / (111320 * Math.cos((center.lat * Math.PI) / 180));
  const ring = [];
  for (let i = 0; i < steps; i += 1) {
    const a = (2 * Math.PI * i) / steps;
    ring.push({ lat: center.lat + Math.sin(a) * dLat, lng: center.lng + Math.cos(a) * dLng });
  }
  return ring;
}

export const fmtDistance = (m) => (m >= 1000 ? `${(m / 1000).toFixed(2)}km` : `${m.toFixed(1)}m`);
export const fmtArea = (a) => `${Math.round(a).toLocaleString('ko-KR')}㎡ (약 ${(a / PYEONG).toFixed(1)}평)`;

// 그릴 도형 목록: 면적은 점이 3개 이상일 때 다각형, 반경은 2개일 때 원+반지름 선, 그 전에는 선으로 보여준다
export function measureShapes(paths) {
  return (paths || [])
    .map((p, index) => ({ ...p, index })) // 원래 순번: 글자 상자 X 로 이 측정만 지울 때 쓴다
    .filter((p) => p.pts.length > 0)
    .map((p) => {
      if (p.type === 'radius' && p.pts.length >= 2) {
        const r = measureLength([p.pts[0], p.pts[1]]);
        return {
          type: 'radius',
          index: p.index,
          pts: [p.pts[0], p.pts[1]],
          circle: circleRing(p.pts[0], r),
          labelAt: p.pts[1],
          text: `반경 ${fmtDistance(r)} (${fmtArea(Math.PI * r * r)})`,
        };
      }
      if (p.type === 'area' && p.pts.length >= 3) {
        const labelAt = {
          lat: p.pts.reduce((s, q) => s + q.lat, 0) / p.pts.length,
          lng: p.pts.reduce((s, q) => s + q.lng, 0) / p.pts.length,
        };
        return { type: 'area', index: p.index, pts: p.pts, labelAt, text: `면적 ${fmtArea(measureArea(p.pts))}` };
      }
      const text = p.type === 'distance' && p.pts.length > 1 ? `총거리 ${fmtDistance(measureLength(p.pts))}` : '';
      return { type: 'line', index: p.index, pts: p.pts, labelAt: p.pts[p.pts.length - 1], text };
    });
}

// 측정 중 마우스 커서(hoverPt)까지 이어지는 실시간 미리보기 도형 계산
export function measurePreview(measure, hoverPt) {
  if (!measure?.mode || !hoverPt || !measure.paths?.length) return null;
  const active = measure.paths[measure.paths.length - 1];
  if (!active || active.pts.length === 0) return null;

  if (measure.mode === 'radius') {
    const center = active.pts[0];
    const r = measureLength([center, hoverPt]);
    return {
      type: 'radius',
      pts: [center, hoverPt],
      circle: circleRing(center, r),
      labelAt: hoverPt,
      text: `반경 ${fmtDistance(r)}`,
    };
  }
  if (measure.mode === 'area') {
    const nextPts = [...active.pts, hoverPt];
    const text = nextPts.length >= 3 ? `예상 면적 ${fmtArea(measureArea(nextPts))}` : `거리 ${fmtDistance(measureLength(nextPts))}`;
    return {
      type: nextPts.length >= 3 ? 'area' : 'line',
      pts: nextPts,
      labelAt: hoverPt,
      text,
    };
  }
  const last = active.pts[active.pts.length - 1];
  const seg = measureLength([last, hoverPt]);
  const total = measureLength([...active.pts, hoverPt]);
  return {
    type: 'line',
    pts: [last, hoverPt],
    labelAt: hoverPt,
    text: active.pts.length > 1 ? `${fmtDistance(total)} (+${fmtDistance(seg)})` : fmtDistance(seg),
  };
}
