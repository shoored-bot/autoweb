'use client';
// 건축물대장 패널 아래: 같은 도로명주소를 쓰는 이웃 지번의 건축물대장 (예: 오작골길 67 = 용순리 465-1 축사 + 465-6 단독주택)

import { useEffect, useState } from 'react';
import { cadastralParcels, vworldJsonp } from './geo';
import { linesOf, lotFromBuildingId } from './setback';

const jibunOf = (pnu) => {
  const main = parseInt(pnu.slice(11, 15), 10);
  const sub = parseInt(pnu.slice(15, 19), 10);
  return `${pnu[10] === '2' ? '산 ' : ''}${main}${sub ? `-${sub}` : ''}`;
};

function inside([x, y], ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
const center = (ring) => [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];

// 이 필지 위 건물들의 도로명주소와 같은 주소를 쓰는, 주변(약 100m) 다른 지번의 대장
async function sameAddressLots(pnu, key) {
  const [parcel] = await cadastralParcels({ attrFilter: `pnu:=:${pnu}` }, key, 'EPSG:4326');
  const rings = parcel ? linesOf(parcel.geometry) : [];
  if (!rings.length) return { address: '', lots: [] };
  const pts = rings.flat();
  const pad = 0.001; // 약 100m
  const box = [Math.min(...pts.map((p) => p[0])) - pad, Math.min(...pts.map((p) => p[1])) - pad, Math.max(...pts.map((p) => p[0])) + pad, Math.max(...pts.map((p) => p[1])) + pad];
  const data = await vworldJsonp('/req/data', {
    service: 'data', request: 'GetFeature', data: 'LT_C_SPBD', geometry: 'true', crs: 'EPSG:4326', size: '200', geomFilter: `BOX(${box.join(',')})`,
  }, key);
  const buildings = (data?.response?.result?.featureCollection?.features || []).map((f) => ({
    lot: lotFromBuildingId(f.properties?.bd_mgt_sn),
    address: [f.properties?.rd_nm, f.properties?.buld_no].filter(Boolean).join(' '),
    center: center(linesOf(f.geometry)[0] || [[0, 0]]),
  }));
  const addresses = new Set(buildings.filter((b) => b.address && rings.some((r) => inside(b.center, r))).map((b) => b.address));
  const lots = [...new Set(buildings.filter((b) => addresses.has(b.address) && b.lot && b.lot !== pnu).map((b) => b.lot))];
  const found = await Promise.all(lots.map(async (lot) => {
    const res = await fetch(`/api/building-register?${new URLSearchParams({ pnu: lot, section: 'title', page: '1' })}`);
    return { lot, rows: res.ok ? (await res.json()).rows || [] : null };
  }));
  return { address: [...addresses].join(', '), lots: found };
}

export default function SameAddressRegisters({ pnu, apiKey }) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!/^\d{19}$/.test(pnu || '') || !apiKey) return undefined;
    let cancelled = false;
    sameAddressLots(pnu, apiKey)
      .then((r) => !cancelled && setResult(r))
      .catch(() => !cancelled && setResult({ error: true }));
    return () => { cancelled = true; };
  }, [pnu, apiKey]);

  if (!result?.lots?.length) return null; // 같은 주소의 다른 지번이 없으면 아무것도 안 보임
  return (
    <div className="detail-block">
      <h3 className="detail-label">같은 도로명주소({result.address})의 다른 지번 대장</h3>
      <p className="detail-desc">같은 주소 안의 건물이 이웃 지번으로 등록되어 있어요. 그 지번을 누르면 자세히 볼 수 있어요.</p>
      <dl className="land-table">
        {result.lots.map(({ lot, rows }) => (
          <div className="land-row" key={lot}>
            <dt>{jibunOf(lot)}</dt>
            <dd>
              {rows === null ? '불러오지 못함' : rows.length === 0 ? '대장 없음'
                : rows.map((r) => `${r.mainPurpsCdNm || '용도 없음'}${r.archArea ? ` ${Number(r.archArea).toLocaleString('ko-KR')}㎡` : ''}`).join(', ')}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
