// A made-up, deterministic city used as a stand-in for map tiles.
// World units are metres; x grows east, y grows south. (0,0) is the selected parcel.

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const EXTENT = 2600;

// Outline of the default parcel, centred on (0,0), in metres.
export const DEFAULT_PARCEL = [
  [1218, 2075], [1249, 2074], [1304, 2072], [1315, 2073], [1320, 2074], [1343, 2076],
  [1361, 2078], [1364, 2082], [1366, 2087], [1366, 2131], [1358, 2138], [1359, 2150],
  [1355, 2156], [1341, 2155], [1332, 2163], [1295, 2163], [1293, 2166], [1257, 2165],
  [1232, 2165], [1219, 2149], [1218, 2075],
].map(([x, y]) => [x - 1292, y - 2119]);

function roadLine(r, start, anchors, majorEvery) {
  const out = [];
  anchors.forEach((a) => out.push(a));
  // eastward / southward
  let p = Math.max(...anchors.map((a) => a.pos));
  let i = 0;
  while (p < EXTENT) {
    p += 110 + Math.round(r() * 70);
    i += 1;
    out.push({ pos: p, width: i % majorEvery === 0 ? 26 : 8 + Math.round(r() * 5), major: i % majorEvery === 0 });
  }
  p = Math.min(...anchors.map((a) => a.pos));
  i = 0;
  while (p > -EXTENT) {
    p -= 110 + Math.round(r() * 70);
    i += 1;
    out.push({ pos: p, width: i % majorEvery === 0 ? 26 : 8 + Math.round(r() * 5), major: i % majorEvery === 0 });
  }
  return out.sort((a, b) => a.pos - b.pos);
}

export function buildCity() {
  const r = rng(20260212);
  const xs = roadLine(r, 0, [
    { pos: -100, width: 22, major: false },
    { pos: 112, width: 12, major: false },
  ], 4);
  const ys = roadLine(r, 0, [
    { pos: -400, width: 44, major: true, xTo: 0 },
    { pos: -250, width: 10, major: false },
    { pos: -96, width: 12, major: false },
    { pos: 92, width: 14, major: false },
  ], 3);

  const river = { y0: -1520, y1: -1330 };
  const park = { x0: -1000, x1: -230, y0: 150, y1: 760 };

  const blocks = [];
  const buildings = [];
  const lots = [];
  const parks = [];

  for (let i = 0; i < xs.length - 1; i += 1) {
    for (let j = 0; j < ys.length - 1; j += 1) {
      const x0 = xs[i].pos + xs[i].width / 2;
      const x1 = xs[i + 1].pos - xs[i + 1].width / 2;
      const y0 = ys[j].pos + ys[j].width / 2;
      const y1 = ys[j + 1].pos - ys[j + 1].width / 2;
      if (x1 - x0 < 20 || y1 - y0 < 20) continue;
      const cy = (y0 + y1) / 2;
      if (cy > river.y0 - 20 && cy < river.y1 + 20) continue;
      const cx = (x0 + x1) / 2;
      const inPark = cx > park.x0 && cx < park.x1 && cy > park.y0 && cy < park.y1;
      const block = { x0, y0, x1, y1, park: inPark };
      blocks.push(block);
      if (inPark) {
        parks.push(block);
        continue;
      }
      const isCentre = x0 < 0 && x1 > 0 && y0 < 0 && y1 > 0;

      // lots: split the block into strips along its longer side, two rows deep
      const w = x1 - x0;
      const h = y1 - y0;
      const rows = h > 70 ? 2 : 1;
      for (let row = 0; row < rows; row += 1) {
        const ry0 = y0 + (h / rows) * row;
        const ry1 = y0 + (h / rows) * (row + 1);
        let lx = x0;
        while (lx < x1 - 8) {
          const lw = Math.min(x1 - lx, 18 + Math.round(r() * 26));
          const lot = { x0: lx, y0: ry0, x1: lx + lw, y1: ry1 };
          if (x1 - (lx + lw) < 12) lot.x1 = x1;
          lots.push(lot);
          if (!isCentre) {
            const inset = 2 + r() * 4;
            if (r() > 0.12) {
              buildings.push({
                x: lot.x0 + inset,
                y: lot.y0 + inset,
                w: Math.max(4, lot.x1 - lot.x0 - inset * 2),
                h: Math.max(4, lot.y1 - lot.y0 - inset * 2 - r() * 6),
              });
            }
          }
          lx = lot.x1;
        }
      }
      if (isCentre) {
        buildings.push({ x: -60, y: -36, w: 120, h: 70 });
      }
    }
  }

  // a pond inside the park
  const pond = { cx: (park.x0 + park.x1) / 2 + 60, cy: (park.y0 + park.y1) / 2 + 40, rx: 70, ry: 46 };

  // gentle hills for the terrain layer
  const hills = [
    { cx: -1300, cy: -700, r: 900 },
    { cx: 1500, cy: 900, r: 700 },
    { cx: -600, cy: 1600, r: 600 },
    { cx: 900, cy: -900, r: 500 },
  ];

  return { xs, ys, blocks, buildings, lots, parks, pond, river, hills };
}

export function lotAt(city, x, y) {
  return city.lots.find((l) => x >= l.x0 && x <= l.x1 && y >= l.y0 && y <= l.y1) || null;
}

export const LAT0 = 37.5666;
export const LNG0 = 126.9782;
const M_PER_DEG_LAT = 111320;
const M_PER_DEG_LNG = 111320 * Math.cos((LAT0 * Math.PI) / 180);

export function toLatLng(x, y) {
  return { lat: LAT0 - y / M_PER_DEG_LAT, lng: LNG0 + x / M_PER_DEG_LNG };
}

export function fromLatLng(lat, lng) {
  return [(lng - LNG0) * M_PER_DEG_LNG, -(lat - LAT0) * M_PER_DEG_LAT];
}

export function fmtLatLng(lat, lng) {
  return `${lat.toFixed(4)}° N · ${lng.toFixed(4)}° E`;
}

export function fmtCoord(x, y) {
  const { lat, lng } = toLatLng(x, y);
  return `${lat.toFixed(4)}° N · ${lng.toFixed(4)}° E`;
}

export function polygonArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

export function pathLength(pts) {
  let d = 0;
  for (let i = 1; i < pts.length; i += 1) {
    d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return d;
}
