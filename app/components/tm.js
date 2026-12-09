// 국내 평면 좌표(EPSG:5185~5188, 5179) 미터 값을 위경도로 바꾸는 계산 (GRS80 횡메르카토르, utmk.js 와 같은 공식)

const A = 6378137;
const F = 1 / 298.257222101;
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);
const RAD = Math.PI / 180;

// 좌표계마다 다른 값: 원점 경도, 원점 위도, 축척계수, 원점 가산값(동·북)
const SYSTEMS = {
  'EPSG:5185': { lng0: 125, lat0: 38, k0: 1, x0: 200000, y0: 600000 },
  'EPSG:5186': { lng0: 127, lat0: 38, k0: 1, x0: 200000, y0: 600000 },
  'EPSG:5187': { lng0: 129, lat0: 38, k0: 1, x0: 200000, y0: 600000 },
  'EPSG:5188': { lng0: 131, lat0: 38, k0: 1, x0: 200000, y0: 600000 },
  'EPSG:5179': { lng0: 127.5, lat0: 38, k0: 0.9996, x0: 1000000, y0: 2000000 },
};

function meridian(phi) {
  const e4 = E2 * E2;
  const e6 = e4 * E2;
  return A * ((1 - E2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * phi
    - ((3 * E2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * phi)
    + ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * phi)
    - ((35 * e6) / 3072) * Math.sin(6 * phi));
}

// 위경도 → 평면 (시험용으로도 씀)
export function latLngToTm(crs, { lat, lng }) {
  const { lng0, lat0, k0, x0, y0 } = SYSTEMS[crs];
  const phi = lat * RAD;
  const s = Math.sin(phi);
  const c = Math.cos(phi);
  const t = Math.tan(phi);
  const n = A / Math.sqrt(1 - E2 * s * s);
  const tt = t * t;
  const cc = EP2 * c * c;
  const a = (lng - lng0) * RAD * c;
  const x = x0 + k0 * n * (a + ((1 - tt + cc) * a ** 3) / 6 + ((5 - 18 * tt + tt * tt + 72 * cc - 58 * EP2) * a ** 5) / 120);
  const y = y0 + k0 * (meridian(phi) - meridian(lat0 * RAD) + n * t * ((a * a) / 2 + ((5 - tt + 9 * cc + 4 * cc * cc) * a ** 4) / 24
    + ((61 - 58 * tt + tt * tt + 600 * cc - 330 * EP2) * a ** 6) / 720));
  return [x, y];
}

// 평면 → 위경도
export function tmToLatLng(crs, [x, y]) {
  const { lng0, lat0, k0, x0, y0 } = SYSTEMS[crs];
  const m = meridian(lat0 * RAD) + (y - y0) / k0;
  const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
  const mu = m / (A * (1 - E2 / 4 - (3 * E2 * E2) / 64 - (5 * E2 ** 3) / 256));
  const phi1 = mu + ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu)
    + ((21 * e1 * e1) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu)
    + ((151 * e1 ** 3) / 96) * Math.sin(6 * mu)
    + ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const s = Math.sin(phi1);
  const c = Math.cos(phi1);
  const t = Math.tan(phi1);
  const c1 = EP2 * c * c;
  const t1 = t * t;
  const n1 = A / Math.sqrt(1 - E2 * s * s);
  const r1 = (A * (1 - E2)) / (1 - E2 * s * s) ** 1.5;
  const d = (x - x0) / (n1 * k0);
  const lat = phi1 - ((n1 * t) / r1) * ((d * d) / 2 - ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * EP2) * d ** 4) / 24
    + ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * EP2 - 3 * c1 * c1) * d ** 6) / 720);
  const lng = lng0 * RAD + (d - ((1 + 2 * t1 + c1) * d ** 3) / 6 + ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * EP2 + 24 * t1 * t1) * d ** 5) / 120) / c;
  return { lat: lat / RAD, lng: lng / RAD };
}
