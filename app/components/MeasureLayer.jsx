'use client';
// 직접 그리는 지도(브이월드 2D·바로e맵) 위에 측정 선·면적·반경과 실시간 미리보기 선을 그리는 층

import { measurePreview, measureShapes } from './measure';

const COLOR = '#e5484d';

export default function MeasureLayer({ measure, hover, toScreen, size, onRemove }) {
  if (!measure || !size.w) return null;
  const shapes = measureShapes(measure.paths);
  const preview = measurePreview(measure, hover);
  if (!shapes.length && !preview) return null;
  return (
    <>
      <svg width={size.w} height={size.h} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} aria-hidden="true">
        {shapes.map((s, i) => {
          const points = s.pts.map((p) => toScreen(p).join(',')).join(' ');
          return (
            <g key={i}>
              {s.type === 'radius' && s.circle?.length > 0 && (
                <polygon
                  points={s.circle.map((p) => toScreen(p).join(',')).join(' ')}
                  fill={COLOR}
                  fillOpacity="0.12"
                  stroke={COLOR}
                  strokeWidth="2"
                />
              )}
              {s.type === 'area'
                ? <polygon points={points} fill={COLOR} fillOpacity="0.15" stroke={COLOR} strokeWidth="2" />
                : <polyline points={points} fill="none" stroke={COLOR} strokeWidth={s.type === 'radius' ? '2' : '3'} strokeDasharray={s.type === 'radius' ? '5 4' : undefined} />}
              {s.pts.map((p, j) => {
                const [x, y] = toScreen(p);
                return <circle key={j} cx={x} cy={y} r="4" fill="#fff" stroke={COLOR} strokeWidth="2" />;
              })}
            </g>
          );
        })}
        {preview && (
          <g>
            {preview.type === 'radius' && preview.circle?.length > 0 && (
              <polygon
                points={preview.circle.map((p) => toScreen(p).join(',')).join(' ')}
                fill={COLOR}
                fillOpacity="0.08"
                stroke={COLOR}
                strokeWidth="2"
                strokeDasharray="6 4"
              />
            )}
            {preview.type === 'area' ? (
              <polygon
                points={preview.pts.map((p) => toScreen(p).join(',')).join(' ')}
                fill={COLOR}
                fillOpacity="0.08"
                stroke={COLOR}
                strokeWidth="2"
                strokeDasharray="6 4"
              />
            ) : (
              <polyline
                points={preview.pts.map((p) => toScreen(p).join(',')).join(' ')}
                fill="none"
                stroke={COLOR}
                strokeWidth="2"
                strokeDasharray="6 4"
              />
            )}
          </g>
        )}
      </svg>
      {shapes.filter((s) => s.text).map((s, i) => {
        const [x, y] = toScreen(s.labelAt);
        return (
          <div key={i} className="measure-anchor" style={{ position: 'absolute', left: x, top: y }}>
            <div className="measure-label">
              {s.text}
              {onRemove && (
                <button
                  type="button"
                  className="measure-close"
                  aria-label="이 측정 지우기"
                  onPointerDown={(e) => e.stopPropagation()}
                  onPointerUp={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(s.index);
                  }}
                >
                  ×
                </button>
              )}
            </div>
          </div>
        );
      })}
      {preview?.text && (() => {
        const [x, y] = toScreen(preview.labelAt);
        return (
          <div className="measure-anchor" style={{ position: 'absolute', left: x, top: y, pointerEvents: 'none' }}>
            <div className="measure-label" style={{ opacity: 0.92 }}>
              {preview.text}
            </div>
          </div>
        );
      })()}
    </>
  );
}
