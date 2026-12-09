'use client';
// 국토지리정보원 바로e맵(EPSG:5179) 타일을 직접 그리는 지도 (브이월드 2D와 같은 방식)

import { useEffect, useRef, useState } from 'react';
import { Marker } from './MapView';
import MeasureLayer from './MeasureLayer';
import SetbackLayer from './SetbackLayer';
import { fromUtmk, toUtmk } from './utmk';
import { cadastralWmsUrl } from './cadastralWms';
import { retryImage } from './vworldRoute';
import JibunLayer from './JibunLayer';
import { useJibunLabels } from './jibunLabels';

/* 바로e맵 타일 격자: 왼쪽 위 기준점 (-200000, 4000000), L05부터 해상도가 절반씩 줄어든다 */
const TILE = 256;
const ORIGIN_X = -200000;
const ORIGIN_Y = 4000000;
const resolution = (m) => 2088.96 / 2 ** (m - 5);
const TILE_URL = 'https://map.ngii.go.kr/openapi/Gettile.do';

export default function BaroMap({ apiKey, vworldKey, center, level, layers, marker, outline, measure, setback, onLevel, onClick, onCenter, onMeasureRemove }) {
  const el = useRef(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState(center);
  const [measureHover, setMeasureHover] = useState(null);
  const drag = useRef(null);
  // 다른 지도의 확대 단계(level)와 화면 축척이 비슷해지도록 맞춘 바로e맵 단계 (L06~L18)
  const m = Math.min(18, Math.max(6, 19 - level));
  const r = resolution(m);

  useEffect(() => setView(center), [center]);
  useEffect(() => {
    const node = el.current;
    const update = () => setSize({ w: node.clientWidth, h: node.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(node);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const node = el.current;
    let last = 0;
    const onWheel = (e) => {
      e.preventDefault();
      if (Date.now() - last < 180) return;
      last = Date.now();
      onLevel(Math.min(14, Math.max(1, level + (e.deltaY > 0 ? 1 : -1))));
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [level, onLevel]);

  // 화면 픽셀 좌표 = 타일 격자 기준점에서 떨어진 거리 ÷ 해상도
  const toPx = (p) => {
    const [x, y] = toUtmk(p);
    return [(x - ORIGIN_X) / r, (ORIGIN_Y - y) / r];
  };
  const fromPx = (px, py) => fromUtmk(ORIGIN_X + px * r, ORIGIN_Y - py * r);
  const [cx, cy] = toPx(view);
  const toScreen = (p) => {
    const [px, py] = toPx(p);
    return [size.w / 2 + px - cx, size.h / 2 + py - cy];
  };
  // 화면 네 귀퉁이로 지번 받을 범위를 잡는다
  const corners = size.w ? [fromPx(cx - size.w / 2, cy - size.h / 2), fromPx(cx + size.w / 2, cy + size.h / 2)] : null;
  const bounds = corners ? { west: corners[0].lng, north: corners[0].lat, east: corners[1].lng, south: corners[1].lat } : null;
  const jibun = useJibunLabels(layers.cadastral, bounds, vworldKey);

  const tiles = [];
  if (size.w) {
    const x0 = Math.floor((cx - size.w / 2) / TILE);
    const x1 = Math.floor((cx + size.w / 2) / TILE);
    const y0 = Math.floor((cy - size.h / 2) / TILE);
    const y1 = Math.floor((cy + size.h / 2) / TILE);
    const layer = layers.base === 'satellite' ? 'satellite_map' : 'korean_map';
    for (let ty = y0; ty <= y1; ty += 1) {
      for (let tx = x0; tx <= x1; tx += 1) {
        const query = new URLSearchParams({
          apikey: apiKey, service: 'WMTS', request: 'GetTile', version: '1.0.0', layer, style: 'korean',
          format: 'image/png', tilematrixset: 'korean', tilematrix: `L${String(m).padStart(2, '0')}`, tilerow: ty, tilecol: tx,
        });
        tiles.push({
          k: `${layer}${m}/${tx}/${ty}`,
          src: `${TILE_URL}?${query}`,
          left: Math.round(size.w / 2 + tx * TILE - cx),
          top: Math.round(size.h / 2 + ty * TILE - cy),
        });
        // 지적도 버튼이 켜져 있으면 브이월드 지적선 그림(UTM-K 같은 범위)을 위에 겹친다
        if (layers.cadastral && vworldKey) {
          const span = TILE * r;
          tiles.push({
            k: `cad${m}/${tx}/${ty}`,
            src: cadastralWmsUrl(vworldKey, 'EPSG:5179', [ORIGIN_X + tx * span, ORIGIN_Y - (ty + 1) * span, ORIGIN_X + (tx + 1) * span, ORIGIN_Y - ty * span]),
            left: Math.round(size.w / 2 + tx * TILE - cx),
            top: Math.round(size.h / 2 + ty * TILE - cy),
            cadastral: true,
          });
        }
      }
    }
  }

  const point = (e) => {
    const rect = el.current.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  };

  return (
    <div
      ref={el}
      className="real-map vworld-map"
      onPointerDown={(e) => {
        const [px, py] = point(e);
        drag.current = { px, py, cx, cy, moved: false };
        el.current.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const [px, py] = point(e);
        const d = drag.current;
        if (!d) {
          if (measure?.mode && size.w) {
            setMeasureHover(fromPx(cx + px - size.w / 2, cy + py - size.h / 2));
          } else if (measureHover) {
            setMeasureHover(null);
          }
          return;
        }
        if (Math.hypot(px - d.px, py - d.py) > 3) d.moved = true;
        if (d.moved) setView(fromPx(d.cx - (px - d.px), d.cy - (py - d.py)));
      }}
      onPointerLeave={() => { if (measureHover) setMeasureHover(null); }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        if (!d) return;
        if (d.moved) {
          onCenter(view);
          return;
        }
        const [px, py] = point(e);
        onClick(fromPx(cx + px - size.w / 2, cy + py - size.h / 2));
      }}
    >
      {tiles.map((t) => (
        <img key={t.k} className={t.cadastral ? 'cadastral-tile' : undefined} src={t.src} alt="" draggable="false" style={{ left: t.left, top: t.top }} onError={(e) => retryImage(e.currentTarget)} />
      ))}
      {outline && size.w > 0 && (
        <svg className="map-svg" width={size.w} height={size.h} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} aria-hidden="true">
          <polygon points={outline.map((p) => toScreen(p).join(',')).join(' ')} fill="rgb(140,140,140)" fillOpacity="0.25" stroke="#2a3142" strokeWidth="2" />
        </svg>
      )}
      <JibunLayer labels={jibun} toScreen={toScreen} size={size} />
      <SetbackLayer setback={setback} toScreen={toScreen} size={size} />
      <MeasureLayer measure={measure} hover={measure?.mode ? measureHover : null} toScreen={toScreen} size={size} onRemove={onMeasureRemove} />
      {marker && size.w > 0 && (
        <div className="marker" style={{ left: toScreen(marker)[0], top: toScreen(marker)[1] }}>
          <Marker />
        </div>
      )}
      <span style={{ position: 'absolute', left: '50%', bottom: 6, transform: 'translateX(-50%)', fontSize: 11, color: '#555', background: 'rgba(255,255,255,0.7)', padding: '1px 4px', pointerEvents: 'none' }}>
        국토지리정보원 바로e맵
      </span>
    </div>
  );
}
