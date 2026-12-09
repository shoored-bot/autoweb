'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { loadGoogle, loadKakao, loadNaver } from './geo';
import { Marker } from './MapView';
import BaroMap from './BaroMap';
import MeasureLayer from './MeasureLayer';
import { measurePreview, measureShapes } from './measure';
import SetbackLayer from './SetbackLayer';
import { escapeHtml } from './setbackShapes';
import { cadastralWmsUrl, kakaoTileBox5186, mercatorTileBox } from './cadastralWms';
import { retryImage, vworldUrl } from './vworldRoute';
import JibunLayer from './JibunLayer';
import { useJibunLabels } from './jibunLabels';

/*
  One real map at a time. Each adapter turns the page's state (centre, zoom level, layers,
  marker, parcel outline) into calls on that company's map library, and reports clicks,
  zoom changes and moves back. Zoom uses Kakao's "level" everywhere (3 ≈ 50 m bar);
  other maps use zoom = 20 − level.
*/

// 측정 표시(선·면·점·글자)에 쓰는 색과 글자 상자. 글자는 숫자로 만든 문구라 그대로 넣어도 안전하다
const MEASURE_COLOR = '#e5484d';
const measureHtml = (inner) => `<div class="measure-anchor">${inner}</div>`;
// 측정 글자 상자 + 오른쪽 위 X(이 측정만 지우기). 지도 클릭으로 번지지 않게 막는다
function measureLabelEl(text, onRemove) {
  const anchor = document.createElement('div');
  anchor.className = 'measure-anchor';
  const label = document.createElement('div');
  label.className = 'measure-label';
  label.textContent = text;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'measure-close';
  close.setAttribute('aria-label', '이 측정 지우기');
  close.textContent = '×';
  ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'dblclick'].forEach((type) => close.addEventListener(type, (e) => e.stopPropagation()));
  close.addEventListener('click', (e) => {
    e.stopPropagation();
    e.preventDefault();
    onRemove();
  });
  label.appendChild(close);
  anchor.appendChild(label);
  return anchor;
}
// 이격거리 검토 글자 상자 (globals.css .setback-label, 주택은 is-house 로 빨간 글자)
const setbackLabel = (label) => `<div class="setback-label${label.house ? ' is-house' : ''}">${escapeHtml(label.text)}</div>`;
// 거리를 숨긴 건물 글자: 누르면 거리까지 보이고 다시 누르면 숨긴다. 지도 클릭으로 번지지 않게 막는다
function setbackLabelEl(label) {
  const anchor = document.createElement('div');
  anchor.className = 'measure-anchor';
  const box = document.createElement('div');
  box.className = `setback-label is-toggle${label.house ? ' is-house' : ''}`;
  box.textContent = label.text;
  box.title = '누르면 거리 보기';
  let open = false;
  ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'dblclick'].forEach((type) => box.addEventListener(type, (e) => e.stopPropagation()));
  box.addEventListener('click', (e) => {
    e.stopPropagation();
    open = !open;
    box.textContent = open ? label.detail : label.text;
  });
  anchor.appendChild(box);
  return anchor;
}

// 카카오 지적도 버튼: 지적편집도(색칠) 대신 브이월드 지적선만 겹친다. 타일셋은 한 번만 등록한다
let kakaoCadastralKey = '';
function kakaoCadastralType(maps) {
  if (!maps.MapTypeId.VWORLD_CADASTRAL) {
    maps.Tileset.add('VWORLD_CADASTRAL', new maps.Tileset({
      width: 256,
      height: 256,
      getTile: (x, y, z) => {
        const img = document.createElement('img');
        img.alt = '';
        img.className = 'cadastral-tile';
        img.width = 256;
        img.height = 256;
        img.onerror = () => retryImage(img); // 바로 못 받으면 우리 서버를 거쳐 다시
        img.src = cadastralWmsUrl(kakaoCadastralKey, 'EPSG:5186', kakaoTileBox5186(x, y, z));
        return img;
      },
    }));
  }
  return maps.MapTypeId.VWORLD_CADASTRAL;
}

