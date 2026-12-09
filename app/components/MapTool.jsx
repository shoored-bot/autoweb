'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import MapView, { metresPerPixel } from './MapView';
import RealMap from './RealMap';
import { DEFAULT_PARCEL, LAT0, LNG0, fmtCoord, fmtLatLng, fromLatLng, lotAt, toLatLng } from './city';
import { makeCadastralDxf, parcelBounds } from './cadastralDxf';
import { buildingsOnParcel, cadastralParcels, getKeys, landDetails, landRegister, parcelByPnu, parcelOutline, placeAt, searchAddress } from './geo';
import { saveMapImage } from './mapImage';
import PerfBadge from './PerfBadge';
import SolarPanel from './SolarPanel';
import SameAddressRegisters from './SameAddressRegisters';
import RegisterSheet from './RegisterSheet';
import HwpExtendPanel from './HwpExtendPanel';

const PROVIDERS = [
  { id: 'kakao', label: '카카오맵' },
  { id: 'naver', label: '네이버지도' },
  { id: 'baro', label: '바로e맵' },
  { id: 'vworld', label: '브이월드 2D' },
  { id: 'vworld3d', label: '브이월드 3D' },
];

const DEFAULT_PNU = '1114010300100310000';

// 내 위치: 컴퓨터는 GPS 가 없어 인터넷 주소로 추정한 위치(오차 수십 km)를 줄 때가 있다 (2026-12-07 이 PC: 오차 50km).
// 오차가 이보다 크면 그 위치로 가지 않고, 사용자가 저장해 둔 기본 위치로 간다
const GOOD_ACCURACY_M = 1000;
const HOME_KEY = 'ooaHomeLocation';
function loadHome() {
  try {
    const v = JSON.parse(localStorage.getItem(HOME_KEY) || 'null');
    return v && Number.isFinite(v.lat) && Number.isFinite(v.lng) ? v : null;
  } catch {
    return null;
  }
}
function saveHome(latlng) {
  try {
    localStorage.setItem(HOME_KEY, JSON.stringify({ lat: latlng.lat, lng: latlng.lng }));
    return true;
  } catch {
    return false;
  }
}

const DEFAULT_SELECTION = {
  title: '서울 중구 세종대로 110',
  jibun: '서울 중구 태평로1가 31',
  road: '서울 중구 세종대로 110',
  polygon: DEFAULT_PARCEL,
  center: [0, 0],
  latlng: { lat: LAT0, lng: LNG0 },
  pnu: DEFAULT_PNU,
};

const PROVIDER_NAMES = { kakao: '카카오맵', naver: '네이버지도', google: '구글지도', vworld: '브이월드', vworld3d: '브이월드 3D', baro: '바로e맵' };

/* ---------- links to public land services ----------
   A parcel is identified by its 19-digit PNU code:
   sido(2) sigungu(3) eupmyeondong(3) ri(2) san(1) bonbeon(4) bubeon(4).
   토지이음 (eum.go.kr) opens the land-use plan of a parcel straight from that code. */
const isPnu = (v) => typeof v === 'string' && /^\d{19}$/.test(v);

function landUseUrl(pnu) {
  const q = new URLSearchParams({
    selSido: pnu.slice(0, 2),
    selSgg: pnu.slice(2, 5),
    selUmd: pnu.slice(5, 9),
    selRi: pnu.slice(9, 11),
    landGbn: pnu.slice(11, 12),
    bobn: pnu.slice(12, 15),
    bubn: pnu.slice(15, 16),
    pnu,
    scale: '',
    isNoScr: 'script',
    chk: '0',
    mode: 'search',
    selGbn: 'umd',
  });
  return `https://www.eum.go.kr/web/ar/lu/luLandDet.jsp?${q.toString()}`;
}

// 공식 건축물대장 열람과 발급은 정부24에서 진행한다.
const BUILDING_REGISTER_URL = 'https://www.gov.kr/mw/AA020InfoCappView.do?CappBizCD=15000000098&tp_seq=01';

function jibunFromPnu(pnu) {
  const main = parseInt(pnu.slice(11, 15), 10);
  const sub = parseInt(pnu.slice(15, 19), 10);
  return `${pnu[10] === '2' ? '산 ' : ''}${main}${sub ? `-${sub}` : ''}번지`;
}

const SHEET_COLLAPSED = 232;
const NICE = [5, 10, 20, 30, 50, 100, 200, 250, 500, 1000, 2000, 5000];

/* ---------- icons ---------- */
const Icon = {
  search: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="M21 21l-4.3-4.3" />
    </svg>
  ),
  close: (
    <svg viewBox="0 0 20 20" fill="currentColor" width="14" height="14" aria-hidden="true">
      <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
    </svg>
  ),
  download: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M12 3v13M5 10l7 7 7-7M5 21h14" />
    </svg>
  ),
  open: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M7 17L17 7M9 7h8v8" />
    </svg>
  ),
  cube: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M12 2L3 7v10l9 5 9-5V7l-9-5z" />
      <path d="M3 7l9 5 9-5M12 12v10" />
    </svg>
  ),
  chevron: (
    <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M2 4L6 8L10 4" />
    </svg>
  ),
  pin: (
    <svg fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor" width="16" height="16" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 10.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1 1 15 0Z" />
    </svg>
  ),
  ruler: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.41 2.41 0 0 1 0-3.4l2.6-2.6a2.41 2.41 0 0 1 3.4 0Z" />
      <path d="m14.5 12.5 2-2M11.5 9.5l2-2M8.5 6.5l2-2M17.5 15.5l2-2" />
    </svg>
  ),
  area: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12.034 12.681a.498.498 0 0 1 .647-.647l9 3.5a.5.5 0 0 1-.033.943l-3.444 1.068a1 1 0 0 0-.66.66l-1.067 3.443a.5.5 0 0 1-.943.033z" />
      <path d="M21 11V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h6" />
    </svg>
  ),
  radius: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" />
      <path d="M12 12l6.36-6.36" />
    </svg>
  ),
  trash: (
    <svg fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor" width="16" height="16" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
    </svg>
  ),
  plus: (
    <svg fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor" width="16" height="16" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
    </svg>
  ),
  minus: (
    <svg fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor" width="16" height="16" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14" />
    </svg>
  ),
  doc: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M14 3H6v18h12V7l-4-4z" />
      <path d="M14 3v4h4M9 12h6M9 16h6" />
    </svg>
  ),
};

