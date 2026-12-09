// 지금 보고 있는 지도 화면을 공공 배경지도(브이월드·바로e맵)로 다시 그려 PNG 그림으로 저장
// 카카오 지도 그림은 브라우저가 그림 파일로 만드는 것을 막고(CORS), 네이버는 약관 확인 전이라 쓰지 않는다

import { toUtmk } from './utmk';
import { measureShapes } from './measure';

const TILE = 256;
const SCALE = 2; // 화면보다 2배 선명하게
const FOOTER = 52; // 아래 정보 띠 높이(화면 기준 px)
const RED = '#e5484d';

function mercator(z) {
  const world = TILE * 2 ** z;
  return (p) => {
    const s = Math.sin((p.lat * Math.PI) / 180);
    return [((p.lng + 180) / 360) * world, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world];
  };
}

// 배경지도 종류별: 픽셀 좌표 계산, 타일 주소, 1픽셀이 몇 m 인지
function pickSource({ provider, base, level, keys }) {
  if (provider === 'baro' && keys.baro) {
    const m0 = Math.min(18, Math.max(6, 19 - level));
    const m = m0; // 화면과 같은 단계: 지도 글자 크기가 화면과 같게 보이도록
    const r = 2088.96 / 2 ** (m - 5);
    const layer = base === 'satellite' ? 'satellite_map' : 'korean_map';
    return {
      name: '국토지리정보원 바로e맵',
      gain: 2 ** (m - m0),
      metresPerPx: () => r,
      toPx: (p) => {
        const [x, y] = toUtmk(p);
        return [(x + 200000) / r, (4000000 - y) / r];
      },
      urls: (tx, ty) => [`https://map.ngii.go.kr/openapi/Gettile.do?${new URLSearchParams({
        apikey: keys.baro, service: 'WMTS', request: 'GetTile', version: '1.0.0', layer, style: 'korean',
        format: 'image/png', tilematrixset: 'korean', tilematrix: `L${String(m).padStart(2, '0')}`, tilerow: ty, tilecol: tx,
      })}`],
    };
  }
  if (!keys.vworld) return null;
  const z0 = Math.min(19, Math.max(6, 20 - level));
  const z = z0; // 화면과 같은 단계: 지도 글자 크기가 화면과 같게 보이도록
  const root = `https://api.vworld.kr/req/wmts/1.0.0/${encodeURIComponent(keys.vworld)}`;
  return {
    name: '브이월드(국토교통부)',
    gain: 2 ** (z - z0),
    metresPerPx: (lat) => (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** z,
    toPx: mercator(z),
    urls: (tx, ty) => (base === 'satellite'
      ? [`${root}/Satellite/${z}/${ty}/${tx}.jpeg`, `${root}/Hybrid/${z}/${ty}/${tx}.png`]
      : [`${root}/Base/${z}/${ty}/${tx}.png`]),
  };
}

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = setTimeout(() => resolve(null), 10000);
    img.onload = () => { clearTimeout(timer); resolve(img); };
    img.onerror = () => { clearTimeout(timer); resolve(null); };
    img.src = src;
  });
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawLabel(ctx, text, x, y, font) {
  ctx.font = `600 ${12 * SCALE}px ${font}`;
  const w = ctx.measureText(text).width + 14 * SCALE;
  const h = 20 * SCALE;
  const left = x - w / 2;
  const top = y - h - 10 * SCALE;
  roundRect(ctx, left, top, w, h, 4 * SCALE);
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.lineWidth = SCALE;
  ctx.strokeStyle = RED;
  ctx.stroke();
  ctx.fillStyle = RED;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, top + h / 2);
}

const NICE = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];