function kakaoAdapter(maps, el, h) {
  const map = new maps.Map(el, { center: new maps.LatLng(h.center.lat, h.center.lng), level: h.level });
  let marker = null;
  let polygon = null;
  let measureItems = [];
  let previewItems = [];
  let curMeasure = null;
  let setbackItems = [];
  let jibunItems = [];
  const clearPreview = () => {
    previewItems.forEach((o) => o.setMap(null));
    previewItems = [];
  };
  const renderPreview = (hoverPt) => {
    clearPreview();
    const pv = measurePreview(curMeasure, hoverPt);
    if (!pv) return;
    const toLL = (pts) => pts.map((q) => new maps.LatLng(q.lat, q.lng));
    if (pv.type === 'radius' && pv.circle?.length) {
      previewItems.push(new maps.Polygon({ map, path: toLL(pv.circle), strokeWeight: 2, strokeColor: MEASURE_COLOR, strokeOpacity: 0.85, strokeStyle: 'dash', fillColor: MEASURE_COLOR, fillOpacity: 0.08 }));
    }
    if (pv.type === 'area') {
      previewItems.push(new maps.Polygon({ map, path: toLL(pv.pts), strokeWeight: 2, strokeColor: MEASURE_COLOR, strokeOpacity: 0.85, strokeStyle: 'dash', fillColor: MEASURE_COLOR, fillOpacity: 0.08 }));
    } else if (pv.pts.length > 1) {
      previewItems.push(new maps.Polyline({ map, path: toLL(pv.pts), strokeWeight: 2, strokeColor: MEASURE_COLOR, strokeOpacity: 0.85, strokeStyle: 'dash' }));
    }
    if (pv.text) {
      previewItems.push(new maps.CustomOverlay({
        map,
        position: new maps.LatLng(pv.labelAt.lat, pv.labelAt.lng),
        content: measureHtml(`<div class="measure-label" style="pointer-events:none;opacity:0.92">${escapeHtml(pv.text)}</div>`),
        xAnchor: 0,
        yAnchor: 0,
        zIndex: 7,
      }));
    }
  };
  const mapEvents = {
    zoom_changed: () => h.onLevel(map.getLevel()),
    click: (e) => h.onClick({ lat: e.latLng.getLat(), lng: e.latLng.getLng() }),
    mousemove: (e) => {
      if (!curMeasure?.mode) return;
      renderPreview({ lat: e.latLng.getLat(), lng: e.latLng.getLng() });
    },
    idle: () => {
      const c = map.getCenter();
      h.onCenter({ lat: c.getLat(), lng: c.getLng() });
      const b = map.getBounds();
      const sw = b.getSouthWest();
      const ne = b.getNorthEast();
      h.onBounds?.({ west: sw.getLng(), south: sw.getLat(), east: ne.getLng(), north: ne.getLat() });
    },
  };
  for (const [event, listener] of Object.entries(mapEvents)) {
    maps.event.addListener(map, event, listener);
  }
  const T = maps.MapTypeId;
  return {
    setCenter: (c) => map.setCenter(new maps.LatLng(c.lat, c.lng)),
    setLevel: (l) => map.getLevel() !== l && map.setLevel(l),
    setLayers: (L, vworldKey) => {
      map.setMapTypeId(L.base === 'satellite' ? T.HYBRID : T.ROADMAP);
      kakaoCadastralKey = vworldKey || '';
      const cadastralType = kakaoCadastralKey ? kakaoCadastralType(maps) : T.USE_DISTRICT; // 브이월드 키가 없으면 기존 지적편집도
      [T.TERRAIN, T.USE_DISTRICT, T.ROADVIEW, T.VWORLD_CADASTRAL].filter(Boolean).forEach((t) => map.removeOverlayMapTypeId(t));
      if (L.terrain) map.addOverlayMapTypeId(T.TERRAIN);
      if (L.cadastral) map.addOverlayMapTypeId(cadastralType);
      if (L.roadview) map.addOverlayMapTypeId(T.ROADVIEW);
    },
    setMarker: (p) => {
      if (marker) marker.setMap(null);
      marker = p ? new maps.Marker({ position: new maps.LatLng(p.lat, p.lng), map }) : null;
    },
    setOutline: (ring) => {
      if (polygon) polygon.setMap(null);
      polygon = ring
        ? new maps.Polygon({
            map,
            path: ring.map((q) => new maps.LatLng(q.lat, q.lng)),
            strokeWeight: 2,
            strokeColor: '#2a3142',
            fillColor: '#8c8c8c',
            fillOpacity: 0.25,
          })
        : null;
    },
    setMeasure: (m) => {
      curMeasure = m;
      clearPreview();
      measureItems.forEach((o) => o.setMap(null));
      measureItems = [];
      for (const s of measureShapes(m?.paths)) {
        const path = s.pts.map((q) => new maps.LatLng(q.lat, q.lng));
        if (s.type === 'radius' && s.circle?.length) {
          const cpath = s.circle.map((q) => new maps.LatLng(q.lat, q.lng));
          measureItems.push(new maps.Polygon({ map, path: cpath, strokeWeight: 2, strokeColor: MEASURE_COLOR, strokeOpacity: 1, fillColor: MEASURE_COLOR, fillOpacity: 0.12 }));
          measureItems.push(new maps.Polyline({ map, path, strokeWeight: 2, strokeColor: MEASURE_COLOR, strokeOpacity: 0.9, strokeStyle: 'dash' }));
        } else if (s.type === 'area') {
          measureItems.push(new maps.Polygon({ map, path, strokeWeight: 2, strokeColor: MEASURE_COLOR, strokeOpacity: 1, fillColor: MEASURE_COLOR, fillOpacity: 0.15 }));
        } else if (path.length > 1) {
          measureItems.push(new maps.Polyline({ map, path, strokeWeight: 3, strokeColor: MEASURE_COLOR, strokeOpacity: 1 }));
        }
        path.forEach((position) => {
          measureItems.push(new maps.CustomOverlay({ map, position, content: measureHtml('<span class="measure-dot"></span>'), xAnchor: 0, yAnchor: 0, zIndex: 5 }));
        });
        if (s.text) {
          const position = new maps.LatLng(s.labelAt.lat, s.labelAt.lng);
          measureItems.push(new maps.CustomOverlay({ map, position, content: measureLabelEl(s.text, () => h.onMeasureRemove(s.index)), xAnchor: 0, yAnchor: 0, zIndex: 6, clickable: true }));
        }
      }
    },
    setSetback: (shapes) => {
      setbackItems.forEach((o) => o.setMap(null));
      setbackItems = [];
      if (!shapes) return;
      const path = (pts) => pts.map((q) => new maps.LatLng(q.lat, q.lng));
      for (const a of shapes.areas) {
        setbackItems.push(new maps.Polygon({ map, path: path(a.pts), strokeWeight: a.width || 1.5, strokeColor: a.color, strokeOpacity: 1, fillColor: a.color, fillOpacity: a.fillOpacity }));
      }
      for (const l of shapes.lines) {
        setbackItems.push(new maps.Polyline({ map, path: path(l.pts), strokeWeight: l.width, strokeColor: l.color, strokeOpacity: 1, strokeStyle: l.dash ? 'dash' : 'solid' }));
      }
      for (const label of shapes.labels) {
        setbackItems.push(new maps.CustomOverlay({ map, position: new maps.LatLng(label.at.lat, label.at.lng), content: label.detail ? setbackLabelEl(label) : measureHtml(setbackLabel(label)), xAnchor: 0, yAnchor: 0, zIndex: 6, clickable: !!label.detail }));
      }
    },
    setJibun: (labels) => {
      jibunItems.forEach((o) => o.setMap(null));
      jibunItems = (labels || []).map((label) => new maps.CustomOverlay({
        map, position: new maps.LatLng(label.at.lat, label.at.lng), content: `<div class="jibun-label">${escapeHtml(label.text)}</div>`, xAnchor: 0, yAnchor: 0, zIndex: 2,
      }));
    },
    relayout: () => map.relayout(),
    destroy: () => {
      for (const [event, listener] of Object.entries(mapEvents)) {
        maps.event.removeListener(map, event, listener);
      }
      marker?.setMap(null);
      polygon?.setMap(null);
      clearPreview();
      measureItems.forEach((o) => o.setMap(null));
      setbackItems.forEach((o) => o.setMap(null));
      jibunItems.forEach((o) => o.setMap(null));
      el.innerHTML = '';
    },
  };
}

