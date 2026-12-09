'use client';

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { EXTENT, buildCity, pathLength, polygonArea } from './city';

export const PALETTES = {
  kakao: { bg: '#f2f0e9', block: '#f2f0e9', bld: '#eeebe4', bldLine: '#e7e4dc', road: '#fafafa', major: '#fbea8e', majorEdge: '#f3df84', park: '#dfecd0', water: '#bcd9ee' },
  naver: { bg: '#f1f3f5', block: '#ebeef1', bld: '#e0e4e9', bldLine: '#d3d8df', road: '#ffffff', major: '#ffffff', majorEdge: '#cfd6df', park: '#cde8cd', water: '#a9d4f5' },
  google: { bg: '#f5f5f5', block: '#eeeeee', bld: '#e4e4e4', bldLine: '#d9d9d9', road: '#ffffff', major: '#fde293', majorEdge: '#f2c94c', park: '#c8e6c9', water: '#aadaff' },
  vworld: { bg: '#eef0ea', block: '#e7e9e2', bld: '#d9dcd3', bldLine: '#c9ccc2', road: '#fbfbf8', major: '#f6dfb4', majorEdge: '#e5c58f', park: '#cfe1bf', water: '#b2d2e6' },
  satellite: { bg: '#555a4c', block: '#61655a', bld: '#8b8b86', bldLine: '#6f6f6a', road: '#707169', major: '#7f7d72', majorEdge: '#6c6a60', park: '#3f5636', water: '#2c4656' },
};

const BaseLayer = memo(function BaseLayer({ city, pal }) {
  const roads = (major) => (
    <>
      {city.xs.filter((r) => r.major === major).map((r) => (
        <rect key={`x${r.pos}`} x={r.pos - r.width / 2} y={-EXTENT} width={r.width} height={EXTENT * 2} fill={major ? pal.major : pal.road} />
      ))}
      {city.ys.filter((r) => r.major === major).map((r) => (
        <rect key={`y${r.pos}`} x={-EXTENT} y={r.pos - r.width / 2} width={EXTENT * 2} height={r.width} fill={major ? pal.major : pal.road} />
      ))}
    </>
  );
  return (
    <g>
      <rect x={-EXTENT} y={-EXTENT} width={EXTENT * 2} height={EXTENT * 2} fill={pal.bg} />
      {city.blocks.map((b, i) => (
        <rect key={i} x={b.x0} y={b.y0} width={b.x1 - b.x0} height={b.y1 - b.y0} fill={b.park ? pal.park : pal.block} />
      ))}
      <g stroke={pal.bldLine} strokeWidth="1" vectorEffect="non-scaling-stroke">
        {city.buildings.map((b, i) => (
          <rect key={i} x={b.x} y={b.y} width={b.w} height={b.h} fill={pal.bld} vectorEffect="non-scaling-stroke" />
        ))}
      </g>
      <ellipse cx={city.pond.cx} cy={city.pond.cy} rx={city.pond.rx} ry={city.pond.ry} fill={pal.water} />
      {roads(false)}
      <rect x={-EXTENT} y={city.river.y0} width={EXTENT * 2} height={city.river.y1 - city.river.y0} fill={pal.water} />
      <g>
        {city.xs.filter((r) => r.major).map((r) => (
          <rect key={`ex${r.pos}`} x={r.pos - r.width / 2 - 1.5} y={-EXTENT} width={r.width + 3} height={EXTENT * 2} fill={pal.majorEdge} />
        ))}
        {city.ys.filter((r) => r.major).map((r) => (
          <rect key={`ey${r.pos}`} x={-EXTENT} y={r.pos - r.width / 2 - 1.5} width={EXTENT * 2} height={r.width + 3} fill={pal.majorEdge} />
        ))}
      </g>
      {roads(true)}
    </g>
  );
});

/* ---------- raster tiles drawn on a canvas ---------- */
const TILE = 256;
// where the tile grid sits relative to the parcel, as on the original's first screen
const GRID_X = 22;
const GRID_Y = -106;
const tileCache = new Map();

function hit(x0, y0, x1, y1, a0, b0, a1, b1) {
  return x1 > a0 && x0 < a1 && y1 > b0 && y0 < b1;
}

