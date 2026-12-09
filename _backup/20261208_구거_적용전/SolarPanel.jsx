'use client';
// 태양광 입지·이격거리 검토 패널 (여러 필지 부지, 재생에너지법 기준 체크, 관련 지역, DXF, 조례·AI 검토, 공적장부 자동발급)

import { useEffect, useMemo, useState } from 'react';
import { cadastralParcels } from './geo';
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

  // 지도 그리기: 계산 전에는 고른 필지만 빨갛게, 계산 후에는 전체
  useEffect(() => {
    if (result) onShapes?.(setbackShapes(result, uses, check));
    else onShapes?.(sites.length ? sitePreview(sites) : null);
  }, [result, uses, check, sites, onShapes]);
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
    let r;
    try {
      r = await analyzeSetback({
        pnus, key: apiKey, crs, roadLimit: Number(roadLimit), buildingLimit: Number(houseLimit), houseCount: Number(houseCount),
      });
      setResult(r);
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
        <button type="button" className="btn-primary" onClick={() => setPicking((v) => !v)} disabled={!apiKey || loading}>
          {picking ? '필지 추가 끝내기' : '필지 추가 (지도 클릭)'}
        </button>
        {picking && <p className="detail-desc" role="status">지도에서 필지를 누르면 부지에 넣고, 이미 넣은 필지를 다시 누르면 빠져요. 부지는 빨간 선으로 보여요.</p>}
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
            <h3 className="detail-label">주변 농업기반시설 (농어촌공사 RAWRIS{agri?.data ? ` · ${agri.data.place.emd}` : ''})</h3>
            {agri?.loading && <p className="detail-desc" role="status">저수지·양수장·배수장을 찾는 중…</p>}
            {agri?.error && <p className="detail-desc">{agri.error}</p>}
            {agri?.data && (agri.data.facilities.length ? (
              <Rows
                rows={agri.data.facilities.slice(0, 30).map((f) => [
                  `${f.kind}${f.sameRi ? ' · 같은 리' : ''}`,
                  `${f.name}${f.role ? `(${f.role})` : ''} · ${f.managerType === '공사' ? `농어촌공사 ${f.manager}` : `${f.managerType || '관리'} ${f.manager}`}${f.phone ? ` ☎ ${f.phone}` : ''} · ${f.address.replace(`${agri.data.place.sido} ${agri.data.place.sigungu} `, '')}`,
                ])}
              />
            ) : <p className="detail-desc">이 읍·면·동에는 등록된 저수지·양수장·배수장이 없어요.</p>)}
            <p className="detail-desc">저수지·양수장은 용수를 대는 시설이라 같은 리·인근 수로는 용수로일 가능성이 높고, 배수장이 있으면 배수로 계통이 있어요. 관리자가 '공사'면 그 지사, '시군'이면 시·군이 관리해요. 수로 하나하나의 용수·배수 구분은 공개 자료가 없어 관리 지사 확인이 필요해요.</p>
          </div>

          <div className="detail-block">
            <p className="detail-desc">
              지도: <span style={{ color: SETBACK_COLORS.site }}>━ 부지</span> · <span style={{ color: SETBACK_COLORS.within }}>■ 기준 안 주택</span> · <span style={{ color: SETBACK_COLORS.outside }}>■ 그 밖</span> · <span style={{ color: SETBACK_COLORS.buildingLimit }}>┅ 주택 반경</span>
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