function naverAdapter(maps, el, h) {
  const panel = el.parentElement;
  const panelSize = () => new maps.Size(panel.clientWidth, panel.clientHeight);
  const map = new maps.Map(el, {
    size: panelSize(),
    center: new maps.LatLng(h.center.lat, h.center.lng),
    zoom: 20 - h.level,
    scaleControl: false,
    mapDataControl: false,
  });
  let marker = null;
  let polygon = null;
  let measureItems = [];
  let previewItems = [];
  let curMeasure = null;
  let setbackItems = [];
  const clearPreview = () => {
    previewItems.forEach((o) => o.setMap(null));
    previewItems = [];
  };
  const renderPreview = (hoverPt) => {
    clearPreview();
    const pv = measurePreview(curMeasure, hoverPt);
    if (!pv) return;
    const toLL = (pts) => pts.map((q) => new maps.LatLng(q.lat, q.lng));
    if (pv.type === 'radius' && pv.circle?.length) {
      previewItems.push(new maps.Polygon({ map, paths: [toLL(pv.circle)], strokeWeight: 2, strokeColor: MEASURE_COLOR, strokeOpacity: 0.85, strokeStyle: 'shortdash', fillColor: MEASURE_COLOR, fillOpacity: 0.08, clickable: false }));
    }
    if (pv.type === 'area') {
      previewItems.push(new maps.Polygon({ map, paths: [toLL(pv.pts)], strokeWeight: 2, strokeColor: MEASURE_COLOR, strokeOpacity: 0.85, strokeStyle: 'shortdash', fillColor: MEASURE_COLOR, fillOpacity: 0.08, clickable: false }));
    } else if (pv.pts.length > 1) {
      previewItems.push(new maps.Polyline({ map, path: toLL(pv.pts), strokeWeight: 2, strokeColor: MEASURE_COLOR, strokeOpacity: 0.85, strokeStyle: 'shortdash', clickable: false }));
    }
    if (pv.text) {
      previewItems.push(new maps.Marker({
        map,
        position: new maps.LatLng(pv.labelAt.lat, pv.labelAt.lng),
        clickable: false,
        zIndex: 7,
        icon: { content: measureHtml(`<div class="measure-label" style="pointer-events:none;opacity:0.92">${escapeHtml(pv.text)}</div>`), anchor: new maps.Point(0, 0) },
      }));
    }
  };
  const cadastral = new maps.CadastralLayer();
  const street = new maps.StreetLayer();
  maps.Event.addListener(map, 'zoom_changed', (z) => h.onLevel(20 - z));
  maps.Event.addListener(map, 'click', (e) => h.onClick({ lat: e.coord.lat(), lng: e.coord.lng() }));
  maps.Event.addListener(map, 'mousemove', (e) => {
    if (!curMeasure?.mode) return;
    renderPreview({ lat: e.coord.lat(), lng: e.coord.lng() });
  });
  maps.Event.addListener(map, 'idle', () => {
    const c = map.getCenter();
    h.onCenter({ lat: c.lat(), lng: c.lng() });
  });
  return {
    setCenter: (c) => map.setCenter(new maps.LatLng(c.lat, c.lng)),
    setLevel: (l) => map.getZoom() !== 20 - l && map.setZoom(20 - l),
    setLayers: (L) => {
      const T = maps.MapTypeId;
      map.setMapTypeId(L.base === 'satellite' ? T.HYBRID : L.terrain ? T.TERRAIN : T.NORMAL);
      cadastral.setMap(L.cadastral ? map : null);
      street.setMap(L.roadview ? map : null);
    },
    setMarker: (p) => {
      if (marker) marker.setMap(null);
      marker = p ? new maps.Marker({ position: new maps.LatLng(p.lat, p.lng), map }) : null;
    },
    setOutline: (ring) => {
      if (polygon) polygon.setMap(null);
      polygon = ring
        ? new maps.Polygon({
            map,
            paths: [ring.map((q) => new maps.LatLng(q.lat, q.lng))],
            strokeWeight: 2,
            strokeColor: '#2a3142',
            fillColor: '#8c8c8c',
            fillOpacity: 0.25,
          })
        : null;
    },
    setMeasure: (m) => {
      curMeasure = m;
      clearPreview();
      measureItems.forEach((o) => o.setMap(null));
      measureItems = [];
      for (const s of measureShapes(m?.paths)) {
        const path = s.pts.map((q) => new maps.LatLng(q.lat, q.lng));
        if (s.type === 'radius' && s.circle?.length) {
          const cpath = s.circle.map((q) => new maps.LatLng(q.lat, q.lng));
          measureItems.push(new maps.Polygon({ map, paths: [cpath], strokeWeight: 2, strokeColor: MEASURE_COLOR, strokeOpacity: 1, fillColor: MEASURE_COLOR, fillOpacity: 0.12, clickable: false }));
          measureItems.push(new maps.Polyline({ map, path, strokeWeight: 2, strokeColor: MEASURE_COLOR, strokeOpacity: 0.9, strokeStyle: 'shortdash', clickable: false }));
        } else if (s.type === 'area') {
          measureItems.push(new maps.Polygon({ map, paths: [path], strokeWeight: 2, strokeColor: MEASURE_COLOR, strokeOpacity: 1, fillColor: MEASURE_COLOR, fillOpacity: 0.15, clickable: false }));
        } else if (path.length > 1) {
          measureItems.push(new maps.Polyline({ map, path, strokeWeight: 3, strokeColor: MEASURE_COLOR, strokeOpacity: 1, clickable: false }));
        }
        const html = [...path.map((position) => [position, '<span class="measure-dot"></span>'])];
        html.forEach(([position, inner]) => {
          measureItems.push(new maps.Marker({ map, position, clickable: false, icon: { content: measureHtml(inner), anchor: new maps.Point(0, 0) } }));
        });
        if (s.text) {
          measureItems.push(new maps.Marker({
            map,
            position: new maps.LatLng(s.labelAt.lat, s.labelAt.lng),
            clickable: true,
            zIndex: 6,
            icon: { content: measureLabelEl(s.text, () => h.onMeasureRemove(s.index)), anchor: new maps.Point(0, 0) },
          }));
        }
      }
    },
    setSetback: (shapes) => {
      setbackItems.forEach((o) => o.setMap(null));
      setbackItems = [];
      if (!shapes) return;
      const path = (pts) => pts.map((q) => new maps.LatLng(q.lat, q.lng));
      for (const a of shapes.areas) {
        setbackItems.push(new maps.Polygon({ map, paths: [path(a.pts)], strokeWeight: a.width || 1.5, strokeColor: a.color, strokeOpacity: 1, fillColor: a.color, fillOpacity: a.fillOpacity, clickable: false }));
      }
      for (const l of shapes.lines) {
        setbackItems.push(new maps.Polyline({ map, path: path(l.pts), strokeWeight: l.width, strokeColor: l.color, strokeOpacity: 1, strokeStyle: l.dash ? 'shortdash' : 'solid', clickable: false }));
      }
      for (const label of shapes.labels) {
        setbackItems.push(new maps.Marker({ map, position: new maps.LatLng(label.at.lat, label.at.lng), clickable: !!label.detail, icon: { content: label.detail ? setbackLabelEl(label) : measureHtml(setbackLabel(label)), anchor: new maps.Point(0, 0) } }));
      }
    },
    relayout: () => map.setSize(panelSize()),
    destroy: () => {
      try {
        map.destroy?.();
      } catch (error) {
        // 인증에 실패한 네이버 지도는 SDK 내부 초기화가 끝나지 않을 수 있다.
        console.warn('네이버 지도 정리 중 SDK 오류가 발생했습니다.', error);
      } finally {
        el.replaceChildren();
      }
    },
  };
}