function renderTile(city, pal, tx, ty, tileM) {
  // tx/ty index a grid shifted by (GRID_X, GRID_Y) metres
  const ratio = 2;
  const c = document.createElement('canvas');
  c.width = TILE * ratio;
  c.height = TILE * ratio;
  const ctx = c.getContext('2d');
  const s = (TILE * ratio) / tileM;
  const a0 = GRID_X + tx * tileM;
  const b0 = GRID_Y + ty * tileM;
  const a1 = a0 + tileM;
  const b1 = b0 + tileM;
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.setTransform(s, 0, 0, s, -a0 * s, -b0 * s);

  city.blocks.forEach((b) => {
    if (!hit(b.x0, b.y0, b.x1, b.y1, a0, b0, a1, b1)) return;
    ctx.fillStyle = b.park ? pal.park : pal.block;
    ctx.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
  });
  ctx.fillStyle = pal.bld;
  ctx.strokeStyle = pal.bldLine;
  ctx.lineWidth = ratio / s;
  city.buildings.forEach((b) => {
    if (!hit(b.x, b.y, b.x + b.w, b.y + b.h, a0, b0, a1, b1)) return;
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.strokeRect(b.x, b.y, b.w, b.h);
  });
  const p = city.pond;
  ctx.fillStyle = pal.water;
  ctx.beginPath();
  ctx.ellipse(p.cx, p.cy, p.rx, p.ry, 0, 0, Math.PI * 2);
  ctx.fill();

  const drawRoads = (major, grow, color) => {
    ctx.fillStyle = color;
    city.xs.forEach((r) => {
      if (r.major !== major) return;
      const w = r.width + grow;
      if (r.pos + w / 2 < a0 || r.pos - w / 2 > a1) return;
      ctx.fillRect(r.pos - w / 2, b0, w, tileM);
    });
    city.ys.forEach((r) => {
      // a road with xTo is a major road only west of xTo, a plain road beyond it
      const partial = r.xTo !== undefined;
      if (r.major !== major && !(partial && !major)) return;
      const w = r.width + grow;
      if (r.pos + w / 2 < b0 || r.pos - w / 2 > b1) return;
      const end = major && partial ? Math.min(a1, r.xTo) : a1;
      if (end <= a0) return;
      ctx.fillRect(a0, r.pos - w / 2, end - a0, w);
    });
  };
  drawRoads(false, 0, pal.road);
  ctx.fillStyle = pal.water;
  ctx.fillRect(a0, city.river.y0, tileM, city.river.y1 - city.river.y0);
  drawRoads(true, 3, pal.majorEdge);
  drawRoads(true, 0, pal.major);
  return c.toDataURL('image/png');
}

function tileUrl(city, pal, palKey, level, tx, ty, tileM) {
  const key = `${palKey}|${level}|${tx}|${ty}`;
  let url = tileCache.get(key);
  if (!url) {
    url = renderTile(city, pal, tx, ty, tileM);
    if (tileCache.size > 600) tileCache.clear();
    tileCache.set(key, url);
  }
  return url;
}

const TerrainLayer = memo(function TerrainLayer({ city }) {
  return (
    <g>
      <defs>
        <radialGradient id="hill">
          <stop offset="0%" stopColor="#8a6d3b" stopOpacity="0.28" />
          <stop offset="70%" stopColor="#8a6d3b" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#8a6d3b" stopOpacity="0" />
        </radialGradient>
      </defs>
      {city.hills.map((h, i) => (
        <g key={i}>
          <circle cx={h.cx} cy={h.cy} r={h.r} fill="url(#hill)" />
          {[0.25, 0.45, 0.65, 0.85].map((k) => (
            <ellipse key={k} cx={h.cx} cy={h.cy} rx={h.r * k} ry={h.r * k * 0.82} fill="none" stroke="#9b7b45" strokeOpacity="0.35" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          ))}
        </g>
      ))}
    </g>
  );
});

const CadastralLayer = memo(function CadastralLayer({ city }) {
  return (
    <g fill="none" stroke="#c4553a" strokeOpacity="0.7" strokeWidth="0.8">
      {city.lots.map((l, i) => (
        <rect key={i} x={l.x0} y={l.y0} width={l.x1 - l.x0} height={l.y1 - l.y0} vectorEffect="non-scaling-stroke" />
      ))}
    </g>
  );
});

const RoadviewLayer = memo(function RoadviewLayer({ city }) {
  return (
    <g stroke="#3b8cf6" strokeOpacity="0.75" strokeWidth="4" vectorEffect="non-scaling-stroke">
      {city.xs.map((r) => (
        <line key={`x${r.pos}`} x1={r.pos} y1={-EXTENT} x2={r.pos} y2={EXTENT} vectorEffect="non-scaling-stroke" />
      ))}
      {city.ys.map((r) => (
        <line key={`y${r.pos}`} x1={-EXTENT} y1={r.pos} x2={EXTENT} y2={r.pos} vectorEffect="non-scaling-stroke" />
      ))}
    </g>
  );
});

