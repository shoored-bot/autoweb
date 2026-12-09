'use client';
// 태양광 입지·이격거리 검토 패널 (여러 필지 부지, 재생에너지법 기준 체크, 관련 지역, DXF, 조례·AI 검토, 공적장부 자동발급)

import { useEffect, useMemo, useState } from 'react';
import { cadastralParcels, landOwnerKinds } from './geo';
import { ZONE_LAYERS, analyzeSetback, isHouseUse, lawCheck, linesOf, lookupUses } from './setback';
import { SETBACK_COLORS, ZONE_COLORS, setbackShapes, sitePreview } from './setbackShapes';
import { makeSetbackDxf } from './setbackDxf';
import IssuePanel from './IssuePanel';

const BRIDGE_URL = 'http://127.0.0.1:8000';

const closeIcon = (
  <svg viewBox="0 0 20 20" fill="currentColor" width="14" height="14" aria-hidden="true">
    <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
  </svg>
);

const m = (v) => `${v.toFixed(1)}m`;

function downloadDxf(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/dxf' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// 위경도 필지 한 건 (지도 표시용): { pnu, label, rings: [[{lat,lng}...]] }
function toSite(feature) {
  const p = feature.properties || {};
  return {
    pnu: p.pnu,
    label: p.jibun || p.addr || p.pnu,
    addr: p.addr || '', // 전체 지번 주소 (등기소 검색용)
    rings: linesOf(feature.geometry).map((ring) => ring.map(([lng, lat]) => ({ lat, lng }))),
  };
}

function Rows({ rows }) {
  return (
    <dl className="land-table">
      {rows.map(([k, v]) => (
        <div key={k} className="land-row">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function NearList({ title, items, judge, describe, use }) {
  const shown = items.slice(0, 5);
  return (
    <div className="detail-block">
      <h3 className="detail-label">{title}</h3>
      {shown.length === 0 ? (
        <p className="detail-desc">찾은 범위 안에 없어요.</p>
      ) : (
        <div className="land-record-scroll">
          <table className="land-record-table" aria-label={title}>
            <thead><tr><th scope="col">이름</th>{use && <th scope="col">용도</th>}<th scope="col">내용</th><th scope="col">거리</th><th scope="col">판정</th></tr></thead>
            <tbody>
              {shown.map((item, i) => (
                <tr key={i}>
                  <td>{item.name}</td>
                  {use && <td>{use(item) || '-'}</td>}
                  <td>{describe(item) || '-'}</td>
                  <td>{m(item.distance)}</td>
                  <td>{judge(item)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// 주소 글자 → 농어촌공사 RAWRIS 검색용 시도·시군구·읍면동·리 (예: 전북특별자치도 / 익산시 / 금마면 / 용순리, 시군구는 '전주시 완산구'처럼 띄어 씀)
// 구거 소유 구분 → 어떤 수로일지 단서 (브이월드는 소유자 이름을 가려서 구분만 본다)
function ditchHint(kinds) {
  if (!kinds) return '소유 구분을 불러오지 못했어요';
  const k = kinds.join(', ');
  if (!k) return '소유 정보 없음';
  if (/법인/.test(k)) return `${k} → 한국농어촌공사 소유일 가능성 높음 (공사 관리 용·배수로, 관할 지사 확인)`;
  if (/국유/.test(k)) return `${k} → 농식품부(농업기반시설) 또는 일반 구거 (토지대장 소유자로 확인 필요)`;
  if (/(시|군|구|도)유/.test(k)) return `${k} → 시·군 관리 수로일 가능성 (배수로·소규모 용수로)`;
  if (/개인/.test(k)) return `${k} → 사유 구거`;
  return k;
}

function placeOf(addr) {
  const t = String(addr || '').trim().split(/\s+/);
  const i = t.findIndex((w, k) => k > 1 && /(읍|면|동|가)$/.test(w) && !/(시|군|구)$/.test(w));
  if (i < 2) return null;
  const ri = t[i + 1] && /리$/.test(t[i + 1]) ? t[i + 1] : '';
  return { sido: t[0], sigungu: t.slice(1, i).join(' '), emd: t[i], ri };
}

export default function SolarPanel({ selection, apiKey, onShapes, onPickMode, onClose }) {
  const [sites, setSites] = useState([]); // 부지로 묶은 필지들
  const [picking, setPicking] = useState(false);
  const [showAddrs, setShowAddrs] = useState(false); // 선택한 필지 전체 주소 목록 창 표시 여부
  const [copiedAddrs, setCopiedAddrs] = useState(false);
  const [houseLimit, setHouseLimit] = useState('200');
  const [houseCount, setHouseCount] = useState('5');
  const [roadLimit, setRoadLimit] = useState('200');
  const [crs, setCrs] = useState('EPSG:5186');
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');
  const [result, setResult] = useState(null);
  const [review, setReview] = useState(null); // { loading } | { data } | { error }
  const [uses, setUses] = useState(null); // 건물관리번호 → 건축물대장 주용도
  const [agri, setAgri] = useState(null); // 주변 농업기반시설: { loading } | { data } | { error } (2026-12-08)
  const [canals, setCanals] = useState(null); // 농수로제원 API(DSSP-IF-20289): { loading } | { data } | { error }
  const [flood, setFlood] = useState(null); // 인근 하천 수위관측소 홍수위(HRFCO): { loading } | { data } | { error }
  const [ordLinks, setOrdLinks] = useState(null); // 지역 계획조례 · 입법예고 링크 및 유무: { loading } | { data } | { error }
  const [ditchOwners, setDitchOwners] = useState(null); // 구거 PNU → 소유 구분 목록 (null=조회 중)
  const pnus = sites.map((s) => s.pnu);
  const pnu = pnus[0] || selection?.pnu;
  const ready = pnus.length > 0 && Boolean(apiKey);
  const address = selection?.jibun || selection?.title || '';
  const check = useMemo(() => (result ? lawCheck(result, uses) : null), [result, uses]);

  // 처음엔 선택한 필지 하나로 부지를 시작한다
  useEffect(() => {
    if (!/^\d{19}$/.test(selection?.pnu || '') || !apiKey) return;
    cadastralParcels({ attrFilter: `pnu:=:${selection.pnu}` }, apiKey, 'EPSG:4326')
      .then((found) => setSites(found.map(toSite)))
      .catch(() => setStatus('선택한 필지의 경계를 불러오지 못했어요.'));
  }, [selection?.pnu, apiKey]);

  // [필지 추가] 중에는 지도 클릭으로 필지를 넣고 뺀다 (다시 누르면 빠짐)
  useEffect(() => {
    if (!picking) {
      onPickMode?.(null);
      return undefined;
    }
    onPickMode?.(async ({ lat, lng }) => {
      try {
        const [feature] = await cadastralParcels({ geomFilter: `POINT(${lng} ${lat})` }, apiKey, 'EPSG:4326');
        if (!feature) return;
        const site = toSite(feature);
        setSites((list) => (list.some((s) => s.pnu === site.pnu) ? list.filter((s) => s.pnu !== site.pnu) : [...list, site]));
        setResult(null); // 부지가 바뀌면 이전 계산은 맞지 않으니 지운다
        setReview(null);
        setUses(null);
      } catch {
        setStatus('그 위치의 필지를 찾지 못했어요.');
      }
    });
    return () => onPickMode?.(null);
  }, [picking, apiKey, onPickMode]);

  // 지도 그리기: 계산 전에는 고른 필지만 빨갛게, 계산 후에는 전체 (농수로 포함)
  useEffect(() => {
    if (result) onShapes?.(setbackShapes(result, uses, check, canals?.data?.canals));
    else onShapes?.(sites.length ? sitePreview(sites) : null);
  }, [result, uses, check, canals, sites, onShapes]);
  useEffect(() => () => onShapes?.(null), [onShapes]);

  async function onAnalyze(event) {
    event.preventDefault();
    if (!ready || loading) return;
    setPicking(false);
    setLoading(true);
    setStatus('');
    setResult(null);
    setReview(null);
    setUses(null);
    setAgri(null);
    setCanals(null);
    setFlood(null);
    setOrdLinks(null);
    setDitchOwners(null);
    let r;
    try {
      r = await analyzeSetback({
        pnus, key: apiKey, crs, roadLimit: Number(roadLimit), buildingLimit: Number(houseLimit), houseCount: Number(houseCount),
      });
      setResult(r);
      const targetAddr = sites[0]?.addr || address;
      if (targetAddr) {
        setOrdLinks({ loading: true });
        fetch(`/api/ordinance-links?${new URLSearchParams({ address: targetAddr })}`)
          .then((res) => res.json().then((data) => setOrdLinks(res.ok ? { data } : { error: data.error || '조례·입법예고를 불러오지 못했어요.' })))
          .catch(() => setOrdLinks({ error: '조례·입법예고를 불러오지 못했어요.' }));
      }
      // 필지가 있는 읍·면·동의 저수지·양수장·배수장과 관리 지사 (건물 용도 조회와 함께 진행)
      const place = placeOf(sites[0]?.addr || address);
      if (place) {
        setAgri({ loading: true });
        fetch(`/api/agri-facilities?${new URLSearchParams(place)}`)
          .then((res) => res.json().then((data) => setAgri(res.ok ? { data } : { error: data.error || '농업기반시설을 불러오지 못했어요.' })))
          .catch(() => setAgri({ error: '농업기반시설을 불러오지 못했어요.' }));
      } else {
        setAgri({ error: '주소에서 읍·면·동을 찾지 못해 농업기반시설을 조회하지 못했어요.' });
      }
      // 농수로제원 API (DSSP-IF-20289) 및 인근 하천 홍수위 (HRFCO) 동시 조회
      const firstPt = sites[0]?.rings?.[0]?.[0];
      if (firstPt && Number.isFinite(firstPt.lat) && Number.isFinite(firstPt.lng)) {
        setCanals({ loading: true });
        fetch(`/api/agri-canals?${new URLSearchParams({ lat: String(firstPt.lat), lng: String(firstPt.lng), radius: '1500' })}`)
          .then((res) => res.json().then((data) => setCanals(res.ok ? { data } : { error: data.error || '농수로제원을 불러오지 못했어요.' })))
          .catch(() => setCanals({ error: '농수로제원을 불러오지 못했어요.' }));
        setFlood({ loading: true });
        fetch(`/api/flood-levels?${new URLSearchParams({ lat: String(firstPt.lat), lng: String(firstPt.lng), radius: '15000' })}`)
          .then((res) => res.json().then((data) => setFlood(res.ok ? { data } : { error: data.error || '하천 홍수위를 불러오지 못했어요.' })))
          .catch(() => setFlood({ error: '하천 홍수위를 불러오지 못했어요.' }));
      }
      // 50m 안 구거마다 소유 구분 (최대 15곳, 3곳씩 동시에)
      const ditches = r.ditches.slice(0, 15);
      const owners = {};
      let next = 0;
      const worker = async () => {
        while (next < ditches.length) {
          const d = ditches[next];
          next += 1;
          owners[d.pnu] = await landOwnerKinds(d.pnu, apiKey).catch(() => null);
        }
      };
      Promise.all(Array.from({ length: 3 }, worker)).then(() => setDitchOwners({ ...owners }));
    } catch (error) {
      setStatus(error.message);
      return;
    } finally {
      setLoading(false);
    }
    // 반경 안 건물(최대 60개)의 용도를 건축물대장에서 가져와 주택을 가린다
    setStatus('반경 안 건물의 용도(주택 여부)를 건축물대장에서 확인하는 중…');
    const found = await lookupUses(r.buildings, r.buildingLimit, apiKey, crs);
    setUses(found);
    setStatus('');
  }

  function onDxf() {
    const name = `solar-setback-${pnus[0]}${pnus.length > 1 ? `-외${pnus.length - 1}필지` : ''}-${crs.replace(':', '')}.dxf`;
    downloadDxf(name, makeSetbackDxf(result, uses, check));
  }

  async function onReview() {
    setReview({ loading: true });
    const road = result.roads[0];
    const body = {
      pnu,
      address,
      measurements: {
        site: { pnus, lots: sites.map((s) => s.label), note: pnus.length > 1 ? '여러 필지를 하나의 부지로 보고 합친 경계에서 거리를 쟀음' : '' },
        landUsePlan: result.landUses.map((u) => `${u.name}(${u.relation})`),
        specialZone: check.inSpecial ? check.specialNames : '해당 없음',
        houses: {
          radius: result.buildingLimit,
          ordinanceCount: result.houseCount,
          count: check.houseLots,
          buildings: check.houses.length,
          list: check.houses.slice(0, 20).map((b) => ({ distance: Number(b.distance.toFixed(1)), use: uses?.get(b.id) })),
          note: '건축물대장 용도가 주택인 건물을 도로명주소 기준으로 센 수(같은 주소 여러 동은 1호, 주소 없으면 지번 기준, 공동주택 가구 수 미반영)',
        },
        nearestRoad: road ? { name: road.name, distance: Number(road.distance.toFixed(2)), note: check.roadApplies ? '특별지역이라 도로 이격 검토 대상' : '특별지역 아님(재생에너지법상 도로 이격 미적용, 참고값)' } : null,
        nearbyZones: check.nearestZones.map((z) => ({ kind: z.kind, name: z.name, distance: Number(z.distance.toFixed(1)) })),
        zonesNotChecked: result.zonesFailed,
      },
    };
    try {
      // 조례 검색과 AI 판정은 사무실 PC의 로컬 브릿지가 한다 (로컬 AI Qwen 사용)
      const res = await fetch(`${BRIDGE_URL}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || '조례·AI 검토를 불러오지 못했어요.');
      setReview({ data });
    } catch (error) {
      setReview({
        error: error instanceof TypeError
          ? '이 컴퓨터의 로컬 브릿지가 꺼져 있어요. local_bridge 폴더의 start_bridge.bat 을 먼저 실행해 주세요.'
          : error.message,
      });
    }
  }

  const road = result?.roads[0];
  const building = result?.buildings[0];
  const addrLines = sites.map((s) => (s.addr || s.label || s.pnu || '').trim()).filter(Boolean).join('\n');

  async function onCopyAddrs() {
    if (!addrLines) return;
    try {
      await navigator.clipboard.writeText(addrLines);
      setCopiedAddrs(true);
      setTimeout(() => setCopiedAddrs(false), 1800);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = addrLines;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      setCopiedAddrs(true);
      setTimeout(() => setCopiedAddrs(false), 1800);
    }
  }

  return (
    <form className="detail" onSubmit={onAnalyze}>
      <div className="detail-head">
        <button type="button" className="icon-close" aria-label="닫기" onClick={onClose}>{closeIcon}</button>
        <div className="detail-title">태양광 입지·이격거리 검토</div>
        <p className="detail-desc">여러 필지를 하나의 부지로 묶어 그 경계에서 주택·도로·관련 지역까지의 거리를 재고, 재생에너지법 제27조의3 기준으로 정리합니다.</p>
      </div>

      <div className="detail-block">
        <h3 className="detail-label">부지 필지 ({sites.length}필지)</h3>
        <p className="detail-desc">{sites.map((s) => s.label).join(', ') || '없음'}</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          <button type="button" className="btn-primary" onClick={() => setPicking((v) => !v)} disabled={!apiKey || loading}>
            {picking ? '필지 추가 끝내기' : '필지 추가 (지도 클릭)'}
          </button>
          <button type="button" className="btn-primary" onClick={() => setShowAddrs((v) => !v)} disabled={sites.length === 0}>
            {showAddrs ? '주소 닫기' : '주소 보기'}
          </button>
        </div>
        {picking && <p className="detail-desc" role="status">지도에서 필지를 누르면 부지에 넣고, 이미 넣은 필지를 다시 누르면 빠져요. 부지는 빨간 선으로 보여요.</p>}
        {showAddrs && (
          <div className="site-addr-box">
            <div className="site-addr-head">
              <span>선택한 필지 주소 ({sites.length}필지)</span>
              <button type="button" className="btn-primary site-addr-copy" onClick={onCopyAddrs} disabled={!addrLines}>
                {copiedAddrs ? '복사 완료 ✓' : '전체 복사'}
              </button>
            </div>
            <textarea
              className="site-addr-list"
              readOnly
              rows={Math.min(10, Math.max(3, sites.length))}
              value={addrLines}
              aria-label="선택한 필지 주소 목록"
              onFocus={(e) => e.target.select()}
            />
          </div>
        )}
      </div>

      <div className="detail-block dxf-range">
        <label className="dxf-side">
          주택 이격 반경 (m)
          <input type="number" min="1" max="2000" step="1" required value={houseLimit} onChange={(e) => setHouseLimit(e.target.value)} disabled={loading} />
        </label>
        <label className="dxf-side">
          조례 주택 호수 기준 (호 이상이면 적용)
          <input type="number" min="1" max="100" step="1" required value={houseCount} onChange={(e) => setHouseCount(e.target.value)} disabled={loading} />
        </label>
        <label className="dxf-side">
          도로 이격거리 (m, 특별지역일 때만)
          <input type="number" min="1" max="2000" step="1" required value={roadLimit} onChange={(e) => setRoadLimit(e.target.value)} disabled={loading} />
        </label>
        <label className="dxf-side">
          좌표계
          <select value={crs} onChange={(e) => setCrs(e.target.value)} disabled={loading}>
            <option value="EPSG:5186">EPSG:5186 · 중부원점</option>
            <option value="EPSG:5185">EPSG:5185 · 서부원점</option>
            <option value="EPSG:5187">EPSG:5187 · 동부원점</option>
            <option value="EPSG:5188">EPSG:5188 · 동해원점</option>
            <option value="EPSG:5179">EPSG:5179 · 통합원점</option>
          </select>
        </label>
        {!ready && <p className="detail-desc">실제 필지를 선택하고 브이월드 연결을 확인해 주세요.</p>}
        {status && <p className="detail-desc" role="status">{status}</p>}
      </div>

      {result && check && (
        <>
          <div className="detail-block">
            <h3 className="detail-label">재생에너지법 제27조의3 기준 체크</h3>
            <Rows
              rows={[
                [`주택 (반경 ${result.buildingLimit}m)`, uses
                  ? `${check.houseLots}호 (주택 ${check.houses.length}동, 같은 도로명주소는 1호) → ${check.housesApply ? `${result.houseCount}호 이상: 주택 이격 적용 대상` : `${result.houseCount}호 미만: 주택 이격 미적용`}`
                  : '용도 확인 중…'],
                ['특별지역 (부지)', check.inSpecial ? `해당: ${check.specialNames.join(', ')}` : '해당 없음'],
                ['도로 이격', check.roadApplies
                  ? `검토 대상 — 가장 가까운 도로 ${road ? `${road.name} ${m(road.distance)}` : '없음'} (기준 ${result.roadLimit}m)`
                  : `미적용 (특별지역 아님) — 참고: ${road ? `${road.name} ${m(road.distance)}` : '없음'}`],
                ['국가유산 영향진단', `부지 ${Math.round(check.siteArea).toLocaleString()}㎡ → ${check.heritageDiag ? '3만㎡ 이상: 영향진단 대상' : '3만㎡ 미만: 대상 아님'}${check.heritageReview ? ' · 역사문화환경보존지역 포함: 영향검토 필요' : ''}`],
                ['토지이용계획', result.landUses.map((u) => `${u.name}(${u.relation})`).join(', ') || '자료 없음'],
              ]}
            />
            <p className="detail-desc">주택 수는 건축물대장 용도가 '주택'인 건물 동수예요. 공동주택 가구 수와 주소 없는 주택은 반영되지 않아 현장 확인이 필요해요. 하천·저수지 거리는 아직 재지 않아요. 영향진단 면적은 도면상 필지 면적 합계이고, 매장유산 유존지역 면적은 빼야 하므로 국가유산청 지도에서 유존지역 포함 여부를 따로 확인해야 해요.</p>
          </div>

          <div className="detail-block">
            <h3 className="detail-label">주변 관련 지역 (500m 안)</h3>
            <Rows
              rows={ZONE_LAYERS.map((l) => {
                const z = result.zones.find((zone) => zone.kind === l.kind);
                const failed = result.zonesFailed.includes(l.kind);
                return [l.kind, failed ? '불러오지 못함' : z ? `${z.name} · ${z.distance === 0 ? '부지와 겹침' : m(z.distance)}` : '500m 안에 없음'];
              })}
            />
            <p className="detail-desc">생태·경관보전지역은 지도 자료를 찾지 못해 토지이용계획으로만 확인해요. 국가유산 위치 대신 보호구역 경계까지 거리를 재요.</p>
          </div>

          <div className="detail-block">
            <h3 className="detail-label">필지 주변 구거·수로 (부지 경계에서 {result.ditchLimit}m 안)</h3>
            {result.ditchesFailed && <p className="detail-desc">주변 필지를 불러오지 못해 구거를 찾지 못했어요.</p>}
            {!result.ditchesFailed && (result.ditches.length ? (
              <Rows
                rows={result.ditches.slice(0, 15).map((d) => [
                  `구거 ${d.jibun} · ${d.distance === 0 ? '맞닿음' : m(d.distance)}`,
                  ditchOwners ? ditchHint(ditchOwners[d.pnu]) : '소유 구분 확인 중…',
                ])}
              />
            ) : <p className="detail-desc">{result.ditchLimit}m 안에 지목이 구거인 땅이 없어요.</p>)}
            {result.rivers?.length > 0 && (
              <Rows
                rows={result.rivers.slice(0, 10).map((rv) => [
                  `하천 ${rv.jibun}`,
                  rv.distance === 0 ? '부지와 맞닿음 (지목 천)' : `${m(rv.distance)} (지목 천)`,
                ])}
              />
            )}
            {result.waterPlans?.length > 0 && (
              <details>
                <summary className="detail-desc">주변 하천선·하천예정지·도시계획선 {result.waterPlans.length}건 보기 (반경 200m)</summary>
                <Rows
                  rows={result.waterPlans.slice(0, 20).map((w) => [
                    w.kind,
                    `${w.name} · ${w.distance === 0 ? '부지와 겹침' : m(w.distance)}`,
                  ])}
                />
              </details>
            )}
            {canals?.loading && <p className="detail-desc" role="status">농수로제원(계측지점)을 찾는 중…</p>}
            {canals?.error && <p className="detail-desc">{canals.error}</p>}
            {canals?.data && (
              canals.data.canals.length > 0 ? (
                <details open>
                  <summary className="detail-desc">반경 1.5km 안 농수로 계측지점 {canals.data.canals.length}곳 (농수로제원 API)</summary>
                  <Rows
                    rows={canals.data.canals.slice(0, 15).map((c) => [
                      `${c.name} · ${c.distance.toFixed(0)}m`,
                      [
                        c.width ? `폭 ${c.width}m` : '',
                        c.height ? `높이 ${c.height}m` : '',
                        c.waterLevel ? `수위 ${c.waterLevel}m` : '',
                        c.address || '',
                      ].filter(Boolean).join(' · '),
                    ])}
                  />
                </details>
              ) : (
                <p className="detail-desc">반경 1.5km 안에 등록된 농수로 계측지점이 없어요.</p>
              )
            )}
            {flood?.loading && <p className="detail-desc" role="status">인근 하천 수위관측소 홍수위를 찾는 중…</p>}
            {flood?.error && <p className="detail-desc">{flood.error}</p>}
            {flood?.data && (
              flood.data.stations.length > 0 ? (
                <details open>
                  <summary className="detail-desc">인근 하천 수위관측소 홍수위 {flood.data.stations.length}곳 (홍수통제소)</summary>
                  <Rows
                    rows={flood.data.stations.slice(0, 5).map((st) => [
                      `${st.name} · ${(st.distance / 1000).toFixed(1)}km`,
                      [
                        st.pfhEl != null ? `계획홍수위 EL.${st.pfhEl}m` : st.pfh != null ? `계획홍수위 ${st.pfh}m` : '',
                        st.gdt != null ? `영점 EL.${st.gdt}m` : '',
                        st.wrnwl != null ? `주의 ${st.wrnwl}m` : '',
                        st.almwl != null ? `경계 ${st.almwl}m` : '',
                        st.srswl != null ? `심각 ${st.srswl}m` : '',
                      ].filter(Boolean).join(' · ') || st.address,
                    ])}
                  />
                </details>
              ) : (
                <p className="detail-desc">반경 15km 안에 국가·지방하천 수위관측소가 없어요.</p>
              )
            )}
            <p className="detail-desc">
              침수예상구역·침수심은{' '}
              <a href="https://www.floodmap.go.kr/" target="_blank" rel="noopener noreferrer">
                환경부 홍수위험지도 ↗
              </a>
              에서 바로 확인할 수 있어요. (소하천 측점별 계획홍수위는 관할 시·군 소하천정비종합계획 확인 필요)
            </p>
            {(() => {
              const list = agri?.data?.facilities || [];
              const sameRi = list.filter((f) => f.sameRi);
              const counts = {};
              for (const f of list) if (f.managerType === '공사' && f.manager) counts[f.manager] = (counts[f.manager] || 0) + 1;
              const office = Object.keys(counts).sort((x, y) => counts[y] - counts[x])[0];
              return (
                <>
                  {agri?.loading && <p className="detail-desc" role="status">관할 농어촌공사 지사를 찾는 중…</p>}
                  {agri?.error && <p className="detail-desc">{agri.error}</p>}
                  {agri?.data && (
                    <p className="detail-desc">
                      {office ? `관할 농어촌공사: ${office}` : `${agri.data.place.emd}에는 농어촌공사 관리 수리시설이 없어요(시·군 관리 지역일 수 있음)`}
                      {sameRi.length ? ` · 같은 리 수리시설: ${sameRi.map((f) => `${f.name} ${f.kind}(${f.managerType})`).join(', ')}` : ''}
                    </p>
                  )}
                  {list.length > 0 && (
                    <details>
                      <summary className="detail-desc">{agri.data.place.emd} 전체 농업기반시설 {list.length}곳 보기 (농어촌공사 RAWRIS)</summary>
                      <Rows
                        rows={list.slice(0, 30).map((f) => [
                          `${f.kind}${f.sameRi ? ' · 같은 리' : ''}`,
                          `${f.name}${f.role ? `(${f.role})` : ''} · ${f.managerType === '공사' ? `농어촌공사 ${f.manager}` : `${f.managerType || '관리'} ${f.manager}`}${f.phone ? ` ☎ ${f.phone}` : ''} · ${f.address.replace(`${agri.data.place.sido} ${agri.data.place.sigungu} `, '')}`,
                        ])}
                      />
                    </details>
                  )}
                </>
              );
            })()}
            <p className="detail-desc">구거는 수로가 놓인 땅(지목 '구')이에요. 소유 이름은 공개 자료에서 가려져 있어 소유 구분으로 짐작한 것이니, 정확한 용수로·배수로 여부와 관리 주체는 관할 지사(또는 시·군)에 그 구거 지번으로 확인하세요. 지도에는 파란색으로 표시돼요.</p>
          </div>

          <div className="detail-block">
            <p className="detail-desc">
              지도: <span style={{ color: SETBACK_COLORS.site }}>━ 부지</span> · <span style={{ color: SETBACK_COLORS.within }}>■ 기준 안 주택</span> · <span style={{ color: SETBACK_COLORS.outside }}>■ 그 밖</span> · <span style={{ color: SETBACK_COLORS.buildingLimit }}>┅ 주택 반경</span> · <span style={{ color: SETBACK_COLORS.ditch }}>■ 구거({result.ditchLimit}m 안)</span> · <span style={{ color: SETBACK_COLORS.river }}>■ 하천/소하천</span> · <span style={{ color: SETBACK_COLORS.plan }}>┅ 계획선/예정지</span>
              {check.roadApplies && <> · <span style={{ color: SETBACK_COLORS.roadLimit }}>┅ 도로 제한선</span></>}
              {Object.entries(ZONE_COLORS).map(([k, c]) => <span key={k}> · <span style={{ color: c }}>■ {k}</span></span>)} (브이월드 3D 제외)
            </p>
          </div>

          <NearList
            title="가까운 건물"
            items={result.buildings}
            judge={(b) => (b.distance > result.buildingLimit ? '반경 밖' : isHouseUse(uses?.get(b.id)) ? '반경 안 주택' : '반경 안')}
            describe={(b) => [b.address, b.floors ? `${b.floors}층` : ''].filter(Boolean).join(' · ')}
            use={(b) => uses?.get(b.id)}
          />
          <NearList
            title="가까운 도로"
            items={result.roads}
            judge={(r) => (!check.roadApplies ? '참고(미적용)' : r.distance <= result.roadLimit ? '기준 이내' : '기준 밖')}
            describe={(r) => (r.width ? `폭 ${r.width}m` : '')}
          />
          {building && <p className="detail-desc">가장 가까운 건물: {building.name}{uses?.get(building.id) ? ` (${uses.get(building.id)})` : ''} · {m(building.distance)}</p>}

          <div className="detail-block">
            <h3 className="detail-label">지역 계획조례 · 입법예고</h3>
            {ordLinks?.loading && <p className="detail-desc" role="status">지역 계획조례와 입법예고 유무를 확인하는 중…</p>}
            {ordLinks?.error && <p className="detail-desc">{ordLinks.error}</p>}
            {ordLinks?.data && (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  <a
                    href={ordLinks.data.ordinance.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-primary"
                    style={{ textDecoration: 'none' }}
                  >
                    {ordLinks.data.sigungu} 계획조례 ↗
                  </a>
                  <a
                    href={ordLinks.data.hasNotice ? ordLinks.data.notices[0].link : ordLinks.data.noticeListUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-primary"
                    style={{
                      textDecoration: 'none',
                      background: ordLinks.data.hasNotice ? '#c92a2a' : '#111827',
                      borderColor: ordLinks.data.hasNotice ? '#c92a2a' : '#111827',
                      color: '#fff',
                    }}
                  >
                    {ordLinks.data.hasNotice
                      ? `입법예고 있음 (${ordLinks.data.notices.length}건) ↗`
                      : '입법예고 없음 ↗'}
                  </a>
                </div>
                {ordLinks.data.hasNotice && (
                  <p className="detail-desc" style={{ marginTop: '8px', color: '#c92a2a' }}>
                    {ordLinks.data.notices[0].title}
                    {ordLinks.data.notices[0].period ? ` (${ordLinks.data.notices[0].period})` : ''}
                  </p>
                )}
              </>
            )}
          </div>

          <div className="detail-block">
            <h3 className="detail-label">조례·AI 적정성 검토</h3>
            {!review && <p className="detail-desc">재생에너지법 제27조의3(상위 기준), 해당 시·군 계획 조례(별표 포함), 그 조례의 가장 최근 입법예고에서 발전시설 기준을 찾고, 위 거리·지역 정보와 함께 이 PC의 로컬 AI가 판정 의견을 씁니다. 로컬 브릿지가 켜져 있어야 해요.</p>}
            {review?.loading && <p className="detail-desc" role="status">조례를 찾고 로컬 AI가 판정하는 중… (PC 성능에 따라 1~5분 걸려요)</p>}
            {review?.error && <p className="detail-desc">{review.error}</p>}
            {review?.data && (
              <>
                {review.data.ordinances?.map((o) => (
                  <p key={o.link} className="detail-desc">
                    <a href={o.link} target="_blank" rel="noopener noreferrer">{o.name}</a>{o.date ? ` · 시행 ${o.date}` : ''}
                  </p>
                ))}
                {review.data.laws?.map((l) => (
                  <p key={l.link} className="detail-desc">
                    상위 법령: <a href={l.link} target="_blank" rel="noopener noreferrer">{l.name} {l.article}</a>
                    {l.effective ? ` · 시행 ${l.effective.slice(0, 4)}.${l.effective.slice(4, 6)}.${l.effective.slice(6)}` : ''}
                  </p>
                ))}
                {review.data.notices?.map((n) => (
                  <p key={n.link} className="detail-desc">
                    최근 입법예고: <a href={n.link} target="_blank" rel="noopener noreferrer">{n.title}</a>{n.date ? ` · 공고 ${n.date}` : ''}
                    {n.status && <><br />{n.status}</>}
                  </p>
                ))}
                {review.data.report && <p className="detail-desc" style={{ whiteSpace: 'pre-wrap' }}>{review.data.report}</p>}
                {review.data.model && <p className="detail-desc">판정 모델: {review.data.model} (이 PC의 로컬 AI)</p>}
                {review.data.notice && <p className="detail-desc">{review.data.notice}</p>}
              </>
            )}
            <button type="button" className="btn-primary" onClick={onReview} disabled={review?.loading || !uses}>조례·AI 검토</button>
          </div>
        </>
      )}

      <IssuePanel parcels={sites.map((s) => ({ pnu: s.pnu, address: s.addr || (s.pnu === selection?.pnu ? address : '') }))} />

      <div className="detail-foot">
        <span className="detail-meta">{crs} · 미터 · 참고용</span>
        {result && <button type="button" className="btn-primary" onClick={onDxf}>DXF 다운로드</button>}
        <button type="submit" className="btn-primary" disabled={!ready || loading}>
          {loading ? '계산 중…' : '이격거리 계산'}
        </button>
      </div>
    </form>
  );
}