function googleAdapter(maps, el, h) {
  const map = new maps.Map(el, {
    center: h.center,
    zoom: 20 - h.level,
    disableDefaultUI: true,
    clickableIcons: false,
  });
  let marker = null;
  let polygon = null;
  const street = new maps.StreetViewCoverageLayer();
  map.addListener('zoom_changed', () => h.onLevel(20 - map.getZoom()));
  map.addListener('click', (e) => h.onClick({ lat: e.latLng.lat(), lng: e.latLng.lng() }));
  map.addListener('idle', () => {
    const c = map.getCenter();
    h.onCenter({ lat: c.lat(), lng: c.lng() });
  });
  return {
    setCenter: (c) => map.setCenter(c),
    setLevel: (l) => map.getZoom() !== 20 - l && map.setZoom(20 - l),
    setLayers: (L) => {
      map.setMapTypeId(L.base === 'satellite' ? 'hybrid' : L.terrain ? 'terrain' : 'roadmap');
      street.setMap(L.roadview ? map : null);
    },
    setMarker: (p) => {
      if (marker) marker.setMap(null);
      marker = p ? new maps.Marker({ position: p, map }) : null;
    },
    setOutline: (ring) => {
      if (polygon) polygon.setMap(null);
      polygon = ring
        ? new maps.Polygon({ map, paths: ring, strokeWeight: 2, strokeColor: '#2a3142', fillColor: '#8c8c8c', fillOpacity: 0.25 })
        : null;
    },
    relayout: () => {},
    destroy: () => {
      el.innerHTML = '';
    },
  };
}

