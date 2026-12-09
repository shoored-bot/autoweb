// 연속지적도 폴리곤을 미터 단위 DXF 경계와 지번 표기로 변환한다.
function polygonsOf(feature) {
  const geometry = feature.geometry;
  if (geometry?.type === 'Polygon') return [geometry.coordinates];
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates;
  return [];
}

export function parcelBounds(features) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const feature of features) {
    for (const [outer] of polygonsOf(feature)) {
      for (const [x, y] of outer) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

export function makeCadastralDxf(features, range) {
  if (!parcelBounds(features)) throw new Error('다운로드 범위에 지적도 경계가 없어요.');
  const layer = (name, color) => [0, 'LAYER', 100, 'AcDbSymbolTableRecord', 100, 'AcDbLayerTableRecord', 2, name, 70, 0, 62, color, 6, 'Continuous'];
  const lines = [
    0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1021', 9, '$INSUNITS', 70, 6, 0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, 3,
    ...layer('PARCEL', 7), ...layer('LABEL', 7), ...layer('RANGE', 1),
    0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES',
  ];
  function addBoundary(points, layerName) {
    const [firstX, firstY] = points[0];
    const [lastX, lastY] = points.at(-1);
    const vertices = firstX === lastX && firstY === lastY ? points.slice(0, -1) : points;
    if (vertices.length < 3) return;
    lines.push(0, 'LWPOLYLINE', 100, 'AcDbEntity', 8, layerName, 100, 'AcDbPolyline', 90, vertices.length, 70, 1);
    for (const [x, y] of vertices) lines.push(10, x.toFixed(3), 20, y.toFixed(3));
  }
  for (const feature of features) {
    for (const polygon of polygonsOf(feature)) {
      for (const ring of polygon) {
        if (ring.length >= 3) addBoundary(ring, 'PARCEL');
      }
    }
    const label = feature.properties?.jibun || feature.properties?.pnu;
    const bounds = parcelBounds([feature]);
    if (label && bounds) {
      const x = (bounds[0] + bounds[2]) / 2;
      const y = (bounds[1] + bounds[3]) / 2;
      lines.push(0, 'TEXT', 100, 'AcDbEntity', 8, 'LABEL', 100, 'AcDbText', 10, x, 20, y, 30, 0, 40, 2, 1, String(label).replace(/[\r\n]+/g, ' '), 100, 'AcDbText');
    }
  }
  if (range) {
    const [minX, minY, maxX, maxY] = range;
    addBoundary([[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]], 'RANGE');
  }
  lines.push(0, 'ENDSEC', 0, 'EOF');
  return lines.join('\r\n') + '\r\n';
}