export function Marker() {
  return (
    <svg viewBox="0 0 29 42" width="29" height="42" aria-hidden="true">
      <path d="M14.5 41C12 33 2 26 2 14.5 2 7.6 7.6 2 14.5 2S27 7.6 27 14.5C27 26 17 33 14.5 41Z" fill="#2f7cf6" stroke="#1d5fcc" strokeWidth="1.2" />
      <circle cx="14.5" cy="14" r="6.2" fill="#fff" />
      <path d="M11.8 12.8l2.7 2.9 2.7-2.9" fill="none" stroke="#1d5fcc" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function metresPerPixel(level) {
  return 2 ** (level - 3);
}

const NICE = [5, 10, 20, 30, 50, 100, 200, 250, 500, 1000, 2000, 5000];

export function scaleFor(level) {
  const mpp = metresPerPixel(level);
  const d = NICE.reduce((best, n) => (Math.abs(n / mpp - 50) < Math.abs(best / mpp - 50) ? n : best), NICE[0]);
  return { px: d / mpp, label: d >= 1000 ? `${d / 1000}km` : `${d}m` };
}

function fmtDistance(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(2)}km` : `${Math.round(m)}m`;
}

function fmtArea(a) {
  return `${Math.round(a).toLocaleString('ko-KR')}㎡`;
}

export default function MapView({
  view,
  setView,
  size,
  setSize,
  layers,
  provider,
  selection,
  measure,
  onMapClick,
  onMeasureEnd,
  onHover,
}) {
  const city = useMemo(() => buildCity(), []);
  const ref = useRef(null);
  const drag = useRef(null);
  const [panning, setPanning] = useState(false);
  const [cursor, setCursor] = useState(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const update = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [setSize]);

  const mpp = metresPerPixel(view.level);
  const W = size.w;
  const H = size.h;
  const toScreen = (x, y) => [W / 2 + (x - view.cx) / mpp, H / 2 + (y - view.cy) / mpp];
  const toWorld = (px, py) => [view.cx + (px - W / 2) * mpp, view.cy + (py - H / 2) * mpp];

  const localPoint = (e) => {
    const rect = ref.current.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  };

  // wheel zoom around the cursor (non-passive listener so the page never scrolls)
  const viewRef = useRef(view);
  viewRef.current = view;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let last = 0;
    const onWheel = (e) => {
      e.preventDefault();
      const now = Date.now();
      if (now - last < 180) return;
      last = now;
      const v = viewRef.current;
      const s = sizeRef.current;
      const next = Math.min(9, Math.max(1, v.level + (e.deltaY > 0 ? 1 : -1)));
      if (next === v.level) return;
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const m0 = metresPerPixel(v.level);
      const m1 = metresPerPixel(next);
      const wx = v.cx + (px - s.w / 2) * m0;
      const wy = v.cy + (py - s.h / 2) * m0;
      setView({ level: next, cx: wx - (px - s.w / 2) * m1, cy: wy - (py - s.h / 2) * m1 });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [setView]);

  const onPointerDown = (e) => {
    if (e.button !== 0) return;
    const [px, py] = localPoint(e);
    drag.current = { px, py, cx: view.cx, cy: view.cy, moved: false, id: e.pointerId };
    ref.current.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e) => {
    const [px, py] = localPoint(e);
    const d = drag.current;
    if (d) {
      const dx = px - d.px;
      const dy = py - d.py;
      if (!d.moved && Math.hypot(dx, dy) > 3) {
        d.moved = true;
        setPanning(true);
      }
      if (d.moved) {
        setView((v) => ({ ...v, cx: d.cx - dx * mpp, cy: d.cy - dy * mpp }));
      }
    }
    const w = toWorld(px, py);
    setCursor(w);
    onHover?.(w);
  };

  const onPointerUp = (e) => {
    const d = drag.current;
    drag.current = null;
    setPanning(false);
    if (ref.current?.hasPointerCapture(e.pointerId)) ref.current.releasePointerCapture(e.pointerId);
    if (d && !d.moved) {
      const [px, py] = localPoint(e);
      onMapClick(toWorld(px, py), city);
    }
  };

  const onPointerLeave = () => {
    setCursor(null);
    onHover?.(null);
  };

  const scale = scaleFor(view.level);
  const pal = layers.base === 'satellite' ? PALETTES.satellite : PALETTES[provider] || PALETTES.kakao;
  const palKey = layers.base === 'satellite' ? 'satellite' : provider;
  const tiles = [];
  if (W > 0 && H > 0) {
    const tileM = TILE * mpp;
    // one extra ring of tiles around the view so panning never shows gaps
    const tx0 = Math.floor((view.cx - (W / 2) * mpp - GRID_X) / tileM);
    const tx1 = Math.floor((view.cx + (W / 2) * mpp - GRID_X - 0.01) / tileM);
    const ty0 = Math.floor((view.cy - (H / 2) * mpp - GRID_Y) / tileM);
    const ty1 = Math.floor((view.cy + (H / 2) * mpp - GRID_Y - 0.01) / tileM);
    for (let ty = ty0; ty <= ty1; ty += 1) {
      for (let tx = tx0; tx <= tx1; tx += 1) {
        tiles.push({
          key: `${palKey}|${view.level}|${tx}|${ty}`,
          left: Math.round(W / 2 + (GRID_X + tx * tileM - view.cx) / mpp),
          top: Math.round(H / 2 + (GRID_Y + ty * tileM - view.cy) / mpp),
          src: tileUrl(city, pal, palKey, view.level, tx, ty, tileM),
        });
      }
    }
  }
  const transform = `translate(${W / 2} ${H / 2}) scale(${1 / mpp}) translate(${-view.cx} ${-view.cy})`;

  const selPts = selection?.polygon;
  const markerPos = selection ? toScreen(selection.center[0], selection.center[1]) : null;

  // measurement drawing
  const measureShapes = measure.paths.map((p, i) => {
    const isActive = measure.mode && i === measure.paths.length - 1;
    const pts = isActive && cursor ? [...p.pts, cursor] : p.pts;
    const sp = pts.map(([x, y]) => toScreen(x, y));
    const ptsAttr = sp.map((q) => q.join(',')).join(' ');
    let label = null;
    if (p.type === 'distance' && p.pts.length > 0) {
      const last = sp[sp.length - 1];
      label = { x: last[0], y: last[1], text: `총거리 ${fmtDistance(pathLength(pts))}` };
    }
    if (p.type === 'area' && pts.length >= 3) {
      const cx = sp.reduce((s, q) => s + q[0], 0) / sp.length;
      const cy = sp.reduce((s, q) => s + q[1], 0) / sp.length;
      label = { x: cx, y: cy, text: `면적 ${fmtArea(polygonArea(pts))}` };
    }
    return { i, type: p.type, ptsAttr, sp: p.pts.map(([x, y]) => toScreen(x, y)), label };
  });

  return (
    <div
      ref={ref}
      className={`map${panning ? ' panning' : ''}${measure.mode ? ' measuring' : ''}`}
      style={{ background: pal.bg }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={onPointerLeave}
      onDoubleClick={(e) => {
        e.preventDefault();
        if (measure.mode) onMeasureEnd();
      }}
      role="application"
      aria-label="지도"
    >
      <div className="tiles">
        {tiles.map((t) => (
          <img key={t.key} src={t.src} alt="" draggable="false" width={TILE} height={TILE} style={{ left: t.left, top: t.top }} />
        ))}
      </div>
      {W > 0 && (
        <svg className="map-svg" width={W} height={H} aria-hidden="true">
          <g transform={transform}>
            {layers.terrain && <TerrainLayer city={city} />}
            {layers.cadastral && view.level <= 5 && <CadastralLayer city={city} />}
            {layers.roadview && <RoadviewLayer city={city} />}
            {selPts && (
              <>
                <polygon
                  points={selPts.map((q) => q.join(',')).join(' ')}
                  fill="rgb(140,140,140)"
                  fillOpacity="0.25"
                  stroke="#ffffff"
                  strokeOpacity="0.9"
                  strokeWidth="4"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
                <polygon
                  points={selPts.map((q) => q.join(',')).join(' ')}
                  fill="none"
                  stroke="#2a3142"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </>
            )}
          </g>
          {measureShapes.map((m) => (
            <g key={m.i}>
              {m.type === 'area' ? (
                <polygon points={m.ptsAttr} fill="#d6452d" fillOpacity="0.14" stroke="#d6452d" strokeWidth="2.5" strokeLinejoin="round" />
              ) : (
                <polyline points={m.ptsAttr} fill="none" stroke="#d6452d" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
              )}
              {m.sp.map(([x, y], k) => (
                <circle key={k} cx={x} cy={y} r="4" fill="#fff" stroke="#d6452d" strokeWidth="2" />
              ))}
            </g>
          ))}
        </svg>
      )}
      {markerPos && (
        <div className="marker" style={{ left: markerPos[0], top: markerPos[1] }}>
          <Marker />
        </div>
      )}
      <div className="map-scale" aria-hidden="true">
        <div className="map-scale-bar" style={{ width: Math.max(10, scale.px - 4) }} />
        <div className="map-scale-label">{scale.label}</div>
      </div>
      {measureShapes.map((m) =>
        m.label ? (
          <div key={`l${m.i}`} className="measure-label" style={{ left: m.label.x, top: m.label.y }}>
            {m.label.text}
          </div>
        ) : null,
      )}
    </div>
  );
}