const LOADERS = { kakao: [loadKakao, kakaoAdapter], naver: [loadNaver, naverAdapter], google: [loadGoogle, googleAdapter] };

function StreetPanorama({ provider, apiKey, point, onClose }) {
  const host = useRef(null);
  const [status, setStatus] = useState('loading');
  const title = provider === 'kakao' ? '카카오 로드뷰' : '네이버 거리뷰';

  useEffect(() => {
    let cancelled = false;
    let cleanup;
    const node = host.current;
    const [load] = LOADERS[provider];
    load(apiKey).then((maps) => {
      if (cancelled) return;
      const position = new maps.LatLng(point.lat, point.lng);

      if (provider === 'kakao') {
        const client = new maps.RoadviewClient();
        client.getNearestPanoId(position, 120, (panoId) => {
          if (cancelled) return;
          if (panoId == null) {
            setStatus('unavailable');
            return;
          }
          const panorama = new maps.Roadview(node);
          const onInit = () => { if (!cancelled) setStatus('ready'); };
          maps.event.addListener(panorama, 'init', onInit);
          cleanup = () => maps.event.removeListener(panorama, 'init', onInit);
          panorama.setPanoId(panoId, position);
        });
      } else {
        const panorama = new maps.Panorama(node, { position });
        const listener = maps.Event.addListener(panorama, 'pano_status', (value) => {
          if (!cancelled) setStatus(value === 'OK' ? 'ready' : 'unavailable');
        });
        cleanup = () => {
          maps.Event.removeListener(listener);
          panorama.destroy?.();
        };
      }
    }).catch(() => { if (!cancelled) setStatus('unavailable'); });

    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [provider, apiKey, point]);

  return (
    <section className="street-panorama" aria-label={title}>
      <div ref={host} className="street-panorama-canvas" />
      <button type="button" className="btn-primary street-panorama-close" onClick={onClose}>지도에 돌아가기</button>
      {status !== 'ready' && (
        <p className="street-panorama-status" role="status">
          {status === 'loading' ? `${title} 불러오는 중…` : '이 위치 주변의 거리 영상이 없어요. 지도에서 가까운 도로를 선택해 보세요.'}
        </p>
      )}
    </section>
  );
}

function SdkMap({ provider, apiKey, vworldKey, center, level, layers, marker, outline, measure, setback, onLevel, onClick, onCenter, onError, onMeasureRemove }) {
  const el = useRef(null);
  const api = useRef(null);
  const handlers = useRef({});
  const [ready, setReady] = useState(false);
  const [roadPoint, setRoadPoint] = useState(null);
  const panoramaMode = layers.roadview && (provider === 'kakao' || provider === 'naver');
  const [bounds, setBounds] = useState(null); // 지번 글자를 받을 화면 범위
  handlers.current = { onLevel, onClick: panoramaMode ? setRoadPoint : onClick, onCenter, onBounds: setBounds, onMeasureRemove };
  // 카카오만 지번을 직접 그린다 (네이버는 자체 지적편집도에 지번이 있음)
  const jibun = useJibunLabels(provider === 'kakao' && layers.cadastral, bounds, vworldKey);

  useEffect(() => {
    setRoadPoint(null);
  }, [panoramaMode, center]);

  useEffect(() => {
    let cancelled = false;
    const [load, adapter] = LOADERS[provider];
    load(apiKey)
      .then((maps) => {
        if (cancelled || !el.current) return;
        api.current = adapter(maps, el.current, {
          center,
          level,
          onLevel: (l) => handlers.current.onLevel(l),
          onClick: (p) => handlers.current.onClick(p),
          onCenter: (p) => handlers.current.onCenter(p),
          onBounds: (b) => handlers.current.onBounds(b),
          onMeasureRemove: (i) => handlers.current.onMeasureRemove?.(i),
        });
        setReady(true);
      })
      .catch(() => !cancelled && onError(provider));
    return () => {
      cancelled = true;
      api.current?.destroy();
      api.current = null;
      setReady(false);
    };
    // the map is created once per provider/key; later changes go through the effects below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, apiKey]);

  useEffect(() => {
    if (ready) api.current.setLevel(level);
  }, [ready, level]);
  useEffect(() => {
    if (ready) api.current.setCenter(center);
  }, [ready, center]);
  useEffect(() => {
    if (ready) api.current.setLayers(layers, vworldKey);
  }, [ready, layers, vworldKey]);
  useEffect(() => {
    if (ready) api.current.setMarker(marker);
  }, [ready, marker]);
  useEffect(() => {
    if (ready) api.current.setOutline(outline);
  }, [ready, outline]);
  useEffect(() => {
    if (ready) api.current.setMeasure?.(measure);
  }, [ready, measure]);
  useEffect(() => {
    if (ready) api.current.setSetback?.(setback);
  }, [ready, setback]);
  useEffect(() => {
    if (ready) api.current.setJibun?.(jibun);
  }, [ready, jibun]);
  useEffect(() => {
    if (!ready || !el.current) return undefined;
    const ro = new ResizeObserver(() => api.current?.relayout());
    ro.observe(provider === 'naver' ? el.current.parentElement : el.current);
    return () => ro.disconnect();
  }, [ready, provider]);

  return (
    <>
      <div ref={el} className="real-map" />
      {panoramaMode && !roadPoint && (
        <p className="street-panorama-picker" role="status">거리 영상을 볼 도로를 지도에서 클릭하세요.</p>
      )}
      {panoramaMode && roadPoint && (
        <StreetPanorama
          key={`${roadPoint.lat},${roadPoint.lng}`}
          provider={provider}
          apiKey={apiKey}
          point={roadPoint}
          onClose={() => setRoadPoint(null)}
        />
      )}
    </>
  );
}

/* ---------- VWorld: plain web-map tiles drawn here ---------- */
const TILE = 256;
const lng2x = (lng, z) => ((lng + 180) / 360) * TILE * 2 ** z;
const lat2y = (lat, z) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * 2 ** z;
};
const x2lng = (x, z) => (x / (TILE * 2 ** z)) * 360 - 180;
const y2lat = (y, z) => {
  const n = Math.PI - (2 * Math.PI * y) / (TILE * 2 ** z);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
};

function VWorldMap({ apiKey, center, level, layers, marker, outline, measure, setback, onLevel, onClick, onCenter, onMeasureRemove }) {
  const el = useRef(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState(center);
  const [measureHover, setMeasureHover] = useState(null);
  const drag = useRef(null);
  const z = Math.min(19, Math.max(6, 20 - level));

  useEffect(() => setView(center), [center]);
  useEffect(() => {
    const node = el.current;
    const update = () => setSize({ w: node.clientWidth, h: node.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(node);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const node = el.current;
    let last = 0;
    const onWheel = (e) => {
      e.preventDefault();
      if (Date.now() - last < 180) return;
      last = Date.now();
      onLevel(Math.min(14, Math.max(1, level + (e.deltaY > 0 ? 1 : -1))));
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [level, onLevel]);

  const cx = lng2x(view.lng, z);
  const cy = lat2y(view.lat, z);
  const toScreen = (p) => [size.w / 2 + lng2x(p.lng, z) - cx, size.h / 2 + lat2y(p.lat, z) - cy];
  const bounds = size.w ? { west: x2lng(cx - size.w / 2, z), east: x2lng(cx + size.w / 2, z), north: y2lat(cy - size.h / 2, z), south: y2lat(cy + size.h / 2, z) } : null;
  const jibun = useJibunLabels(layers.cadastral, bounds, apiKey);
  const tiles = [];
  if (size.w) {
    const x0 = Math.floor((cx - size.w / 2) / TILE);
    const x1 = Math.floor((cx + size.w / 2) / TILE);
    const y0 = Math.floor((cy - size.h / 2) / TILE);
    const y1 = Math.floor((cy + size.h / 2) / TILE);
    const base = `/req/wmts/1.0.0/${encodeURIComponent(apiKey)}`;
    for (let ty = y0; ty <= y1; ty += 1) {
      for (let tx = x0; tx <= x1; tx += 1) {
        const left = Math.round(size.w / 2 + tx * TILE - cx);
        const top = Math.round(size.h / 2 + ty * TILE - cy);
        if (layers.base === 'satellite') {
          tiles.push({ k: `s${tx}/${ty}`, src: vworldUrl(`${base}/Satellite/${z}/${ty}/${tx}.jpeg`), left, top });
          tiles.push({ k: `h${tx}/${ty}`, src: vworldUrl(`${base}/Hybrid/${z}/${ty}/${tx}.png`), left, top });
        } else {
          tiles.push({ k: `b${tx}/${ty}`, src: vworldUrl(`${base}/Base/${z}/${ty}/${tx}.png`), left, top });
        }
        // 지적도 버튼이 켜져 있으면 지적선 그림을 위에 겹친다
        if (layers.cadastral) tiles.push({ k: `c${z}/${tx}/${ty}`, src: cadastralWmsUrl(apiKey, 'EPSG:3857', mercatorTileBox(tx, ty, z)), left, top, cadastral: true });
      }
    }
  }

  const point = (e) => {
    const r = el.current.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  return (
    <div
      ref={el}
      className="real-map vworld-map"
      onPointerDown={(e) => {
        const [px, py] = point(e);
        drag.current = { px, py, cx, cy, moved: false };
        el.current.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const [px, py] = point(e);
        const d = drag.current;
        if (!d) {
          if (measure?.mode && size.w) {
            setMeasureHover({ lng: x2lng(cx + px - size.w / 2, z), lat: y2lat(cy + py - size.h / 2, z) });
          } else if (measureHover) {
            setMeasureHover(null);
          }
          return;
        }
        if (Math.hypot(px - d.px, py - d.py) > 3) d.moved = true;
        if (d.moved) setView({ lng: x2lng(d.cx - (px - d.px), z), lat: y2lat(d.cy - (py - d.py), z) });
      }}
      onPointerLeave={() => { if (measureHover) setMeasureHover(null); }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        if (!d) return;
        if (d.moved) {
          onCenter(view);
          return;
        }
        const [px, py] = point(e);
        onClick({ lng: x2lng(cx + px - size.w / 2, z), lat: y2lat(cy + py - size.h / 2, z) });
      }}
    >
      {tiles.map((t) => (
        <img key={t.k} className={t.cadastral ? 'cadastral-tile' : undefined} src={t.src} alt="" draggable="false" style={{ left: t.left, top: t.top }} onError={(e) => retryImage(e.currentTarget)} />
      ))}
      {outline && size.w > 0 && (
        <svg className="map-svg" width={size.w} height={size.h} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} aria-hidden="true">
          <polygon points={outline.map((p) => toScreen(p).join(',')).join(' ')} fill="rgb(140,140,140)" fillOpacity="0.25" stroke="#2a3142" strokeWidth="2" />
        </svg>
      )}
      <JibunLayer labels={jibun} toScreen={toScreen} size={size} />
      <SetbackLayer setback={setback} toScreen={toScreen} size={size} />
      <MeasureLayer measure={measure} hover={measure?.mode ? measureHover : null} toScreen={toScreen} size={size} onRemove={onMeasureRemove} />
      {marker && size.w > 0 && (
        <div className="marker" style={{ left: toScreen(marker)[0], top: toScreen(marker)[1] }}>
          <Marker />
        </div>
      )}
    </div>
  );
}

function VWorld3DMap({ center, level, marker, onClick, onCenter }) {
  const frame = useRef(null);
  const query = new URLSearchParams({ lat: center.lat, lng: center.lng, level, layout: 12 });
  const sendMarker = useCallback(() => {
    frame.current?.contentWindow?.postMessage({ type: 'vworld-marker', marker }, window.location.origin);
  }, [marker]);

  useEffect(sendMarker, [sendMarker]);
  useEffect(() => {
    const receive = (event) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return;
      if (!['vworld-click', 'vworld-center'].includes(event.data?.type)) return;
      const { lat, lng } = event.data;
      if (Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180) {
        if (event.data.type === 'vworld-center') onCenter({ lat, lng });
        else onClick({ lat, lng });
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [onClick, onCenter]);

  return (
    <iframe
      ref={frame}
      className="real-map"
      style={{ width: '100%', height: '100%', border: 0 }}
      title="브이월드 3D 지도"
      src={`/vworld-3d.html?${query}`}
      onLoad={sendMarker}
    />
  );
}

export default function RealMap(props) {
  if (props.provider === 'vworld3d') return <VWorld3DMap {...props} />;
  if (props.provider === 'vworld') return <VWorldMap {...props} />;
  if (props.provider === 'baro') return <BaroMap {...props} />;
  return <SdkMap key={`${props.provider}:${props.apiKey}`} {...props} />;
}
