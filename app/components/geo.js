// Connections to the real map services. Every one of them needs the person's own key
// (see public/map-keys.js); without a key the page keeps its stand-in map.
import { switchVworldToServer, vworldUrl, vworldViaServer } from './vworldRoute';

export function getKeys() {
  const fromFile = (typeof window !== 'undefined' && window.MAP_KEYS) || {};
  const pick = (name, env) => (fromFile[name] || env || '').trim();
  return {
    kakao: pick('kakao', process.env.NEXT_PUBLIC_KAKAO_MAP_KEY),
    naver: pick('naver', process.env.NEXT_PUBLIC_NAVER_MAP_KEY),
    google: pick('google', process.env.NEXT_PUBLIC_GOOGLE_MAP_KEY),
    vworld: pick('vworld', process.env.NEXT_PUBLIC_VWORLD_KEY),
    baro: pick('baro', process.env.NEXT_PUBLIC_BARO_KEY),
  };
}

const loading = new Map();

export function loadScript(src) {
  if (loading.has(src)) return loading.get(src);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      loading.delete(src);
      reject(new Error(`load failed: ${src}`));
    };
    document.head.appendChild(s);
  });
  loading.set(src, p);
  return p;
}

/* ---------- SDK loaders ---------- */
export async function loadKakao(key) {
  await loadScript(`https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(key)}&libraries=services&autoload=false`);
  await new Promise((resolve) => window.kakao.maps.load(resolve));
  return window.kakao.maps;
}

export async function loadNaver(key) {
  await loadScript(`https://oapi.map.naver.com/openapi/v3/maps.js?ncpKeyId=${encodeURIComponent(key)}&submodules=geocoder,panorama`);
  return window.naver.maps;
}

export async function loadGoogle(key) {
  if (window.google?.maps?.Map) return window.google.maps;
  const cb = `__gmapsReady${Date.now()}`;
  const ready = new Promise((resolve) => {
    window[cb] = resolve;
  });
  await loadScript(`https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&language=ko&callback=${cb}`);
  await ready;
  return window.google.maps;
}

/* ---------- parcel number (PNU) ----------
   PNU = legal-dong code (10) + 1 (land) / 2 (mountain) + main number (4) + sub number (4) */
export function makePnu(bCode, mountain, main, sub) {
  if (!/^\d{10}$/.test(bCode || '') || !main) return null;
  return `${bCode}${mountain ? '2' : '1'}${String(main).padStart(4, '0')}${String(sub || 0).padStart(4, '0')}`;
}

function kakaoResultToPlace(r) {
  const a = r.address;
  const road = r.road_address;
  return {
    lat: Number(r.y),
    lng: Number(r.x),
    title: road?.address_name || a?.address_name || r.address_name,
    jibun: a?.address_name || '',
    road: road?.address_name || '',
    pnu: a ? makePnu(a.b_code, a.mountain_yn === 'Y', a.main_address_no, a.sub_address_no) : null,
  };
}

/* ---------- address search ---------- */
export async function searchAddress(query, keys) {
  if (keys.kakao) {
    const maps = await loadKakao(keys.kakao);
    const geocoder = new maps.services.Geocoder();
    const list = await new Promise((resolve) => {
      geocoder.addressSearch(query, (result, status) => resolve(status === maps.services.Status.OK ? result : []));
    });
    // prefer an exact address over a whole region
    const hit = list.find((r) => r.address && r.address.main_address_no) || list[0];
    return hit ? kakaoResultToPlace(hit) : null;
  }
  if (keys.naver) {
    const maps = await loadNaver(keys.naver);
    const res = await new Promise((resolve) => {
      maps.Service.geocode({ query }, (status, response) => resolve(status === maps.Service.Status.OK ? response : null));
    });
    const a = res?.v2?.addresses?.[0];
    if (!a) return null;
    const place = { lat: Number(a.y), lng: Number(a.x), title: a.roadAddress || a.jibunAddress, jibun: a.jibunAddress || '', road: a.roadAddress || '', pnu: null };
    place.pnu = (await reverseNaverPnu(maps, place.lat, place.lng)) || null;
    return place;
  }
  if (keys.google) {
    const maps = await loadGoogle(keys.google);
    const res = await new Promise((resolve) => {
      new maps.Geocoder().geocode({ address: query, region: 'kr' }, (results, status) => resolve(status === 'OK' ? results : []));
    });
    const g = res[0];
    if (!g) return null;
    const place = { lat: g.geometry.location.lat(), lng: g.geometry.location.lng(), title: g.formatted_address.replace(/^대한민국\s*/, ''), jibun: '', pnu: null };
    // Google gives no parcel number: ask VWorld which parcel this point is in
    if (keys.vworld) {
      const parcel = await parcelAtPoint(place.lat, place.lng, keys.vworld);
      if (parcel) {
        place.pnu = parcel.pnu;
        place.jibun = parcel.jibun;
      }
    }
    return place;
  }
  if (keys.vworld) return vworldGeocode(query, keys.vworld);
  return { error: 'no-key' };
}