function downloadText(name, text) {
  const blob = new Blob([text], { type: 'application/dxf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- detail panels ---------- */
function DxfPanel({ selection, apiKey, onClose }) {
  const [mode, setMode] = useState('parcel');
  const [side, setSide] = useState('200');
  const [crs, setCrs] = useState('EPSG:5186');
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');
  const ready = isPnu(selection?.pnu) && Boolean(apiKey);

  async function onDownload(event) {
    event.preventDefault();
    if (!ready || loading) return;
    setLoading(true);
    setStatus('');
    try {
      const selected = await cadastralParcels({ attrFilter: `pnu:=:${selection.pnu}` }, apiKey, crs);
      const bounds = parcelBounds(selected);
      if (!bounds) throw new Error('선택한 필지의 경계를 찾지 못했어요.');

      let features = selected;
      let range;
      if (mode === 'box') {
        const x = (bounds[0] + bounds[2]) / 2;
        const y = (bounds[1] + bounds[3]) / 2;
        const halfSide = Number(side) / 2;
        range = [x - halfSide, y - halfSide, x + halfSide, y + halfSide];
        features = await cadastralParcels({ geomFilter: `BOX(${range.join(',')})` }, apiKey, crs);
      }
      const text = makeCadastralDxf(features, range);
      downloadText(`cadastral-${selection.pnu}-${crs.replace(':', '')}${range ? `-${side}x${side}m` : ''}.dxf`, text);
      setStatus(`지적도 DXF를 내려받았어요. 필지 ${features.length}건.`);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <form className="detail" onSubmit={onDownload}>
      <div className="detail-head">
        <button type="button" className="icon-close" aria-label="닫기" onClick={onClose}>{Icon.close}</button>
        <div className="detail-title">지적도 다운로드</div>
        <p className="detail-desc">브이월드 연속지적도 경계를 DXF로 저장합니다.</p>
      </div>
      <div className="detail-block dxf-range">
        <label>
          다운로드 범위
          <select value={mode} onChange={(event) => setMode(event.target.value)} disabled={loading}>
            <option value="parcel">선택한 필지만</option>
            <option value="box">주변 정사각형 범위</option>
          </select>
        </label>
        {mode === 'box' && (
          <>
            <label className="dxf-side">
              한 변 길이 (m)
              <input type="number" min="10" max="2000" step="1" required value={side} onChange={(event) => setSide(event.target.value)} disabled={loading} />
            </label>
            <p className="detail-desc">선택한 필지의 중심을 기준으로, 범위에 걸치는 필지의 전체 경계를 저장합니다.</p>
          </>
        )}
        <label className="dxf-side">
          좌표계
          <select value={crs} onChange={(event) => setCrs(event.target.value)} disabled={loading}>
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
      <div className="detail-foot">
        <span className="detail-meta">DXF · {crs} · 미터</span>
        <button type="submit" className="btn-primary" disabled={!ready || loading}>
          {loading ? '지적도 불러오는 중…' : 'DXF 다운로드'}
        </button>
      </div>
    </form>
  );
}
const TOPOGRAPHIC_MAP_URL = 'https://map.ngii.go.kr/ms/map/NlipMap.do?tabGb=total';

function TopographicPanel({ selection, apiKey, onClose }) {
  const [result, setResult] = useState(null);
  const [message, setMessage] = useState('');
  const pnu = selection.pnu;
  const ready = isPnu(pnu) && Boolean(apiKey);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    async function load() {
      try {
        const parcels = await cadastralParcels({ attrFilter: `pnu:=:${pnu}` }, apiKey, 'EPSG:5179');
        if (controller.signal.aborted) return;
        const bounds = parcelBounds(parcels);
        if (!bounds) throw new Error();
        const [minX, minY, maxX, maxY] = bounds;
        const query = new URLSearchParams({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 });
        const response = await fetch(`/api/topographic-sheets?${query}`, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!controller.signal.aborted) setResult(data);
      } catch {
        if (!controller.signal.aborted) setResult({ error: true });
      }
    }
    load();
    return () => controller.abort();
  }, [pnu, apiKey, ready]);

  function openMap(keyword) {
    const copy = keyword ? navigator.clipboard?.writeText(keyword) : null;
    window.open(TOPOGRAPHIC_MAP_URL, '_blank', 'noopener,noreferrer');
    if (copy) {
      copy.then(() => setMessage(`${keyword} 복사 완료. 국토정보맵 검색창에 붙여넣으세요.`))
        .catch(() => setMessage(`국토정보맵 검색창에 ${keyword}을 입력해 주세요.`));
    } else if (keyword) {
      setMessage(`국토정보맵 검색창에 ${keyword}을 입력해 주세요.`);
    }
  }

  return (
    <div className="detail">
      <div className="detail-head">
        <button type="button" className="icon-close" aria-label="닫기" onClick={onClose}>{Icon.close}</button>
        <div className="detail-title">수치지형도</div>
        <p className="detail-desc">선택한 필지 중심의 국토지리정보원 DXF 도엽입니다.</p>
      </div>
      <div className="detail-block">
        {!ready && <p className="detail-desc">도엽을 찾으려면 실제 필지를 선택하고 브이월드 연결을 확인해 주세요.</p>}
        {ready && !result && <p className="detail-desc" role="status">도엽 목록을 불러오는 중…</p>}
        {result?.error && <p className="detail-desc">도엽 목록을 불러오지 못했어요. 국토정보맵에서 주소로 검색할 수 있습니다.</p>}
        {result?.rows?.length === 0 && <p className="detail-desc">이 위치에서 조회된 DXF 도엽이 없어요.</p>}
        {result?.rows?.length > 0 && (
          <dl className="land-table">
            {result.rows.map((sheet) => (
              <div className="land-row" key={`${sheet.number}-${sheet.scale}-${sheet.year}`}>
                <dt>{sheet.number}<br />{sheet.name} · 1:{Number(sheet.scale).toLocaleString('ko-KR')}{sheet.year ? ` · ${sheet.year}년` : ''}</dt>
                <dd><button type="button" className="btn-primary" aria-label={`${sheet.number} 복사하고 열기`} onClick={() => openMap(sheet.number)}>복사하고 열기 ↗</button></dd>
              </div>
            ))}
          </dl>
        )}
        {message && <p className="detail-desc" role="status">{message}</p>}
      </div>
      <div className="detail-foot">
        <span className="detail-meta">원본 DXF 다운로드는 국토정보맵 로그인 후 가능</span>
        <button type="button" className="btn-primary" onClick={() => openMap(selection.road || (pnu && selection.jibun))}>주소로 검색 ↗</button>
      </div>
    </div>
  );
}

function BuildingPanel({ pnu, apiKey, onClose }) {
  const [section, setSection] = useState('title');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState(null);
  const valid = isPnu(pnu);
  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ pnu, section, page });
    fetch('/api/building-register?' + query, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error('건축물대장 조회 실패');
        return response.json();
      })
      .then((data) => setResult({ section, page, data }))
      .catch(() => {
        if (!controller.signal.aborted) setResult({ section, page, error: true });
      });
    return () => controller.abort();
  }, [pnu, valid, section, page]);

  const current = result?.section === section && result?.page === page ? result : null;
  const area = (value) => value == null ? null : Number(value).toLocaleString('ko-KR') + ' ㎡';
  const date = (value) => /^\d{8}$/.test(String(value))
    ? String(value).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') : value;
  return (
    <div className="detail">
      <div className="detail-head">
        <button type="button" className="icon-close" aria-label="닫기" onClick={onClose}>{Icon.close}</button>
        <div className="detail-title">건축물대장</div>
        <p className="detail-desc">국토교통부 건축HUB 공개 데이터</p>
        <a href={BUILDING_REGISTER_URL} target="_blank" rel="noreferrer">정부24에서 공식 대장 열람·발급 ↗</a>
        {valid && <RegisterSheet pnu={pnu} />}
      </div>
      {valid && <div className="detail-block">
        <div className="seg" role="group" aria-label="건축물대장 조회 항목">
          {[['title', '표제부'], ['floor', '층별개요'], ['unit', '전유부']].map(([id, label]) => (
            <button key={id} type="button" aria-pressed={section === id} onClick={() => { setSection(id); setPage(1); }}>{label}</button>
          ))}
        </div>
        {!current && <p className="detail-desc" role="status">불러오는 중…</p>}
        {current?.error && <p className="detail-desc" role="status">건축물대장을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.</p>}
        {current?.data?.total === 0 && <p className="detail-desc" role="status">선택한 지번에 조회된 기록이 없어요.</p>}
        {current?.data?.rows.map((row, index) => {
          const fields = section === 'title' ? [
            ['대장 종류', row.regstrKindCdNm], ['도로명주소', row.newPlatPlc], ['주용도', row.mainPurpsCdNm],
            ['구조', row.strctCdNm], ['건축면적', area(row.archArea)], ['연면적', area(row.totArea)],
            ['지상층수', row.grndFlrCnt], ['지하층수', row.ugrndFlrCnt], ['사용승인일', date(row.useAprDay)],
          ] : section === 'floor' ? [
            ['층 구분', row.flrGbCdNm], ['용도', row.mainPurpsCdNm], ['구조', row.strctCdNm], ['면적', area(row.area)],
          ] : [['층 구분', row.flrGbCdNm], ['층 번호', row.flrNo]];
          const name = [row.bldNm, row.dongNm, row.flrNoNm, row.hoNm].map((value) => value?.trim()).filter(Boolean).join(' · ');
          return (
            <div className="detail-block" key={index}>
              <strong>{name || '건축물 정보'}</strong>
              <dl className="land-table">
                {fields.map(([label, value]) => <div className="land-row" key={label}><dt>{label}</dt><dd>{String(value ?? '').trim() || '—'}</dd></div>)}
              </dl>
            </div>
          );
        })}
        {current?.data?.total > current?.data?.pageSize && <div className="seg" aria-label="조회 결과 페이지">
          <button type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>이전</button>
          <span>{page} / {Math.ceil(current.data.total / current.data.pageSize)}</span>
          <button type="button" disabled={page * current.data.pageSize >= current.data.total} onClick={() => setPage(page + 1)}>다음</button>
        </div>}
      </div>}
      {valid && <SameAddressRegisters pnu={pnu} apiKey={apiKey} />}
      {!valid && <p className="detail-desc">필지 고유번호가 있는 주소를 선택해 주세요.</p>}
    </div>
  );
}

