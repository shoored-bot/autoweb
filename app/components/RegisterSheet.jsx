'use client';
// 건축물대장 정보를 "일반건축물대장(갑)" 열람 양식 모양으로 새 창에 보여주는 버튼 (인쇄 가능)
// 소유자 현황은 공개 API 로 받을 수 없어 빈칸으로 둔다 (정부24 열람본도 증명 효력 없음)

import { useState } from 'react';

const esc = (v) => String(v ?? '').trim().replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (v, unit = '') => {
  const n = Number(v);
  return v === null || v === undefined || String(v).trim() === '' || !Number.isFinite(n) || n === 0 ? '' : `${n.toLocaleString('ko-KR', { maximumFractionDigits: 2 })}${unit}`;
};

async function getRows(pnu, section) {
  const rows = [];
  for (let page = 1; page <= 10; page += 1) {
    const res = await fetch(`/api/building-register?${new URLSearchParams({ pnu, section, page })}`);
    if (!res.ok) throw new Error('건축물대장 조회 실패');
    const data = await res.json();
    rows.push(...(data.rows || []));
    if (page * data.pageSize >= data.total) break;
  }
  return rows;
}

function sheetHtml(pnu, title, floors) {
  const id = `${pnu.slice(0, 10)}-${pnu[10]}-${pnu.slice(11)}`;
  const main = parseInt(pnu.slice(11, 15), 10);
  const sub = parseInt(pnu.slice(15), 10);
  const jibun = `${pnu[10] === '2' ? '산 ' : ''}${main}${sub ? `-${sub}` : ''}`;
  const name = [title.bldNm, title.dongNm].map((v) => String(v ?? '').trim()).filter(Boolean).join(' ');
  const dong = String(title.dongNm ?? '').trim();
  const rows = floors
    .filter((f) => !dong || String(f.dongNm ?? '').trim() === dong)
    .sort((a, b) => (Number(b.flrGbCdNm === '지상') - Number(a.flrGbCdNm === '지상')) || Number(a.flrNo) - Number(b.flrNo));
  const cell = (label, value, cls = '') => `<td class="${cls}"><div class="l">${label}</div><div class="v">${value || ''}</div></td>`;
  const floorRows = rows.map((f) => `<tr>
      <td>${esc(f.mainAtchGbCdNm || '주')}</td><td>${esc(f.flrNoNm)}</td><td class="t">${esc(f.etcStrct || f.strctCdNm)}</td>
      <td class="t">${esc(f.etcPurps || f.mainPurpsCdNm)}</td><td class="n">${esc(num(f.area))}</td>
      <td></td><td></td><td></td><td></td></tr>`).join('') || '<tr><td colspan="9">층별 정보가 없어요.</td></tr>';
  return `<section class="sheet">
  <h1>${esc(title.regstrKindCdNm || '일반건축물대장')}(갑)</h1>
  <table class="grid">
    <tr>${cell('고유번호', esc(id), 'w2')}${cell('명칭', esc(name))}${cell('호수/가구수/세대수', `${esc(num(title.hoCnt))}호/ ${esc(num(title.fmlyCnt))}가구/ ${esc(num(title.hhldCnt))}세대`)}</tr>
    <tr>${cell('대지위치', esc(title.platPlc))}${cell('지번', esc(jibun))}${cell('도로명주소', esc(title.newPlatPlc), 'w2')}</tr>
  </table>
  <table class="grid five">
    <tr>${cell('※대지면적', esc(num(title.platArea, '㎡')))}${cell('연면적', esc(num(title.totArea, '㎡')))}${cell('※지역', '')}${cell('※지구', '')}${cell('※구역', '')}</tr>
    <tr>${cell('건축면적', esc(num(title.archArea, '㎡')))}${cell('용적률 산정용 연면적', esc(num(title.vlRatEstmTotArea, '㎡')))}${cell('주구조', esc(title.strctCdNm))}${cell('주용도', esc(title.mainPurpsCdNm))}${cell('층수', `지하: ${esc(num(title.ugrndFlrCnt))}층, 지상: ${esc(num(title.grndFlrCnt))}층`)}</tr>
    <tr>${cell('※건폐율', esc(num(title.bcRat, '%')))}${cell('※용적률', esc(num(title.vlRat, '%')))}${cell('높이', esc(num(title.heit, 'm')))}${cell('지붕', esc(title.roofCdNm))}${cell('부속 건축물', `${esc(num(title.atchBldCnt))}동 ${esc(num(title.atchBldArea, '㎡'))}`)}</tr>
    <tr>${cell('※조경면적', '')}${cell('※공개 공지/공간 면적', '')}${cell('※건축선 후퇴면적', '')}${cell('※건축선 후퇴거리', '')}${cell('사용승인일', esc(String(title.useAprDay ?? '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1.$2.$3')))}</tr>
  </table>
  <table class="list">
    <colgroup><col style="width:8%"><col style="width:7%"><col style="width:15%"><col style="width:21%"><col style="width:9%"><col style="width:12%"><col style="width:13%"><col style="width:7%"><col style="width:8%"></colgroup>
    <thead>
      <tr><th colspan="5">건축물 현황</th><th colspan="4">소유자 현황</th></tr>
      <tr><th>구분</th><th>층별</th><th>구조</th><th>용도</th><th>면적(㎡)</th><th>성명(명칭)</th><th>주소</th><th>소유권 지분</th><th>변동일</th></tr>
    </thead>
    <tbody>${floorRows}</tbody>
  </table>
  <p class="foot">국토교통부 건축HUB 공개 자료로 만든 참고용 화면이며, 증명서로서의 효력이 없습니다. 소유자 현황은 공개 자료에 없어 빈칸입니다. ※ 항목 중 빈칸은 공개 자료에 없는 값입니다.</p>
</section>`;
}