export async function saveMapImage({ provider, base, center, level, width, height, outline, marker, measure, title, keys }) {
  const src = pickSource({ provider, base, level, keys });
  if (!src) throw new Error('배경지도 키 없음');
  const font = getComputedStyle(document.body).fontFamily || 'sans-serif';
  const W = Math.round(width * SCALE);
  const H = Math.round(height * SCALE);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H + FOOTER * SCALE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f2f0e9';
  ctx.fillRect(0, 0, W, H);

  // 1) 배경 타일: 타일 1픽셀 = 그림 k픽셀
  const k = SCALE / src.gain;
  const [cx, cy] = src.toPx(center);
  const toCanvas = (p) => {
    const [x, y] = src.toPx(p);
    return [W / 2 + (x - cx) * k, H / 2 + (y - cy) * k];
  };
  const x0 = Math.floor((cx - W / 2 / k) / TILE);
  const x1 = Math.floor((cx + W / 2 / k) / TILE);
  const y0 = Math.floor((cy - H / 2 / k) / TILE);
  const y1 = Math.floor((cy + H / 2 / k) / TILE);
  const jobs = [];
  for (let ty = y0; ty <= y1; ty += 1) {
    for (let tx = x0; tx <= x1; tx += 1) {
      src.urls(tx, ty).forEach((url, layer) => jobs.push(loadImage(url).then((img) => ({ img, tx, ty, layer }))));
    }
  }
  const tiles = await Promise.all(jobs);
  if (!tiles.some((t) => t.img)) throw new Error('배경지도 그림을 받지 못함');
  tiles.sort((a, b) => a.layer - b.layer);
  for (const t of tiles) {
    if (t.img) {
      // 소수점 픽셀 반올림 오차로 생기는 타일 사이 1px 흰 줄을 막기 위해 정수 스냅 + 배경 타일 1px 겹침
      const dx = Math.floor(W / 2 + (t.tx * TILE - cx) * k);
      const dy = Math.floor(H / 2 + (t.ty * TILE - cy) * k);
      const dw = Math.ceil(W / 2 + ((t.tx + 1) * TILE - cx) * k) - dx + (t.layer === 0 ? 1 : 0);
      const dh = Math.ceil(H / 2 + ((t.ty + 1) * TILE - cy) * k) - dy + (t.layer === 0 ? 1 : 0);
      ctx.drawImage(t.img, dx, dy, dw, dh);
    }
  }

  // 2) 필지 외곽선
  if (outline?.length) {
    ctx.beginPath();
    outline.forEach((p, i) => {
      const [x, y] = toCanvas(p);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.closePath();
    ctx.fillStyle = 'rgba(140,140,140,0.25)';
    ctx.fill();
    ctx.lineWidth = 2 * SCALE;
    ctx.strokeStyle = '#2a3142';
    ctx.stroke();
  }

  // 3) 측정 선·면·반경·점·글자
  const shapes = measureShapes(measure?.paths);
  for (const s of shapes) {
    if (s.type === 'radius' && s.circle?.length) {
      const cpts = s.circle.map(toCanvas);
      ctx.beginPath();
      cpts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = 'rgba(229,72,77,0.12)';
      ctx.fill();
      ctx.lineWidth = 2 * SCALE;
      ctx.strokeStyle = RED;
      ctx.stroke();
    }
    const pts = s.pts.map(toCanvas);
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    if (s.type === 'area') {
      ctx.closePath();
      ctx.fillStyle = 'rgba(229,72,77,0.15)';
      ctx.fill();
    }
    ctx.lineWidth = (s.type === 'area' ? 2 : 3) * SCALE;
    ctx.strokeStyle = RED;
    ctx.stroke();
    for (const [x, y] of pts) {
      ctx.beginPath();
      ctx.arc(x, y, 4 * SCALE, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.lineWidth = 2 * SCALE;
      ctx.stroke();
    }
  }
  for (const s of shapes) {
    if (s.text) drawLabel(ctx, s.text, ...toCanvas(s.labelAt), font);
  }

  // 4) 선택한 필지 표시(빨간 핀)
  if (marker) {
    const [x, y] = toCanvas(marker);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.bezierCurveTo(x - 12 * SCALE, y - 16 * SCALE, x - 10 * SCALE, y - 30 * SCALE, x, y - 30 * SCALE);
    ctx.bezierCurveTo(x + 10 * SCALE, y - 30 * SCALE, x + 12 * SCALE, y - 16 * SCALE, x, y);
    ctx.fillStyle = RED;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y - 21 * SCALE, 4 * SCALE, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
  }

  // 5) 축척 막대 (지도 왼쪽 아래)
  const mpp = src.metresPerPx(center.lat) / k; // 그림 1픽셀이 몇 m
  const nice = NICE.reduce((best, d) => (Math.abs(d / mpp - 120 * SCALE) < Math.abs(best / mpp - 120 * SCALE) ? d : best), NICE[0]);
  const barW = nice / mpp;
  const bx = 12 * SCALE;
  const by = H - 14 * SCALE;
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillRect(bx - 6 * SCALE, by - 20 * SCALE, barW + 12 * SCALE, 28 * SCALE);
  ctx.strokeStyle = '#222';
  ctx.lineWidth = 2 * SCALE;
  ctx.beginPath();
  ctx.moveTo(bx, by - 5 * SCALE);
  ctx.lineTo(bx, by);
  ctx.lineTo(bx + barW, by);
  ctx.lineTo(bx + barW, by - 5 * SCALE);
  ctx.stroke();
  ctx.fillStyle = '#222';
  ctx.font = `600 ${11 * SCALE}px ${font}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(nice >= 1000 ? `${nice / 1000}km` : `${nice}m`, bx, by - 8 * SCALE);

  // 6) 아래 정보 띠: 주소, 저장 날짜, 배경지도 출처
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, H, W, FOOTER * SCALE);
  ctx.fillStyle = '#e5e5e5';
  ctx.fillRect(0, H, W, SCALE);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const dateText = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  ctx.fillStyle = '#111';
  ctx.font = `600 ${14 * SCALE}px ${font}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(title || '선택한 위치 없음', 12 * SCALE, H + 18 * SCALE, W - 150 * SCALE);
  ctx.fillStyle = '#666';
  ctx.font = `${11 * SCALE}px ${font}`;
  ctx.fillText(`배경지도: ${src.name} · 참고용이며 법적 효력이 없습니다`, 12 * SCALE, H + 38 * SCALE, W - 24 * SCALE);
  ctx.textAlign = 'right';
  ctx.fillText(dateText, W - 12 * SCALE, H + 18 * SCALE);

  // 7) PNG 파일로 내려받기
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('그림 파일을 만들지 못함');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `지도_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return { source: src.name, substituted: !(provider === 'vworld' || (provider === 'baro' && keys.baro)) };
}
