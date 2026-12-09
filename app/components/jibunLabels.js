// 지적도 지번 글자: 화면에 보이는 필지만 브이월드에서 받아 필지 안쪽 한 점에 지번을 쓴다.
// 브이월드 지번 포함 스타일은 필지마다 흰 배경을 칠해서(2026-12-06 확인) 선은 배경 없는 그림, 지번은 직접 그린다.
import { useEffect, useState } from 'react';
import { vworldJsonp } from './geo';
import { linesOf } from './setback';

const MAX_SPAN_M = 800; // 화면 가로가 이보다 넓으면(축소) 지번을 그리지 않는다 — 글자가 겹쳐 읽기 어려움 (2026-12-07 500→800: 넓은 PC 화면은 최대 확대에서도 500m 를 넘었음)
const MAX_M_PER_PX = 0.6; // 화면이 넓은 PC: 화면 가로가 800m 를 넘어도 1px 이 0.6m 이하로 확대돼 있으면 그린다 (카카오 축척 20m·30m 단계, 2026-12-07)
const WAIT_MS = 350; // 지도를 움직이는 동안은 기다렸다가 멈추면 한 번만 받는다

const ringArea = (ring) => Math.abs(ring.reduce((s, p, i) => {
  const q = ring[(i + 1) % ring.length];
  return s + p[0] * q[1] - q[0] * p[1];
}, 0)) / 2;

// 글자 놓을 자리: 무게중심이 필지 안이면 그곳, 아니면(ㄷ자 등) 그 높이의 가장 넓은 안쪽 구간 가운데
function labelPoint(ring) {
  const [first, last] = [ring[0], ring[ring.length - 1]];
  const pts = ring.length > 1 && first[0] === last[0] && first[1] === last[1] ? ring.slice(0, -1) : ring; // 닫는 점 중복 제외
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const xs = [];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > cy) !== (yj > cy)) xs.push(((xj - xi) * (cy - yi)) / (yj - yi) + xi);
  }
  xs.sort((a, b) => a - b);
  let best = null;
  for (let k = 0; k + 1 < xs.length; k += 2) {
    if (cx >= xs[k] && cx <= xs[k + 1]) return [cx, cy];
    if (!best || xs[k + 1] - xs[k] > best[1] - best[0]) best = [xs[k], xs[k + 1]];
  }
  return best ? [(best[0] + best[1]) / 2, cy] : [cx, cy];
}

// bounds: { west, south, east, north } (위경도). enabled 가 거짓이면 빈 목록
export function useJibunLabels(enabled, bounds, key) {
  const [labels, setLabels] = useState([]);
  const sig = enabled && key && bounds ? [bounds.west, bounds.south, bounds.east, bounds.north].map((v) => v.toFixed(5)).join(',') : '';
  useEffect(() => {
    if (!sig) {
      setLabels([]);
      return undefined;
    }
    const [w, s, e, n] = sig.split(',').map(Number);
    const spanM = (e - w) * 111320 * Math.cos((((s + n) / 2) * Math.PI) / 180);
    if (spanM > MAX_SPAN_M && spanM / window.innerWidth > MAX_M_PER_PX) {
      setLabels([]);
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await vworldJsonp('/req/data', {
          service: 'data', request: 'GetFeature', data: 'LP_PA_CBND_BUBUN', geometry: 'true', crs: 'EPSG:4326', size: '1000',
          geomFilter: `BOX(${w},${s},${e},${n})`,
        }, key);
        const features = res?.response?.result?.featureCollection?.features || [];
        const out = [];
        for (const f of features) {
          const text = f.properties?.jibun;
          const rings = linesOf(f.geometry);
          if (!text || !rings.length) continue;
          const ring = rings.reduce((a, b) => (ringArea(b) > ringArea(a) ? b : a));
          const [lng, lat] = labelPoint(ring);
          out.push({ at: { lat, lng }, text });
        }
        if (!cancelled) setLabels(out);
      } catch {
        if (!cancelled) setLabels([]);
      }
    }, WAIT_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sig, key]);
  return labels;
}