const STYLE = `
body{margin:0;background:#9a9a9a;font-family:"Malgun Gothic","Apple SD Gothic Neo",sans-serif;color:#000}
.bar{position:sticky;top:0;background:#f3f3f3;border-bottom:1px solid #ccc;padding:8px 16px;display:flex;gap:8px;align-items:center;font-size:13px}
.bar button{padding:5px 12px;font-size:13px;cursor:pointer}
.sheet{background:#fff;width:980px;margin:16px auto;padding:40px 24px 28px;box-sizing:border-box}
h1{text-align:center;font-size:28px;font-weight:700;margin:0 0 24px}
table{width:100%;border-collapse:collapse;table-layout:fixed}
.grid{border-top:2px solid #000}
.grid td{border-bottom:1px solid #000;border-right:1px solid #000;vertical-align:top;padding:4px 6px;height:48px}
.grid td:last-child{border-right:none}
.grid td.w2{width:42%}
.grid .l{font-size:13px}
.grid .v{font-size:13px;text-align:right;margin-top:10px}
.five{border-top:3px double #000}
.list{border-top:3px double #000;margin-top:4px;font-size:12px}
.list th,.list td{border:1px solid #000;border-left:none;padding:8px 4px;text-align:center}
.list th:last-child,.list td:last-child{border-right:none}
.list th{font-weight:400;font-size:14px}
.list .t{text-align:left}
.list .n{text-align:right}
.foot{text-align:right;font-weight:700;font-size:13px;margin-top:8px}
@media print{body{background:#fff}.bar{display:none}.sheet{margin:0;page-break-after:always}}
`;

export default function RegisterSheet({ pnu }) {
  const [busy, setBusy] = useState(false);
  async function open() {
    const win = window.open('', '_blank'); // 클릭 순간에 창을 열어야 팝업이 막히지 않는다
    if (!win) return;
    win.document.write(`<!doctype html><meta charset="utf-8"><title>건축물대장</title><style>${STYLE}</style><p style="padding:20px">불러오는 중…</p>`);
    setBusy(true);
    try {
      const [titles, floors] = await Promise.all([getRows(pnu, 'title'), getRows(pnu, 'floor')]);
      const body = titles.length
        ? titles.map((t) => sheetHtml(pnu, t, floors)).join('')
        : '<section class="sheet"><p>이 지번에 조회된 건축물대장이 없어요.</p></section>';
      win.document.open();
      win.document.write(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>건축물대장 ${esc(pnu)}</title><style>${STYLE}</style></head>
<body><div class="bar"><button onclick="window.print()">인쇄</button><span>${titles.length}건 (동별로 한 장씩)</span></div>${body}</body></html>`);
      win.document.close();
    } catch {
      win.document.body.innerHTML = '<p style="padding:20px">건축물대장을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.</p>';
    } finally {
      setBusy(false);
    }
  }
  return (
    <button type="button" className="btn-primary" onClick={open} disabled={busy}>
      {busy ? '불러오는 중…' : '대장 양식으로 보기'}
    </button>
  );
}
