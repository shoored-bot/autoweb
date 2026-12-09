// 태양광 입지 검토 결과(필지·도로·건물·제한선·최단거리)를 ZWCAD용 DXF 글자로 만든다.
const LAYERS = [
  ['SITE', 1], // 대상 부지 필지 (빨강)
  ['ROAD', 3], // 도로 중심선 (초록)
  ['BUILDING', 5], // 건물 (파랑)
  ['LIMIT_ROAD', 1], // 도로 이격 제한선 (빨강)
  ['LIMIT_BLDG', 6], // 주택 이격 반경선 (자홍)
  ['NEAREST', 2], // 최단거리 선 (노랑)
  ['HOUSE', 1], // 반경 안 주택
  ['ZONE', 30], // 재생에너지법 관련 지역 (국가유산 보호구역·역사문화환경보존지역·관광지·자연취락지구)
  ['LABEL', 7], // 글자
];

export function makeSetbackDxf(result, uses, check) {
  const out = [
    0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1021', 9, '$INSUNITS', 70, 6, 0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, LAYERS.length,
  ];
  for (const [name, color] of LAYERS) {
    out.push(0, 'LAYER', 100, 'AcDbSymbolTableRecord', 100, 'AcDbLayerTableRecord', 2, name, 70, 0, 62, color, 6, 'Continuous');
  }
  out.push(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');

  const clean = (text) => String(text).replace(/[\r\n]+/g, ' ');
  function polyline(points, layer, closed) {
    let vertices = points;
    if (closed && vertices.length > 1) {
      const [a, b] = [vertices[0], vertices.at(-1)];
      if (a[0] === b[0] && a[1] === b[1]) vertices = vertices.slice(0, -1);
    }
    if (vertices.length < 2) return;
    out.push(0, 'LWPOLYLINE', 100, 'AcDbEntity', 8, layer, 100, 'AcDbPolyline', 90, vertices.length, 70, closed ? 1 : 0);
    for (const [x, y] of vertices) out.push(10, x.toFixed(3), 20, y.toFixed(3));
  }
  function line(a, b, layer) {
    out.push(0, 'LINE', 100, 'AcDbEntity', 8, layer, 100, 'AcDbLine',
      10, a[0].toFixed(3), 20, a[1].toFixed(3), 30, 0, 11, b[0].toFixed(3), 21, b[1].toFixed(3), 31, 0);
  }
  function text(p, height, value) {
    out.push(0, 'TEXT', 100, 'AcDbEntity', 8, 'LABEL', 100, 'AcDbText',
      10, p[0].toFixed(3), 20, p[1].toFixed(3), 30, 0, 40, height, 1, clean(value), 100, 'AcDbText');
  }

  for (const ring of result.siteRings) polyline(ring, 'SITE', true);
  for (const road of result.roads) for (const l of road.lines) polyline(l, 'ROAD', false);
  const houseIds = new Set((check?.houses || []).map((b) => b.id));
  for (const building of result.buildings) for (const r of building.rings) polyline(r, houseIds.has(building.id) ? 'HOUSE' : 'BUILDING', true);
  const zoneLabeled = new Set();
  for (const zone of result.zones || []) {
    for (const r of zone.rings) polyline(r, 'ZONE', true);
    if (!zoneLabeled.has(zone.kind)) {
      zoneLabeled.add(zone.kind);
      text(zone.to, 3, `${zone.name} ${zone.distance === 0 ? '부지와 겹침' : `${zone.distance.toFixed(2)}m`}`);
    }
  }
  polyline(result.buildingBuffer, 'LIMIT_BLDG', true); // 주택 반경선
  // 도로 제한선은 특별지역일 때만 (재생에너지법 제27조의3)
  if ((!check || check.roadApplies) && result.roadBuffer !== result.buildingBuffer) polyline(result.roadBuffer, 'LIMIT_ROAD', true);

  // 가장 가까운 도로·건물까지 최단거리 선과 글자
  const nearest = [
    ['도로', result.roads[0], (r) => `${r.name}${r.width ? `, 폭 ${r.width}m` : ''}`],
    ['건물', result.buildings[0], (b) => [b.name, uses?.get(b.id)].filter(Boolean).join(', ')],
  ];
  for (const [kind, item, describe] of nearest) {
    if (!item) continue;
    if (item.distance > 0) line(item.from, item.to, 'NEAREST');
    const mid = [(item.from[0] + item.to[0]) / 2, (item.from[1] + item.to[1]) / 2];
    text(mid, 3, `최단 ${kind} ${item.distance.toFixed(2)}m (${describe(item)})`);
  }

  // 왼쪽 위에 요약
  const [minX, , , maxY] = result.box;
  const pnus = result.pnus || [result.pnu];
  const summary = [
    `태양광 입지 이격거리 검토 PNU ${pnus[0]}${pnus.length > 1 ? ` 외 ${pnus.length - 1}필지(합친 경계 기준)` : ''} (${result.crs}, 단위 m)`,
    check ? `주택 반경 ${result.buildingLimit}m 안 주택 ${check.houseLots}호 (${check.houses.length}동, 같은 도로명주소는 1호) (조례 기준 ${result.houseCount}호)` : `건물 기준 ${result.buildingLimit}m: 기준 이내 건물 ${result.buildingsWithin}개`,
    check ? `특별지역: ${check.inSpecial ? check.specialNames.join(', ') : '해당 없음(도로 이격 미적용)'}` : `도로 기준 ${result.roadLimit}m: 기준 이내 도로 ${result.roadsWithin}개`,
    '브이월드 공개자료 기준 참고용. 도로는 도로명주소 도로구간 중심선, 건물은 도로명주소 건물(주소 없는 건물 누락 가능)',
  ];
  summary.forEach((value, i) => text([minX + 5, maxY - 10 - i * 7], 4, value));

  out.push(0, 'ENDSEC', 0, 'EOF');
  return out.join('\r\n') + '\r\n';
}
