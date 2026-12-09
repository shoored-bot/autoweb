'use client';
// 직접 그리는 지도(브이월드 2D·바로e맵) 위에 이격거리 검토 도로·건물·제한선·글자를 그리는 층

import { useEffect, useState } from 'react';

export default function SetbackLayer({ setback, toScreen, size }) {
  const [opened, setOpened] = useState(() => new Set()); // 거리를 펼친 건물 글자 순번
  useEffect(() => setOpened(new Set()), [setback]);
  if (!setback || !size.w) return null;
  const toggle = (i) => setOpened((s) => {
    const next = new Set(s);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    return next;
  });
  const stop = (e) => e.stopPropagation();
  const points = (pts) => pts.map((p) => toScreen(p).join(',')).join(' ');
  return (
    <>
      <svg width={size.w} height={size.h} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} aria-hidden="true">
        {setback.areas.map((a, i) => (
          <polygon key={`a${i}`} points={points(a.pts)} fill={a.color} fillOpacity={a.fillOpacity} stroke={a.color} strokeWidth={a.width || 1.5} />
        ))}
        {setback.lines.map((l, i) => (
          <polyline key={`l${i}`} points={points(l.pts)} fill="none" stroke={l.color} strokeWidth={l.width} strokeDasharray={l.dash ? '8 6' : undefined} />
        ))}
      </svg>
      {setback.labels.map((label, i) => {
        const [x, y] = toScreen(label.at);
        return (
          <div key={i} className="measure-anchor" style={{ position: 'absolute', left: x, top: y }}>
            {label.detail ? (
              <div
                className={`setback-label is-toggle${label.house ? ' is-house' : ''}`}
                title="누르면 거리 보기"
                onPointerDown={stop}
                onPointerUp={stop}
                onClick={(e) => {
                  stop(e);
                  toggle(i);
                }}
              >
                {opened.has(i) ? label.detail : label.text}
              </div>
            ) : (
              <div className={`setback-label${label.house ? ' is-house' : ''}`}>{label.text}</div>
            )}
          </div>
        );
      })}
    </>
  );
}