async function reverseNaverPnu(maps, lat, lng) {
  const res = await new Promise((resolve) => {
    maps.Service.reverseGeocode(
      { coords: new maps.LatLng(lat, lng), orders: [maps.Service.OrderType.LEGAL_CODE, maps.Service.OrderType.ADDR].join(',') },
      (status, response) => resolve(status === maps.Service.Status.OK ? response : null),
    );
  });
  const addr = res?.v2?.results?.find((r) => r.name === 'addr');
  if (!addr?.land) return null;
  return makePnu(addr.code?.id, addr.land.type === '2', addr.land.number1, addr.land.number2);
}

/* ---------- address of a point on the map (map clicks) ---------- */
export async function placeAt(lat, lng, keys) {
  if (keys.kakao) {
    const maps = await loadKakao(keys.kakao);
    const geocoder = new maps.services.Geocoder();
    const list = await new Promise((resolve) => {
      geocoder.coord2Address(lng, lat, (result, status) => resolve(status === maps.services.Status.OK ? result : []));
    });
    const a = list[0]?.address;
    if (!a) return null;
    // coord2Address has no legal-dong code: look the lot address up once more to get it
    const full = await searchAddress(a.address_name, { kakao: keys.kakao });
    return {
      lat,
      lng,
      title: list[0].road_address?.address_name || a.address_name,
      jibun: a.address_name,
      road: list[0].road_address?.address_name || '',
      pnu: full && !full.error ? full.pnu : null,
    };
  }
  if (keys.naver) {
    const maps = await loadNaver(keys.naver);
    const pnu = await reverseNaverPnu(maps, lat, lng);
    return { lat, lng, title: '지도에서 선택한 필지', jibun: '', pnu };
  }
  if (keys.vworld) {
    const parcel = await parcelAtPoint(lat, lng, keys.vworld);
    if (!parcel) return null;
    const addresses = await vworldAddressesAt(lat, lng, keys.vworld);
    return { ...parcel, lat, lng, road: addresses.road };
  }
  return null;
}

/* ---------- parcel outline from VWorld (cadastral data) ---------- */
export function parcelOutline(pnu, key) {
  if (!key || !pnu) return Promise.resolve(null);
  // 바로 못 받으면(아이폰 사파리 'IP 주소 가리기' 등) 우리 서버를 거쳐 한 번 더 (2026-12-07)
  return parcelOutlineOnce(pnu, key).then((v) => {
    if (v !== undefined || vworldViaServer()) return v ?? null;
    switchVworldToServer();
    return parcelOutlineOnce(pnu, key).then((w) => w ?? null);
  });
}