function LandPanel({ land, onClose }) {
  const won = (n) => `${n.toLocaleString('ko-KR')}원`;
  const rows = land?.data
    ? [
        ['대장 구분', land.data.kind],
        ['소재지', land.data.address],
        ['지목', land.data.category],
        ['축척', land.data.scale],
        ['면적', land.data.area != null ? `${land.data.area.toLocaleString('ko-KR')} ㎡` : '-'],
        ['소유 구분', land.data.owner],
        ['공유인 수', land.data.owners],
        [
          '개별공시지가',
          land.data.price != null ? `${won(land.data.price)}/㎡${land.data.priceYear ? ` (${land.data.priceYear}년)` : ''}` : '-',
        ],
        [
          '공시지가 × 면적',
          land.data.price != null && land.data.area != null ? `약 ${won(Math.round(land.data.price * land.data.area))}` : '-',
        ],
        ['데이터 기준일', land.data.updated],
      ]
    : [];
  return (
    <div className="detail">
      <div className="detail-head">
        <button type="button" className="icon-close" aria-label="닫기" onClick={onClose}>
          {Icon.close}
        </button>
        <div className="detail-title">토지대장</div>
        <p className="detail-desc">브이월드 공개 데이터로 본 토지(임야)대장 요약입니다. 소유자 이름은 나오지 않아요.</p>
      </div>
      <div className="detail-block">
        {land?.loading && <p className="detail-desc">불러오는 중…</p>}
        {land?.error && <p className="detail-desc">{land.error}</p>}
        {land?.data && (
          <dl className="land-table">
            {rows.map(([k, v]) => (
              <div key={k} className="land-row">
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <div className="detail-foot">
        <span className="detail-meta">참고용 · 공식 서류는 정부24에서 발급</span>
      </div>
    </div>
  );
}

function LandRecords({ title, records, columns, values, note }) {
  return (
    <div className="detail-block">
      <h3 className="detail-label">{title}</h3>
      {note && <p className="detail-desc">{note}</p>}
      {!records && <p className="detail-desc" role="status">불러오는 중…</p>}
      {records?.error && <p className="detail-desc">자료를 불러오지 못했어요.</p>}
      {records?.rows?.length === 0 && <p className="detail-desc">조회된 자료가 없어요.</p>}
      {records?.rows?.length > 0 && (
        <>
          <div className="land-record-scroll">
            <table className="land-record-table" aria-label={title}>
              <thead><tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
              <tbody>
                {records.rows.map((row, index) => (
                  <tr key={index}>{values(row).map((value, column) => <td key={columns[column]}>{value || '-'}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
          {records.total > records.rows.length && (
            <p className="detail-desc">전체 {records.total.toLocaleString('ko-KR')}건 중 {records.rows.length}건 표시</p>
          )}
        </>
      )}
    </div>
  );
}

function PropertyPanel({ pnu, apiKey, onClose, onOpenOfficial }) {
  const [details, setDetails] = useState(null);
  const [ownershipHistory, setOwnershipHistory] = useState(null);
  const [land, setLand] = useState(null);
  const [buildingData, setBuildingData] = useState(null);

  useEffect(() => {
    if (!pnu || !apiKey) return;
    let cancelled = false;
    landRegister(pnu, apiKey).then((data) => {
      if (!cancelled) setLand(data);
    });
    fetch(`/api/ownership-history?pnu=${encodeURIComponent(pnu)}`)
      .then((response) => {
        if (!response.ok) throw new Error('Ownership history unavailable');
        return response.json();
      })
      .then((data) => { if (!cancelled) setOwnershipHistory(data); })
      .catch(() => { if (!cancelled) setOwnershipHistory({ error: true }); });
    landDetails(pnu, apiKey).then((data) => {
      if (!cancelled) setDetails(data);
    });
    buildingsOnParcel(pnu, apiKey).then((data) => {
      if (!cancelled) setBuildingData(data);
    });
    return () => { cancelled = true; };
  }, [pnu, apiKey]);

  const price = land?.price != null ? `${land.price.toLocaleString('ko-KR')}원/㎡` : '공시지가 자료 없음';
  return (
    <div className="detail">
      <div className="detail-head">
        <button type="button" className="icon-close" aria-label="닫기" onClick={onClose}>{Icon.close}</button>
        <div className="detail-title">부동산 종합정보</div>
        <p className="detail-desc">선택한 필지의 브이월드 공개 자료입니다.</p>
      </div>
      {!pnu || !apiKey ? (
        <div className="detail-block"><p className="detail-desc">조회하려면 실제 필지를 선택하고 브이월드 인증키를 설정해 주세요.</p></div>
      ) : (
        <>
          <div className="detail-block">
            <h3 className="detail-label">토지</h3>
            {!land && <p className="detail-desc" role="status">토지 정보를 불러오는 중…</p>}
            {land?.error && <p className="detail-desc">{land.error}</p>}
            {land && !land.error && (
              <dl className="land-table">
                <div className="land-row"><dt>소재지</dt><dd>{land.address}</dd></div>
                <div className="land-row"><dt>지목</dt><dd>{land.category}</dd></div>
                <div className="land-row"><dt>축척</dt><dd>{land.scale}</dd></div>
                <div className="land-row"><dt>면적</dt><dd>{land.area == null ? '-' : `${land.area.toLocaleString('ko-KR')} ㎡`}</dd></div>
              </dl>
            )}
          </div>
          <LandRecords
            title="소유자정보"
            records={details?.ownership}
            columns={['소유구분', '소유자', '변동일자', '변동사유']}
            values={(row) => [row.posesnSeCodeNm, '***', row.ownshipChgDe, row.ownshipChgCauseCodeNm]}
            note="브이월드의 현재 소유정보입니다."
          />
          <LandRecords
            title="소유권변동연혁"
            records={ownershipHistory}
            columns={['소유구분', '소유자', '변동일자', '변동사유']}
            values={(row) => [row.category, '***', row.date, row.reason]}
            note="출처: K-GeoP 스마트국토정보"
          />
          <LandRecords
            title="토지이동연혁"
            records={details?.moves}
            columns={['지목', '면적(㎡)', '이동일자', '이동사유']}
            values={(row) => [
              row.lndcgrCodeNm,
              row.lndpclAr == null || row.lndpclAr === '' ? '-' : Number(row.lndpclAr).toLocaleString('ko-KR'),
              row.ladMvmnDe,
              row.ladMvmnPrvonshCodeNm,
            ]}
          />
          <LandRecords
            title="대지권등록부"
            records={details?.rights}
            columns={['건물', '동·호', '대지권 비율', '등록 구분']}
            values={(row) => [
              row.buldNm,
              [row.buldDongNm, row.buldHoNm || row.buldRoomNm].filter(Boolean).join(' '),
              row.ldaQotaRate,
              row.clsSeCodeNm,
            ]}
          />
          <div className="detail-block">
            <h3 className="detail-label">건물</h3>
            {!buildingData && <p className="detail-desc" role="status">건물 정보를 불러오는 중…</p>}
            {buildingData?.error && <p className="detail-desc">{buildingData.error}</p>}
            {buildingData?.buildings?.length === 0 && <p className="detail-desc">이 필지에 연결된 공개 건물 정보가 없어요.</p>}
            {buildingData?.buildings?.length > 0 && (
              <>
                <dl className="land-table">
                  {buildingData.buildings.map((building) => (
                    <div className="land-row" key={building.id}>
                      <dt>{building.name}</dt>
                      <dd>{[building.address, building.floors && `지상 ${building.floors}층`].filter(Boolean).join(' · ') || '-'}</dd>
                    </div>
                  ))}
                </dl>
                {buildingData.total > buildingData.buildings.length && (
                  <p className="detail-desc">전체 {buildingData.total}건 중 {buildingData.buildings.length}건 표시</p>
                )}
              </>
            )}
          </div>
          <div className="detail-block">
            <h3 className="detail-label">가격</h3>
            {!land && <p className="detail-desc" role="status">공시지가를 불러오는 중…</p>}
            {land?.error && <p className="detail-desc">공시지가를 확인하지 못했어요.</p>}
            {land && !land.error && (
              <dl className="land-table">
                <div className="land-row"><dt>개별공시지가</dt><dd>{price}{land.priceYear ? ` (${land.priceYear}년)` : ''}</dd></div>
              </dl>
            )}
          </div>
        </>
      )}
      <div className="detail-foot">
        <button type="button" className="btn-primary" onClick={onOpenOfficial}>K-GeoP에서 열기 ↗</button>
      </div>
    </div>
  );
}

const RADII = [
  { m: 100, area: '약 0.03 km²', price: '무료', free: true },
  { m: 300, area: '약 0.28 km²', price: '유료' },
  { m: 500, area: '약 0.79 km²', price: '유료' },
  { m: 1000, area: '약 3.14 km²', price: '유료' },
];

function TerrainPanel({ onClose, onCreate }) {
  const [style, setStyle] = useState('smooth');
  const [radius, setRadius] = useState(100);
  return (
    <div className="detail">
      <div className="detail-head">
        <button type="button" className="icon-close" aria-label="닫기" onClick={onClose}>
          {Icon.close}
        </button>
        <div className="detail-title">3D 지형 생성</div>
        <p className="detail-desc">
          <strong>곡면형 (.3dm + .skp + .glb + .rvt)</strong>이 기본으로 포함됩니다.
        </p>
      </div>
      <div className="detail-block">
        <div className="label-bar">스타일</div>
        <div className="choice-grid">
          <button type="button" className={`choice${style === 'smooth' ? ' on' : ''}`} aria-pressed={style === 'smooth'} onClick={() => setStyle('smooth')}>
            <span className="choice-title">곡면형</span>
            <span className="choice-sub">이어진 하나의 면</span>
          </button>
          <button type="button" className={`choice${style === 'stepped' ? ' on' : ''}`} aria-pressed={style === 'stepped'} onClick={() => setStyle('stepped')}>
            <span className="choice-title">곡면 + 계단</span>
            <span className="choice-sub">등고선 간격의 계단 판 추가</span>
          </button>
        </div>
      </div>
      <div className="detail-block">
        <div className="label-bar">범위 (반지름)</div>
        <div className="radius-list" role="radiogroup" aria-label="범위">
          {RADII.map((r) => (
            <button
              key={r.m}
              type="button"
              role="radio"
              aria-checked={radius === r.m}
              className={`radius${radius === r.m ? ' on' : ''}`}
              onClick={() => setRadius(r.m)}
            >
              <span className="radio" />
              <span className="radius-m">{r.m >= 1000 ? `${r.m / 1000}km` : `${r.m}m`}</span>
              <span className="radius-area">{r.area}</span>
              <span className={`radius-price${r.free ? ' free' : ''}`}>{r.price}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="detail-block">
        <button type="button" className="btn-primary btn-block" onClick={() => onCreate(style, radius)}>
          3D 지형 생성
        </button>
      </div>
    </div>
  );
}

/* ---------- the page ---------- */
export default function MapTool() {
  const [view, setView] = useState({ cx: 0, cy: 0, level: 3 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [provider, setProvider] = useState('kakao');
  const [providerOpen, setProviderOpen] = useState(false);
  const [layers, setLayers] = useState({ base: 'normal', terrain: false, cadastral: false, roadview: false });
  const [selection, setSelection] = useState(DEFAULT_SELECTION);
  const [active, setActive] = useState(null);
  const [query, setQuery] = useState('');
  const [measure, setMeasure] = useState({ mode: null, paths: [] });
  // 실제 지도의 측정 점은 위경도라서 예시 지도(measure)와 따로 둔다
  const [realMeasure, setRealMeasure] = useState({ mode: null, paths: [] });
  const measureTap = useRef(0);
  const [hover, setHover] = useState(null);
  const [toast, setToast] = useState(null);
  const [isMobile, setIsMobile] = useState(false);
  const [sheetH, setSheetH] = useState(SHEET_COLLAPSED);
  const [sheetDragging, setSheetDragging] = useState(false);
  const [keys, setKeys] = useState({ kakao: '', naver: '', google: '', vworld: '', baro: '' });
  const [realCenter, setRealCenter] = useState({ lat: LAT0, lng: LNG0 }); // where the real map is told to go
  const [realView, setRealView] = useState({ lat: LAT0, lng: LNG0 }); // where the real map is now
  const [outline, setOutline] = useState(null);
  const [searching, setSearching] = useState(false);
  const [land, setLand] = useState(null); // 토지대장: { pnu, loading } | { pnu, data } | { pnu, error }
  const [setback, setSetback] = useState(null); // 태양광 이격거리 검토 결과를 지도에 그릴 도형
  const sitePick = useRef(null); // 태양광 패널의 [필지 추가] 중이면 지도 클릭을 그쪽으로 보낸다

  // map service keys from map-keys.js (or build-time settings)
  useEffect(() => {
    const loadedKeys = getKeys();
    setKeys(loadedKeys);
    if (loadedKeys.vworld && window.location.hostname.endsWith('.trycloudflare.com')) setProvider('vworld3d');
  }, []);
  const realKey = keys[provider === 'vworld3d' ? 'vworld' : provider];
  const useReal = Boolean(realKey);
  const curMeasure = useReal ? realMeasure : measure;
  const setCurMeasure = useReal ? setRealMeasure : setMeasure;

  // parcel outline from VWorld's cadastral data, when a VWorld key is set
  useEffect(() => {
    let cancelled = false;
    setOutline(null);
    if (useReal && keys.vworld && selection?.pnu) {
      parcelOutline(selection.pnu, keys.vworld).then((ring) => !cancelled && setOutline(ring));
    }
    return () => {
      cancelled = true;
    };
  }, [useReal, keys.vworld, selection]);

  // pick a real place (from search or a click on the real map)
  const applyPlace = (place, recenter) => {
    setSelection({
      title: place.title,
      jibun: place.jibun || '',
      road: place.road || '',
      latlng: { lat: place.lat, lng: place.lng },
      center: fromLatLng(place.lat, place.lng),
      polygon: null,
      pnu: place.pnu || null,
    });
    if (recenter) {
      const nextCenter = { lat: place.lat, lng: place.lng };
      setRealCenter(nextCenter);
      setRealView(nextCenter);
      const [x, y] = fromLatLng(place.lat, place.lng);
      setView((v) => ({ ...v, cx: x, cy: y }));
    }
    // 건축물대장·토지대장·부동산 종합정보는 열어 둔 채 새 주소의 정보로 바로 바꿔 보여준다
    setActive((a) => (['building', 'land', 'property'].includes(a) ? a : null));
  };

  const addressRequest = useRef(0);
  const onRealClick = async (p) => {
    if (realMeasure.mode) {
      const now = Date.now();
      const quickSecondTap = now - measureTap.current < 350;
      measureTap.current = now;
      if (quickSecondTap) {
        setRealMeasure((m) => ({ mode: null, paths: m.paths.filter((q) => q.pts.length > 1) }));
        return;
      }
      setRealMeasure((m) => {
        const paths = [...m.paths];
        const last = paths[paths.length - 1];
        const nextPts = [...last.pts, p];
        paths[paths.length - 1] = { ...last, pts: nextPts };
        // 반경 검토는 첫 클릭(기준점)을 유지한 채 끝점을 누를 때마다 같은 기준점에서 반경을 연속 추가 (더블클릭 시 종료)
        if (m.mode === 'radius' && nextPts.length >= 2) {
          return { ...m, paths: [...paths, { type: 'radius', pts: [nextPts[0]] }] };
        }
        return { ...m, paths };
      });
      return;
    }
    if (sitePick.current) {
      sitePick.current(p);
      return;
    }
    const request = ++addressRequest.current;
    try {
      const place = provider === 'vworld3d'
        ? await placeAt(p.lat, p.lng, { vworld: keys.vworld })
        : await placeAt(p.lat, p.lng, keys);
      if (request !== addressRequest.current) return;
      if (place) applyPlace(place, false);
      else showToast('이 위치의 주소를 찾지 못했어요.');
    } catch {
      if (request === addressRequest.current) showToast('주소를 불러오지 못했어요.');
    }
  };
  const sheetDrag = useRef(null);
  const toastTimer = useRef(null);
  const providerRef = useRef(null);

  const showToast = useCallback((text) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2600);
  }, []);

  // 지금 화면을 PNG 그림으로 저장 (배경은 공공 배경지도로 다시 그림)
  const savingImage = useRef(false);
  const saveImage = async () => {
    if (!useReal) {
      showToast('지도 저장은 실제 지도에서만 됩니다.');
      return;
    }
    if (savingImage.current) return;
    savingImage.current = true;
    showToast('지도 그림을 만드는 중이에요…');
    try {
      const wrap = document.querySelector('.map-wrap');
      const result = await saveMapImage({
        provider,
        base: layers.base,
        center: realView,
        level: view.level,
        width: wrap.clientWidth,
        height: wrap.clientHeight,
        outline,
        marker: selection?.latlng || null,
        measure: realMeasure,
        title: selection?.jibun || selection?.title || '',
        keys,
      });
      showToast(result.substituted
        ? `${PROVIDER_NAMES[provider]} 그림은 저장할 수 없어 ${result.source} 배경으로 저장했어요.`
        : '지도를 PNG 그림으로 저장했어요.');
    } catch {
      showToast('지도 그림을 만들지 못했어요. 잠시 후 다시 시도해 주세요.');
    } finally {
      savingImage.current = false;
    }
  };

  // 휴대폰: 글로 읽는 메뉴(건축물대장·토지대장·부동산 종합정보)만 아래 패널을 크게 펼친다.
  // 지적도·3D·수치지형도·태양광 검토는 지도를 봐야 하므로 펼치지 않는다 (2026-12-07: 전부 펼쳐 지도가 가려졌음)
  useEffect(() => {
    if (isMobile && ['building', 'land', 'property'].includes(active)) setSheetH(Math.max(SHEET_COLLAPSED, window.innerHeight - 52 - 24));
  }, [active, isMobile]);

  // phone vs. computer
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767.98px)');
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  // keep the map buttons above the phone sheet
  useEffect(() => {
    const bottom = Math.min(sheetH, Math.max(SHEET_COLLAPSED, window.innerHeight * 0.45)) + 16;
    document.documentElement.style.setProperty('--sheet-overlay-bottom', `${bottom}px`);
  }, [sheetH]);

  // close pop-ups on outside click / Escape
  useEffect(() => {
    const onDown = (e) => {
      if (providerRef.current && !providerRef.current.contains(e.target)) setProviderOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setProviderOpen(false);
        setMeasure((m) => (m.mode ? { ...m, mode: null } : m));
        setRealMeasure((m) => (m.mode ? { mode: null, paths: m.paths.filter((p) => p.pts.length > 1) } : m));
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const toggleLayer = (key) => setLayers((l) => ({ ...l, [key]: !l[key] }));

  const startMeasure = (type) => {
    if (useReal && provider === 'vworld3d') {
      showToast('3D 지도에서는 측정할 수 없어요. 2D 지도에서 해 주세요.');
      return;
    }
    setCurMeasure((m) => {
      if (m.mode === type) {
        return { mode: null, paths: m.paths.filter((p) => p.pts.length > 1) };
      }
      return { mode: type, paths: [...m.paths.filter((p) => p.pts.length > 1), { type, pts: [] }] };
    });
  };

  const endMeasure = () => setMeasure((m) => ({ mode: null, paths: m.paths.filter((p) => p.pts.length > 1) }));
  // 실제 지도 측정 글자 상자의 X: 그 측정 하나만 지운다. 그리는 중인 측정을 지우면 측정 모드도 끝낸다
  const removeRealMeasure = (i) => setRealMeasure((m) => ({
    mode: m.mode && i === m.paths.length - 1 ? null : m.mode,
    paths: m.paths.filter((_, j) => j !== i),
  }));

  const onMapClick = (pt, city) => {
    if (measure.mode) {
      setMeasure((m) => {
        const paths = [...m.paths];
        const last = paths[paths.length - 1];
        paths[paths.length - 1] = { ...last, pts: [...last.pts, pt] };
        return { ...m, paths };
      });
      return;
    }
    const lot = lotAt(city, pt[0], pt[1]);
    if (!lot) return;
    const insideDefault = Math.abs(pt[0]) < 74 && Math.abs(pt[1]) < 47;
    if (insideDefault) {
      setSelection(DEFAULT_SELECTION);
      return;
    }
    const c = [(lot.x0 + lot.x1) / 2, (lot.y0 + lot.y1) / 2];
    const no = Math.abs(Math.round(c[0] * 7 + c[1] * 13)) % 900 + 1;
    setSelection({
      title: '지도에서 선택한 필지',
      jibun: `예시 필지 ${no}-${(no % 17) + 1}`,
      polygon: [
        [lot.x0, lot.y0],
        [lot.x1, lot.y0],
        [lot.x1, lot.y1],
        [lot.x0, lot.y1],
      ],
      center: c,
      latlng: toLatLng(c[0], c[1]),
      pnu: null,
    });
  };

  const selectPnu = async (pnu) => {
    if (pnu === DEFAULT_PNU) {
      setSelection(DEFAULT_SELECTION);
    } else {
      setSelection({ ...DEFAULT_SELECTION, title: `필지 ${pnu}`, jibun: jibunFromPnu(pnu), road: '', pnu });
      // with a VWorld key, go to where this parcel really is
      const vworldKey = getKeys().vworld;
      if (vworldKey) {
        const place = await parcelByPnu(pnu, vworldKey);
        if (place) {
          applyPlace({ ...place, pnu }, true);
          return;
        }
        showToast('이 필지번호의 위치를 찾지 못했어요. 번호를 다시 확인해 주세요.');
      }
    }
    setView((v) => ({ ...v, cx: 0, cy: 0 }));
    setActive(null);
  };

  const onSearch = async (e) => {
    e.preventDefault();
    const text = query.trim();
    if (!text || searching) return;
    const request = ++addressRequest.current;
    const q = text.replace(/[\s-]/g, '');
    if (isPnu(q)) {
      selectPnu(q);
      return;
    }
    // real address search: Kakao first (it also gives the parcel number), then Naver, then Google, then VWorld
    if (keys.kakao || keys.naver || keys.google || keys.vworld) {
      setSearching(true);
      try {
        const searchKeys = keys.vworld && window.location.hostname.endsWith('.trycloudflare.com')
          ? { vworld: keys.vworld }
          : keys;
        const place = await searchAddress(text, searchKeys);
        if (request !== addressRequest.current) return;
        if (place && !place.error) {
          applyPlace(place, true);
          if (!useReal) showToast(`${PROVIDER_NAMES[provider]} 키가 없어 지도는 예시로 보여요. 주소와 필지번호는 실제 검색 결과입니다.`);
        } else {
          showToast('주소를 찾지 못했어요. 도로명이나 지번을 다시 확인해 주세요.');
        }
      } catch {
        showToast('주소 검색 서비스에 연결하지 못했어요. 키와 등록한 사이트 주소를 확인해 주세요.');
      } finally {
        setSearching(false);
      }
      return;
    }
    setSelection({ ...DEFAULT_SELECTION, title: text, jibun: '검색 결과 (예시 위치)', road: '', pnu: null });
    setView((v) => ({ ...v, cx: 0, cy: 0 }));
    setActive(null);
    showToast('실제 주소 검색은 지도 서비스 키(map-keys.js)를 넣으면 켜집니다. 지금은 예시 위치예요.');
  };

  // open the parcel given in the address (?pnu=...), like the original
  useEffect(() => {
    const pnu = new URLSearchParams(window.location.search).get('pnu');
    if (isPnu(pnu) && pnu !== DEFAULT_PNU) selectPnu(pnu);
    // 주소(?pnu=)가 없으면 서울시청 대신 지금 내 위치(또는 저장한 기본 위치)에서 시작 (2026-12-07)
    else goMyLocation(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // keep ?pnu= in the address in step with the selected parcel
  useEffect(() => {
    const url = new URL(window.location.href);
    if (selection?.pnu) url.searchParams.set('pnu', selection.pnu);
    else url.searchParams.delete('pnu');
    window.history.replaceState(null, '', url.toString());
  }, [selection]);

  // 내 위치로 가기. startup: 페이지를 처음 열 때
  const goMyLocation = (startup) => {
    const home = loadHome();
    const arrive = (latlng) => {
      setRealCenter(latlng);
      // 지도는 옮겼는데 왼쪽 칸에 서울시청 필지가 남아 있으면 헷갈리므로 비운다
      if (startup) setSelection((s) => (s?.pnu === DEFAULT_PNU ? null : s));
    };
    const goHome = (why) => {
      if (!home) return false;
      arrive(home);
      showToast(`${why} 저장해 둔 기본 위치로 갔어요.`);
      return true;
    };
    if (!navigator.geolocation) {
      goHome('이 브라우저는 위치를 알려 주지 않아');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude: lat, longitude: lng, accuracy } = pos.coords;
        if (accuracy > GOOD_ACCURACY_M) {
          const km = Math.round(accuracy / 1000);
          if (!goHome(`이 기기가 알려 준 위치는 오차가 약 ${km}km라`)) {
            showToast(`이 기기가 알려 준 위치는 오차가 약 ${km}km라 이동하지 않았어요. 주소를 검색해 고른 뒤 주소 칸의 [기본 위치로 저장]을 누르면 다음부터 거기로 가요.`);
          }
          return;
        }
        arrive({ lat, lng });
      },
      () => {
        if (!goHome('현재 위치를 가져오지 못해')) {
          showToast(startup
            ? '현재 위치를 가져오지 못해 서울시청에서 시작해요. 브라우저의 위치 권한을 [허용]으로 바꿔 주세요.'
            : '현재 위치를 가져오지 못했어요. 브라우저 위치 권한을 확인해 주세요.');
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: startup ? 300000 : 0 },
    );
  };

  const clearSelection = () => {
    setSelection(null);
    setActive(null);
  };

  const onAction = (id) => {
    if (id === 'landuse') {
      if (!isPnu(selection?.pnu)) {
        showToast('이 필지는 예시라 필지 고유번호(PNU)가 없어요. 검색창에 19자리 PNU를 넣으면 토지이음으로 연결됩니다.');
        return;
      }
      window.open(landUseUrl(selection.pnu), '_blank', 'noopener,noreferrer');
      return;
    }
    if (id === 'kgeop') {
      const address = selection?.pnu && selection.jibun;
      const copy = address ? navigator.clipboard?.writeText(address) : null;
      window.open('https://kgeop.go.kr/info/infoMap.do?initMode=L', '_blank', 'noopener,noreferrer');
      if (copy) {
        copy.then(() => showToast('지번을 복사했어요. K-GeoP 검색창에 붙여넣으세요.'))
          .catch(() => showToast('K-GeoP 검색창에 선택한 지번을 입력해 주세요.'));
      } else {
        showToast('K-GeoP 검색창에 지번을 입력해 주세요.');
      }
      return;
    }
    if (id === 'land') {
      if (!isPnu(selection?.pnu)) {
        showToast('이 필지는 예시라 필지 고유번호(PNU)가 없어요. 실제 주소나 19자리 PNU로 검색해 주세요.');
        return;
      }
      if (!keys.vworld) {
        showToast('토지대장은 브이월드 키가 있어야 보여요. map-keys.js에 브이월드 인증키를 넣어 주세요.');
        return;
      }
      if (active === 'land') {
        setActive(null);
        return;
      }
      const pnu = selection.pnu;
      setActive('land');
      setLand({ pnu, loading: true });
      landRegister(pnu, keys.vworld).then((r) => {
        // ignore an answer for a parcel that is no longer selected
        setLand((cur) => (cur?.pnu !== pnu ? cur : r.error ? { pnu, error: r.error } : { pnu, data: r }));
      });
      return;
    }
    setActive((a) => (a === id ? null : id));
  };

  // 다른 필지를 고르면 토지대장은 열어 둔 채 새 필지 것으로 다시 불러온다 (필지번호나 키가 없으면 닫음)
  useEffect(() => {
    setLand(null);
    if (active !== 'land') return;
    const pnu = selection?.pnu;
    if (!isPnu(pnu) || !keys.vworld) {
      setActive(null);
      return;
    }
    setLand({ pnu, loading: true });
    landRegister(pnu, keys.vworld).then((r) => {
      setLand((cur) => (cur?.pnu !== pnu ? cur : r.error ? { pnu, error: r.error } : { pnu, data: r }));
    });
    // 필지가 바뀔 때만 다시 부른다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);

  const maxLevel = useReal ? 14 : 9;
  const zoom = (d) => setView((v) => ({ ...v, level: Math.min(maxLevel, Math.max(1, v.level + d)) }));
  const setRealLevel = useCallback((l) => setView((v) => (v.level === l ? v : { ...v, level: l })), []);

  // scale bar
  const mpp = metresPerPixel(view.level);
  const nice = NICE.reduce((best, d) => (Math.abs(d / mpp - 50) < Math.abs(best / mpp - 50) ? d : best), NICE[0]);
  const scalePx = nice / mpp;
  const scaleLabel = nice >= 1000 ? `${nice / 1000}km` : `${nice}m`;

  const coordText = useReal
    ? fmtLatLng(realView.lat, realView.lng)
    : hover
      ? fmtCoord(hover[0], hover[1])
      : fmtCoord(view.cx, view.cy);

  // phone sheet
  const maxSheet = () => Math.max(SHEET_COLLAPSED, window.innerHeight - 52 - 24);
  const onHandleDown = (e) => {
    sheetDrag.current = { y: e.clientY, h: sheetH, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
    setSheetDragging(true);
  };
  const onHandleMove = (e) => {
    const d = sheetDrag.current;
    if (!d) return;
    const dy = e.clientY - d.y;
    if (Math.abs(dy) > 3) d.moved = true;
    if (d.moved) setSheetH(Math.min(maxSheet(), Math.max(120, d.h - dy)));
  };
  const onHandleUp = () => {
    const d = sheetDrag.current;
    sheetDrag.current = null;
    setSheetDragging(false);
    if (!d) return;
    const max = maxSheet();
    if (!d.moved) {
      setSheetH(d.h > SHEET_COLLAPSED + 10 ? SHEET_COLLAPSED : max);
      return;
    }
    setSheetH((h) => (h > (SHEET_COLLAPSED + max) / 2 ? max : SHEET_COLLAPSED));
  };
  const sheetOpen = sheetH > SHEET_COLLAPSED + 10;

  return (
    <div className="shell">
      <PerfBadge />
      <div className="body">
        <aside className={`aside${sheetDragging ? ' dragging' : ''}`} style={isMobile ? { height: sheetH } : undefined}>
          <button
            type="button"
            className="sheet-handle"
            aria-label={sheetOpen ? '시트 접기' : '시트 펼치기'}
            onPointerDown={onHandleDown}
            onPointerMove={onHandleMove}
            onPointerUp={onHandleUp}
            onPointerCancel={onHandleUp}
          >
            <span />
          </button>

          <div className="panel-top">
            <form className="search" onSubmit={onSearch}>
              <input
                type="text"
                placeholder="도로명 · 지번으로 검색"
                aria-label="주소 검색"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {Icon.search}
            </form>
          </div>

          <div className="panel-scroll">
            <div className="panel-section">
              {selection ? (
                <>
                  <div className="section-title">이 주소에서 무엇을 해볼까요?</div>
                  <div className="actions">
                    {/* 고른 주소: 따로 된 회색 칸 대신 메뉴 카드들과 같은 칸에 첫 줄(가로 전체)로 둔다 (2026-12-07 사용자 요청) */}
                    <div className="selected">
                      <button type="button" className="icon-close" aria-label="선택 해제" onClick={clearSelection}>
                        {Icon.close}
                      </button>
                      <div className="selected-title">{selection.jibun || selection.title}</div>
                      <div className="selected-sub">
                        {selection.road ? (
                          <><span className="mono-sm muted">(도로명)</span> {selection.road}</>
                        ) : '도로명 주소 없음'}
                      </div>
                      <div className="selected-coords">
                        <span>
                          {selection.latlng
                            ? fmtLatLng(selection.latlng.lat, selection.latlng.lng)
                            : fmtCoord(selection.center[0], selection.center[1])}
                        </span>
                        {selection.latlng && (
                          <button
                            type="button"
                            className="home-save"
                            onClick={() => showToast(saveHome(selection.latlng)
                              ? '기본 위치로 저장했어요. 이 기기의 위치가 부정확할 때 웹페이지를 열거나 [내 위치]를 누르면 여기로 와요.'
                              : '이 브라우저에서는 저장하지 못했어요.')}
                          >
                            기본 위치로 저장
                          </button>
                        )}
                      </div>
                    </div>
                    <ActionCard id="dxf" active={active} onClick={onAction} icon={Icon.download} tag="DXF" title="지적도" sub="필지 · 지번 도면" />
                    <ActionCard id="landuse" active={active} onClick={onAction} icon={Icon.open} tag="OPEN ↗" title="토지이용계획" sub="용도지역 · 구역 조회" />
                    <ActionCard id="terrain" active={active} onClick={onAction} icon={Icon.cube} tag="3D" title="3D 지형" sub=".3dm + .skp + .glb + .rvt" />
                    <ActionCard id="building" active={active} onClick={onAction} icon={Icon.doc} tag="VIEW" title="건축물대장" sub="표제부 · 층별개요 · 전유부" />
                    <ActionCard id="land" active={active} onClick={onAction} icon={Icon.doc} tag="VIEW" title="토지대장" sub="지목 · 면적 · 공시지가" />
                    <ActionCard id="property" active={active} onClick={onAction} icon={Icon.doc} tag="VIEW" title="부동산 종합정보" sub="토지 · 건물 · 공시지가" />
                    <ActionCard id="topographic" active={active} onClick={onAction} icon={Icon.doc} tag="DXF" title="수치지형도" sub="도엽번호 · 축척 · 제작연도" />
                    <ActionCard id="solar" active={active} onClick={onAction} icon={Icon.ruler} tag="DXF" title="태양광 입지·이격거리" sub="도로 · 건물 최단거리 · 조례" />
                    <ActionCard id="hwpExtend" active={active} onClick={onAction} icon={Icon.doc} tag="한글" title="개발행위 기간연장" sub="변경신청서 · 사유서 자동편집" />
                  </div>
                  {active === 'building' && <BuildingPanel key={selection.pnu} pnu={selection.pnu} apiKey={keys.vworld} onClose={() => setActive(null)} />}
                  {active === 'land' && <LandPanel land={land} onClose={() => setActive(null)} />}
                  {active === 'topographic' && (
                    <TopographicPanel
                      key={selection.pnu}
                      selection={selection}
                      apiKey={keys.vworld}
                      onClose={() => setActive(null)}
                    />
                  )}
                  {active === 'property' && (
                    <PropertyPanel
                      key={selection.pnu}
                      pnu={selection.pnu}
                      apiKey={keys.vworld}
                      onClose={() => setActive(null)}
                      onOpenOfficial={() => onAction('kgeop')}
                    />
                  )}
                  {active === 'solar' && <SolarPanel key={selection.pnu} selection={selection} apiKey={keys.vworld} onShapes={setSetback} onPickMode={(fn) => { sitePick.current = fn; }} onClose={() => setActive(null)} />}
                  {active === 'hwpExtend' && <HwpExtendPanel onClose={() => setActive(null)} onToast={showToast} />}
                  {active === 'dxf' && (
                    <DxfPanel
                      key={selection.pnu}
                      selection={selection}
                      apiKey={keys.vworld}
                      onClose={() => setActive(null)}
                    />
                  )}
                  {active === 'terrain' && (
                    <TerrainPanel
                      onClose={() => setActive(null)}
                      onCreate={(style, radius) =>
                        showToast(`${style === 'smooth' ? '곡면형' : '곡면 + 계단'} · 반지름 ${radius >= 1000 ? `${radius / 1000}km` : `${radius}m`} 지형 생성을 요청했어요. (예시 화면)`)
                      }
                    />
                  )}
                </>
              ) : (
                <div className="empty">주소를 검색하거나 지도에서 필지를 눌러 선택하세요.</div>
              )}
            </div>
          </div>

        </aside>

        <main className="main">
          <div className="map-wrap">
            {useReal ? (
              <RealMap
                provider={provider}
                apiKey={realKey}
                center={realCenter}
                level={view.level}
                layers={layers}
                marker={selection?.latlng || null}
                outline={outline}
                measure={realMeasure}
                setback={setback}
                vworldKey={keys.vworld}
                onLevel={setRealLevel}
                onClick={onRealClick}
                onMeasureRemove={removeRealMeasure}
                onCenter={setRealView}
                onError={(p) => showToast(`${PROVIDER_NAMES[p]}를 불러오지 못했어요. 키와 등록한 사이트 주소를 확인해 주세요.`)}
              />
            ) : (
              <MapView
                view={view}
                setView={setView}
                size={size}
                setSize={setSize}
                layers={layers}
                provider={provider}
                selection={selection}
                measure={measure}
                onMapClick={onMapClick}
                onMeasureEnd={endMeasure}
                onHover={setHover}
              />
            )}
            <div className="overlay">
              <div className="ctl-provider" ref={providerRef}>
                <button
                  type="button"
                  className="ctl-btn"
                  aria-haspopup="listbox"
                  aria-expanded={providerOpen}
                  onClick={() => {
                    setProviderOpen((o) => !o);
                  }}
                >
                  <span>{PROVIDERS.find((p) => p.id === provider).label}</span>
                  {Icon.chevron}
                </button>
                {providerOpen && (
                  <div className="provider-list" role="listbox" aria-label="지도 종류">
                    {PROVIDERS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        role="option"
                        aria-selected={p.id === provider}
                        onClick={() => {
                          if (p.id !== provider) setLayers((l) => l.roadview ? { ...l, roadview: false } : l);
                          setProvider(p.id);
                          if (!keys[p.id === 'vworld3d' ? 'vworld' : p.id]) showToast(`${PROVIDER_NAMES[p.id]} 키가 없어 예시 지도를 보여줘요. map-keys.js에 키를 넣으면 실제 지도가 열립니다.`);
                          else if (p.id !== provider) setRealCenter({ ...(useReal ? realView : selection?.latlng || realCenter) });
                          setProviderOpen(false);
                        }}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {provider !== 'vworld3d' && (
                <div className="ctl-layers">
                  <div className="seg">
                    <button type="button" aria-pressed={layers.base === 'normal'} onClick={() => setLayers((l) => ({ ...l, base: 'normal' }))}>
                      일반
                    </button>
                    <button type="button" aria-pressed={layers.base === 'satellite'} onClick={() => setLayers((l) => ({ ...l, base: 'satellite' }))}>
                      위성
                    </button>
                  </div>
                  <div className="seg">
                    <button type="button" aria-pressed={layers.terrain} onClick={() => toggleLayer('terrain')}>
                      지형
                    </button>
                    <button type="button" aria-pressed={layers.cadastral} onClick={() => toggleLayer('cadastral')}>
                      지적도
                    </button>
                  </div>
                  <div className="seg stretch">
                    <button type="button" aria-pressed={layers.roadview} onClick={() => toggleLayer('roadview')}>
                      {provider === 'naver' ? '거리뷰' : '로드뷰'}
                    </button>
                  </div>
                </div>
              )}

              {provider !== 'vworld3d' && (
                <div className="ctl-info">
                  <div className="info-box">
                    <div className="info-label">좌표</div>
                    <div className="info-value">{coordText}</div>
                  </div>
                  <div className="info-box scale-box">
                    <div className="scale-bar" style={{ width: scalePx }}>
                      <span style={{ left: 0 }} />
                      <span style={{ right: 0 }} />
                    </div>
                    <span className="scale-label">{scaleLabel}</span>
                  </div>
                </div>
              )}

              {provider !== 'vworld3d' && (
                <div className="ctl-tools">
                  <button
                    type="button"
                    className="tool-single"
                    title="내 위치"
                    aria-label="내 위치"
                    onClick={() => {
                      if (useReal) {
                        goMyLocation(false);
                        return;
                      }
                      const c = selection ? selection.center : [0, 0];
                      setView((v) => ({ ...v, cx: c[0], cy: c[1] }));
                      showToast('예시 화면에서는 선택한 필지로 이동합니다.');
                    }}
                  >
                    {Icon.pin}
                  </button>
                  <button type="button" className="tool-single" title="지도 저장" aria-label="지도 저장" onClick={saveImage}>
                    {Icon.download}
                  </button>
                  <div className="tool-group">
                    <button type="button" title="거리 측정" aria-label="거리 측정" aria-pressed={curMeasure.mode === 'distance'} onClick={() => startMeasure('distance')}>
                      {Icon.ruler}
                    </button>
                    <button type="button" title="면적 측정" aria-label="면적 측정" aria-pressed={curMeasure.mode === 'area'} onClick={() => startMeasure('area')}>
                      {Icon.area}
                    </button>
                    <button type="button" title="반경 검토" aria-label="반경 검토" aria-pressed={curMeasure.mode === 'radius'} onClick={() => startMeasure('radius')}>
                      {Icon.radius}
                    </button>
                    <button
                      type="button"
                      title="측정 초기화"
                      aria-label="측정 초기화"
                      disabled={!curMeasure.paths.some((p) => p.pts.length > 0)}
                      onClick={() => setCurMeasure({ mode: null, paths: [] })}
                    >
                      {Icon.trash}
                    </button>
                  </div>
                  <div className="tool-group">
                    <button type="button" title="확대" aria-label="확대" disabled={view.level <= 1} onClick={() => zoom(-1)}>
                      {Icon.plus}
                    </button>
                    <button type="button" title="축소" aria-label="축소" disabled={view.level >= maxLevel} onClick={() => zoom(1)}>
                      {Icon.minus}
                    </button>
                  </div>
                </div>
              )}

              {curMeasure.mode && !toast && (
                <div className={`toast${isMobile ? ' top-mobile' : ''}`}>
                  {curMeasure.mode === 'radius'
                    ? '기준점을 찍은 뒤 원하는 거리를 계속 눌러 반경을 추가하세요. 두 번 눌러 마치세요.'
                    : '지도를 눌러 점을 찍고, 두 번 눌러 측정을 마치세요.'}
                </div>
              )}
              {toast && <div className={`toast${isMobile ? ' top-mobile' : ''}`}>{toast}</div>}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

function ActionCard({ id, active, onClick, icon, tag, title, sub }) {
  return (
    <button type="button" className={`action${active === id ? ' active' : ''}`} onClick={() => onClick(id)}>
      <div className="action-top">
        {icon}
        <span className="action-tag">{tag}</span>
      </div>
      <div>
        <div className="action-title">{title}</div>
        <div className="action-sub">{sub}</div>
      </div>
    </button>
  );
}