function parcelOutlineOnce(pnu, key) {
  return new Promise((resolve) => {
    const cb = `__vw${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const timer = setTimeout(() => done(undefined), 8000);
    function done(v) {
      clearTimeout(timer);
      delete window[cb];
      script.remove();
      resolve(v);
    }
    window[cb] = (data) => {
      const f = data?.response?.result?.featureCollection?.features?.[0];
      const g = f?.geometry;
      if (!g) return done(null);
      const ring = g.type === 'MultiPolygon' ? g.coordinates[0][0] : g.coordinates[0];
      done(ring.map(([x, y]) => ({ lng: x, lat: y })));
    };
    const q = new URLSearchParams({
      service: 'data',
      request: 'GetFeature',
      data: 'LP_PA_CBND_BUBUN',
      key,
      domain: window.location.origin,
      attrFilter: `pnu:=:${pnu}`,
      geometry: 'true',
      crs: 'EPSG:4326',
      format: 'json',
      callback: cb,
    });
    const script = document.createElement('script');
    script.src = vworldUrl(`/req/data?${q.toString()}`);
    script.onerror = () => done(undefined);
    document.head.appendChild(script);
  });
}

/* ---------- VWorld requests through a callback (JSONP) ----------
   This site has no server of its own, so VWorld answers by calling a function on the page. */
export function vworldJsonp(path, params, key) {
  // 바로 못 받으면(아이폰 사파리 'IP 주소 가리기' 등) 우리 서버를 거쳐 한 번 더 (2026-12-07)
  return vworldJsonpOnce(path, params, key).then((v) => {
    if (v !== undefined || vworldViaServer()) return v ?? null;
    switchVworldToServer();
    return vworldJsonpOnce(path, params, key).then((w) => w ?? null);
  });
}

function vworldJsonpOnce(path, params, key) {
  return new Promise((resolve) => {
    const cb = `__vw${Date.now()}${Math.floor(Math.random() * 100000)}`;
    const script = document.createElement('script');
    const timer = setTimeout(() => done(undefined), 8000);
    function done(v) {
      clearTimeout(timer);
      delete window[cb];
      script.remove();
      resolve(v);
    }
    window[cb] = (data) => done(data);
    const q = new URLSearchParams({ ...params, key, domain: window.location.origin, format: 'json', callback: cb });
    script.src = vworldUrl(`${path}?${q.toString()}`);
    script.onerror = () => done(undefined);
    document.head.appendChild(script);
  });
}

/* ---------- parcel ↔ place, from VWorld's cadastral data ---------- */
function featureToPlace(f) {
  const g = f.geometry;
  const ring = g.type === 'MultiPolygon' ? g.coordinates[0][0] : g.coordinates[0];
  const lng = ring.reduce((s, [x]) => s + x, 0) / ring.length;
  const lat = ring.reduce((s, [, y]) => s + y, 0) / ring.length;
  const p = f.properties || {};
  return { lat, lng, title: p.addr || '', jibun: p.addr || '', pnu: p.pnu || null };
}

async function cadastralFeature(filter, key) {
  const data = await vworldJsonp(
    '/req/data',
    { service: 'data', request: 'GetFeature', data: 'LP_PA_CBND_BUBUN', geometry: 'true', crs: 'EPSG:4326', ...filter },
    key,
  );
  const f = data?.response?.result?.featureCollection?.features?.[0];
  return f?.geometry ? featureToPlace(f) : null;
}

// where a parcel number is (PNU search, ?pnu= in the address)
export async function parcelByPnu(pnu, key) {
  const parcel = await cadastralFeature({ attrFilter: `pnu:=:${pnu}` }, key);
  if (!parcel) return null;
  const addresses = await vworldAddressesAt(parcel.lat, parcel.lng, key);
  return { ...parcel, road: addresses.jibun === parcel.jibun ? addresses.road : '' };
}

// which parcel a point is in
export function parcelAtPoint(lat, lng, key) {
  return cadastralFeature({ geomFilter: `POINT(${lng} ${lat})` }, key);
}

async function vworldAddressesAt(lat, lng, key) {
  const data = await vworldJsonp(
    '/req/address',
    { service: 'address', request: 'getAddress', version: '2.0', crs: 'EPSG:4326', type: 'both', point: `${lng},${lat}` },
    key,
  );
  const results = data?.response?.result || [];
  return {
    jibun: results.find((address) => address.type === 'parcel')?.text || '',
    road: results.find((address) => address.type === 'road')?.text || '',
  };
}

/* ---------- address search with only a VWorld key ---------- */
async function vworldGeocode(query, key) {
  for (const type of ['ROAD', 'PARCEL']) {
    const data = await vworldJsonp(
      '/req/address',
      { service: 'address', request: 'getcoord', version: '2.0', crs: 'EPSG:4326', type, address: query, refine: 'true', simple: 'false' },
      key,
    );
    const r = data?.response;
    if (r?.status === 'OK' && r.result?.point) {
      const lat = Number(r.result.point.y);
      const lng = Number(r.result.point.x);
      const [parcel, addresses] = await Promise.all([
        parcelAtPoint(lat, lng, key),
        vworldAddressesAt(lat, lng, key),
      ]);
      return {
        lat,
        lng,
        title: r.refined?.text || query,
        jibun: parcel?.jibun || addresses.jibun,
        road: addresses.road || (type === 'ROAD' ? r.refined?.text : ''),
        pnu: parcel?.pnu || null,
      };
    }
  }
  return null;
}

/* ---------- land register (토지대장) and official land price, from VWorld's national data (NED) ---------- */
export async function landRegister(pnu, key) {
  const [land, price] = await Promise.all([
    vworldJsonp('/ned/data/ladfrlList', { pnu, numOfRows: '10', pageNo: '1' }, key),
    vworldJsonp('/ned/data/getIndvdLandPriceAttr', { pnu, numOfRows: '100', pageNo: '1' }, key),
  ]);
  if (!land) return { error: '브이월드에 연결하지 못했어요. 키와 등록한 사이트 주소를 확인해 주세요.' };
  const box = land.ladfrlVOList || {};
  const row = [].concat(box.ladfrlVOList || [])[0];
  if (!row) {
    const why = box.message || land.response?.error?.text || '';
    return { error: `토지대장 정보를 찾지 못했어요.${why ? ` (${why})` : ''}` };
  }
  // one row per year: show the newest
  const prices = [].concat(price?.indvdLandPrices?.field || []).filter((p) => p.pblntfPclnd);
  prices.sort((a, b) => Number(b.stdrYear) - Number(a.stdrYear));
  const latest = prices[0];
  return {
    kind: row.regstrSeCodeNm || '-',
    address: [row.ldCodeNm, row.mnnmSlno].filter(Boolean).join(' ') || '-',
    category: row.lndcgrCodeNm || '-',
    scale: row.ladFrtlScNm || '-',
    area: row.lndpclAr ? Number(row.lndpclAr) : null,
    owner: row.posesnSeCodeNm || '-',
    owners: row.cnrsPsnCo || '-',
    updated: row.lastUpdtDt || '-',
    price: latest ? Number(latest.pblntfPclnd) : null,
    priceYear: latest?.stdrYear || null,
  };
}

export async function buildingsOnParcel(pnu, key) {
  const data = await vworldJsonp(
    '/req/data',
    {
      service: 'data', request: 'GetFeature', data: 'LT_C_SPBD', geometry: 'false',
      attrFilter: `bd_mgt_sn:like:${pnu}%`, size: '100',
    },
    key,
  );
  const response = data?.response;
  if (response?.status === 'NOT_FOUND') return { buildings: [] };
  if (response?.status !== 'OK') return { error: '건물 정보를 불러오지 못했어요.' };
  const features = response.result?.featureCollection?.features || [];
  const buildings = features.map(({ properties }) => ({
    id: properties.bd_mgt_sn,
    name: properties.buld_nm || properties.buld_nm_dc || '이름 없는 건물',
    address: [properties.rd_nm, properties.buld_no].filter(Boolean).join(' '),
    floors: Number(properties.gro_flo_co) || null,
  }));
  return { buildings, total: Number(response.record?.total) || buildings.length };
}
async function landRecords(operation, group, list, pnu, key, limit, page = 1) {
  const data = await vworldJsonp(
    `/ned/data/${operation}`,
    { pnu, numOfRows: String(limit), pageNo: String(page) },
    key,
  );
  const box = data?.[group] || data?.response;
  if (box?.totalCount == null || (box.resultCode && box.resultCode !== '00')) return { error: true };
  return { rows: [].concat(box[list] || []), total: Number(box.totalCount), pageSize: Number(box.numOfRows) || limit };
}

// 필지의 소유 구분(국유지·시군유지·법인·개인 등)만. 이름은 브이월드에서 가려져 나온다 (2026-12-08 구거 소유 단서용)
export async function landOwnerKinds(pnu, key) {
  const result = await landRecords('getPossessionAttr', 'possessions', 'field', pnu, key, 20);
  if (result.error) return null;
  return [...new Set(result.rows.map((row) => row.posesnSeCodeNm).filter(Boolean))];
}

async function allLandMoves(pnu, key) {
  const readPage = (page) => landRecords('getLandMoveAttr', 'landMoves', 'field', pnu, key, 100, page);
  const result = await readPage(1);
  if (result.error) return result;

  const lastPage = Math.ceil(result.total / result.pageSize);
  for (let page = 2; page <= lastPage; page += 1) {
    const next = await readPage(page);
    if (next.error || next.rows.length === 0) break;
    result.rows.push(...next.rows);
  }
  result.rows.sort((a, b) => (b.ladMvmnDe || '').localeCompare(a.ladMvmnDe || ''));
  return result;
}

export async function landDetails(pnu, key) {
  const [ownership, moves, rights] = await Promise.all([
    landRecords('getPossessionAttr', 'possessions', 'field', pnu, key, 20),
    allLandMoves(pnu, key),
    landRecords('ldaregList', 'ldaregVOList', 'ldaregVOList', pnu, key, 20),
  ]);

  return { ownership, moves, rights };
}
export async function cadastralParcels(filter, key, crs) {
  const size = 200;
  const features = [];
  for (let page = 1; ; page += 1) {
    const data = await vworldJsonp(
      '/req/data',
      {
        service: 'data', request: 'GetFeature', data: 'LP_PA_CBND_BUBUN',
        geometry: 'true', crs, size: String(size), page: String(page), ...filter,
      },
      key,
    );
    const response = data?.response;
    if (page === 1 && response?.status === 'NOT_FOUND') return [];
    const rows = response?.result?.featureCollection?.features;
    const total = Number(response?.record?.total);
    if (response?.status !== 'OK' || !rows?.length || !Number.isFinite(total)) {
      throw new Error('브이월드에서 지적도 경계를 모두 불러오지 못했어요.');
    }
    features.push(...rows);
    if (features.length >= total) return features;
  }
}